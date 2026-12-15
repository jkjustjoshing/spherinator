/// <reference lib="webworker" />
/**
 * All stitching off the main thread: decoding, feature matching, bundle
 * adjustment, gains, seams, WebGL reprojection (OffscreenCanvas), readback
 * and JPEG encoding. The page only posts frame Blobs and gets a JPEG back.
 */
import type { Target } from '../capture/grid';
import type { Lens } from '../capture/lens';
import { renderRefined } from './final';
import { renderPreview } from './preview/session';
import type { JobFrame } from './job';

export type StitchRequest =
  | { kind: 'preview'; frames: JobFrame[]; targets: Target[]; lens: Lens; width?: number }
  | { kind: 'refined'; frames: JobFrame[]; lens: Lens; width?: number };

const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);

self.onmessage = async (e: MessageEvent<StitchRequest>) => {
  try {
    const r = e.data;
    const result =
      r.kind === 'preview'
        ? await renderPreview(r.frames, r.targets, r.lens.fovDeg, r.width)
        : await renderRefined(r.frames, r.lens, (phase, fraction) => post({ type: 'progress', phase, fraction }), r.width);
    post({ type: 'done', result });
  } catch (err) {
    post({ type: 'error', error: String(err instanceof Error ? err.stack : err) });
  }
};
