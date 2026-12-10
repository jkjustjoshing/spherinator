/// <reference lib="webworker" />
import { type SeamFrame, type SeamOptions, computeSeams, packSeams } from './seams';

export interface SeamsRequest {
  frames: SeamFrame[];
  opts?: SeamOptions;
}

self.onmessage = (e: MessageEvent<SeamsRequest>) => {
  try {
    const packed = packSeams(computeSeams(e.data.frames, e.data.opts), e.data.frames.length);
    (self as unknown as Worker).postMessage({ ok: true, result: packed }, [packed.labels.buffer, packed.masks.buffer]);
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err instanceof Error ? err.stack : err) });
  }
};
