import { describe, expect, it } from 'vitest';
import { findGaps } from './gaps';
import { DEFAULT_GRID, buildTargets } from '../capture/grid';
import type { StitchOutput } from './types';

function output(covered: (yaw: number, pitch: number) => boolean): StitchOutput {
  const width = 720;
  const height = 360;
  const stats = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const yaw = ((x + 0.5) / width - 0.5) * 360;
      const pitch = (0.5 - (y + 0.5) / height) * 180;
      stats[(y * width + x) * 4] = covered(yaw, pitch) ? 255 : 0;
    }
  return { width, height, rgba: new Uint8ClampedArray(0), stats, ms: 0 };
}

describe('findGaps', () => {
  const targets = buildTargets(DEFAULT_GRID);

  it('no gaps when fully covered', () => {
    expect(findGaps(output(() => true), targets)).toEqual([]);
  });

  it('missing zenith maps to the zenith target', () => {
    const gaps = findGaps(output((_, p) => p < 75), targets);
    expect(gaps.map((g) => g.target.id)).toEqual(['p+90_y000']);
  });

  it('missing patch on the horizon maps to the nearest equator target', () => {
    const gaps = findGaps(output((y, p) => !(Math.abs(y - 90) < 10 && Math.abs(p) < 10)), targets);
    expect(gaps.map((g) => g.target.id)).toEqual(['p+00_y090']);
  });
});
