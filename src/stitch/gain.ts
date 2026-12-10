/**
 * Exposure / white-balance gain compensation (Brown & Lowe 2007, §6).
 *
 * Per channel, minimize over gains g:
 *   Σ_pairs N_ij · [ (g_i·Ī_ij − g_j·Ī_ji)² / σ_N² + (1 − g_i)² / σ_g² ]
 * where Ī_ij is frame i's mean color over its overlap with frame j and N_ij
 * the overlap size. Overlaps are estimated by projecting a uniform set of
 * sphere directions into every frame that sees them (CPU, small images).
 */
import { type Quat, type Vec3, qconj, qrotate } from '../math/quat';
import { choleskySolve } from './refine/ba';
import { viewDir } from './proxy';

export interface GainFrame {
  /** Small RGBA copy of the frame (e.g. 256px long side). */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  quat: Quat;
  /** Focal in this small image's pixels. */
  focalPx: number;
  /** See StitchFrame.origin / floor. */
  origin?: Vec3;
  floor?: number;
  eye?: Vec3;
}

export interface GainOptions {
  samples?: number;
  /** Intensity noise std-dev (0..255). */
  sigmaN?: number;
  /** Prior std-dev of gains around 1. */
  sigmaG?: number;
  /** Ignore samples within this fraction of the image edge (vignetting, blur). */
  margin?: number;
}

export type Gain = [number, number, number];

/** Fibonacci sphere: near-uniform directions. */
function sphereDirs(n: number): [number, number, number][] {
  const out: [number, number, number][] = [];
  const ga = Math.PI * (3 - Math.sqrt(5));
  for (let k = 0; k < n; k++) {
    const z = 1 - (2 * (k + 0.5)) / n;
    const r = Math.sqrt(1 - z * z);
    out.push([Math.cos(ga * k) * r, Math.sin(ga * k) * r, z]);
  }
  return out;
}

export function computeGains(frames: GainFrame[], opts: GainOptions = {}): Gain[] {
  const n = frames.length;
  const sigmaN = opts.sigmaN ?? 10;
  const sigmaG = opts.sigmaG ?? 0.5;
  const margin = opts.margin ?? 0.05;
  const dirs = sphereDirs(opts.samples ?? 40000);
  const inv = frames.map((f) => qconj(f.quat));

  // Pairwise sums: sum[i][j][c] = Σ I_i,c over samples seen by both i and j.
  const N = new Float64Array(n * n);
  const S = new Float64Array(n * n * 3);
  const seen: { k: number; rgb: [number, number, number] }[] = [];

  for (const d of dirs) {
    seen.length = 0;
    for (let k = 0; k < n; k++) {
      const f = frames[k]!;
      const c = qrotate(inv[k]!, viewDir(d, f));
      if (c[2] >= -1e-6) continue;
      const x = f.width / 2 + (f.focalPx * c[0]) / -c[2];
      const y = f.height / 2 - (f.focalPx * c[1]) / -c[2];
      const mx = f.width * margin;
      const my = f.height * margin;
      if (x < mx || y < my || x >= f.width - mx || y >= f.height - my) continue;
      const i = (Math.floor(y) * f.width + Math.floor(x)) * 4;
      seen.push({ k, rgb: [f.pixels[i]!, f.pixels[i + 1]!, f.pixels[i + 2]!] });
    }
    for (const a of seen)
      for (const b of seen) {
        if (a.k === b.k) continue;
        N[a.k * n + b.k]! += 1;
        for (let c = 0; c < 3; c++) S[(a.k * n + b.k) * 3 + c]! += a.rgb[c]!;
      }
  }

  const gains: Gain[] = frames.map(() => [1, 1, 1]);
  for (let c = 0; c < 3; c++) {
    const A = new Float64Array(n * n);
    const b = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      for (let j = 0; j < n; j++) {
        const nij = N[i * n + j]!;
        if (i === j || nij === 0) continue;
        const Iij = S[(i * n + j) * 3 + c]! / nij;
        const Iji = S[(j * n + i) * 3 + c]! / nij;
        // d/dg_i of N[(g_i Iij − g_j Iji)²/σN² + (1−g_i)²/σg²] = 0
        A[i * n + i]! += nij * ((Iij * Iij) / sigmaN ** 2 + 1 / sigmaG ** 2);
        A[i * n + j]! -= nij * ((Iij * Iji) / sigmaN ** 2);
        b[i]! += nij / sigmaG ** 2;
      }
      if (A[i * n + i] === 0) {
        A[i * n + i] = 1;
        b[i] = 1;
      }
    }
    // Symmetrize (the pair terms appear once per ordered pair).
    for (let i = 0; i < n; i++)
      for (let j = i + 1; j < n; j++) {
        const v = (A[i * n + j]! + A[j * n + i]!) / 2;
        A[i * n + j] = v;
        A[j * n + i] = v;
      }
    const g = choleskySolve(A, b, n);
    if (!g) continue;
    for (let i = 0; i < n; i++) gains[i]![c] = g[i]!;
  }
  return gains;
}

/** Downscale an image to `longSide` and return its RGBA pixels. */
export function smallPixels(img: ImageBitmap, longSide = 256): { pixels: Uint8ClampedArray; width: number; height: number } {
  const s = longSide / Math.max(img.width, img.height);
  const width = Math.max(1, Math.round(img.width * s));
  const height = Math.max(1, Math.round(img.height * s));
  const c = new OffscreenCanvas(width, height);
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(img, 0, 0, width, height);
  return { pixels: ctx.getImageData(0, 0, width, height).data, width, height };
}

/** Compute gains for stitch frames from their (already decoded) images. */
export function gainsForImages(
  frames: { image: ImageBitmap; quat: Quat; focalPx: number; origin?: Vec3; floor?: number; eye?: Vec3 }[],
  opts?: GainOptions,
): Gain[] {
  return computeGains(
    frames.map((f) => {
      const sp = smallPixels(f.image);
      return { ...sp, quat: f.quat, focalPx: f.focalPx * (sp.width / f.image.width), origin: f.origin, floor: f.floor, eye: f.eye };
    }),
    opts,
  );
}
