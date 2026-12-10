/**
 * Bundle adjustment with a moving lens and a scene proxy (see ../proxy.ts).
 *
 * People swing the phone around the wrist/elbow/body, not the lens, so the
 * camera center moves: c_k = R_k·o for a fixed lens offset o (camera frame)
 * from a pivot. Near objects then show parallax that depends on their
 * distance. Instead of a free depth per match (which fits noise), every
 * match is assumed to lie on a proxy surface: a sphere of radius R around
 * the pivot, cut by a floor plane z = −h. That is exactly the surface the
 * renderer projects onto, so what's optimized is what's rendered.
 *
 * Unknowns: per-frame rotation corrections, o (3), h (1), log R (1). Only
 * distance ratios are observable; the floor prior (a hand-held phone is
 * ~1.3m above the floor) fixes the scale, and R (walls / far scene) is free. For match (pᵢ in i, pⱼ in j):
 *   a = Rᵢ·ray(pᵢ), X = cᵢ + s·a  (s: where the ray leaves the proxy)
 *   e = normalize(X − cⱼ) − Rⱼ·ray(pⱼ)
 *
 * Priors: rotations near the sensor (tilt tight, yaw loose), o near 0, h
 * near a typical handheld height, R weakly near 3m. Focal is held fixed (it trades off with a
 * forward offset). LM with numeric Jacobians (≤ 94 unknowns).
 */
import { type Quat, type Vec3, qconj, qfromAxisAngle, qmul, qnormalize, qrotate } from '../../math/quat';
import { type BAMatch, choleskySolve } from './ba';

export interface ProxyFrame {
  /** Starting pose (e.g. from rotation-only BA). */
  quat: Quat;
  /** Sensor pose, for the prior. */
  sensorQuat: Quat;
  width: number;
  height: number;
}

export interface ProxyOptions {
  focal: number;
  /** Proxy sphere radius (m): prior mean (walls / far scene); solved for. */
  radiusM?: number;
  /** Prior std-dev of log R. */
  priorLogRadius?: number;
  /** Model a floor plane (default true). */
  floor?: boolean;
  /** Floor depth below the pivot: prior mean and std-dev (m). */
  floorM?: number;
  priorFloorM?: number;
  priorTiltDeg?: number;
  priorYawDeg?: number;
  /**
   * Prior std-dev of the AVERAGE tilt correction over all frames (deg).
   * Unlike pure rotation, the floor plane makes global tilt observable, and
   * a misfit proxy (e.g. a low arched ceiling) can pull the whole sphere
   * over by 10°+. Gravity is well measured, so the mean is pinned tightly.
   */
  priorMeanTiltDeg?: number;
  /** Prior std-dev of each lens-offset component (m). */
  priorOffsetM?: number;
  huberPx?: number;
  maxIterations?: number;
}

export interface ProxyResult {
  quats: Quat[];
  /** Lens offset from the pivot, camera frame (m). */
  offset: Vec3;
  radiusM: number;
  /** Floor depth below the pivot (m), if modeled. */
  floorM?: number;
  residualsDeg: number[];
  /** Robust data cost (px²) with o = 0 (pure rotation) and at the solution. */
  initialDataCost: number;
  dataCost: number;
  iterations: number;
}

const DEG = Math.PI / 180;

function rotVec(d: Vec3): Quat {
  const a = Math.hypot(d[0], d[1], d[2]);
  return a < 1e-15 ? [0, 0, 0, 1] : qfromAxisAngle([d[0] / a, d[1] / a, d[2] / a], a);
}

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

/** Distance along unit ray a from c (inside the proxy) to where it leaves it. */
export function exitDistance(c: Vec3, a: Vec3, R: number, floor: number | undefined): number {
  const k = c[0] * a[0] + c[1] * a[1] + c[2] * a[2];
  const cc = c[0] * c[0] + c[1] * c[1] + c[2] * c[2];
  let s = -k + Math.sqrt(Math.max(0, k * k - cc + R * R));
  if (floor !== undefined && a[2] < -1e-9) {
    const sf = (-floor - c[2]) / a[2];
    if (sf > 0 && sf < s) s = sf;
  }
  return s;
}

export function bundleAdjustProxy(frames: ProxyFrame[], matches: BAMatch[], opts: ProxyOptions): ProxyResult {
  const nF = frames.length;
  const iO = 3 * nF;
  const iL = 3 * nF + 3; // log R
  const iH = 3 * nF + 4; // floor depth
  const useFloor = opts.floor ?? true;
  const nP = 3 * nF + 4 + (useFloor ? 1 : 0);
  const R0 = opts.radiusM ?? 3;
  const sL = opts.priorLogRadius ?? 1;
  const h0 = opts.floorM ?? 1.3;
  const sH = opts.priorFloorM ?? 0.3;
  const sTilt = (opts.priorTiltDeg ?? 2) * DEG;
  const sYaw = (opts.priorYawDeg ?? 10) * DEG;
  const sMean = (opts.priorMeanTiltDeg ?? 0.02) * DEG;
  const sO = opts.priorOffsetM ?? 0.3;
  const f = opts.focal;
  const dataW = f * f; // residual angles → pixels²
  const huber = (opts.huberPx ?? 2) / f;
  const maxIt = opts.maxIterations ?? 30;
  const sensorInv = frames.map((fr) => qconj(fr.sensorQuat));

  // Rays in camera frames don't change (focal fixed): precompute.
  const rays = matches.map((m) => {
    const Fi = frames[m.i]!;
    const Fj = frames[m.j]!;
    return [unitRay(m.pi, Fi.width, Fi.height, f), unitRay(m.pj, Fj.width, Fj.height, f)] as const;
  });

  const residual = (k: number, qi: Quat, qj: Quat, o: Vec3, R: number, h: number | undefined): Vec3 => {
    const [ri, rj] = rays[k]!;
    const a = qrotate(qi, ri);
    const b = qrotate(qj, rj);
    const ci = qrotate(qi, o);
    const cj = qrotate(qj, o);
    const s = exitDistance(ci, a, R, h);
    const u: Vec3 = [ci[0] + s * a[0] - cj[0], ci[1] + s * a[1] - cj[1], ci[2] + s * a[2] - cj[2]];
    const n = Math.hypot(u[0], u[1], u[2]);
    return [u[0] / n - b[0], u[1] / n - b[1], u[2] / n - b[2]];
  };
  const robust = (en: number) => dataW * (en <= huber ? en * en : 2 * huber * en - huber * huber);

  const dataCost = (qs: Quat[], o: Vec3, R: number, h: number | undefined): number => {
    let c = 0;
    for (let k = 0; k < matches.length; k++) {
      const m = matches[k]!;
      const e = residual(k, qs[m.i]!, qs[m.j]!, o, R, h);
      c += robust(Math.hypot(e[0], e[1], e[2]));
    }
    return c;
  };
  const priorCost = (qs: Quat[], o: Vec3, R: number, h: number | undefined): number => {
    let c = 0;
    const mean = [0, 0];
    for (let k = 0; k < nF; k++) {
      const d = logQ(qmul(qs[k]!, sensorInv[k]!));
      c += (d[0] / sTilt) ** 2 + (d[1] / sTilt) ** 2 + (d[2] / sYaw) ** 2;
      mean[0]! += d[0] / nF;
      mean[1]! += d[1] / nF;
    }
    c += (mean[0]! / sMean) ** 2 + (mean[1]! / sMean) ** 2;
    c += (o[0] ** 2 + o[1] ** 2 + o[2] ** 2) / sO ** 2;
    if (h !== undefined) c += ((h - h0) / sH) ** 2;
    c += (Math.log(R / R0) / sL) ** 2;
    return c;
  };

  let quats = frames.map((fr) => fr.quat);
  let o: Vec3 = [0, 0, 0];
  let h: number | undefined = useFloor ? h0 : undefined;
  let R = R0;
  const initialDataCost = dataCost(quats, o, R, h);
  let current = initialDataCost + priorCost(quats, o, R, h);
  let lambda = 1e-3;
  const EPS = 1e-7;
  let it = 0;

  for (; it < maxIt; it++) {
    const H = new Float64Array(nP * nP);
    const g = new Float64Array(nP);
    const NC = 11;
    const J = new Float64Array(3 * NC);
    for (let k = 0; k < matches.length; k++) {
      const m = matches[k]!;
      const qi = quats[m.i]!;
      const qj = quats[m.j]!;
      const e0 = residual(k, qi, qj, o, R, h);
      const en = Math.hypot(e0[0], e0[1], e0[2]);
      const w = dataW * (en <= huber ? 1 : huber / en);
      const col = (c: number, e: Vec3) => {
        J[c] = (e[0] - e0[0]) / EPS;
        J[NC + c] = (e[1] - e0[1]) / EPS;
        J[2 * NC + c] = (e[2] - e0[2]) / EPS;
      };
      for (let a = 0; a < 3; a++) {
        const d: Vec3 = [0, 0, 0];
        d[a] = EPS;
        col(a, residual(k, qmul(rotVec(d), qi), qj, o, R, h));
        col(3 + a, residual(k, qi, qmul(rotVec(d), qj), o, R, h));
        const oo: Vec3 = [o[0], o[1], o[2]];
        oo[a]! += EPS;
        col(6 + a, residual(k, qi, qj, oo, R, h));
      }
      col(9, residual(k, qi, qj, o, R * Math.exp(EPS), h));
      const nc = useFloor ? 11 : 10;
      if (useFloor) col(10, residual(k, qi, qj, o, R, h! + EPS));
      const idx = [3 * m.i, 3 * m.i + 1, 3 * m.i + 2, 3 * m.j, 3 * m.j + 1, 3 * m.j + 2, iO, iO + 1, iO + 2, iL, iH];
      for (let a = 0; a < nc; a++) {
        let ge = 0;
        for (let r = 0; r < 3; r++) ge += J[r * NC + a]! * e0[r]!;
        g[idx[a]!]! += w * ge;
        for (let b = 0; b < nc; b++) {
          let hh = 0;
          for (let r = 0; r < 3; r++) hh += J[r * NC + a]! * J[r * NC + b]!;
          H[idx[a]! * nP + idx[b]!]! += w * hh;
        }
      }
    }
    const mean = [0, 0];
    for (let k = 0; k < nF; k++) {
      const d = logQ(qmul(quats[k]!, sensorInv[k]!));
      const sig = [sTilt, sTilt, sYaw];
      for (let a = 0; a < 3; a++) {
        H[(3 * k + a) * nP + 3 * k + a]! += 1 / sig[a]! ** 2;
        g[3 * k + a]! += d[a]! / sig[a]! ** 2;
      }
      mean[0]! += d[0] / nF;
      mean[1]! += d[1] / nF;
    }
    // Mean-tilt prior: r_a = (1/n) Σ_k d_k[a]  →  ∂r/∂x_k[a] = 1/n.
    for (let a = 0; a < 2; a++) {
      for (let k = 0; k < nF; k++) {
        g[3 * k + a]! += mean[a]! / (nF * sMean ** 2);
        for (let l = 0; l < nF; l++) H[(3 * k + a) * nP + 3 * l + a]! += 1 / (nF * nF * sMean ** 2);
      }
    }
    for (let a = 0; a < 3; a++) {
      H[(iO + a) * nP + iO + a]! += 1 / sO ** 2;
      g[iO + a]! += o[a]! / sO ** 2;
    }
    H[iL * nP + iL]! += 1 / sL ** 2;
    g[iL]! += Math.log(R / R0) / sL ** 2;
    if (useFloor) {
      H[iH * nP + iH]! += 1 / sH ** 2;
      g[iH]! += (h! - h0) / sH ** 2;
    }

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
      const no: Vec3 = [o[0] + x[iO]!, o[1] + x[iO + 1]!, o[2] + x[iO + 2]!];
      const nR = R * Math.exp(x[iL]!);
      // Keep the floor below the lens and inside the sphere.
      const nh = useFloor ? Math.min(0.95 * nR, Math.max(0.2, h! + x[iH]!)) : undefined;
      const c = dataCost(nq, no, nR, nh) + priorCost(nq, no, nR, nh);
      if (c < current) {
        const rel = (current - c) / current;
        quats = nq;
        o = no;
        R = nR;
        h = nh;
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

  const residualsDeg = matches.map((m, k) => {
    const e = residual(k, quats[m.i]!, quats[m.j]!, o, R, h);
    return (2 * Math.asin(Math.min(1, Math.hypot(e[0], e[1], e[2]) / 2))) / DEG;
  });
  return {
    quats,
    offset: o,
    radiusM: R,
    floorM: h,
    residualsDeg,
    initialDataCost,
    dataCost: dataCost(quats, o, R, h),
    iterations: it,
  };
}
