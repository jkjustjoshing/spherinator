/** Encode RGBA → JPEG (+ GPano XMP) in a worker. Transfers (consumes) `rgba`. */
export function encodeJpegInWorker(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  opts: { quality?: number; gpano?: boolean } = {},
): Promise<Blob> {
  const worker = new Worker(new URL('./jpeg.worker.ts', import.meta.url), { type: 'module' });
  return new Promise<Blob>((resolve, reject) => {
    worker.onmessage = (e: MessageEvent<{ ok: boolean; bytes?: Uint8Array; error?: string }>) => {
      worker.terminate();
      if (e.data.ok) resolve(new Blob([e.data.bytes as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }));
      else reject(new Error(e.data.error));
    };
    worker.onerror = (e) => {
      worker.terminate();
      reject(new Error(e.message || 'jpeg worker error'));
    };
    const buf = rgba.buffer as ArrayBuffer;
    worker.postMessage({ rgba: buf, width, height, quality: opts.quality ?? 0.9, gpano: opts.gpano ?? true }, [buf]);
  });
}
