import { type EncodedFrame, encodeBitmap } from './encode';

type Pending = { resolve: (r: EncodedFrame) => void; reject: (e: Error) => void };

/**
 * JPEG encoding off the main thread (12MP encodes would otherwise stall the
 * camera preview). Falls back to main-thread encoding if the worker fails.
 */
export class FrameEncoder {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, Pending>();

  constructor() {
    try {
      this.worker = new Worker(new URL('./encoder.worker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent) => {
        const d = e.data as { id: number; ok: boolean; error?: string } & EncodedFrame;
        const p = this.pending.get(d.id);
        if (!p) return;
        this.pending.delete(d.id);
        if (d.ok) p.resolve({ full: d.full, preview: d.preview, width: d.width, height: d.height });
        else p.reject(new Error(d.error));
      };
      this.worker.onerror = (e) => {
        for (const p of this.pending.values()) p.reject(new Error(e.message || 'encoder worker error'));
        this.pending.clear();
      };
    } catch {
      this.worker = null;
    }
  }

  /** Encodes and closes `bitmap`. If the worker fails, later frames encode on the main thread. */
  async encode(bitmap: ImageBitmap): Promise<EncodedFrame> {
    if (!this.worker) return encodeBitmap(bitmap);
    const id = this.nextId++;
    try {
      return await new Promise<EncodedFrame>((resolve, reject) => {
        this.pending.set(id, { resolve, reject });
        this.worker!.postMessage({ id, bitmap }, [bitmap]);
      });
    } catch (err) {
      this.worker.terminate();
      this.worker = null;
      throw err;
    }
  }
}
