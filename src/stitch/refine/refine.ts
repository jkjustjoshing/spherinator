import type { Quat } from '../../math/quat';
import { bundleAdjust } from './ba';
import { type MatchOptions, type PairStat, loadOpenCv, matchFrames } from './features';

export interface RefineInputFrame {
  id: string;
  /** Feature-matching resolution image (e.g. the 1024px preview). */
  image: ImageBitmap;
  quat: Quat;
  focalPx: number;
}

export interface RefineResult {
  quats: Quat[];
  /** Refined focal in the input images' pixels. */
  focalPx: number;
  /** Per-match angular residuals (deg) before / after refinement. */
  residualsBeforeDeg: number[];
  residualsAfterDeg: number[];
  pairs: PairStat[];
  keypoints: number[];
  matchCount: number;
  ms: { load: number; match: number; ba: number };
}

export interface RefineOptions {
  match?: MatchOptions;
  refineFocal?: boolean;
  priorTiltDeg?: number;
  priorYawDeg?: number;
  huberPx?: number;
}

/** Feature matching + rotation-only bundle adjustment seeded from sensor poses. */
export async function refinePoses(frames: RefineInputFrame[], opts: RefineOptions = {}): Promise<RefineResult> {
  const t0 = performance.now();
  const { cv } = await loadOpenCv();
  const t1 = performance.now();
  const { matches, pairs, keypoints } = matchFrames(cv, frames, opts.match);
  const t2 = performance.now();
  // All frames share one focal (same camera, same resolution).
  const focal = frames[0]!.focalPx;
  const ba = bundleAdjust(
    frames.map((f) => ({ quat: f.quat, width: f.image.width, height: f.image.height })),
    matches,
    {
      focal,
      refineFocal: opts.refineFocal ?? true,
      priorTiltDeg: opts.priorTiltDeg,
      priorYawDeg: opts.priorYawDeg,
      huberPx: opts.huberPx,
    },
  );
  const t3 = performance.now();
  return {
    quats: ba.quats,
    focalPx: ba.focal,
    residualsBeforeDeg: ba.initialResidualsDeg,
    residualsAfterDeg: ba.residualsDeg,
    pairs,
    keypoints,
    matchCount: matches.length,
    ms: { load: t1 - t0, match: t2 - t1, ba: t3 - t2 },
  };
}
