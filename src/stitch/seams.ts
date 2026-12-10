/**
 * Seam finding: assign every direction on the sphere to ONE source frame so
 * that label boundaries (seams) run where overlapping frames agree.
 *
 * Feather blending averages overlapping frames, so anything that differs
 * between them (parallax from the lens moving between shots, wind, people,
 * residual misalignment) shows up as a ghost. Cutting instead turns a ghost
 * into, at worst, one seam, and the optimizer routes seams around objects
 * that disagree.
 *
 * Energy over labels L on a coarse equirect grid:
 *   E(L) = Σ_p D_p(L_p) + Σ_(p,q) V_pq(L_p, L_q)
 *   D_p(l) = dataW · (1 − centerWeight_l(p))         prefer frame centers
 *   V_pq(a,b) = (|I_a(p) − I_b(p)| + |I_a(q) − I_b(q)|)/2 + seamCost   (a ≠ b)
 * minimized by alpha-expansion graph cuts (Boykov, Veksler & Zabih 2001).
 * Costs are weighted for equirect area / boundary length.
 *
 * Output: per-frame soft masks (blurred label indicators) that the stitcher
 * multiplies into its blend weights.
 */
import { type Quat, type Vec3, qconj, qtoMat3 } from '../math/quat';
import { dirFromEquirect } from './equirect';
import { FlowGraph } from './maxflow';
import { viewDir } from './proxy';
import { smallPixels } from './gain';

export interface SeamFrame {
  /** Small RGBA copy of the frame. */
  pixels: Uint8ClampedArray;
  width: number;
  height: number;
  quat: Quat;
  /** Focal in this small image's pixels. */
  focalPx: number;
  gain?: [number, number, number];
  /** See StitchFrame.origin / floor. */
  origin?: Vec3;
  floor?: number;
  eye?: Vec3;
}

export interface SeamOptions {
  /** Label grid width (height = width / 2). */
  gridWidth?: number;
  /** Weight of the prefer-frame-center term (0..255 color units). */
  dataW?: number;
  /** Constant cost per unit of seam length. */
  seamCost?: number;
  /** Ignore this fraction at frame edges. */
  margin?: number;
  /** Expansion sweeps over all labels (a 2nd sweep found nothing on real fixtures). */
  sweeps?: number;
  /** Blur radius (grid cells) for the soft masks. */
  blur?: number;
}

export interface SeamResult {
  width: number;
  height: number;
  /** Frame index per grid cell, −1 where nothing covers it. */
  labels: Int16Array;
  /** Soft mask (0..255) of frame k over the grid. */
  mask(k: number): Uint8Array;
  stats: {
    energyInit: number;
    energy: number;
    /** Mean color difference across seams (0..255), before / after optimization. */
    seamDiffInit: number;
    seamDiff: number;
    ms: number;
    fillMs: number;
    buildMs: number;
    flowMs: number;
  };
}

const MAXC = 8;
/** Color difference used when a label has no pixel at a cell (strongly discouraged). */
const MISSING = 255;

export function computeSeams(frames: SeamFrame[], opts: SeamOptions = {}): SeamResult {
  const t0 = performance.now();
  const W = opts.gridWidth ?? 768;
  const H = W / 2;
  const N = W * H;
  const dataW = opts.dataW ?? 8;
  const seamCost = opts.seamCost ?? 2;
  const margin = opts.margin ?? 0.01;
  const sweeps = opts.sweeps ?? 1;

  // --- Candidates per cell: which frames see it, their colors and center weights.
  const cCount = new Uint8Array(N);
  const cLabel = new Int16Array(N * MAXC).fill(-1);
  const cW = new Float32Array(N * MAXC);
  const cRGB = new Float32Array(N * MAXC * 3);
  const mats = frames.map((f) => qtoMat3(qconj(f.quat)));
  const rowW = new Float32Array(H); // area / horizontal-boundary-length weight
  for (let y = 0; y < H; y++) {
    const lat = (0.5 - (y + 0.5) / H) * Math.PI;
    rowW[y] = Math.max(0.05, Math.cos(lat));
  }

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const p = y * W + x;
      const d0 = dirFromEquirect((x + 0.5) / W, (y + 0.5) / H);
      for (let k = 0; k < frames.length; k++) {
        const f = frames[k]!;
        const m = mats[k]!;
        const d = viewDir(d0, f);
        const cx = m[0]! * d[0] + m[1]! * d[1] + m[2]! * d[2];
        const cy = m[3]! * d[0] + m[4]! * d[1] + m[5]! * d[2];
        const cz = m[6]! * d[0] + m[7]! * d[1] + m[8]! * d[2];
        if (cz >= -1e-6) continue;
        const px = f.width / 2 + (f.focalPx * cx) / -cz;
        const py = f.height / 2 - (f.focalPx * cy) / -cz;
        const mx = f.width * margin;
        const my = f.height * margin;
        if (px < mx || py < my || px >= f.width - mx || py >= f.height - my) continue;
        const ex = 1 - Math.abs((2 * px) / f.width - 1);
        const ey = 1 - Math.abs((2 * py) / f.height - 1);
        const w = ex * ey;
        let slot = cCount[p]!;
        if (slot >= MAXC) {
          // Replace the weakest candidate if this one is better.
          let worst = 0;
          for (let s = 1; s < MAXC; s++) if (cW[p * MAXC + s]! < cW[p * MAXC + worst]!) worst = s;
          if (cW[p * MAXC + worst]! >= w) continue;
          slot = worst;
        } else cCount[p] = slot + 1;
        const i = (Math.floor(py) * f.width + Math.floor(px)) * 4;
        const g = f.gain ?? [1, 1, 1];
        cLabel[p * MAXC + slot] = k;
        cW[p * MAXC + slot] = w;
        cRGB[(p * MAXC + slot) * 3] = f.pixels[i]! * g[0];
        cRGB[(p * MAXC + slot) * 3 + 1] = f.pixels[i + 1]! * g[1];
        cRGB[(p * MAXC + slot) * 3 + 2] = f.pixels[i + 2]! * g[2];
      }
    }
  }

  const tFill = performance.now();
  let tFlow = 0;
  let tBuild = 0;
  const slotOf = (p: number, l: number): number => {
    const n = cCount[p]!;
    for (let s = 0; s < n; s++) if (cLabel[p * MAXC + s] === l) return s;
    return -1;
  };
  /** Mean abs channel difference between labels a and b at cell p. */
  const diffAt = (p: number, a: number, b: number): number => {
    const sa = slotOf(p, a);
    const sb = slotOf(p, b);
    if (sa < 0 || sb < 0) return MISSING;
    const ia = (p * MAXC + sa) * 3;
    const ib = (p * MAXC + sb) * 3;
    return (
      (Math.abs(cRGB[ia]! - cRGB[ib]!) + Math.abs(cRGB[ia + 1]! - cRGB[ib + 1]!) + Math.abs(cRGB[ia + 2]! - cRGB[ib + 2]!)) / 3
    );
  };
  const dataCost = (p: number, l: number): number => {
    const s = slotOf(p, l);
    if (s < 0) return 1e6;
    return dataW * (1 - cW[p * MAXC + s]!) * rowW[Math.floor(p / W)]!;
  };
  /** Edge weight: vertical neighbors share a horizontal boundary (length ∝ cos lat). */
  const edgeW = (p: number, q: number): number =>
    q - p === 1 || p - q === 1 || Math.abs(q - p) === W - 1 ? 1 : rowW[Math.floor(Math.max(p, q) / W)]!;
  const V = (p: number, q: number, a: number, b: number): number =>
    a === b ? 0 : ((diffAt(p, a, b) + diffAt(q, a, b)) / 2 + seamCost) * edgeW(p, q);

  // Neighbors: right (wraps) and down. Each undirected edge once.
  const right = (p: number) => (p % W === W - 1 ? p - W + 1 : p + 1);

  // --- Initial labels: best-centered frame (≈ spherical Voronoi).
  const L = new Int16Array(N).fill(-1);
  for (let p = 0; p < N; p++) {
    let best = -1;
    let bw = -1;
    for (let s = 0; s < cCount[p]!; s++) {
      if (cW[p * MAXC + s]! > bw) {
        bw = cW[p * MAXC + s]!;
        best = cLabel[p * MAXC + s]!;
      }
    }
    L[p] = best;
  }

  const energy = (): { e: number; seamDiff: number } => {
    let e = 0;
    let sd = 0;
    let sw = 0;
    for (let p = 0; p < N; p++) {
      if (L[p]! < 0) continue;
      e += dataCost(p, L[p]!);
      for (const q of [right(p), p + W < N ? p + W : -1]) {
        if (q < 0 || L[q]! < 0 || L[q] === L[p]) continue;
        const w = edgeW(p, q);
        e += V(p, q, L[p]!, L[q]!);
        sd += ((diffAt(p, L[p]!, L[q]!) + diffAt(q, L[p]!, L[q]!)) / 2) * w;
        sw += w;
      }
    }
    return { e, seamDiff: sw ? sd / sw : 0 };
  };

  const init = energy();
  let current = init.e;

  // --- Alpha-expansion.
  const nodeOf = new Int32Array(N);
  for (let sweep = 0; sweep < sweeps; sweep++) {
    let improved = false;
    for (let alpha = 0; alpha < frames.length; alpha++) {
      const tr = performance.now();
      // Region: cells that α covers and that are not already α.
      nodeOf.fill(-1);
      const cells: number[] = [];
      for (let p = 0; p < N; p++) {
        if (L[p] !== alpha && L[p]! >= 0 && slotOf(p, alpha) >= 0) {
          nodeOf[p] = cells.length;
          cells.push(p);
        }
      }
      if (!cells.length) continue;
      const n = cells.length;
      const S = n;
      const T = n + 1;
      const g = new FlowGraph(n + 2, 3 * n);
      const delta = new Float64Array(n); // E_p(1) − E_p(0)

      for (let i = 0; i < n; i++) {
        const p = cells[i]!;
        delta[i]! += dataCost(p, alpha) - dataCost(p, L[p]!);
      }
      for (let i = 0; i < n; i++) {
        const p = cells[i]!;
        const lp = L[p]!;
        const nbs = [right(p), p + W < N ? p + W : -1, p % W === 0 ? p + W - 1 : p - 1, p - W >= 0 ? p - W : -1];
        for (let k = 0; k < 4; k++) {
          const q = nbs[k]!;
          if (q < 0 || L[q]! < 0) continue;
          const j = nodeOf[q]!;
          if (j >= 0) {
            if (k >= 2) continue; // in-region pairs handled once (right/down)
            const lq = L[q]!;
            const A = V(p, q, lp, lq);
            const B = V(p, q, lp, alpha);
            const C = V(p, q, alpha, lq);
            let a = A;
            if (B + C < a) a = B + C; // keep submodular (approximation)
            delta[i]! += C - a;
            delta[j]! += -C; // D − C with D = 0
            const w = B + C - a;
            if (w > 0) g.addEdge(i, j, w);
          } else {
            // Fixed neighbor (outside region): its label stays m.
            const m = L[q]!;
            delta[i]! += V(p, q, alpha, m) - V(p, q, lp, m);
          }
        }
      }
      tBuild += performance.now() - tr;
      for (let i = 0; i < n; i++) {
        const d = delta[i]!;
        if (d > 0) g.addEdge(S, i, d);
        else if (d < 0) g.addEdge(i, T, -d);
      }
      const tb = performance.now();
      g.maxflow(S, T);
      tFlow += performance.now() - tb;
      const src = g.sourceSide(S);
      const switched: number[] = [];
      for (let i = 0; i < n; i++) if (!src[i]) switched.push(cells[i]!);
      if (!switched.length) continue;
      // Energy change, evaluated only on terms touching switched cells.
      const local = (): number => {
        let e = 0;
        const seenEdge = new Set<number>();
        for (const p of switched) {
          e += dataCost(p, L[p]!);
          const nbs = [right(p), p + W < N ? p + W : -1, p % W === 0 ? p + W - 1 : p - 1, p - W >= 0 ? p - W : -1];
          for (const q of nbs) {
            if (q < 0 || L[q]! < 0) continue;
            const key = Math.min(p, q) * 4 + (Math.abs(p - q) === 1 || Math.abs(p - q) === W - 1 ? 0 : 1);
            if (seenEdge.has(key)) continue;
            seenEdge.add(key);
            e += V(p, q, L[p]!, L[q]!);
          }
        }
        return e;
      };
      const before = local();
      const saved = switched.map((p) => L[p]!);
      for (const p of switched) L[p] = alpha;
      const dE = local() - before;
      if (dE < -1e-6) {
        current += dE;
        improved = true;
      } else {
        switched.forEach((p, k) => (L[p] = saved[k]!)); // approximation made it worse: revert
      }
    }
    if (!improved) break;
  }
  const fin = energy();

  // --- Soft masks: box-blur the label indicator twice (≈ tent).
  // Narrow: with parallax-aware geometry the cuts land on aligned content, and
  // the low band already hides exposure steps; wider blends show ghosts.
  const r = opts.blur ?? 1;
  const cache = new Map<number, Uint8Array>();
  const mask = (k: number): Uint8Array => {
    const hit = cache.get(k);
    if (hit) return hit;
    let a: Float32Array<ArrayBuffer> = new Float32Array(N);
    for (let p = 0; p < N; p++) if (L[p] === k) a[p] = 1;
    for (let pass = 0; pass < 2; pass++) a = boxBlur(a, W, H, r);
    const out = new Uint8Array(N);
    for (let p = 0; p < N; p++) out[p] = Math.round(a[p]! * 255);
    cache.set(k, out);
    return out;
  };

  return {
    width: W,
    height: H,
    labels: L,
    mask,
    stats: {
      energyInit: init.e,
      energy: fin.e,
      seamDiffInit: init.seamDiff,
      seamDiff: fin.seamDiff,
      ms: performance.now() - t0,
      fillMs: tFill - t0,
      buildMs: tBuild,
      flowMs: tFlow,
    },
  };
}

/** Separable box blur, horizontal wrap, vertical clamp. */
function boxBlur(src: Float32Array, W: number, H: number, r: number): Float32Array<ArrayBuffer> {
  const tmp = new Float32Array(W * H);
  const out = new Float32Array(W * H);
  const n = 2 * r + 1;
  for (let y = 0; y < H; y++) {
    let s = 0;
    for (let k = -r; k <= r; k++) s += src[y * W + ((k + W) % W)]!;
    for (let x = 0; x < W; x++) {
      tmp[y * W + x] = s / n;
      s += src[y * W + ((x + r + 1) % W)]! - src[y * W + ((x - r + W) % W)]!;
    }
  }
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) {
      let s = 0;
      for (let k = -r; k <= r; k++) s += tmp[Math.min(H - 1, Math.max(0, y + k)) * W + x]!;
      out[y * W + x] = s / n;
    }
  }
  return out;
}

export type SeamImageFrame = {
  image: ImageBitmap;
  quat: Quat;
  focalPx: number;
  gain?: [number, number, number];
  origin?: Vec3;
  floor?: number;
  eye?: Vec3;
};

/** Downscale decoded frames to the small copies seam finding works on. */
export function seamFrames(frames: SeamImageFrame[]): SeamFrame[] {
  return frames.map((f) => {
    const sp = smallPixels(f.image, 384);
    return { ...sp, quat: f.quat, focalPx: f.focalPx * (sp.width / f.image.width), gain: f.gain, origin: f.origin, floor: f.floor, eye: f.eye };
  });
}

/** Plain-data form of a SeamResult (structured-clone / transfer friendly). */
export interface PackedSeams {
  width: number;
  height: number;
  labels: Int16Array;
  /** All frames' masks back to back: frame k at [k·w·h, (k+1)·w·h). */
  masks: Uint8Array;
  stats: SeamResult['stats'];
}

export function packSeams(r: SeamResult, frameCount: number): PackedSeams {
  const n = r.width * r.height;
  const masks = new Uint8Array(n * frameCount);
  for (let k = 0; k < frameCount; k++) masks.set(r.mask(k), k * n);
  return { width: r.width, height: r.height, labels: r.labels, masks, stats: r.stats };
}

export function unpackSeams(p: PackedSeams): SeamResult {
  const n = p.width * p.height;
  return { ...p, mask: (k) => p.masks.subarray(k * n, (k + 1) * n) };
}

/**
 * Compute seams for stitch frames from their (already decoded) images, with
 * the graph cuts in a Web Worker. (Already in a worker? Use
 * computeSeams(seamFrames(frames)) directly.)
 */
export async function seamsForImages(
  frames: SeamImageFrame[],
  opts?: SeamOptions,
): Promise<SeamResult> {
  const small = seamFrames(frames);
  const worker = new Worker(new URL('./seams.worker.ts', import.meta.url), { type: 'module' });
  try {
    const packed = await new Promise<PackedSeams>((resolve, reject) => {
      worker.onmessage = (e: MessageEvent<{ ok: boolean; result?: PackedSeams; error?: string }>) =>
        e.data.ok ? resolve(e.data.result!) : reject(new Error(e.data.error));
      worker.onerror = (e) => reject(new Error(e.message || 'seams worker error'));
      worker.postMessage({ frames: small, opts }, small.map((f) => f.pixels.buffer as ArrayBuffer));
    });
    return unpackSeams(packed);
  } finally {
    worker.terminate();
  }
}
