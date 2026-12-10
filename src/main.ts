import './styles.css';
import { APP_VERSION, CAPTURE } from './config';
import { DEFAULT_GRID, type Target, buildTargets } from './capture/grid';
import { PoseTracker, type PoseSample } from './capture/pose';
import { assess, type Assessment } from './capture/assess';
import { type CameraInfo, displayedCamera, grabFrame, startCamera } from './capture/camera';
import { FrameEncoder } from './capture/encoder';
import { CaptureSession } from './capture/session';
import { Feedback } from './capture/feedback';
import { buildFixtureZip, fixtureName } from './fixture/export';
import { DEG, angleBetween3 } from './math/quat';
import { forwardOf, projectPinhole, rollOf, worldToCamera } from './math/orientation';
import { setupPwa } from './pwa';
import { encodeEquirect, stitchSessionPreview } from './stitch/preview/session';
import { findGaps } from './stitch/gaps';
import { type SphereViewer, openSphereViewer } from './viewer/viewer';
import { renderRefined } from './stitch/final';
import { type SessionRecord, Store, openDb, requestPersistence } from './storage/db';
import { SessionPersistence, loadSession } from './storage/persistence';
import type { ExportContext } from './fixture/export';
import type { Gap } from './stitch/gaps';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

const els = {
  start: $('start'),
  startBtn: $<HTMLButtonElement>('start-btn'),
  startErr: $('start-err'),
  version: $('version'),
  video: $<HTMLVideoElement>('video'),
  markers: $('markers'),
  horizon: $('horizon'),
  arrow: $('arrow'),
  flash: $('flash'),
  yaw: $('yaw-val'),
  pitch: $('pitch-val'),
  roll: $('roll-val'),
  captured: $('captured-val'),
  progress: $('progress-fill'),
  status: $('status-line'),
  count: $('count-chip'),
  shutter: $<HTMLButtonElement>('shutter'),
  exportBtn: $<HTMLButtonElement>('export-btn'),
  viewBtn: $<HTMLButtonElement>('view-btn'),
  doneView: $<HTMLButtonElement>('done-view-btn'),
  viewerSheet: $('viewer-sheet'),
  viewer: $('viewer'),
  viewerStatus: $('viewer-status'),
  viewerClose: $<HTMLButtonElement>('viewer-close'),
  viewerBadge: $('viewer-badge'),
  refineBtn: $<HTMLButtonElement>('refine-btn'),
  sharePanoBtn: $<HTMLButtonElement>('share-pano-btn'),
  refineStatus: $('refine-status'),
  sessions: $('sessions'),
  sessionList: $('session-list'),
  storageInfo: $('storage-info'),
  done: $('done-banner'),
  doneExport: $<HTMLButtonElement>('done-export-btn'),
  doneClose: $<HTMLButtonElement>('done-close-btn'),
  restart: $<HTMLButtonElement>('restart-btn'),
  exportSheet: $('export-sheet'),
  exportStatus: $('export-status'),
  shareBtn: $<HTMLButtonElement>('share-btn'),
  downloadBtn: $<HTMLButtonElement>('download-btn'),
  exportClose: $<HTMLButtonElement>('export-close-btn'),
};

els.version.textContent = `v${APP_VERSION}`;

const targets = buildTargets(DEFAULT_GRID);
const tracker = new PoseTracker();
const encoder = new FrameEncoder();
const feedback = new Feedback();
let camera: CameraInfo | null = null;
let store: Store | null = null;
let session = new CaptureSession(targets);
let persistence: SessionPersistence | null = null;

function deviceInfo(): SessionRecord['device'] {
  return {
    trackSettings: { ...(camera?.settings ?? {}) },
    userAgent: navigator.userAgent,
    screen: { width: screen.width, height: screen.height, devicePixelRatio: devicePixelRatio },
  };
}

function newSession() {
  session = new CaptureSession(targets);
  attachPersistence();
}

function attachPersistence() {
  persistence = store
    ? new SessionPersistence(store, session, {
        grid: DEFAULT_GRID,
        device: deviceInfo,
        yawZeroing: () => tracker.zeroing,
      })
    : null;
}

function persist(op: Promise<void> | undefined) {
  op?.catch((err: unknown) => {
    console.error(err);
    showNotice(`Not saved to storage: ${String(err)}`, 4000);
  });
}
let armed = false;
let busy = false;
let lastAssessment: Assessment | null = null;
let doneDismissed = false;
/** Transient status message that overrides the live status until `until`. */
let notice: { text: string; until: number } | null = null;

function showNotice(text: string, ms = 2500) {
  notice = { text, until: performance.now() + ms };
}

// ---------- Markers ----------
const markerEls = new Map<string, HTMLDivElement>();
for (const t of targets) {
  const m = document.createElement('div');
  m.className = 'marker';
  m.dataset.id = t.id;
  m.addEventListener('click', () => onMarkerTap(t));
  els.markers.appendChild(m);
  markerEls.set(t.id, m);
}

function onMarkerTap(t: Target) {
  if (!session.frames.has(t.id) || busy) return;
  if (confirm('Retake this frame?')) {
    session.remove(t.id);
    invalidateOutputs(session);
    persist(persistence?.removeFrame(t.id));
    doneDismissed = false;
    updateCounts();
  }
}

// ---------- Orientation ----------
function onOrientation(e: DeviceOrientationEvent) {
  if (e.alpha == null || e.beta == null || e.gamma == null) return;
  tracker.update({ alpha: e.alpha, beta: e.beta, gamma: e.gamma }, performance.now());
}

async function requestMotionPermission(): Promise<void> {
  const DOE = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
  if (typeof DOE.requestPermission === 'function') {
    const res = await DOE.requestPermission();
    if (res !== 'granted') throw new Error('Motion sensor access denied. Capture needs it to place targets.');
  }
}

// ---------- Render loop ----------
function frame() {
  requestAnimationFrame(frame);
  const pose = tracker.latest;
  if (!armed || !pose || viewing) return;
  const now = performance.now();
  const portrait = window.innerHeight >= window.innerWidth;
  const a = assess(pose, targets, session.capturedIds, now);
  lastAssessment = a;
  render(pose, a);
  if (a.status === 'fire' && !busy && portrait && a.nearest) void capture(a.nearest, pose);
}

function render(pose: PoseSample, a: Assessment) {
  const cam = displayedCamera(els.video);
  const W = window.innerWidth;
  const H = window.innerHeight;
  const f = forwardOf(pose.q);

  for (const t of targets) {
    const el = markerEls.get(t.id)!;
    const p = projectPinhole(worldToCamera(pose.q, t.dir), cam.f, cam.cx, cam.cy);
    if (!p || p.x < -100 || p.x > W + 100 || p.y < -100 || p.y > H + 100) {
      el.style.display = 'none';
      continue;
    }
    el.style.display = '';
    el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0)`;
    const done = session.frames.has(t.id);
    el.classList.toggle('done', done);
    el.classList.toggle('guided', !done && a.guided?.id === t.id);
    el.classList.toggle(
      'aligned',
      !done && a.nearest?.id === t.id && angleBetween3(f, t.dir) / DEG <= CAPTURE.alignDeg,
    );
  }

  // Off-screen guide arrow toward the guided target.
  const g = a.guided;
  let showArrow = false;
  if (g) {
    const c = worldToCamera(pose.q, g.dir);
    const p = projectPinhole(c, cam.f, cam.cx, cam.cy);
    const onScreen = p && p.x > 30 && p.x < W - 30 && p.y > 90 && p.y < H - 150;
    if (!onScreen) {
      let dx = c[0];
      let dy = -c[1];
      if (Math.hypot(dx, dy) < 1e-3) dx = 1; // directly behind
      const ang = Math.atan2(dy, dx);
      const r = Math.min(W, H) * 0.32;
      els.arrow.style.transform = `translate(${(Math.cos(ang) * r).toFixed(1)}px, ${(Math.sin(ang) * r).toFixed(1)}px) rotate(${ang}rad)`;
      showArrow = true;
    }
  }
  els.arrow.style.display = showArrow ? 'block' : 'none';

  // Horizon indicator: shows true level; turns cyan within the roll gate.
  const roll = rollOf(pose.q);
  const nearPole = Math.abs(a.pitch) >= CAPTURE.rollGateMaxPitchDeg;
  els.horizon.classList.toggle('show', roll !== null && !nearPole);
  els.horizon.classList.toggle('ok', a.rollOk);
  if (roll !== null) els.horizon.style.transform = `rotate(${-roll}deg)`;

  els.yaw.textContent = `${Math.round(a.yaw)}°`;
  els.pitch.textContent = `${Math.round(a.pitch)}°`;
  els.roll.textContent = roll === null ? '--°' : `${Math.round(roll)}°`;
  els.roll.classList.toggle('warn', !a.rollOk);

  els.shutter.classList.toggle('ready', a.nearestDeg <= CAPTURE.alignDeg);
  els.status.textContent = statusText(a, pose);
}

function statusText(a: Assessment, pose: PoseSample): string {
  if (notice && performance.now() < notice.until) return notice.text;
  if (busy) return 'Saving…';
  if (window.innerHeight < window.innerWidth) return 'Hold the phone in portrait';
  switch (a.status) {
    case 'complete':
      return 'All targets captured';
    case 'level':
      return 'Level the phone (see the horizon line)';
    case 'steady':
      return 'Hold still…';
    case 'fire':
      return 'Capturing…';
    case 'search':
      if (pose.speedDegPerSec > 60) return 'Slow down a little';
      if (a.guided?.pitch === 90) return 'Point the camera straight up';
      if (a.guided?.pitch === -90) return 'Point the camera straight down';
      return 'Turn to the highlighted marker';
  }
}

// ---------- Capture ----------
async function capture(target: Target, pose: PoseSample) {
  if (busy || !camera) return;
  busy = true;
  try {
    const bitmap = await grabFrame(els.video);
    feedback.shutter(els.flash);
    const enc = await encoder.encode(bitmap);
    const captured = {
      targetId: target.id,
      target: { yaw: target.yaw, pitch: target.pitch },
      quat: pose.q,
      quatRaw: pose.qRaw,
      euler: pose.euler,
      roll: rollOf(pose.q),
      speedDegPerSec: pose.speedDegPerSec,
      capturedAt: Date.now(),
      width: enc.width,
      height: enc.height,
      full: enc.full,
      preview: enc.preview,
    };
    session.add(captured);
    invalidateOutputs(session);
    persist(persistence?.addFrame(captured));
    const el = markerEls.get(target.id)!;
    el.classList.remove('just-captured');
    void el.offsetWidth;
    el.classList.add('just-captured');
    updateCounts();
  } catch (err) {
    showNotice(`Capture failed (${String(err)}). Try again.`, 4000);
    console.error(err);
  } finally {
    busy = false;
  }
}

els.shutter.addEventListener('click', () => {
  const pose = tracker.latest;
  const a = lastAssessment;
  if (!armed || !pose || !a?.nearest) return;
  if (a.nearestDeg > CAPTURE.manualMaxDeg) {
    showNotice('No target nearby');
    return;
  }
  void capture(a.nearest, pose);
});

function updateCounts() {
  const n = session.frames.size;
  const total = targets.length;
  els.count.textContent = `${n} / ${total}`;
  els.captured.textContent = `${n} / ${total}`;
  els.progress.style.width = `${(100 * n) / total}%`;
  els.exportBtn.disabled = n === 0;
  els.viewBtn.disabled = n === 0;
  if (session.complete && !doneDismissed) setTimeout(() => els.done.classList.add('show'), 400);
}

// ---------- Export ----------
let exportFile: File | null = null;

function liveExportContext(): ExportContext {
  const d = deviceInfo();
  return { grid: DEFAULT_GRID, trackSettings: d.trackSettings, yawZeroing: tracker.zeroing, userAgent: d.userAgent, screen: d.screen };
}

async function openExport(sess: CaptureSession = session, ctx: ExportContext = liveExportContext()) {
  els.done.classList.remove('show');
  els.exportSheet.classList.add('show');
  els.shareBtn.hidden = true;
  els.downloadBtn.hidden = true;
  els.exportStatus.textContent = `Packaging ${sess.frames.size} frames…`;
  try {
    const zip = await buildFixtureZip(sess, ctx);
    exportFile = new File([zip as Uint8Array<ArrayBuffer>], `${fixtureName(sess.createdAt)}.zip`, {
      type: 'application/zip',
    });
    const mb = (exportFile.size / 1e6).toFixed(1);
    els.exportStatus.textContent = `${exportFile.name} (${mb} MB)`;
    // navigator.share needs a fresh user gesture, so it gets its own button.
    els.shareBtn.hidden = !(navigator.canShare?.({ files: [exportFile] }) ?? false);
    els.downloadBtn.hidden = false;
  } catch (err) {
    els.exportStatus.textContent = `Export failed: ${String(err)}`;
  }
}

els.exportBtn.addEventListener('click', () => void openExport());
els.doneExport.addEventListener('click', () => void openExport());
els.shareBtn.addEventListener('click', () => {
  if (!exportFile) return;
  navigator.share({ files: [exportFile], title: exportFile.name }).catch((err: unknown) => {
    if ((err as Error).name !== 'AbortError') els.exportStatus.textContent = `Share failed: ${String(err)}`;
  });
});
els.downloadBtn.addEventListener('click', () => {
  if (!exportFile) return;
  const url = URL.createObjectURL(exportFile);
  const a = document.createElement('a');
  a.href = url;
  a.download = exportFile.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
});
els.exportClose.addEventListener('click', () => els.exportSheet.classList.remove('show'));
els.doneClose.addEventListener('click', () => {
  doneDismissed = true;
  els.done.classList.remove('show');
});
els.restart.addEventListener('click', () => {
  if (session.frames.size && !confirm('Discard this capture and start over?')) return;
  newSession();
  tracker.reset();
  doneDismissed = false;
  exportFile = null;
  els.done.classList.remove('show');
  updateCounts();
});

// ---------- Preview stitch + viewer ----------
let sphereViewer: SphereViewer | null = null;
let panoUrl: string | null = null;
let viewing = false;
let refining = false;
/** What the viewer currently shows. */
let shown: { sess: CaptureSession; live: boolean; blob: Blob; kind: 'preview' | 'refined' } | null = null;
/** In-memory fallback when IndexedDB is unavailable. */
const memoryOutputs = new Map<string, { kind: 'preview' | 'refined'; blob: Blob; gaps: StoredGap[] }>();

function invalidateOutputs(sess: CaptureSession) {
  memoryOutputs.delete(`${sess.id}:preview`);
  memoryOutputs.delete(`${sess.id}:refined`);
}

interface StoredGap {
  id: string;
  yaw: number;
  pitch: number;
}

async function cachedOutput(sess: CaptureSession, kind: 'preview' | 'refined') {
  const o = await store?.getOutput(sess.id, kind);
  if (o) return { blob: o.blob, gaps: (o.metrics.gaps as StoredGap[] | undefined) ?? [] };
  const m = memoryOutputs.get(`${sess.id}:${kind}`);
  return m && m.kind === kind ? m : null;
}

async function saveOutput(
  sess: CaptureSession,
  kind: 'preview' | 'refined',
  blob: Blob,
  width: number,
  height: number,
  metrics: Record<string, unknown>,
) {
  memoryOutputs.set(`${sess.id}:${kind}`, { kind, blob, gaps: (metrics.gaps as StoredGap[]) ?? [] });
  if (store && (await store.getSession(sess.id))) {
    await store.putOutput({ sessionId: sess.id, kind, blob, width, height, createdAt: Date.now(), metrics });
  }
}

/** Show a session in the viewer: refined render if available, else the (cached) preview stitch. */
async function openViewer(sess: CaptureSession = session, live = true) {
  if (viewing || sess.frames.size === 0) return;
  viewing = true;
  els.done.classList.remove('show');
  els.viewerSheet.classList.add('show');
  els.viewerStatus.textContent = 'Stitching preview…';
  await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
  try {
    const refined = await cachedOutput(sess, 'refined');
    let preview = refined ? null : await cachedOutput(sess, 'preview');
    if (!refined && !preview) {
      const out = await stitchSessionPreview(sess);
      const gaps = findGaps(out, sess.targets).map((g: Gap) => ({ id: g.target.id, yaw: g.yaw, pitch: g.pitch }));
      const blob = await encodeEquirect(out);
      preview = { blob, gaps };
      persist(saveOutput(sess, 'preview', blob, out.width, out.height, { gaps, stitchMs: out.ms }));
    }
    const use = (refined ?? preview)!;
    if (!viewing) return;
    await showPano(sess, live, use.blob, use.gaps, refined ? 'refined' : 'preview');
  } catch (err) {
    els.viewerStatus.textContent = `Preview failed: ${String(err)}`;
    console.error(err);
  }
}

async function showPano(sess: CaptureSession, live: boolean, blob: Blob, gaps: StoredGap[], kind: 'preview' | 'refined') {
  sphereViewer?.destroy();
  if (panoUrl) URL.revokeObjectURL(panoUrl);
  shown = { sess, live, blob, kind };
  panoUrl = URL.createObjectURL(blob);
  els.viewerStatus.textContent = '';
  els.viewerBadge.textContent = kind === 'refined' ? 'Refined' : 'Preview';
  els.refineBtn.hidden = kind === 'refined' || sess.frames.size < 2;
  els.refineBtn.disabled = false;
  els.sharePanoBtn.hidden = kind !== 'refined';
  const name = (id: string) => {
    const t = sess.targets.find((x) => x.id === id);
    return t ? describeTarget(t) : id;
  };
  sphereViewer = await openSphereViewer(
    els.viewer,
    panoUrl,
    gaps.map((g) => ({
      id: g.id,
      yaw: g.yaw,
      pitch: g.pitch,
      tooltip: live ? `Gap: tap to retake the ${name(g.id)} frame` : `Gap near the ${name(g.id)} frame`,
    })),
    (id) => {
      if (!live || refining) return;
      if (session.frames.has(id) && !confirm(`Retake the ${name(id)} frame?`)) return;
      session.remove(id);
      persist(persistence?.removeFrame(id));
      invalidateOutputs(session);
      doneDismissed = false;
      updateCounts();
      closeViewer();
    },
  );
}

const PHASE_LABEL = { matching: 'Matching features', stitching: 'Stitching full resolution', encoding: 'Encoding' };

async function refineShown() {
  if (!shown || refining) return;
  const { sess, live } = shown;
  refining = true;
  els.refineBtn.disabled = true;
  let lock: WakeLockSentinel | null = null;
  try {
    lock = await navigator.wakeLock?.request('screen').catch(() => null);
  } catch {
    lock = null;
  }
  const setStatus = (t: string) => (els.refineStatus.textContent = t);
  let failed: string | null = null;
  els.refineStatus.hidden = false;
  try {
    const r = await renderRefined(sess, (phase, x) =>
      setStatus(`${PHASE_LABEL[phase]}… ${Math.round(x * 100)}% · keep the app open`),
    );
    const gaps = (await cachedOutput(sess, 'preview'))?.gaps ?? [];
    await saveOutput(sess, 'refined', r.blob, r.width, r.height, {
      ...r.metrics,
      gaps,
      quats: r.quats,
      focalScale: r.focalScale,
    }).catch((err: unknown) => showNotice(`Refined image not saved: ${String(err)}`, 4000));
    if (store) {
      const rec = await store.getSession(sess.id);
      if (rec) await store.putSession({ ...rec, status: 'stitched', updatedAt: Date.now() });
    }
    console.info('refined', r.metrics);
    if (viewing) await showPano(sess, live, r.blob, gaps, 'refined');
  } catch (err) {
    console.error(err);
    failed = `Refinement failed: ${String(err)}`;
    els.refineBtn.disabled = false;
  } finally {
    refining = false;
    if (failed) {
      els.refineStatus.textContent = failed;
      setTimeout(() => (els.refineStatus.hidden = true), 8000);
    } else els.refineStatus.hidden = true;
    void lock?.release().catch(() => undefined);
  }
}

async function sharePano() {
  if (!shown) return;
  const file = new File([shown.blob], `${fixtureName(shown.sess.createdAt)}-sphere.jpg`, { type: 'image/jpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    await navigator.share({ files: [file], title: file.name }).catch((err: unknown) => {
      if ((err as Error).name !== 'AbortError') showNotice(`Share failed: ${String(err)}`);
    });
    return;
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement('a');
  a.href = url;
  a.download = file.name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function describeTarget(t: Target): string {
  if (t.pitch === 90) return 'straight-up';
  if (t.pitch === -90) return 'straight-down';
  const ring = t.pitch === 0 ? 'horizon' : t.pitch > 0 ? 'upper' : 'lower';
  return `${ring} ${Math.round(t.yaw)}°`;
}

function closeViewer() {
  if (refining && !confirm('Refinement is running. Close anyway? (It will finish in the background while the app is open.)')) return;
  viewing = false;
  shown = null;
  sphereViewer?.destroy();
  sphereViewer = null;
  if (panoUrl) URL.revokeObjectURL(panoUrl);
  panoUrl = null;
  els.viewerSheet.classList.remove('show');
}

els.viewBtn.addEventListener('click', () => void openViewer());
els.doneView.addEventListener('click', () => void openViewer());
els.viewerClose.addEventListener('click', closeViewer);
els.refineBtn.addEventListener('click', () => void refineShown());
els.sharePanoBtn.addEventListener('click', () => void sharePano());

// ---------- Saved sessions ----------
function formatBytes(n: number): string {
  if (n < 1e6) return `${Math.max(1, Math.round(n / 1e3))} KB`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
}

function formatDate(t: number): string {
  return new Date(t).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

async function refreshSessions() {
  if (!store) return;
  const list = await store.listSessions();
  els.sessions.hidden = list.length === 0;
  els.sessionList.replaceChildren(
    ...list.map((r) => {
      const li = document.createElement('li');
      li.dataset.id = r.id;
      const total = r.grid.rings.reduce((n, x) => n + x.count, 0);
      li.innerHTML = `<div class="meta"><b></b><span></span></div>
        <div class="actions">
          <button type="button" data-act="view">View</button>
          <button type="button" data-act="export">Export</button>
          <button type="button" data-act="delete" aria-label="Delete">✕</button>
        </div>`;
      li.querySelector('b')!.textContent = formatDate(r.createdAt);
      li.querySelector('span')!.textContent = `${r.frameCount}/${total} frames · ${formatBytes(r.bytes)}`;
      return li;
    }),
  );
  const est = await navigator.storage?.estimate?.().catch(() => undefined);
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  els.storageInfo.textContent = est
    ? `${formatBytes(est.usage ?? 0)} used${persisted ? ' · persistent' : ' · may be evicted (install to Home Screen)'}`
    : '';
}

els.sessionList.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest('button');
  const id = btn?.closest('li')?.dataset.id;
  if (!btn || !id || !store) return;
  const s = store;
  void (async () => {
    const act = btn.dataset.act;
    if (act === 'delete') {
      if (!confirm('Delete this session? This cannot be undone.')) return;
      await s.deleteSession(id);
      await refreshSessions();
      return;
    }
    const loaded = await loadSession(s, id);
    if (!loaded) return;
    if (act === 'view') await openViewer(loaded.session, false);
    if (act === 'export') {
      const r = loaded.record;
      await openExport(loaded.session, {
        grid: r.grid,
        trackSettings: r.device.trackSettings,
        yawZeroing: r.yawZeroing,
        userAgent: r.device.userAgent,
        screen: r.device.screen,
      });
    }
  })();
});

async function initStorage() {
  try {
    store = new Store(await openDb());
    attachPersistence();
    // Frames captured before the DB opened.
    for (const f of session.ordered()) persist(persistence?.addFrame(f));
    await refreshSessions();
  } catch (err) {
    console.error('IndexedDB unavailable', err);
  }
}

// ---------- Start ----------
async function begin() {
  els.startErr.textContent = '';
  feedback.unlock();
  void requestPersistence();
  try {
    // Motion permission must be requested synchronously-ish within the tap on iOS,
    // so ask before the (slower) camera prompt.
    await requestMotionPermission();
  } catch (err) {
    els.startErr.textContent = (err as Error).message;
    return;
  }
  try {
    camera = await startCamera(els.video);
  } catch (err) {
    els.startErr.textContent = `Camera access failed: ${(err as Error).message}`;
    return;
  }
  tracker.reset();
  window.addEventListener('deviceorientation', onOrientation, true);
  els.start.style.display = 'none';
  armed = true;
  updateCounts();
  setTimeout(() => {
    if (!tracker.latest) {
      els.status.textContent = 'No motion sensor data. This device may not support capture.';
    }
  }, 2000);
}

els.startBtn.addEventListener('click', () => void begin());
updateCounts();
void initStorage();
requestAnimationFrame(frame);
setupPwa(() => !armed || session.frames.size === 0);
