import { type Quat, type Vec3, qconj, qmul, qnormalize, qrotate } from '../../math/quat';
import { bundleAdjust } from './ba';
import { bundleAdjustParallax } from './ba-parallax';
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
  /**
   * Camera centers in units of the proxy-sphere radius (median scene depth),
   * world frame: render by projecting d − origin (see StitchFrame.origin).
   */
  origins: Vec3[];
  /** Lens offset from the pivot (camera frame, m) and median scene depth (m). */
  offset: Vec3;
  medianDepth: number;
  /** Moving-lens fit: data cost without / with the lens offset (px²). */
  parallaxCost?: [number, number];
  /** Rotation-only residuals (deg), for comparison. */
  residualsRotationDeg: number[];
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
  priorFocal?: number;
  /** Inverse-depth prior for the moving-lens stage (see ba-parallax.ts). */
  rho0?: number;
  priorRho?: number;
  priorOffsetM?: number;
  /** Minimum relative data-cost reduction to accept a lens offset. */
  parallaxMinGain?: number;
  /** Model the lens moving between shots (default true). */
  parallax?: boolean;
}

/**
 * Feature matching + bundle adjustment seeded from sensor poses: rotation-only
 * first, then (default) with a moving lens (see ba-parallax.ts).
 */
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
      priorFocal: opts.priorFocal,
    },
  );
  let quats = ba.quats;
  let focalPx = ba.focal;
  let residualsAfterDeg = ba.residualsDeg;
  let offset: Vec3 = [0, 0, 0];
  let medianDepth = Infinity;
  let parallaxCost: [number, number] | undefined;
  let origins: Vec3[] = frames.map(() => [0, 0, 0]);
  if ((opts.parallax ?? true) && matches.length) {
    const par = bundleAdjustParallax(
      frames.map((f, k) => ({ quat: ba.quats[k]!, sensorQuat: f.quat, width: f.image.width, height: f.image.height })),
      matches,
      {
        focal: ba.focal,
        // Focal stays at the rotation-only estimate: focal and a forward lens
        // offset trade off against each other.
        refineFocal: false,
        // One shared scene depth (the proxy sphere the renderer projects
        // onto), so the only new unknown is the 3-vector lens offset. A free
        // depth per match fits noise and degrades rotations.
        rho0: opts.rho0,
        priorRho: opts.priorRho ?? 1e-3,
        priorOffsetM: opts.priorOffsetM,
        priorTiltDeg: opts.priorTiltDeg,
        priorYawDeg: opts.priorYawDeg,
        huberPx: opts.huberPx,
      },
    );
    // Accept the lens offset only if it explains a meaningful share of the
    // misalignment (real fixtures: 3–33%; parallax-free synthetic: < 0.5%).
    const gain = (par.initialDataCost - par.dataCost) / par.initialDataCost;
    parallaxCost = [par.initialDataCost, par.dataCost];
    if (gain > (opts.parallaxMinGain ?? 0.02)) {
      // Global rotation is a gauge freedom of the data term (only the sensor
      // prior pins it); keep the rotation-only solution's.
      const sum = [0, 0, 0, 0];
      par.quats.forEach((q, k) => {
        const r = qmul(ba.quats[k]!, qconj(q));
        const sg = r[3] < 0 ? -1 : 1;
        for (let a = 0; a < 4; a++) sum[a]! += sg * r[a]!;
      });
      const G = qnormalize(sum as Quat);
      quats = par.quats.map((q) => qnormalize(qmul(G, q)));
      focalPx = par.focal;
      residualsAfterDeg = par.residualsDeg;
      offset = par.offset; // camera frame: unaffected by the world-frame G
      medianDepth = par.medianDepth;
      if (Number.isFinite(medianDepth) && medianDepth > 0) {
        origins = quats.map((q) => {
          const c = qrotate(q, offset);
          return [c[0] / medianDepth, c[1] / medianDepth, c[2] / medianDepth];
        });
      }
    }
  }
  const t3 = performance.now();
  return {
    quats,
    focalPx,
    origins,
    offset,
    medianDepth,
    residualsRotationDeg: ba.residualsDeg,
    parallaxCost,
    residualsBeforeDeg: ba.initialResidualsDeg,
    residualsAfterDeg,
    pairs,
    keypoints,
    matchCount: matches.length,
    ms: { load: t1 - t0, match: t2 - t1, ba: t3 - t2 },
  };
}
