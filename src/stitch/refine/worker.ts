/// <reference lib="webworker" />
import { type RefineInputFrame, type RefineOptions, refinePoses } from './refine';

export interface RefineRequest {
  frames: RefineInputFrame[];
  options?: RefineOptions;
}

self.onmessage = async (e: MessageEvent<RefineRequest>) => {
  try {
    const result = await refinePoses(e.data.frames, e.data.options);
    e.data.frames.forEach((f) => f.image.close());
    (self as unknown as Worker).postMessage({ ok: true, result });
  } catch (err) {
    (self as unknown as Worker).postMessage({ ok: false, error: String(err instanceof Error ? err.stack : err) });
  }
};
