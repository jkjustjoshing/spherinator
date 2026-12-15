import { describe, expect, it } from 'vitest';
import { CAMERA_LONG_SIDE_FOV_DEG } from '../config';
import { lensFor, recordLensSample } from './lens';

function memoryStorage(): Storage {
  const m = new Map<string, string>();
  return {
    get length() {
      return m.size;
    },
    clear: () => m.clear(),
    getItem: (k) => m.get(k) ?? null,
    key: (i) => [...m.keys()][i] ?? null,
    removeItem: (k) => void m.delete(k),
    setItem: (k, v) => void m.set(k, v),
  };
}

const good = { frames: 30, pairsMatched: 60, reprojMedianDeg: 0.15 };

describe('lens calibration', () => {
  it('starts from the default with a loose prior', () => {
    const lens = lensFor('Back Camera', memoryStorage());
    expect(lens).toEqual({ fovDeg: CAMERA_LONG_SIDE_FOV_DEG, priorFocal: 0.15, samples: 0 });
  });

  it('uses the median of samples and tightens the prior as they accumulate', () => {
    const s = memoryStorage();
    expect(recordLensSample('Back Camera', 74, good, s)).toBe(true);
    expect(lensFor('Back Camera', s)).toMatchObject({ fovDeg: 74, priorFocal: 0.06, samples: 1 });
    recordLensSample('Back Camera', 80, good, s);
    recordLensSample('Back Camera', 73, good, s);
    expect(lensFor('Back Camera', s)).toMatchObject({ fovDeg: 74, priorFocal: 0.02, samples: 3 });
  });

  it('keeps cameras apart, and falls back to the latest one without a label', () => {
    const s = memoryStorage();
    recordLensSample('camera2 0, facing back', 72, good, s, 1);
    recordLensSample('camera2 2, facing back', 70, good, s, 2);
    expect(lensFor('camera2 0, facing back', s).fovDeg).toBe(72);
    expect(lensFor('Other', s).samples).toBe(0);
    expect(lensFor(undefined, s).fovDeg).toBe(70);
  });

  it('rejects weak solves and implausible lenses', () => {
    const s = memoryStorage();
    expect(recordLensSample('c', 70, { ...good, pairsMatched: 8 }, s)).toBe(false);
    expect(recordLensSample('c', 70, { ...good, reprojMedianDeg: 0.8 }, s)).toBe(false);
    expect(recordLensSample('c', 110, good, s)).toBe(false);
    expect(lensFor('c', s).samples).toBe(0);
  });

  it('survives corrupt storage', () => {
    const s = memoryStorage();
    s.setItem('spherinator.lens.v1', '{nope');
    expect(lensFor('c', s).samples).toBe(0);
    expect(recordLensSample('c', 70, good, s)).toBe(true);
  });
});
