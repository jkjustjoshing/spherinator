import { describe, expect, it } from 'vitest';
import { DEFAULT_GRID, buildTargets, targetId } from './grid';

describe('grid', () => {
  it('default grid has 30 unique targets', () => {
    const t = buildTargets(DEFAULT_GRID);
    expect(t).toHaveLength(30);
    expect(new Set(t.map((x) => x.id)).size).toBe(30);
  });

  it('equator first, poles last (guided order)', () => {
    const t = buildTargets(DEFAULT_GRID);
    expect(t[0]!.pitch).toBe(0);
    expect(t.at(-1)!.pitch).toBe(-90);
  });

  it('ids are filename-safe and sortable', () => {
    expect(targetId(-45, 90)).toBe('p-45_y090');
    expect(targetId(0, 0)).toBe('p+00_y000');
  });
});
