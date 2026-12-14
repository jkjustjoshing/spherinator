import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { DEFAULT_GRID, buildTargets } from '../src/capture/grid';
import { DEG, deviceOrientationFromQuat, qfromAxisAngle, qfromDeviceOrientation, qmul } from '../src/math/quat';

/**
 * Device orientation (W3C) that points an upright-portrait camera at yaw/pitch,
 * relative to the yaw-zero established by the first event (alpha=0, beta=90).
 */
function eulerFor(yaw: number, pitch: number) {
  return { alpha: -yaw, beta: 90 + pitch, gamma: 0 };
}

async function holdPose(page: Page, yaw: number, pitch: number, ms: number) {
  const e = eulerFor(yaw, pitch);
  await page.evaluate(
    async ({ e, ms }) => {
      const end = performance.now() + ms;
      while (performance.now() < end) {
        window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', e));
        await new Promise((r) => setTimeout(r, 16));
      }
    },
    { e, ms },
  );
}

test.beforeEach(async ({ context }) => {
  // Never hit the real reverse-geocoder from tests.
  await context.route('https://api.bigdatacloud.net/**', (route) =>
    route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ locality: 'Mission District', city: 'San Francisco', principalSubdivision: 'California' }),
    }),
  );
});

/**
 * From the list: Capture, then establish yaw zero. The test config grants
 * camera, motion and location, and we mark motion as granted before (as iOS
 * would have remembered), so capture skips the intro.
 */
async function startCapture(page: Page) {
  await page.addInitScript(() => localStorage.setItem('spherinator.motionGranted', '1'));
  await page.goto('/');
  await page.click('#capture-fab');
  await expect(page).toHaveURL(/#\/capture$/);
  await expect(page.locator('body')).toHaveClass(/capture-armed/);
  await expect(page.locator('#capture-intro')).toBeHidden();
  // First event establishes yaw zero.
  await holdPose(page, 0, 0, 100);
}

async function captureYaws(page: Page, yaws: number[]) {
  for (const [i, yaw] of yaws.entries()) {
    await holdPose(page, yaw, 0, 700);
    await expect(page.locator('#count-chip')).toHaveText(`${i + 1} / 30`, { timeout: 5000 });
  }
  // Let the async IndexedDB writes land.
  await page.waitForTimeout(500);
}

async function rowMenu(page: Page, act: string) {
  await page.locator('#session-list li .row-more').first().click();
  await page.locator(`#menu-items button[data-act=${act}]`).click();
}

test('captures all 30 targets from simulated orientation and exports a fixture', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  const analyticsRequests: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes('umami')) analyticsRequests.push(r.url());
  });

  await startCapture(page);

  const targets = buildTargets(DEFAULT_GRID);
  let n = 0;
  for (const t of targets) {
    await holdPose(page, t.yaw, t.pitch, 700);
    n++;
    await expect(page.locator('#count-chip')).toHaveText(`${n} / ${targets.length}`, { timeout: 5000 });
  }

  // Finished: asked for a name first; Skip keeps the place name.
  await expect(page.locator('#name-sheet')).toBeVisible();
  await expect(page.locator('#name-hint')).toContainText('Mission District, San Francisco', { timeout: 10_000 });
  await page.click('#name-skip');
  await expect(page.locator('#done-banner')).toBeVisible();
  // Done → View sphere replaces the capture route, so Back lands on the list.
  await page.click('#done-view-btn');
  await expect(page).toHaveURL(/#\/s\/[^/]+$/);
  await expect(page.locator('.psv-container canvas')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('#viewer-title')).toHaveText('Mission District, San Francisco', { timeout: 10_000 });
  await expect(page.locator('#viewer-sheet')).toHaveAttribute('data-quality', 'preview');
  await expect(page.locator('#refine-progress')).toBeVisible();
  await page.click('#viewer-close');
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator('#session-list li')).toHaveCount(1);
  await expect(page.locator('#session-list li .state .chip')).toHaveText('Preview');
  // Full quality starts by itself after a capture.
  await expect(page.locator('#session-list li .progress')).toBeVisible();

  await rowMenu(page, 'export-raw-photos');
  await expect(page.locator('#download-btn')).toBeVisible({ timeout: 20_000 });

  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download-btn')]);
  expect(download.suggestedFilename()).toMatch(/^spherinator-\d{8}-\d{6}\.zip$/);
  const zip = unzipSync(new Uint8Array(readFileSync(await download.path())));

  const meta = JSON.parse(strFromU8(zip['meta.json']!));
  const poses = JSON.parse(strFromU8(zip['poses.json']!));
  expect(meta.schemaVersion).toBe(2);
  expect(meta.frameCount).toBe(30);
  expect(meta.location).toMatchObject({ lat: 37.7599, lon: -122.4148 });
  expect(meta.place.label).toBe('Mission District, San Francisco');
  // Local and automated runs never send analytics.
  expect(analyticsRequests).toEqual([]);
  expect(Date.parse(meta.capturedAt)).toBe(Math.max(...poses.frames.map((f: { capturedAt: string }) => Date.parse(f.capturedAt))));
  expect(poses.frames).toHaveLength(30);
  for (const f of poses.frames) {
    expect(zip[f.file]!.length).toBeGreaterThan(1000);
    expect(zip[f.preview]!.length).toBeGreaterThan(500);
    // JPEG magic
    expect([...zip[f.file]!.slice(0, 2)]).toEqual([0xff, 0xd8]);
  }
  expect(errors).toEqual([]);
});

test('roll gate blocks capture until level', async ({ page }) => {
  await startCapture(page);

  // Aim at the yaw-0 equator target but rolled 20° about the view axis.
  const rolled = qmul(qfromDeviceOrientation(0, 90, 0), qfromAxisAngle([0, 0, 1], 20 * DEG));
  const e = deviceOrientationFromQuat(rolled);
  await page.evaluate(async (e) => {
    const end = performance.now() + 800;
    while (performance.now() < end) {
      window.dispatchEvent(new DeviceOrientationEvent('deviceorientation', e));
      await new Promise((r) => setTimeout(r, 16));
    }
  }, e);
  await expect(page.locator('#status-line')).toHaveText(/Straighten your phone/);
  await expect(page.locator('#count-chip')).toHaveText('0 / 30');

  // Level it: captures.
  await holdPose(page, 0, 0, 700);
  await expect(page.locator('#count-chip')).toHaveText('1 / 30');
});

test('preview stitch opens in the viewer with gap markers for missing frames', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await startCapture(page);

  // Capture only the horizon ring.
  const equator = buildTargets(DEFAULT_GRID).filter((t) => t.pitch === 0);
  for (const [i, t] of equator.entries()) {
    await holdPose(page, t.yaw, t.pitch, 700);
    await expect(page.locator('#count-chip')).toHaveText(`${i + 1} / 30`, { timeout: 5000 });
  }

  await page.click('#view-btn');
  await expect(page.locator('#viewer-sheet')).toBeVisible();
  await expect(page.locator('.psv-container canvas')).toBeVisible({ timeout: 30_000 });
  // Upper/lower rings and poles are missing → gap markers exist in the DOM.
  await expect.poll(async () => page.locator('.gap-marker').count(), { timeout: 10_000 }).toBeGreaterThan(0);

  await page.click('#viewer-close');
  await expect(page.locator('#viewer-sheet')).toBeHidden();
  expect(errors).toEqual([]);
});

test('captures list on the home screen: view, rename, export, delete', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto('/');
  await expect(page.locator('#list-empty')).toBeVisible();
  await startCapture(page);
  await captureYaws(page, [0, 30]);

  // A reload on #/capture lands on the list (no resume).
  await page.reload();
  await expect(page).toHaveURL(/#\/$/);
  const row = page.locator('#session-list li');
  await expect(row).toHaveCount(1);
  await expect(row.locator('.state .chip')).toHaveText('Preview');
  await expect(row.locator('.detail')).toHaveText('2 of 30 photos');
  // Not refined (reload skipped the automatic start): offer it on the row.
  await expect(row.locator('[data-act=make-full]')).toBeVisible();
  // Default name is the reverse-geocoded place.
  await expect(row.locator('.name')).toHaveText('Mission District, San Francisco');
  await expect(row.locator('.thumb img')).toBeVisible({ timeout: 10_000 });

  // View via row tap; Back returns to the list.
  await row.locator('.row-main').click();
  await expect(page).toHaveURL(/#\/s\/[^/]+$/);
  await expect(page.locator('.psv-container canvas')).toBeVisible({ timeout: 30_000 });
  await page.goBack();
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator('#viewer-sheet')).toBeHidden();

  // Rename persists across reloads; clearing reverts to the default.
  await rowMenu(page, 'rename');
  await page.fill('#rename-input', 'Rooftop test');
  await page.press('#rename-input', 'Enter');
  await expect(row.locator('.name')).toHaveText('Rooftop test');
  await page.reload();
  await expect(row.locator('.name')).toHaveText('Rooftop test');
  await expect(row.locator('.sub')).toContainText('Mission District, San Francisco');

  // Rename from the viewer title.
  await row.locator('.row-main').click();
  await page.click('#viewer-title');
  await page.fill('#rename-input', '');
  await page.click('#rename-form button[type=submit]');
  await expect(page.locator('#viewer-title')).toHaveText('Mission District, San Francisco');
  await page.click('#viewer-close');
  await expect(row.locator('.name')).toHaveText('Mission District, San Francisco');

  await rowMenu(page, 'export-raw-photos');
  await expect(page.locator('#download-btn')).toBeVisible({ timeout: 20_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#download-btn')]);
  const zip = unzipSync(new Uint8Array(readFileSync(await download.path())));
  expect(JSON.parse(strFromU8(zip['poses.json']!)).frames).toHaveLength(2);
  await page.click('#export-close-btn');

  await rowMenu(page, 'delete');
  await page.click('#confirm-ok');
  await expect(row).toHaveCount(0);
  await expect(page.locator('#list-empty')).toBeVisible();
  expect(errors).toEqual([]);
});

test('capture exit asks before leaving a partial capture; deep link to a missing capture goes home', async ({ page }) => {
  await startCapture(page);
  await captureYaws(page, [0]);
  await page.click('#capture-exit');
  await expect(page.locator('#confirm-sheet')).toBeVisible();
  await page.click('#confirm-stay');
  await expect(page.locator('#confirm-sheet')).toBeHidden();
  await expect(page).toHaveURL(/#\/capture$/);
  await page.click('#capture-exit');
  await page.click('#confirm-save');
  // Then the name prompt; a typed name is saved before landing on the list.
  await page.fill('#name-input', 'Kitchen');
  await page.press('#name-input', 'Enter');
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator('#session-list li')).toHaveCount(1);
  await expect(page.locator('#session-list li')).toContainText('Kitchen');

  // Analytics: the funnel is recorded, and nothing personal is in it.
  const events = await page.evaluate(() => (window as unknown as { __analytics: { log: unknown[] } }).__analytics.log);
  const names = (events as { name?: string }[]).map((e) => e.name).filter(Boolean);
  expect(names).toEqual(
    expect.arrayContaining(['capture-start', 'capture-ready', 'first-photo', 'capture-left', 'name']),
  );
  expect(events).toContainEqual(
    expect.objectContaining({ name: 'capture-left', data: expect.objectContaining({ choice: 'save', photos: '1' }) }),
  );
  const json = JSON.stringify(events);
  for (const secret of ['Kitchen', 'Mission', '37.7', '-122.4']) expect(json).not.toContain(secret);

  await page.goto('/#/s/does-not-exist');
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator('#notice')).toHaveText('Capture not found');
});

test('leaving a partial capture can discard it', async ({ page }) => {
  await startCapture(page);
  await captureYaws(page, [0, 30]);
  await page.click('#capture-exit');
  await page.click('#confirm-discard');
  await expect(page).toHaveURL(/#\/$/);
  await expect(page.locator('#name-sheet')).toBeHidden();
  await expect(page.locator('#list-empty')).toBeVisible();
  await expect(page.locator('#session-list li')).toHaveCount(0);
});

test('refine renders a full-resolution sphere with GPano metadata', async ({ page }) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await startCapture(page);
  await captureYaws(page, [0, 30, 60]);

  await page.click('#view-btn');
  await expect(page.locator('#viewer-badge')).toHaveText('Preview', { timeout: 30_000 });
  await expect(page.locator('#viewer-quality')).toBeVisible();
  await page.click('#refine-btn');
  await expect(page.locator('#refine-progress')).toBeVisible();
  await expect(page.locator('#viewer-sheet')).toHaveAttribute('data-quality', 'full', { timeout: 240_000 });
  await expect(page.locator('#viewer-quality')).toBeHidden();
  await expect(page.locator('#share-pano-btn')).toBeVisible();

  // Desktop Chromium can't share files → download from the share sheet.
  await page.click('#share-pano-btn');
  await expect(page.locator('#share-download-btn')).toBeVisible({ timeout: 20_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#share-download-btn')]);
  expect(download.suggestedFilename()).toMatch(/^spherinator-\d{8}-\d{4}\.jpg$/);
  const bytes = readFileSync(await download.path());
  expect([bytes[0], bytes[1]]).toEqual([0xff, 0xd8]);
  const text = bytes.subarray(0, 4096).toString('latin1');
  expect(text).toContain('Exif\0\0II');
  expect(text).toContain('GPano:ProjectionType="equirectangular"');
  expect(text).toContain('GPano:FullPanoWidthPixels="8192"');
  await page.click('#share-close-btn');

  // Reopening uses the stored refined render.
  await page.click('#viewer-close');
  await page.click('#view-btn');
  await expect(page.locator('#viewer-sheet')).toHaveAttribute('data-quality', 'full', { timeout: 30_000 });
  expect(errors).toEqual([]);
});

test('app shell works offline after first load (service worker)', async ({ page, context }) => {
  await page.goto('/');
  await page.evaluate(async () => {
    const reg = await navigator.serviceWorker.ready;
    return reg.active?.state;
  });
  // Wait until the SW controls the page (first load installs; reload is controlled).
  await page.reload();
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller), { timeout: 15_000 }).toBe(true);

  await context.setOffline(true);
  await page.reload();
  await expect(page.locator('#capture-fab')).toBeVisible();
  await expect(page.locator('.list-header h1')).toHaveText('Your spheres');
  await context.setOffline(false);
});

test('share from the list refines first, then offers the file', async ({ page }) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await startCapture(page);
  await captureYaws(page, [0, 30]);
  await page.click('#capture-exit');
  await page.click('#confirm-save');
  await page.fill('#name-input', 'Two frames');
  await page.click('#name-form button[type=submit]');
  await expect(page.locator('#session-list li')).toHaveCount(1);
  // Leaving the camera already started full quality; Share waits for it.
  await expect(page.locator('#session-list li .progress')).toBeVisible();
  await rowMenu(page, 'share-sphere');
  // Either still finishing full quality (Share waits for it), or it already
  // finished: two frames refine in a few seconds, and the menu animations
  // take part of that.
  await expect(page.locator('#share-status')).toContainText(/full-quality sphere first|Ready to share/, {
    timeout: 10_000,
  });
  await expect(page.locator('#share-download-btn')).toBeVisible({ timeout: 240_000 });
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#share-download-btn')]);
  expect(download.suggestedFilename()).toMatch(/^two-frames-\d{8}-\d{4}\.jpg$/);
  await page.click('#share-close-btn');
  await expect(page.locator('#session-list li .state .chip')).toHaveText('Full quality');
  await expect(page.locator('#session-list li[data-quality=full]')).toHaveCount(1);
  expect(errors).toEqual([]);
});

test('deleting a capture stops its full-quality job', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await startCapture(page);
  await captureYaws(page, [0, 30]);
  await page.click('#capture-exit');
  await page.click('#confirm-save');
  await page.click('#name-skip');
  await expect(page.locator('#session-list li .progress')).toBeVisible();
  await rowMenu(page, 'delete');
  await expect(page.locator('#confirm-message')).toContainText('will stop');
  await page.click('#confirm-ok');
  await expect(page.locator('#session-list li')).toHaveCount(0);
  await expect(page.locator('#list-empty')).toBeVisible();
  expect(errors).toEqual([]);
});

test.describe('without permissions granted', () => {
  // Motion sensors allowed, but camera and location not yet decided.
  test.use({ permissions: ['accelerometer', 'gyroscope', 'magnetometer'] });
  test('shows the intro, and Start begins capture', async ({ page }) => {
    await page.goto('/');
    await page.click('#capture-fab');
    await expect(page.locator('#capture-intro')).toBeVisible();
    await page.click('#start-btn');
    await expect(page.locator('body')).toHaveClass(/capture-armed/);
    await expect(page.locator('#capture-intro')).toBeHidden();
  });
});
