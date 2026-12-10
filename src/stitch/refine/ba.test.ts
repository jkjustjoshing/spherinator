import { describe, expect, it } from 'vitest';
import { type BAFrame, type BAMatch, bundleAdjust, choleskySolve } from './ba';
import { DEG, type Quat, type Vec3, normalize3, qangle, qconj, qfromAxisAngle, qfromDeviceOrientation, qmul, qrotate } from '../../math/quat';
import { DEFAULT_GRID, buildTargets } from '../../capture/grid';
import { mulberry32 } from '../../../harness/synth/scene';

const W = 768;
const H = 1024;

function gauss(r: () => number) {
  return Math.sqrt(-2 * Math.log(Math.max(r(), 1e-12))) * Math.cos(2 * Math.PI * r());
}

function project(q: Quat, d: Vec3, f: number): [number, number] | null {
  const c = qrotate(qconj(q), d);
  if (c[2] >= -1e-6) return null;
  const x = W / 2 + (f * c[0]) / -c[2];
  const y = H / 2 - (f * c[1]) / -c[2];
  return x > 0 && x < W && y > 0 && y < H ? [x, y] : null;
}

/** Synthetic panorama: true poses at grid targets, random scene points, perturbed initial poses. */
function scenario(opts: { noiseDeg: number; focalErr: number; outlierFrac?: number; pixelNoise?: number; seed?: number }) {
  const rnd = mulberry32(opts.seed ?? 1);
  const fTrue = 512 / Math.tan((67.3 / 2) * DEG); // long side 1024
  const truth = buildTargets(DEFAULT_GRID).map((t) => qfromDeviceOrientation(-t.yaw, 90 + t.pitch, 0));
  const noisy = truth.map((q) => {
    const v: Vec3 = [gauss(rnd), gauss(rnd), gauss(rnd)];
    return qmul(qfromAxisAngle(normalize3(v), Math.hypot(...v) * opts.noiseDeg * DEG), q);
  });
  const matches: BAMatch[] = [];
  for (let k = 0; k < 6000; k++) {
    const d = normalize3([gauss(rnd), gauss(rnd), gauss(rnd)]);
    const seen = truth.map((q, i) => ({ i, p: project(q, d, fTrue) })).filter((x) => x.p);
    for (let a = 0; a < seen.length; a++)
      for (let b = a + 1; b < seen.length; b++) {
        const pn = opts.pixelNoise ?? 0;
        const jit = (p: [number, number]): [number, number] => [p[0] + gauss(rnd) * pn, p[1] + gauss(rnd) * pn];
        matches.push({ i: seen[a]!.i, j: seen[b]!.i, pi: jit(seen[a]!.p!), pj: jit(seen[b]!.p!) });
      }
  }
  // Outliers: random pixel pairs between overlapping frames.
  const nOut = Math.floor(matches.length * (opts.outlierFrac ?? 0));
  for (let k = 0; k < nOut; k++) {
    const m = matches[Math.floor(rnd() * matches.length)]!;
    matches.push({ i: m.i, j: m.j, pi: [rnd() * W, rnd() * H], pj: [rnd() * W, rnd() * H] });
  }
  const frames: BAFrame[] = noisy.map((quat) => ({ quat, width: W, height: H }));
  return { truth, frames, matches, fTrue, fInit: fTrue * (1 + opts.focalErr) };
}

/** Max per-frame error after removing the best global rotation. */
function relativeError(est: Quat[], truth: Quat[]): number {
  const g = qmul(est[0]!, qconj(truth[0]!));
  // Refine global offset by averaging (small differences).
  const avg = est.map((q, i) => qmul(q, qconj(truth[i]!))).reduce(
    (s, q) => {
      const sg = q[3] * g[3] + q[0] * g[0] + q[1] * g[1] + q[2] * g[2] < 0 ? -1 : 1;
      return s.map((v, k) => v + sg * q[k]!) as Quat;
    },
    [0, 0, 0, 0] as Quat,
  );
  const n = Math.hypot(...avg);
  const G = avg.map((v) => v / n) as Quat;
  return Math.max(...est.map((q, i) => qangle(q, qmul(G, truth[i]!)) / DEG));
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

describe('choleskySolve', () => {
  it('solves an SPD system', () => {
    const A = Float64Array.from([4, 1, 1, 3]);
    const x = choleskySolve(A, Float64Array.from([1, 2]), 2)!;
    expect(4 * x[0]! + x[1]!).toBeCloseTo(1);
    expect(x[0]! + 3 * x[1]!).toBeCloseTo(2);
  });
});

describe('bundleAdjust', () => {
  it('recovers relative rotations and focal from noisy sensor poses', () => {
    const s = scenario({ noiseDeg: 1.5, focalErr: 0.04 });
    expect(relativeError(s.frames.map((f) => f.quat), s.truth)).toBeGreaterThan(2);
    const r = bundleAdjust(s.frames, s.matches, { focal: s.fInit });
    expect(relativeError(r.quats, s.truth)).toBeLessThan(0.01);
    expect(r.focal / s.fTrue).toBeCloseTo(1, 3);
    expect(median(r.residualsDeg)).toBeLessThan(0.001);
  });

  it('is robust to outliers and pixel noise', () => {
    const s = scenario({ noiseDeg: 1.5, focalErr: -0.03, outlierFrac: 0.15, pixelNoise: 0.7, seed: 7 });
    const r = bundleAdjust(s.frames, s.matches, { focal: s.fInit });
    expect(relativeError(r.quats, s.truth)).toBeLessThan(0.05);
    expect(r.focal / s.fTrue).toBeCloseTo(1, 2);
  });

  it('with no matches, stays at the sensor poses', () => {
    const s = scenario({ noiseDeg: 1, focalErr: 0 });
    const r = bundleAdjust(s.frames, [], { focal: s.fInit });
    r.quats.forEach((q, i) => expect(qangle(q, s.frames[i]!.quat)).toBeLessThan(1e-6));
  });
});
