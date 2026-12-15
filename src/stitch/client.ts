/**
 * Main-thread side of the stitch worker (see stitch.worker.ts).
 */
import type { CaptureSession } from '../capture/session';
import { lensFor } from '../capture/lens';
import type { Phase, RefinedRender } from './final';
import type { PreviewRender } from './preview/session';
import type { JobFrame } from './job';
import type { StitchRequest } from './stitch.worker';

function jobFrames(sess: CaptureSession): JobFrame[] {
  return sess.ordered().map((f) => ({
    targetId: f.targetId,
    quat: f.quat,
    width: f.width,
    height: f.height,
    full: f.full,
    preview: f.preview,
  }));
}

function run<T>(
  req: StitchRequest,
  onProgress?: (phase: Phase, fraction: number) => void,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const worker = new Worker(new URL('./stitch.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<T>((resolve, reject) => {
    signal?.addEventListener(
      'abort',
      () => {
        worker.terminate();
        reject(signal.reason);
      },
      { once: true },
    );
    worker.onmessage = (e: MessageEvent<{ type: string; result?: T; error?: string; phase?: Phase; fraction?: number }>) => {
      const m = e.data;
      if (m.type === 'progress') return onProgress?.(m.phase!, m.fraction!);
      worker.terminate();
      if (m.type === 'done') resolve(m.result!);
      else reject(new Error(m.error));
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'stitch worker error'));
    };
    worker.postMessage(req);
  });
}

/** Sensor-pose preview stitch (4096 wide) + coverage gaps. */
export function stitchPreviewInWorker(sess: CaptureSession, width = 4096, signal?: AbortSignal): Promise<PreviewRender> {
  return run(
    { kind: 'preview', frames: jobFrames(sess), targets: [...sess.targets], lens: lensFor(sess.cameraLabel), width },
    undefined,
    signal,
  );
}

/** Full refined render (8192 wide). */
export function renderRefinedInWorker(
  sess: CaptureSession,
  onProgress: (phase: Phase, fraction: number) => void,
  width = 8192,
  signal?: AbortSignal,
): Promise<RefinedRender> {
  return run({ kind: 'refined', frames: jobFrames(sess), lens: lensFor(sess.cameraLabel), width }, onProgress, signal);
}
