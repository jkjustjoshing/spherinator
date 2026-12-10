import { describe, expect, it } from 'vitest';
import { DEFAULT_GRID } from '../capture/grid';
import { coverageText, displayName, fileSlug, formatDate, mapsUrl, qualityOf } from './names';

const t = new Date(2026, 11, 10, 15, 42).getTime();

describe('displayName', () => {
  it('prefers the user name, then place, then capture time', () => {
    const place = { label: 'Mission, San Francisco', lat: 0, lon: 0, fetchedAt: 0 };
    expect(displayName({ name: 'Rooftop', place, capturedAt: t, createdAt: 0 })).toBe('Rooftop');
    expect(displayName({ name: '  ', place, capturedAt: t, createdAt: 0 })).toBe('Mission, San Francisco');
    expect(displayName({ capturedAt: t, createdAt: 0 })).toBe(formatDate(t));
  });
});

describe('fileSlug', () => {
  it('slugifies the name and appends the capture time', () => {
    expect(fileSlug({ name: 'Café Rooftop!', capturedAt: t, createdAt: 0 })).toBe('cafe-rooftop-20261210-1542');
    expect(fileSlug({ capturedAt: t, createdAt: 0 })).toBe('spherinator-20261210-1542');
  });
});

describe('quality and coverage', () => {
  it('is preview until refined', () => {
    expect(qualityOf({ status: 'capturing' })).toBe('preview');
    expect(qualityOf({ status: 'captured' })).toBe('preview');
    expect(qualityOf({ status: 'stitched' })).toBe('full');
  });
  it('describes missing photos', () => {
    expect(coverageText({ grid: DEFAULT_GRID, frameCount: 12 })).toBe('12 of 30 photos');
    expect(coverageText({ grid: DEFAULT_GRID, frameCount: 30 })).toBeNull();
  });
});

describe('mapsUrl', () => {
  it('builds an Apple Maps link', () => {
    expect(mapsUrl(37.7749, -122.4194, 'SF')).toBe('https://maps.apple.com/?ll=37.774900,-122.419400&q=SF');
  });
});
