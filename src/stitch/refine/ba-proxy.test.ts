import { describe, expect, it } from 'vitest';
import { DEG, type Quat, type Vec3, qconj, qfromAxisAngle, qfromDeviceOrientation, qmul, qrotate } from '../../math/quat';
import { DEFAULT_GRID, buildTargets } from '../../capture/grid';
import { type BAMatch, bundleAdjust } from './ba';
import { bundleAdjustProxy } from './ba-proxy';
import { proxyPoint } from '../proxy';

function rng(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
}

/** A room: sphere of radius 3m around the pivot, floor 1.4m below it. */
function scene(offset: Vec3, seed = 7) {
  const rand = rng(seed);
  const W = 768;
  const H = 1024;
  const f = H / 2 / Math.tan(33 * DEG);
  const truth = buildTargets(DEFAULT_GRID).map((t) => qfromDeviceOrientation(-t.yaw, 90 + t.pitch, 0));
  const pts: Vec3[] = [];
  for (let k = 0; k < 4000; k++) {
    const z = 2 * rand() - 1;
    const a = 2 * Math.PI * rand();
    const r = Math.sqrt(1 - z * z);
    const d: Vec3 = [r * Math.cos(a), r * Math.sin(a), z];
    const p = proxyPoint(d, 1.4 / 3);
    pts.push([p[0] * 3, p[1] * 3, p[2] * 3]);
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
  const sensor = truth.map((q) => {
    const ax: Vec3 = [rand() - 0.5, rand() - 0.5, rand() - 0.5];
    return qmul(qfromAxisAngle(ax, 1.5 * DEG * rand()), q);
  });
  return { W, H, f, sensor, matches };
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

function solve(offset: Vec3, seed: number) {
  const { W, H, f, sensor, matches } = scene(offset, seed);
  const rot = bundleAdjust(
    sensor.map((q) => ({ quat: q, width: W, height: H })),
    matches,
    { focal: f, refineFocal: false },
  );
  const px = bundleAdjustProxy(
    sensor.map((q, k) => ({ quat: rot.quats[k]!, sensorQuat: q, width: W, height: H })),
    matches,
    { focal: f },
  );
  return { rot, px };
}

describe('bundleAdjustProxy', () => {
  it('recovers lens offset and floor height in a room', () => {
    const { rot, px } = solve([0, 0.1, -0.25], 7); // 25cm forward, 10cm up
    expect(median(rot.residualsDeg)).toBeGreaterThan(0.2);
    expect(median(px.residualsDeg)).toBeLessThan(0.02);
    // Only ratios are observable (the floor prior sets the scale).
    const R = px.radiusM;
    expect(px.floorM! / R).toBeCloseTo(1.4 / 3, 2);
    expect(px.offset[1] / R).toBeCloseTo(0.1 / 3, 2);
    expect(px.offset[2] / R).toBeCloseTo(-0.25 / 3, 2);
    expect(px.dataCost).toBeLessThan(0.1 * px.initialDataCost);
  });

  it('finds no meaningful offset for a pure rotation', () => {
    const { px } = solve([0, 0, 0], 11);
    expect(Math.hypot(...px.offset)).toBeLessThan(0.01);
    expect(px.dataCost).toBeGreaterThan(0.98 * px.initialDataCost);
  });
});
