/// <reference lib="webworker" />
import jpeg from 'jpeg-js';
import { injectGPano } from './gpano';

// jpeg-js returns Buffer.from(bytes) when bundled (it sees a CJS `module`);
// browsers have no Buffer, so provide the one method it uses.
const g = globalThis as unknown as { Buffer?: { from: (a: ArrayLike<number>) => Uint8Array } };
g.Buffer ??= { from: (a) => Uint8Array.from(a) };

/**
 * Encode large RGBA buffers to JPEG off the main thread. iOS caps canvases
 * at ~16.7MP, so an 8192×4096 equirect can't go through canvas.toBlob.
 */
self.onmessage = (e: MessageEvent<{ rgba: ArrayBuffer; width: number; height: number; quality: number; gpano: boolean }>) => {
  try {
    const { rgba, width, height, quality, gpano } = e.data;
    let bytes: Uint8Array = new Uint8Array(jpeg.encode({ width, height, data: new Uint8Array(rgba) as unknown as Buffer }, quality * 100).data);
    if (gpano) bytes = injectGPano(bytes, width, height);
    (self as unknown as Worker).postMessage({ ok: true, bytes }, [bytes.buffer as ArrayBuffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err) });
  }
};
