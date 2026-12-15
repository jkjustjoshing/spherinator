/**
 * Refined render of a capture session (runs inside the stitch worker):
 *   previews → feature matching + bundle adjustment
 *   → exposure gains + seam cutting (from previews)
 *   → full-res frames, refined poses + focal → banded two-band 8192×4096 stitch
 *   → JPEG + GPano XMP.
 *
 * Runs while the app stays open (iOS suspends backgrounded pages).
 */
import { fovFromFocal, videoFocalPx } from '../capture/camera';
import type { Lens } from '../capture/lens';
import type { Quat } from '../math/quat';
import { encodeJpeg } from '../output/jpeg-encode';
import { stitchEquirect } from './preview/webgl';
import { refinePoses } from './refine/refine';
import { gainsForImages } from './gain';
import { computeSeams, seamFrames } from './seams';
import type { JobFrame } from './job';
import { type StitchFrame, decodeBlob } from './types';

export interface RefinedRender {
  blob: Blob;
  width: number;
  height: number;
  quats: Quat[];
  /** Refined focal relative to the lens's starting value. */
  focalScale: number;
  /** Refined long-side FOV (deg): the lens calibration sample from this session. */
  fovDeg: number;
  metrics: Record<string, number>;
}

export type Phase = 'matching' | 'stitching' | 'encoding';

function pct(xs: number[], q: number): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[Math.min(s.length - 1, Math.floor(q * s.length))]! : NaN;
}

export async function renderRefined(
  captured: JobFrame[],
  lens: Lens,
  onProgress: (phase: Phase, fraction: number) => void,
  width = 8192,
): Promise<RefinedRender> {
  const t0 = performance.now();

  onProgress('matching', 0);
  const previews = await Promise.all(
    captured.map(async (f) => {
      const image = await createImageBitmap(f.preview);
      const focalPx = videoFocalPx(f.width, f.height, lens.fovDeg) * (image.width / f.width);
      return { id: f.targetId, image, quat: f.quat, focalPx };
    }),
  );
  const refined = await refinePoses(previews, { priorFocal: lens.priorFocal });
  const focalScale = refined.focalPx / previews[0]!.focalPx;
  const geo = previews.map((p, k) => ({
    image: p.image,
    quat: refined.quats[k]!,
    focalPx: p.focalPx * focalScale,
    origin: refined.origins[k],
  }));
  // Exposure compensation, then seam cutting (parallax / motion → one clean
  // seam instead of ghosts), both from previews with the refined geometry.
  const gains = gainsForImages(geo);
  const seams = computeSeams(seamFrames(geo.map((g, k) => ({ ...g, gain: gains[k] }))));
  previews.forEach((p) => p.image.close());
  const t1 = performance.now();

  onProgress('stitching', 0);
  const frames: StitchFrame[] = captured.map((f, k) => ({
    id: f.targetId,
    load: (size) => decodeBlob(f.full, size),
    width: f.width,
    height: f.height,
    quat: refined.quats[k]!,
    origin: refined.origins[k],
    focalPx: videoFocalPx(f.width, f.height, lens.fovDeg) * focalScale,
    gain: gains[k],
  }));
  const out = await stitchEquirect(frames, {
    width,
    blender: 'feather',
    seams,
    stats: false,
    onProgress: (x) => onProgress('stitching', x),
  });
  const t2 = performance.now();

  onProgress('encoding', 0);
  const blob = new Blob([encodeJpeg(out.rgba, out.width, out.height, { quality: 0.9, gpano: true })], {
    type: 'image/jpeg',
  });
  const t3 = performance.now();
  onProgress('encoding', 1);

  return {
    blob,
    width: out.width,
    height: out.height,
    quats: refined.quats,
    focalScale,
    fovDeg: fovFromFocal(videoFocalPx(1, 1, lens.fovDeg) * focalScale, 1, 1),
    metrics: {
      reprojBeforeMedianDeg: pct(refined.residualsBeforeDeg, 0.5),
      reprojMedianDeg: pct(refined.residualsAfterDeg, 0.5),
      reprojP95Deg: pct(refined.residualsAfterDeg, 0.95),
      matchCount: refined.matchCount,
      pairsMatched: refined.pairs.filter((p) => p.inliers >= 12).length,
      lensOffsetCm: Math.hypot(...refined.offset) * 100,
      seamDiffInit: seams.stats.seamDiffInit,
      seamDiff: seams.stats.seamDiff,
      seamMs: seams.stats.ms,
      refineMs: t1 - t0,
      stitchMs: t2 - t1,
      encodeMs: t3 - t2,
    },
  };
}
