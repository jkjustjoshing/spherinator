import { describe, expect, it } from 'vitest';
import { computeGains } from './gain';
import { generateScene, mulberry32 } from '../../harness/synth/scene';
import { renderView } from '../../harness/synth/render';
import { DEFAULT_GRID, buildTargets } from '../capture/grid';
import { qfromDeviceOrientation } from '../math/quat';
import { focalFromFov } from '../math/orientation';

describe('computeGains', () => {
  const scene = generateScene(1024, 5);
  const targets = buildTargets(DEFAULT_GRID);
  const W = 192;
  const H = 256;
  const f = focalFromFov(67.3, H);

  function frames(trueGains: number[]) {
    return targets.map((t, k) => {
      const quat = qfromDeviceOrientation(-t.yaw, 90 + t.pitch, 0);
      const img = renderView(scene, quat, W, H, f, trueGains[k]!);
      return { pixels: img.data, width: W, height: H, quat, focalPx: f };
    });
  }

  it('leaves equal exposures at ~1', () => {
    const g = computeGains(frames(targets.map(() => 1)), { samples: 8000 });
    for (const x of g) for (const c of x) expect(c).toBeCloseTo(1, 1);
  });

  it('equalizes differing exposures', () => {
    const rnd = mulberry32(3);
    const truth = targets.map(() => 0.85 + rnd() * 0.3);
    const g = computeGains(frames(truth), { samples: 8000 });
    // After compensation each frame's effective exposure g_i·t_i should agree.
    const eff = g.map((x, i) => x[1] * truth[i]!);
    const mean = eff.reduce((a, b) => a + b, 0) / eff.length;
    const spread = Math.max(...eff.map((e) => Math.abs(e / mean - 1)));
    const before = Math.max(...truth.map((t) => Math.abs(t / (truth.reduce((a, b) => a + b, 0) / truth.length) - 1)));
    expect(before).toBeGreaterThan(0.1);
    expect(spread).toBeLessThan(0.03);
  });
});
