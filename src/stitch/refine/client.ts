import type { RefineInputFrame, RefineOptions, RefineResult } from './refine';

/**
 * Run refinement in a Web Worker (OpenCV.js is ~10MB and CPU-heavy).
 * Images are cloned before transfer so callers keep theirs.
 */
export async function refineInWorker(frames: RefineInputFrame[], options?: RefineOptions): Promise<RefineResult> {
  const clones = await Promise.all(frames.map(async (f) => ({ ...f, image: await createImageBitmap(f.image) })));
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<RefineResult>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<{ ok: boolean; result?: RefineResult; error?: string }>) =>
        e.data.ok ? resolve(e.data.result!) : reject(new Error(e.data.error));
      worker.onerror = (e) => reject(new Error(e.message || 'refine worker error'));
      worker.postMessage({ frames: clones, options }, clones.map((c) => c.image));
    });
  } finally {
    worker.terminate();
  }
}
