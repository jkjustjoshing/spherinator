/**
 * Feature detection + matching between overlapping frames (OpenCV.js).
 *
 * Pairs are chosen from the sensor poses (only frames whose views can
 * overlap). Matches are filtered by: Lowe ratio test → a sensor-pose gate
 * (the match must land near where the sensor pose predicts) → RANSAC
 * homography (for a rotating camera, views are related by a homography).
 */
import { DEG, type Quat, angleBetween3, qconj, qrotate } from '../../math/quat';
import { forwardOf } from '../../math/orientation';
import type { BAMatch } from './ba';
import { worldRay } from './ba';
// Trimmed SIMD build from scripts/build-opencv.sh (stock docs.opencv.org 4.12 build also works).
import opencvUrl from '../../../vendor/opencv/opencv.js?url';

// OpenCV.js has loose runtime typing; keep it local to this module.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type CV = any;

let cvPromise: Promise<{ cv: CV }> | null = null;

/**
 * Load OpenCV.js once. The UMD script is fetched as a raw asset and
 * evaluated (bundlers choke on the 10MB file; module workers can't
 * importScripts). Resolves to a wrapper because the Emscripten module is a
 * thenable that resolves to itself.
 */
export function loadOpenCv(): Promise<{ cv: CV }> {
  cvPromise ??= (async () => {
    const g = globalThis as unknown as { cv?: CV };
    if (!g.cv) {
      const src = await (await fetch(opencvUrl)).text();
      // Indirect eval: runs in global scope, so the UMD wrapper sets globalThis.cv.
      (0, eval)(src);
    }
    const m = g.cv;
    if (!m) throw new Error('OpenCV.js failed to load');
    const ready = new Promise<{ cv: CV }>((resolve) => {
      if (m.Mat) resolve({ cv: m });
      // Newer emsdk (MODULARIZE): a Promise of the module. Call .then directly
      // (never `await` it: older builds' modules are self-resolving thenables).
      else if (typeof m.then === 'function' && !('onRuntimeInitialized' in m)) m.then((mod: CV) => resolve({ cv: mod }));
      else m.onRuntimeInitialized = () => resolve({ cv: m });
    });
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('OpenCV.js did not initialize within 60s')), 60_000),
    );
    return Promise.race([ready, timeout]);
  })();
  return cvPromise;
}

export interface FeatureFrame {
  image: ImageBitmap;
  quat: Quat;
  /** Focal in this image's pixels. */
  focalPx: number;
}

export interface MatchOptions {
  /** Max ORB features per frame. */
  nFeatures?: number;
  /** Only match frames whose optical axes are within this angle. */
  maxPairAngleDeg?: number;
  ratio?: number;
  /** Reject matches farther than this (px) from the sensor-predicted location. */
  gatePx?: number;
  ransacPx?: number;
  /** Keep at most this many inliers per pair (best by descriptor distance). */
  maxPerPair?: number;
  minInliers?: number;
}

export interface PairStat {
  i: number;
  j: number;
  candidates: number;
  inliers: number;
}

function toGray(cv: CV, img: ImageBitmap): CV {
  const c = new OffscreenCanvas(img.width, img.height);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(img, 0, 0);
  const rgba = cv.matFromImageData(ctx.getImageData(0, 0, img.width, img.height));
  const gray = new cv.Mat();
  cv.cvtColor(rgba, gray, cv.COLOR_RGBA2GRAY);
  rgba.delete();
  return gray;
}

/** Predict where pixel p of frame a lands in frame b, using poses. */
function predict(a: FeatureFrame, b: FeatureFrame, p: [number, number]): [number, number] | null {
  const ray = worldRay(a.quat, p, a.image.width, a.image.height, a.focalPx);
  const c = qrotate(qconj(b.quat), ray);
  if (c[2] >= -1e-6) return null;
  return [b.image.width / 2 + (b.focalPx * c[0]) / -c[2], b.image.height / 2 - (b.focalPx * c[1]) / -c[2]];
}

export function matchFrames(
  cv: CV,
  frames: FeatureFrame[],
  opts: MatchOptions = {},
): { matches: BAMatch[]; pairs: PairStat[]; keypoints: number[] } {
  const o = {
    nFeatures: 3000,
    maxPairAngleDeg: 75,
    ratio: 0.8,
    // Real iPhone sensor poses are off by up to ~6° (p95) before refinement,
    // worse at the poles; 120 px rejected every nadir match on indoor-1.
    gatePx: 250,
    ransacPx: 3,
    maxPerPair: 300,
    minInliers: 12,
    ...opts,
  };

  // Detect.
  const orb = new cv.ORB(o.nFeatures);
  const kps: { pts: [number, number][]; desc: CV }[] = frames.map((f) => {
    const gray = toGray(cv, f.image);
    const kp = new cv.KeyPointVector();
    const desc = new cv.Mat();
    const mask = new cv.Mat();
    orb.detectAndCompute(gray, mask, kp, desc);
    const pts: [number, number][] = [];
    for (let k = 0; k < kp.size(); k++) {
      const p = kp.get(k).pt;
      // OpenCV pixel centers are integers; ours are at +0.5.
      pts.push([p.x + 0.5, p.y + 0.5]);
    }
    gray.delete();
    mask.delete();
    kp.delete();
    return { pts, desc };
  });
  orb.delete();

  const matcher = new cv.BFMatcher(cv.NORM_HAMMING, false);
  const matches: BAMatch[] = [];
  const pairs: PairStat[] = [];

  for (let i = 0; i < frames.length; i++) {
    for (let j = i + 1; j < frames.length; j++) {
      const ang = angleBetween3(forwardOf(frames[i]!.quat), forwardOf(frames[j]!.quat)) / DEG;
      if (ang > o.maxPairAngleDeg) continue;
      const A = kps[i]!;
      const B = kps[j]!;
      if (A.desc.rows < 2 || B.desc.rows < 2) continue;

      const knn = new cv.DMatchVectorVector();
      matcher.knnMatch(A.desc, B.desc, knn, 2);
      const cand: { pi: [number, number]; pj: [number, number]; d: number }[] = [];
      for (let k = 0; k < knn.size(); k++) {
        const m = knn.get(k);
        if (m.size() < 2) continue;
        const m0 = m.get(0);
        const m1 = m.get(1);
        if (m0.distance > o.ratio * m1.distance) continue;
        const pi = A.pts[m0.queryIdx]!;
        const pj = B.pts[m0.trainIdx]!;
        const pred = predict(frames[i]!, frames[j]!, pi);
        if (!pred || Math.hypot(pred[0] - pj[0], pred[1] - pj[1]) > o.gatePx) continue;
        cand.push({ pi, pj, d: m0.distance });
      }
      knn.delete();

      let inl: typeof cand = [];
      if (cand.length >= o.minInliers) {
        const src = cv.matFromArray(cand.length, 1, cv.CV_32FC2, cand.flatMap((c) => c.pi));
        const dst = cv.matFromArray(cand.length, 1, cv.CV_32FC2, cand.flatMap((c) => c.pj));
        const mask = new cv.Mat();
        const H = cv.findHomography(src, dst, cv.RANSAC, o.ransacPx, mask);
        if (!H.empty()) inl = cand.filter((_, k) => mask.data[k] !== 0);
        H.delete();
        src.delete();
        dst.delete();
        mask.delete();
      }
      pairs.push({ i, j, candidates: cand.length, inliers: inl.length });
      if (inl.length < o.minInliers) continue;
      inl.sort((a, b) => a.d - b.d);
      for (const c of inl.slice(0, o.maxPerPair)) matches.push({ i, j, pi: c.pi, pj: c.pj });
    }
  }
  matcher.delete();
  const keypoints = kps.map((k) => k.pts.length);
  kps.forEach((k) => k.desc.delete());
  return { matches, pairs, keypoints };
}
