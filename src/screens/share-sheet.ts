/**
 * "Share sphere" sheet. Shares the refined render (running refinement first
 * if needed) with EXIF capture time + GPS added. navigator.share needs a
 * fresh user gesture, so the sheet prepares the file, then shows a button.
 */
import type { CaptureSession } from '../capture/session';
import { injectExif } from '../output/exif';
import type { GeoFix, SessionRecord } from '../storage/db';
import type { App } from '../app/context';
import { track } from '../app/analytics';
import { fileSlug } from '../app/names';
import { downloadFile } from './sheets';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

let file: File | null = null;
let token = 0;
let unsubscribe: (() => void) | null = null;

export interface ShareInfo {
  name?: string;
  place?: SessionRecord['place'];
  capturedAt: number;
  createdAt: number;
  location?: GeoFix | null;
}

export function shareInfoFor(sess: CaptureSession, rec?: SessionRecord, location?: GeoFix | null): ShareInfo {
  let capturedAt = 0;
  for (const f of sess.frames.values()) capturedAt = Math.max(capturedAt, f.capturedAt);
  return {
    name: rec?.name,
    place: rec?.place,
    capturedAt: rec?.capturedAt || capturedAt || sess.createdAt,
    createdAt: sess.createdAt,
    location: rec?.location ?? location ?? null,
  };
}

export async function openShare(app: App, sess: CaptureSession, info: ShareInfo): Promise<void> {
  const my = ++token;
  unsubscribe?.();
  file = null;
  const status = $('share-status');
  const go = $<HTMLButtonElement>('share-go-btn');
  const dl = $<HTMLButtonElement>('share-download-btn');
  const bar = $('share-progress');
  go.hidden = true;
  dl.hidden = true;
  bar.hidden = true;
  $('share-sheet').classList.add('show');
  status.textContent = 'Getting it ready…';
  try {
    let refined = await app.outputs.get(sess.id, 'refined');
    if (!refined) {
      bar.hidden = false;
      const show = () => {
        const s = app.jobs.status(sess.id);
        if (!s || my !== token) return;
        status.textContent = s.queued
          ? 'Creating the full-quality sphere first. Waiting for another sphere to finish…'
          : `Creating the full-quality sphere first (${Math.round(s.fraction * 100)}%). Keep the app open.`;
        (bar.firstElementChild as HTMLElement).style.width = `${Math.round(s.fraction * 100)}%`;
      };
      app.jobs.addEventListener('change', show);
      unsubscribe = () => app.jobs.removeEventListener('change', show);
      const p = app.jobs.run(sess);
      show();
      refined = await p;
      unsubscribe?.();
      unsubscribe = null;
    }
    if (my !== token) return;
    bar.hidden = true;
    const bytes = injectExif(new Uint8Array(await refined.blob.arrayBuffer()), {
      capturedAt: info.capturedAt,
      location: info.location,
    });
    if (my !== token) return;
    file = new File([bytes as Uint8Array<ArrayBuffer>], `${fileSlug(info)}.jpg`, { type: 'image/jpeg' });
    status.textContent = `Ready to share (${(file.size / 1e6).toFixed(1)} MB).`;
    go.hidden = !(navigator.canShare?.({ files: [file] }) ?? false);
    dl.hidden = false;
  } catch (err) {
    if ((err as Error).name !== 'AbortError') console.error(err);
    if (my === token) {
      bar.hidden = true;
      status.textContent =
        (err as Error).name === 'AbortError' ? 'Cancelled.' : `Couldn't prepare the sphere: ${String(err)}`;
    }
  }
}

export function closeShare(): void {
  token++;
  unsubscribe?.();
  unsubscribe = null;
  file = null;
  $('share-sheet').classList.remove('show');
}

export function initShareSheet(): void {
  $('share-go-btn').addEventListener('click', () => {
    if (!file) return;
    navigator.share({ files: [file], title: file.name }).then(
      () => track('share-sphere', { method: 'share' }),
      (err: unknown) => {
        if ((err as Error).name !== 'AbortError') $('share-status').textContent = `Share failed: ${String(err)}`;
      },
    );
  });
  $('share-download-btn').addEventListener('click', () => {
    if (!file) return;
    track('share-sphere', { method: 'download' });
    downloadFile(file);
  });
  $('share-close-btn').addEventListener('click', closeShare);
}
