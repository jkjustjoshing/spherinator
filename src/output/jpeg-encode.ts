import jpeg from 'jpeg-js';
import { injectGPano } from './gpano';

// jpeg-js returns Buffer.from(bytes) when bundled (it sees a CJS `module`);
// browsers have no Buffer, so provide the one method it uses.
const g = globalThis as unknown as { Buffer?: { from: (a: ArrayLike<number>) => Uint8Array } };
g.Buffer ??= { from: (a) => Uint8Array.from(a) };

/**
 * Encode RGBA → JPEG bytes (+ GPano XMP). Pure JS: iOS caps canvases at
 * ~16.7MP, so an 8192×4096 equirect can't go through canvas.toBlob.
 * CPU-heavy: call from a worker.
 */
export function encodeJpeg(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  opts: { quality?: number; gpano?: boolean } = {},
): Uint8Array<ArrayBuffer> {
  const data = new Uint8Array(rgba.buffer, rgba.byteOffset, rgba.byteLength);
  let bytes: Uint8Array = new Uint8Array(
    jpeg.encode({ width, height, data: data as unknown as Buffer }, (opts.quality ?? 0.9) * 100).data,
  );
  if (opts.gpano ?? true) bytes = injectGPano(bytes, width, height);
  return bytes as Uint8Array<ArrayBuffer>;
}
