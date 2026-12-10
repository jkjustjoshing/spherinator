import { describe, expect, it } from 'vitest';
import { placeLabel, reverseGeocode } from './geo';

describe('placeLabel', () => {
  it('uses "Neighborhood, City" when the locality differs from the city', () => {
    expect(placeLabel({ locality: 'Mission District', city: 'San Francisco', principalSubdivision: 'California' })).toBe(
      'Mission District, San Francisco',
    );
  });
  it('falls back to "City, Region"', () => {
    expect(placeLabel({ locality: 'Boulder', city: 'Boulder', principalSubdivision: 'Colorado' })).toBe('Boulder, Colorado');
    expect(placeLabel({ city: '', locality: 'Tiny Town', countryName: 'Iceland' })).toBe('Tiny Town, Iceland');
  });
  it('returns null with nothing usable', () => {
    expect(placeLabel({})).toBeNull();
  });
});

describe('reverseGeocode', () => {
  it('returns a place keyed to the coordinates', async () => {
    let url = '';
    const fetchFn = (async (u: string) => {
      url = u;
      return new Response(JSON.stringify({ locality: 'Soho', city: 'London', principalSubdivision: 'England' }));
    }) as typeof fetch;
    const p = await reverseGeocode(51.5136, -0.1365, fetchFn);
    expect(url).toContain('latitude=51.51360&longitude=-0.13650');
    expect(p).toMatchObject({ label: 'Soho, London', lat: 51.5136, lon: -0.1365 });
  });
  it('returns null on failure', async () => {
    const fetchFn = (async () => {
      throw new Error('offline');
    }) as typeof fetch;
    expect(await reverseGeocode(0, 0, fetchFn)).toBeNull();
  });
});
