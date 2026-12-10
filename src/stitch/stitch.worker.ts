/// <reference lib="webworker" />
/**
 * All stitching off the main thread: decoding, feature matching, bundle
 * adjustment, gains, seams, WebGL reprojection (OffscreenCanvas), readback
 * and JPEG encoding. The page only posts frame Blobs and gets a JPEG back.
 */
import type { Target } from '../capture/grid';
import { renderRefined } from './final';
import { renderPreview } from './preview/session';
import type { JobFrame } from './job';

export type StitchRequest =
  | { kind: 'preview'; frames: JobFrame[]; targets: Target[]; width?: number }
  | { kind: 'refined'; frames: JobFrame[]; width?: number };

const post = (msg: unknown) => (self as unknown as Worker).postMessage(msg);

self.onmessage = async (e: MessageEvent<StitchRequest>) => {
  try {
    const r = e.data;
    const result =
      r.kind === 'preview'
        ? await renderPreview(r.frames, r.targets, r.width)
        : await renderRefined(r.frames, (phase, fraction) => post({ type: 'progress', phase, fraction }), r.width);
    post({ type: 'done', result });
  } catch (err) {
    post({ type: 'error', error: String(err instanceof Error ? err.stack : err) });
  }
};
