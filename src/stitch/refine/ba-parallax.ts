/**
 * Bundle adjustment with a moving lens.
 *
 * People don't rotate a phone about its lens: the phone swings around the
 * wrist/elbow/body, so the camera center moves between shots and near
 * objects show parallax. Model: a fixed pivot at the world origin, and the
 * lens at a constant offset `o` (camera frame) from it, so camera k's center
 * is c_k = R_k·o. Every match gets an inverse depth ρ (1/m) along frame i's
 * ray; the residual is the angle between frame j's ray and the direction
 * from c_j to that 3D point:
 *
 *   u = normalize(a + ρ·(c_i − c_j))   (a, b: unit world rays of pᵢ, pⱼ)
 *   e = u − b
 *
 * This form is well-defined at ρ = 0 (infinitely far, pure rotation).
 *
 * Units: o in meters, ρ in 1/m. Only the products ρ·o are observable; the
 * priors (o ≈ 0 ± σ_o, ρ ≈ ρ₀ ± σ_ρ) fix the scale gauge. refine.ts pins ρ
 * to one shared depth (tiny σ_ρ): a free depth per match absorbs noise along
 * each epipolar line and degrades the rotations. Rotation priors tie poses to the sensor as in
 * ba.ts.
 *
 * Solver: Levenberg–Marquardt with numeric Jacobians, per-match depths
 * eliminated by the Schur complement (they each touch one residual).
 */
import { type Quat, type Vec3, qconj, qfromAxisAngle, qmul, qnormalize, qrotate } from '../../math/quat';
import { type BAMatch, choleskySolve } from './ba';

export interface ParallaxFrame {
  /** Starting pose (e.g. from rotation-only BA). */
  quat: Quat;
  /** Sensor pose, for the prior. */
  sensorQuat: Quat;
  width: number;
  height: number;
}

export interface ParallaxOptions {
  focal: number;
  refineFocal?: boolean;
  priorTiltDeg?: number;
  priorYawDeg?: number;
  /** Prior std-dev of log(focal / config focal); see ba.ts. */
  priorFocal?: number;
  /** Focal the prior is centered on (default: `focal`). */
  focalPrior?: number;
  /** Prior std-dev of each lens-offset component, meters. */
  priorOffsetM?: number;
  /** Prior on inverse depth: mean and std-dev (1/m). */
  rho0?: number;
  priorRho?: number;
  huberPx?: number;
  maxIterations?: number;
}

export interface ParallaxResult {
  quats: Quat[];
  focal: number;
  /** Lens offset from the pivot, camera frame, meters (gauge: see priors). */
  offset: Vec3;
  /** Per-match inverse depth (1/m). */
  rho: Float64Array;
  /** Median scene depth from the pivot (m), for a proxy sphere. */
  medianDepth: number;
  residualsDeg: number[];
  initialResidualsDeg: number[];
  /** Data cost (px², robust) at the start (no offset) and at the end. */
  initialDataCost: number;
  dataCost: number;
  iterations: number;
}

const DEG = Math.PI / 180;

function rotVec(d: Vec3): Quat {
  const a = Math.hypot(d[0], d[1], d[2]);
  return a < 1e-15 ? [0, 0, 0, 1] : qfromAxisAngle([d[0] / a, d[1] / a, d[2] / a], a);
}

/** Rotation vector of q (small-angle friendly). */
function logQ(q: Quat): Vec3 {
  const s = q[3] < 0 ? -1 : 1;
  const v: Vec3 = [q[0] * s, q[1] * s, q[2] * s];
  const sn = Math.hypot(v[0], v[1], v[2]);
  if (sn < 1e-15) return [0, 0, 0];
  const ang = 2 * Math.atan2(sn, q[3] * s);
  return [(v[0] / sn) * ang, (v[1] / sn) * ang, (v[2] / sn) * ang];
}

function unitRay(p: [number, number], w: number, h: number, f: number): Vec3 {
  const v: Vec3 = [(p[0] - w / 2) / f, -(p[1] - h / 2) / f, -1];
  const n = Math.hypot(v[0], v[1], v[2]);
  return [v[0] / n, v[1] / n, v[2] / n];
}

export function bundleAdjustParallax(
  frames: ParallaxFrame[],
  matches: BAMatch[],
  opts: ParallaxOptions,
): ParallaxResult {
  const nF = frames.length;
  const nM = matches.length;
  const refineFocal = opts.refineFocal ?? true;
  // Camera-block params: δ (3 per frame), s = log f/f0, o (3).
  const iS = 3 * nF;
  const iO = 3 * nF + 1;
  const nC = 3 * nF + 4;
  const sTilt = (opts.priorTiltDeg ?? 2) * DEG;
  const sYaw = (opts.priorYawDeg ?? 10) * DEG;
  const sO = opts.priorOffsetM ?? 0.3;
  const rho0 = opts.rho0 ?? 1 / 3;
  const sRho = opts.priorRho ?? 1;
  const f0 = opts.focal;
  const sigmaData = 1 / f0;
  const dataW = 1 / sigmaData ** 2;
  const huber = (opts.huberPx ?? 2) * sigmaData;
  const maxIt = opts.maxIterations ?? 40;
  const sF = opts.priorFocal ?? 0.02;
  const sPrior = Math.log((opts.focalPrior ?? f0) / f0); // prior mean of s

  let quats = frames.map((f) => f.quat);
  let s = 0;
  let o: Vec3 = [0, 0, 0];
  let rho = new Float64Array(nM).fill(rho0);
  const sensorInv = frames.map((f) => qconj(f.sensorQuat));

  const residual = (m: BAMatch, qi: Quat, qj: Quat, f: number, off: Vec3, r: number): Vec3 => {
    const Fi = frames[m.i]!;
    const Fj = frames[m.j]!;
    const a = qrotate(qi, unitRay(m.pi, Fi.width, Fi.height, f));
    const b = qrotate(qj, unitRay(m.pj, Fj.width, Fj.height, f));
    const ci = qrotate(qi, off);
    const cj = qrotate(qj, off);
    const u: Vec3 = [a[0] + r * (ci[0] - cj[0]), a[1] + r * (ci[1] - cj[1]), a[2] + r * (ci[2] - cj[2])];
    const n = Math.hypot(u[0], u[1], u[2]);
    return [u[0] / n - b[0], u[1] / n - b[1], u[2] / n - b[2]];
  };

  const angleDeg = (e: Vec3): number => {
    const c = Math.hypot(e[0], e[1], e[2]); // chord length
    return (2 * Math.asin(Math.min(1, c / 2))) / DEG;
  };
  const residualsDeg = (qs: Quat[], f: number, off: Vec3, rh: Float64Array) =>
    matches.map((m, k) => angleDeg(residual(m, qs[m.i]!, qs[m.j]!, f, off, rh[k]!)));

  const priorCost = (qs: Quat[], off: Vec3, rh: Float64Array, sCur: number): number => {
    let c = 0;
    for (let k = 0; k < nF; k++) {
      const d = logQ(qmul(qs[k]!, sensorInv[k]!));
      c += (d[0] / sTilt) ** 2 + (d[1] / sTilt) ** 2 + (d[2] / sYaw) ** 2;
    }
    c += (off[0] ** 2 + off[1] ** 2 + off[2] ** 2) / sO ** 2;
    if (refineFocal) c += ((sCur - sPrior) / sF) ** 2;
    for (let k = 0; k < nM; k++) c += ((rh[k]! - rho0) / sRho) ** 2;
    return c;
  };
  const robust = (en: number) => dataW * (en <= huber ? en * en : 2 * huber * en - huber * huber);
  const cost = (qs: Quat[], ss: number, off: Vec3, rh: Float64Array): number => {
    const f = f0 * Math.exp(ss);
    let c = 0;
    for (let k = 0; k < nM; k++) {
      const m = matches[k]!;
      const e = residual(m, qs[m.i]!, qs[m.j]!, f, off, rh[k]!);
      c += robust(Math.hypot(e[0], e[1], e[2]));
    }
    return c + priorCost(qs, off, rh, ss);
  };

  const initialResidualsDeg = residualsDeg(quats, f0, o, rho);
  const dataCost = (qs: Quat[], ss: number, off: Vec3, rh: Float64Array) =>
    cost(qs, ss, off, rh) - priorCost(qs, off, rh, ss);
  const initialDataCost = dataCost(quats, s, o, rho);
  let current = cost(quats, s, o, rho);
  let lambda = 1e-3;
  const EPS = 1e-7;
  let it = 0;

  for (; it < maxIt; it++) {
    const f = f0 * Math.exp(s);
    // Reduced (Schur) system over the camera block.
    const H = new Float64Array(nC * nC);
    const g = new Float64Array(nC);
    // Per-match pieces for back-substitution and damping.
    const hcr = new Float64Array(nM * 10); // H_cρ, local columns
    const hrr = new Float64Array(nM);
    const gr = new Float64Array(nM);
    const Hcc = new Float64Array(nC * nC); // undamped camera block (data + prior)
    const gc = new Float64Array(nC);

    const J = new Float64Array(3 * 11); // 3 rows × (10 camera-local + ρ)
    for (let k = 0; k < nM; k++) {
      const m = matches[k]!;
      const qi = quats[m.i]!;
      const qj = quats[m.j]!;
      const r = rho[k]!;
      const e0 = residual(m, qi, qj, f, o, r);
      const en = Math.hypot(e0[0], e0[1], e0[2]);
      const w = dataW * (en <= huber ? 1 : huber / en);
      const col = (c: number, e: Vec3) => {
        J[c] = (e[0] - e0[0]) / EPS;
        J[11 + c] = (e[1] - e0[1]) / EPS;
        J[22 + c] = (e[2] - e0[2]) / EPS;
      };
      for (let a = 0; a < 3; a++) {
        const d: Vec3 = [0, 0, 0];
        d[a] = EPS;
        col(a, residual(m, qmul(rotVec(d), qi), qj, f, o, r));
        col(3 + a, residual(m, qi, qmul(rotVec(d), qj), f, o, r));
        const oo: Vec3 = [o[0], o[1], o[2]];
        oo[a]! += EPS;
        col(7 + a, residual(m, qi, qj, f, oo, r));
      }
      col(6, refineFocal ? residual(m, qi, qj, f * Math.exp(EPS), o, r) : e0);
      col(10, residual(m, qi, qj, f, o, r + EPS));
      // Global indices of the 10 camera-local columns.
      const idx = [3 * m.i, 3 * m.i + 1, 3 * m.i + 2, 3 * m.j, 3 * m.j + 1, 3 * m.j + 2, iS, iO, iO + 1, iO + 2];
      for (let a = 0; a < 10; a++) {
        let ge = 0;
        let hr = 0;
        for (let row = 0; row < 3; row++) {
          ge += J[row * 11 + a]! * e0[row]!;
          hr += J[row * 11 + a]! * J[row * 11 + 10]!;
        }
        gc[idx[a]!]! += w * ge;
        hcr[k * 10 + a] = w * hr;
        for (let b = 0; b < 10; b++) {
          let h = 0;
          for (let row = 0; row < 3; row++) h += J[row * 11 + a]! * J[row * 11 + b]!;
          Hcc[idx[a]! * nC + idx[b]!]! += w * h;
        }
      }
      let rr = 0;
      let rg = 0;
      for (let row = 0; row < 3; row++) {
        rr += J[row * 11 + 10]! ** 2;
        rg += J[row * 11 + 10]! * e0[row]!;
      }
      hrr[k] = w * rr + 1 / sRho ** 2;
      gr[k] = w * rg + (r - rho0) / sRho ** 2;
    }
    // Priors on the camera block (Gauss–Newton on the prior residuals; the
    // rotation-prior Jacobian is ≈ identity for small corrections).
    for (let k = 0; k < nF; k++) {
      const d = logQ(qmul(quats[k]!, sensorInv[k]!));
      const sig = [sTilt, sTilt, sYaw];
      for (let a = 0; a < 3; a++) {
        Hcc[(3 * k + a) * nC + 3 * k + a]! += 1 / sig[a]! ** 2;
        gc[3 * k + a]! += d[a]! / sig[a]! ** 2;
      }
    }
    for (let a = 0; a < 3; a++) {
      Hcc[(iO + a) * nC + iO + a]! += 1 / sO ** 2;
      gc[iO + a]! += o[a]! / sO ** 2;
    }
    if (!refineFocal) Hcc[iS * nC + iS]! += 1e12;
    else {
      Hcc[iS * nC + iS]! += 1 / sF ** 2;
      gc[iS]! += (s - sPrior) / sF ** 2;
    }

    let accepted = false;
    for (let tries = 0; tries < 10; tries++) {
      H.set(Hcc);
      g.set(gc);
      for (let d = 0; d < nC; d++) H[d * nC + d]! += lambda * (Hcc[d * nC + d]! + 1e-9);
      const hrrD = hrr.map((v) => v * (1 + lambda));
      // Schur complement: H −= h hᵀ / hρρ ; g −= h gρ / hρρ.
      for (let k = 0; k < nM; k++) {
        const m = matches[k]!;
        const idx = [3 * m.i, 3 * m.i + 1, 3 * m.i + 2, 3 * m.j, 3 * m.j + 1, 3 * m.j + 2, iS, iO, iO + 1, iO + 2];
        const inv = 1 / hrrD[k]!;
        for (let a = 0; a < 10; a++) {
          const ha = hcr[k * 10 + a]!;
          if (ha === 0) continue;
          g[idx[a]!]! -= ha * gr[k]! * inv;
          for (let b = 0; b < 10; b++) H[idx[a]! * nC + idx[b]!]! -= ha * hcr[k * 10 + b]! * inv;
        }
      }
      const x = choleskySolve(H, g.map((v) => -v), nC);
      if (!x) {
        lambda *= 10;
        continue;
      }
      // Back-substitute depths.
      const nr = new Float64Array(nM);
      for (let k = 0; k < nM; k++) {
        const m = matches[k]!;
        const idx = [3 * m.i, 3 * m.i + 1, 3 * m.i + 2, 3 * m.j, 3 * m.j + 1, 3 * m.j + 2, iS, iO, iO + 1, iO + 2];
        let t = gr[k]!;
        for (let a = 0; a < 10; a++) t += hcr[k * 10 + a]! * x[idx[a]!]!;
        nr[k] = Math.max(0, rho[k]! - t / hrrD[k]!); // in front of the camera
      }
      const nq = quats.map((q, k) => qnormalize(qmul(rotVec([x[3 * k]!, x[3 * k + 1]!, x[3 * k + 2]!]), q)));
      const ns = refineFocal ? s + x[iS]! : s;
      const no: Vec3 = [o[0] + x[iO]!, o[1] + x[iO + 1]!, o[2] + x[iO + 2]!];
      const c = cost(nq, ns, no, nr);
      if (c < current) {
        const rel = (current - c) / current;
        quats = nq;
        s = ns;
        o = no;
        rho = nr;
        current = c;
        lambda = Math.max(lambda / 10, 1e-9);
        accepted = true;
        if (rel < 1e-7) it = maxIt;
        break;
      }
      lambda *= 10;
    }
    if (!accepted) break;
  }

  const focal = f0 * Math.exp(s);
  const depths = Array.from(rho)
    .filter((r) => r > 1e-6)
    .map((r) => 1 / r)
    .sort((a, b) => a - b);
  return {
    quats,
    focal,
    offset: o,
    rho,
    medianDepth: depths.length ? depths[Math.floor(depths.length / 2)]! : Infinity,
    residualsDeg: residualsDeg(quats, focal, o, rho),
    initialResidualsDeg,
    initialDataCost,
    dataCost: dataCost(quats, s, o, rho),
    iterations: it,
  };
}
