import { type Quat, type Vec3, qconj, qmul, qnormalize, qrotate } from '../../math/quat';
import { bundleAdjust } from './ba';
import { bundleAdjustProxy } from './ba-proxy';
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
   * Camera centers in proxy units (proxy-sphere radius = 1), world frame.
   * See src/stitch/proxy.ts. All zero when the lens offset was rejected.
   */
  origins: Vec3[];
  /** Floor depth below the pivot in proxy units (undefined: sphere only). */
  floor?: number;
  /** Output viewpoint: the average camera center (proxy units). */
  eye?: Vec3;
  /** Lens offset from the pivot (camera frame, m), proxy radius and floor depth (m). */
  offset: Vec3;
  proxyRadiusM: number;
  floorM?: number;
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
  /** Moving-lens stage (see ba-proxy.ts). */
  priorOffsetM?: number;
  proxyRadiusM?: number;
  /** Model a floor plane in the proxy (default true). */
  floor?: boolean;
  /** Draw the panorama from the average lens position (default) instead of the pivot. */
  renderFromEye?: boolean;
  /** Minimum relative data-cost reduction to accept a lens offset. */
  parallaxMinGain?: number;
  /** Model the lens moving between shots (default true). */
  parallax?: boolean;
}

/**
 * Feature matching + bundle adjustment seeded from sensor poses: rotation-only
 * first, then (default) with a moving lens and a sphere + floor scene proxy
 * (see ba-proxy.ts).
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
  let proxyRadiusM = Infinity;
  let floorM: number | undefined;
  let floor: number | undefined;
  let eye: Vec3 | undefined;
  let parallaxCost: [number, number] | undefined;
  let origins: Vec3[] = frames.map(() => [0, 0, 0]);
  if ((opts.parallax ?? true) && matches.length) {
    const px = bundleAdjustProxy(
      frames.map((f, k) => ({ quat: ba.quats[k]!, sensorQuat: f.quat, width: f.image.width, height: f.image.height })),
      matches,
      {
        // Focal stays at the rotation-only estimate: focal and a forward lens
        // offset trade off against each other.
        focal: ba.focal,
        radiusM: opts.proxyRadiusM,
        floor: opts.floor,
        priorOffsetM: opts.priorOffsetM,
        priorTiltDeg: opts.priorTiltDeg,
        priorYawDeg: opts.priorYawDeg,
        huberPx: opts.huberPx,
      },
    );
    // Accept the lens offset only if it explains a meaningful share of the
    // misalignment (real fixtures: 3–33%; parallax-free synthetic: < 0.5%).
    const gain = (px.initialDataCost - px.dataCost) / px.initialDataCost;
    parallaxCost = [px.initialDataCost, px.dataCost];
    if (gain > (opts.parallaxMinGain ?? 0.02)) {
      // Yaw is a gauge freedom (the proxy is symmetric about the vertical);
      // keep the rotation-only solution's.
      const sum = [0, 0, 0, 0];
      px.quats.forEach((q, k) => {
        const r = qmul(ba.quats[k]!, qconj(q));
        const sg = r[3] < 0 ? -1 : 1;
        for (let a = 0; a < 4; a++) sum[a]! += sg * r[a]!;
      });
      const twist = qnormalize([0, 0, sum[2]!, sum[3]!]);
      quats = px.quats.map((q) => qnormalize(qmul(twist, q)));
      residualsAfterDeg = px.residualsDeg;
      offset = px.offset;
      proxyRadiusM = px.radiusM;
      floorM = px.floorM;
      floor = floorM !== undefined ? floorM / proxyRadiusM : undefined;
      origins = quats.map((q) => {
        const c = qrotate(q, offset);
        return [c[0] / proxyRadiusM, c[1] / proxyRadiusM, c[2] / proxyRadiusM];
      });
      const mean: Vec3 = [0, 0, 0];
      for (const c of origins) for (let a = 0; a < 3; a++) mean[a]! += c[a]! / origins.length;
      if (opts.renderFromEye ?? true) eye = mean;
    }
  }
  const t3 = performance.now();
  return {
    quats,
    focalPx,
    origins,
    floor,
    eye,
    offset,
    proxyRadiusM,
    floorM,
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
