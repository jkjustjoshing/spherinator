import { describe, expect, it } from 'vitest';
import { DEG, type Quat, type Vec3, qconj, qfromAxisAngle, qmul, qrotate } from '../../math/quat';
import { DEFAULT_GRID, buildTargets } from '../../capture/grid';
import { qfromDeviceOrientation } from '../../math/quat';
import type { BAMatch } from './ba';
import { bundleAdjust } from './ba';
import { bundleAdjustParallax } from './ba-parallax';

function rng(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
}

/** Camera→world quat looking at (yaw, pitch), portrait upright. */
function look(yawDeg: number, pitchDeg: number): Quat {
  // Device orientation: beta 90 = upright looking at the horizon.
  return qfromDeviceOrientation(-yawDeg, 90 + pitchDeg, 0);
}

function scene(offset: Vec3, seed = 7) {
  const rand = rng(seed);
  const W = 768;
  const H = 1024;
  const f = H / 2 / Math.tan(33 * DEG);
  const targets = buildTargets(DEFAULT_GRID);
  const truth = targets.map((t) => look(t.yaw, t.pitch));
  // Points in a 4m "room": random directions, depth 1..4m from the pivot.
  const pts: Vec3[] = [];
  for (let k = 0; k < 4000; k++) {
    const z = 2 * rand() - 1;
    const a = 2 * Math.PI * rand();
    const r = Math.sqrt(1 - z * z);
    const d = 1 + 3 * rand();
    pts.push([r * Math.cos(a) * d, r * Math.sin(a) * d, z * d]);
  }
  const project = (q: Quat, X: Vec3): [number, number] | null => {
    const c = qrotate(q, offset);
    const v = qrotate(qconj(q), [X[0] - c[0], X[1] - c[1], X[2] - c[2]]);
    if (v[2] > -1e-3) return null;
    const x = W / 2 + (f * v[0]) / -v[2];
    const y = H / 2 - (f * v[1]) / -v[2];
    return x >= 0 && y >= 0 && x < W && y < H ? [x, y] : null;
  };
  const matches: BAMatch[] = [];
  for (let i = 0; i < truth.length; i++)
    for (let j = i + 1; j < truth.length; j++) {
      let n = 0;
      for (const X of pts) {
        const a = project(truth[i]!, X);
        const b = project(truth[j]!, X);
        if (a && b && n < 60) {
          matches.push({ i, j, pi: a, pj: b });
          n++;
        }
      }
    }
  // Sensor poses: truth + ~1.5° noise.
  const sensor = truth.map((q) => {
    const ax: Vec3 = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
    return qmul(qfromAxisAngle(ax, 1.5 * DEG * rand()), q);
  });
  return { W, H, f, truth, sensor, matches };
}

function median(xs: number[]) {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)]!;
}

describe('bundleAdjustParallax', () => {
  it('explains parallax from a moving lens that rotation-only BA cannot', () => {
    const { W, H, f, sensor, matches } = scene([0, 0, -0.3]); // lens 30cm in front of the pivot
    const frames = sensor.map((q) => ({ quat: q, width: W, height: H }));
    const rot = bundleAdjust(frames, matches, { focal: f, refineFocal: false });
    const par = bundleAdjustParallax(
      sensor.map((q, k) => ({ quat: rot.quats[k]!, sensorQuat: q, width: W, height: H })),
      matches,
      { focal: f, refineFocal: false },
    );
    const rotMed = median(rot.residualsDeg);
    const parMed = median(par.residualsDeg);
    expect(rotMed).toBeGreaterThan(0.3); // parallax the rotation model can't absorb
    expect(parMed).toBeLessThan(0.02);
    // Lens offset direction: forward (−Z in camera frame).
    const o = par.offset;
    expect(-o[2] / Math.hypot(o[0], o[1], o[2])).toBeGreaterThan(0.95);
  });

  it('stays at zero offset for a pure rotation', () => {
    const { W, H, f, sensor, matches } = scene([0, 0, 0], 11);
    const frames = sensor.map((q) => ({ quat: q, width: W, height: H }));
    const rot = bundleAdjust(frames, matches, { focal: f, refineFocal: false });
    const par = bundleAdjustParallax(
      sensor.map((q, k) => ({ quat: rot.quats[k]!, sensorQuat: q, width: W, height: H })),
      matches,
      { focal: f, refineFocal: false },
    );
    expect(median(par.residualsDeg)).toBeLessThan(0.02);
    // Parallax magnitude ρ·|o| (radians per unit baseline) ≈ 0.
    const o = par.offset;
    const rhoMed = median(Array.from(par.rho));
    expect(rhoMed * Math.hypot(o[0], o[1], o[2])).toBeLessThan(1e-3);
  });
});
