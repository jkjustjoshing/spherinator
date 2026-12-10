/**
 * Rotation-only bundle adjustment for a panorama (all frames share one
 * optical center), plus one shared focal length.
 *
 * Unknowns: per-frame world-frame rotation correction δᵢ (R'ᵢ = exp([δᵢ]×)·Rᵢ)
 * and s = log(f / f₀). For each feature match (pixel pᵢ in frame i, pⱼ in
 * frame j) the residual is rᵢ − rⱼ, the difference of the two unit world
 * rays (≈ angular error in radians for small errors).
 *
 * A prior ties each δᵢ to the sensor pose: tight on tilt (gravity is well
 * measured by the accelerometer) and loose on yaw (gyro drift). The prior
 * also fixes the global gauge.
 *
 * Solved with Levenberg–Marquardt; Huber IRLS for outlier robustness.
 */
import { type Quat, type Vec3, cross3, qfromAxisAngle, qmul, qnormalize, qrotate } from '../../math/quat';

export interface BAFrame {
  quat: Quat;
  width: number;
  height: number;
}

export interface BAMatch {
  i: number;
  j: number;
  /** Pixel coords (continuous; pixel k covers [k, k+1]). */
  pi: [number, number];
  pj: [number, number];
}

export interface BAOptions {
  /** Initial focal length in pixels of these images. */
  focal: number;
  refineFocal?: boolean;
  /** Prior std-dev on tilt (rotation about world X/Y), degrees. */
  priorTiltDeg?: number;
  /** Prior std-dev on yaw (rotation about world Z), degrees. */
  priorYawDeg?: number;
  /**
   * Prior std-dev of log(focal / initial focal). The focal is a property of
   * the camera, not the scene: without a prior, parallax (near objects)
   * biases it. Default 0.02 (≈ ±2%, the spread across far-scene fixtures).
   */
  priorFocal?: number;
  /** Huber threshold in pixels (converted to angle via focal). */
  huberPx?: number;
  maxIterations?: number;
}

export interface BAResult {
  quats: Quat[];
  focal: number;
  /** Per-match angular residual after refinement, degrees. */
  residualsDeg: number[];
  /** Same, before refinement. */
  initialResidualsDeg: number[];
  iterations: number;
}

const DEG = Math.PI / 180;

function pixelRay(p: [number, number], w: number, h: number, f: number): { c: Vec3; v: Vec3; n: number } {
  const v: Vec3 = [(p[0] - w / 2) / f, -(p[1] - h / 2) / f, -1];
  const n = Math.hypot(v[0], v[1], v[2]);
  return { c: [v[0] / n, v[1] / n, v[2] / n], v, n };
}

/** World ray of a pixel. */
export function worldRay(q: Quat, p: [number, number], w: number, h: number, f: number): Vec3 {
  return qrotate(q, pixelRay(p, w, h, f).c);
}

function residualsDeg(frames: BAFrame[], quats: Quat[], matches: BAMatch[], f: number): number[] {
  return matches.map((m) => {
    const a = worldRay(quats[m.i]!, m.pi, frames[m.i]!.width, frames[m.i]!.height, f);
    const b = worldRay(quats[m.j]!, m.pj, frames[m.j]!.width, frames[m.j]!.height, f);
    return Math.atan2(Math.hypot(...cross3(a, b)), a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) / DEG;
  });
}

/** Solve A x = b for symmetric positive-definite A (dense, row-major n×n). */
export function choleskySolve(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j <= i; j++) {
      let s = A[i * n + j]!;
      for (let k = 0; k < j; k++) s -= L[i * n + k]! * L[j * n + k]!;
      if (i === j) {
        if (s <= 0) return null;
        L[i * n + i] = Math.sqrt(s);
      } else L[i * n + j] = s / L[j * n + j]!;
    }
  }
  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i]!;
    for (let k = 0; k < i; k++) s -= L[i * n + k]! * y[k]!;
    y[i] = s / L[i * n + i]!;
  }
  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i]!;
    for (let k = i + 1; k < n; k++) s -= L[k * n + i]! * x[k]!;
    x[i] = s / L[i * n + i]!;
  }
  return x;
}

function rotVec(delta: Vec3): Quat {
  const a = Math.hypot(delta[0], delta[1], delta[2]);
  return a < 1e-12 ? [0, 0, 0, 1] : qfromAxisAngle([delta[0] / a, delta[1] / a, delta[2] / a], a);
}

export function bundleAdjust(frames: BAFrame[], matches: BAMatch[], opts: BAOptions): BAResult {
  const nF = frames.length;
  const refineFocal = opts.refineFocal ?? true;
  const nP = 3 * nF + (refineFocal ? 1 : 0);
  const sTilt = (opts.priorTiltDeg ?? 2) * DEG;
  const sYaw = (opts.priorYawDeg ?? 10) * DEG;
  const f0 = opts.focal;
  // Data residuals are angles; express them in units of the measurement noise
  // (~1px ≈ 1/f rad) so they are commensurate with the degree-level prior.
  const sigmaData = 1 / f0;
  const dataW = 1 / sigmaData ** 2;
  const huber = (opts.huberPx ?? 2) * sigmaData;
  const maxIt = opts.maxIterations ?? 30;
  const sF = opts.priorFocal ?? 0.02;

  let quats = frames.map((fr) => fr.quat);
  let deltas: Vec3[] = frames.map(() => [0, 0, 0]);
  let s = 0;
  const initialResidualsDeg = residualsDeg(frames, quats, matches, f0);

  const cost = (qs: Quat[], ds: Vec3[], ss: number): number => {
    const f = f0 * Math.exp(ss);
    let c = 0;
    for (const m of matches) {
      const a = worldRay(qs[m.i]!, m.pi, frames[m.i]!.width, frames[m.i]!.height, f);
      const b = worldRay(qs[m.j]!, m.pj, frames[m.j]!.width, frames[m.j]!.height, f);
      const e = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
      c += dataW * (e <= huber ? e * e : 2 * huber * e - huber * huber);
    }
    for (const d of ds) c += (d[0] / sTilt) ** 2 + (d[1] / sTilt) ** 2 + (d[2] / sYaw) ** 2;
    if (refineFocal) c += (ss / sF) ** 2;
    return c;
  };

  let lambda = 1e-3;
  let current = cost(quats, deltas, s);
  let it = 0;
  for (; it < maxIt; it++) {
    const H = new Float64Array(nP * nP);
    const g = new Float64Array(nP);
    const f = f0 * Math.exp(s);

    for (const m of matches) {
      const Fi = frames[m.i]!;
      const Fj = frames[m.j]!;
      const ri = pixelRay(m.pi, Fi.width, Fi.height, f);
      const rj = pixelRay(m.pj, Fj.width, Fj.height, f);
      const a = qrotate(quats[m.i]!, ri.c);
      const b = qrotate(quats[m.j]!, rj.c);
      const e: Vec3 = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
      const en = Math.hypot(e[0], e[1], e[2]);
      const w = dataW * (en <= huber ? 1 : huber / en);

      // J columns (3 rows each): de/dδi = -[a]×, de/dδj = +[b]×, de/ds.
      // [x]× = [[0,-z,y],[z,0,-x],[-y,x,0]]
      const Ji = [
        [0, a[2], -a[1]],
        [-a[2], 0, a[0]],
        [a[1], -a[0], 0],
      ];
      const Jj = [
        [0, -b[2], b[1]],
        [b[2], 0, -b[0]],
        [-b[1], b[0], 0],
      ];
      let Js: Vec3 = [0, 0, 0];
      if (refineFocal) {
        const dc = (r: { c: Vec3; v: Vec3; n: number }): Vec3 => {
          const dv: Vec3 = [-r.v[0], -r.v[1], 0];
          const cd = r.c[0] * dv[0] + r.c[1] * dv[1] + r.c[2] * dv[2];
          return [(dv[0] - r.c[0] * cd) / r.n, (dv[1] - r.c[1] * cd) / r.n, (dv[2] - r.c[2] * cd) / r.n];
        };
        const da = qrotate(quats[m.i]!, dc(ri));
        const db = qrotate(quats[m.j]!, dc(rj));
        Js = [da[0] - db[0], da[1] - db[1], da[2] - db[2]];
      }

      // Accumulate wJᵀJ and wJᵀe for the blocks touched by this match.
      const cols: { idx: number; col: (r: number) => number }[] = [];
      for (let k = 0; k < 3; k++) {
        cols.push({ idx: 3 * m.i + k, col: (r) => Ji[r]![k]! });
        cols.push({ idx: 3 * m.j + k, col: (r) => Jj[r]![k]! });
      }
      if (refineFocal) cols.push({ idx: 3 * nF, col: (r) => Js[r]! });
      for (const A of cols) {
        let ge = 0;
        for (let r = 0; r < 3; r++) ge += A.col(r) * e[r]!;
        g[A.idx]! += w * ge;
        for (const B of cols) {
          let h = 0;
          for (let r = 0; r < 3; r++) h += A.col(r) * B.col(r);
          H[A.idx * nP + B.idx]! += w * h;
        }
      }
    }
    // Prior on accumulated deltas.
    for (let k = 0; k < nF; k++) {
      const sig = [sTilt, sTilt, sYaw];
      for (let a = 0; a < 3; a++) {
        const idx = 3 * k + a;
        H[idx * nP + idx]! += 1 / sig[a]! ** 2;
        g[idx]! += deltas[k]![a]! / sig[a]! ** 2;
      }
    }

    if (refineFocal) {
      H[3 * nF * nP + 3 * nF]! += 1 / sF ** 2;
      g[3 * nF]! += s / sF ** 2;
    }

    // LM: try steps, increasing damping until cost decreases.
    let accepted = false;
    for (let tries = 0; tries < 10; tries++) {
      const A = Float64Array.from(H);
      for (let d = 0; d < nP; d++) A[d * nP + d]! += lambda * (H[d * nP + d]! + 1e-9);
      const x = choleskySolve(A, g.map((v) => -v), nP);
      if (!x) {
        lambda *= 10;
        continue;
      }
      const nq = quats.map((q, k) => qnormalize(qmul(rotVec([x[3 * k]!, x[3 * k + 1]!, x[3 * k + 2]!]), q)));
      const nd = deltas.map((d, k) => [d[0] + x[3 * k]!, d[1] + x[3 * k + 1]!, d[2] + x[3 * k + 2]!] as Vec3);
      const ns = refineFocal ? s + x[3 * nF]! : s;
      const c = cost(nq, nd, ns);
      if (c < current) {
        const rel = (current - c) / current;
        quats = nq;
        deltas = nd;
        s = ns;
        current = c;
        lambda = Math.max(lambda / 10, 1e-9);
        accepted = true;
        if (rel < 1e-7) it = maxIt; // converged
        break;
      }
      lambda *= 10;
    }
    if (!accepted) break;
  }

  const focal = f0 * Math.exp(s);
  return {
    quats,
    focal,
    residualsDeg: residualsDeg(frames, quats, matches, focal),
    initialResidualsDeg,
    iterations: it,
  };
}
