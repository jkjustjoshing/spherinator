/// <reference lib="webworker" />
import { encodeBitmap } from './encode';

interface Req {
  id: number;
  bitmap: ImageBitmap;
}

self.onmessage = async (e: MessageEvent<Req>) => {
  const { id, bitmap } = e.data;
  try {
    const r = await encodeBitmap(bitmap);
    (self as unknown as Worker).postMessage({ id, ok: true, ...r });
  } catch (err) {
    (self as unknown as Worker).postMessage({ id, ok: false, error: String(err) });
  }
};
