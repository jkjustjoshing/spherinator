import { describe, expect, it } from 'vitest';
import { FlowGraph } from './maxflow';
import { computeSeams, packSeams, type SeamFrame, unpackSeams } from './seams';
import { DEG, qfromAxisAngle, qmul } from '../math/quat';
import { dirFromYawPitch } from '../math/orientation';
import { equirectFromDir } from './equirect';

describe('FlowGraph', () => {
  it('finds the max flow of a textbook graph', () => {
    // CLRS 26.1: max flow 23.
    const g = new FlowGraph(6);
    const E: [number, number, number][] = [
      [0, 1, 16], [0, 2, 13], [1, 3, 12], [2, 1, 4], [2, 4, 14],
      [3, 2, 9], [3, 5, 20], [4, 3, 7], [4, 5, 4],
    ];
    for (const [u, v, c] of E) g.addEdge(u, v, c);
    expect(g.maxflow(0, 5)).toBeCloseTo(23, 9);
    const s = g.sourceSide(0);
    expect(s[0]).toBe(1);
    expect(s[5]).toBe(0);
  });

  it('handles a grid without stack blowups', () => {
    const n = 200;
    const g = new FlowGraph(n * n + 2);
    const S = n * n;
    const T = S + 1;
    for (let y = 0; y < n; y++)
      for (let x = 0; x < n; x++) {
        const p = y * n + x;
        if (x + 1 < n) g.addEdge(p, p + 1, 1, 1);
        if (y + 1 < n) g.addEdge(p, p + n, 1, 1);
        if (x === 0) g.addEdge(S, p, 10);
        if (x === n - 1) g.addEdge(p, T, 10);
      }
    expect(g.maxflow(S, T)).toBeCloseTo(n, 6);
  });
});

/**
 * Two frames looking at yaw ±15° (overlap around yaw 0). Both see a flat gray
 * world, except frame B also sees a dark "object" (something that moved, or
 * parallax) at yaw −3°..+3°. A cut should give that region to frame A, which
 * sees it as gray like its surroundings... i.e. the seam must not cut through
 * the disagreement; feather would ghost it.
 */
function frame(yawDeg: number, withObject: boolean): SeamFrame {
  const w = 120;
  const h = 160;
  const focalPx = h / 2 / Math.tan(33 * DEG);
  // Portrait camera looking at the horizon, yawed: rotate about +X by 90° (look forward), then yaw.
  const look = qfromAxisAngle([1, 0, 0], 90 * DEG);
  const quat = qmul(qfromAxisAngle([0, 0, 1], -yawDeg * DEG), look);
  const pixels = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      // Column x of a camera yawed by yawDeg sees world yaw ≈ yawDeg + atan((x−w/2)/f).
      const yaw = yawDeg + Math.atan((x + 0.5 - w / 2) / focalPx) / DEG;
      const dark = withObject && Math.abs(yaw) < 3;
      const v = dark ? 20 : 128 + 10 * Math.sin(yaw); // mild texture
      const i = (y * w + x) * 4;
      pixels[i] = pixels[i + 1] = pixels[i + 2] = v;
      pixels[i + 3] = 255;
    }
  return { pixels, width: w, height: h, quat, focalPx };
}

describe('computeSeams', () => {
  it('routes the seam around content that differs between frames', () => {
    const A = frame(-15, false);
    const B = frame(15, true);
    // Sanity: the convention puts frame B's center at yaw +15.
    const c = equirectFromDir(dirFromYawPitch(15, 0));
    const r = computeSeams([A, B], { gridWidth: 360 });
    const lab = (yaw: number) => {
      const { u, v } = equirectFromDir(dirFromYawPitch(yaw, 0));
      return r.labels[Math.floor(v * r.height) * r.width + Math.floor(u * r.width)];
    };
    expect(lab(15)).toBe(1);
    expect(Math.abs(c.u - (15 / 360 + 0.5))).toBeLessThan(1e-9);
    expect(lab(-15)).toBe(0);
    // The object (yaw −3..3) must come from one frame only: B (it's in B's image)
    // or A, but not split, and the seam must not run through it.
    const inside = [-2, -1, 0, 1, 2].map(lab);
    expect(new Set(inside).size).toBe(1);
    expect(r.stats.seamDiff).toBeLessThan(r.stats.seamDiffInit);
    expect(r.stats.energy).toBeLessThanOrEqual(r.stats.energyInit);
    // Masks are a partition of unity where covered (before blur edges).
    const m0 = r.mask(0);
    const m1 = r.mask(1);
    const { u, v } = equirectFromDir(dirFromYawPitch(-15, 0));
    const p = Math.floor(v * r.height) * r.width + Math.floor(u * r.width);
    expect(m0[p]! + m1[p]!).toBe(255);
  });

  it('packs and unpacks masks for transfer from a worker', () => {
    const r = computeSeams([frame(-15, false), frame(15, true)], { gridWidth: 360 });
    const u = unpackSeams(structuredClone(packSeams(r, 2)));
    expect(u.labels).toEqual(r.labels);
    expect(Array.from(u.mask(0))).toEqual(Array.from(r.mask(0)));
    expect(Array.from(u.mask(1))).toEqual(Array.from(r.mask(1)));
  });
});
