import { describe, expect, it } from 'vitest';
import jpeg from 'jpeg-js';
import { injectGPano } from './gpano';
import { exifDateTime, injectExif, toDms } from './exif';

/** Read IFD entries (tag → raw value) from a little-endian TIFF. */
function readIfd(tiff: DataView, at: number) {
  const n = tiff.getUint16(at, true);
  const out = new Map<number, { type: number; count: number; valueAt: number }>();
  for (let i = 0; i < n; i++) {
    const p = at + 2 + 12 * i;
    const type = tiff.getUint16(p + 2, true);
    const count = tiff.getUint32(p + 4, true);
    const size = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8 }[type as 1]! * count;
    out.set(tiff.getUint16(p, true), { type, count, valueAt: size <= 4 ? p + 8 : tiff.getUint32(p + 8, true) });
  }
  return out;
}

function ascii(tiff: DataView, e: { count: number; valueAt: number }) {
  return new TextDecoder().decode(new Uint8Array(tiff.buffer, tiff.byteOffset + e.valueAt, e.count - 1));
}

function rationals(tiff: DataView, e: { count: number; valueAt: number }) {
  return Array.from({ length: e.count }, (_, i) => tiff.getUint32(e.valueAt + 8 * i, true) / tiff.getUint32(e.valueAt + 8 * i + 4, true));
}

function sampleJpeg() {
  const w = 64;
  const h = 32;
  return new Uint8Array(jpeg.encode({ width: w, height: h, data: Buffer.from(new Uint8Array(w * h * 4).fill(90)) }, 80).data);
}

describe('toDms', () => {
  it('splits decimal degrees', () => {
    const [d, m, s] = toDms(-122.4194).map(([n, den]) => n / den);
    expect(d).toBe(122);
    expect(m).toBe(25);
    expect(s).toBeCloseTo(9.84, 3);
  });
});

describe('injectExif', () => {
  it('writes DateTimeOriginal and GPS, keeps GPano and decodability', () => {
    const at = new Date(2026, 11, 10, 15, 42, 7).getTime();
    const src = injectGPano(sampleJpeg(), 64, 32);
    const out = injectExif(src, {
      capturedAt: at,
      location: { lat: 37.7749, lon: -122.4194, accuracy: 8.5, altitude: 16.2, at },
    });
    expect(jpeg.decode(out).width).toBe(64);
    expect(new TextDecoder().decode(out)).toContain('GPano:ProjectionType="equirectangular"');

    // EXIF APP1 comes after APP0 and before the XMP APP1.
    const app0Len = (out[4]! << 8) | out[5]!;
    const seg = 4 + app0Len;
    expect([out[seg], out[seg + 1]]).toEqual([0xff, 0xe1]);
    expect(new TextDecoder().decode(out.subarray(seg + 4, seg + 8))).toBe('Exif');

    const tiff = new DataView(out.buffer, out.byteOffset + seg + 10);
    expect(tiff.getUint16(0, true)).toBe(0x4949);
    const ifd0 = readIfd(tiff, tiff.getUint32(4, true));
    const exif = readIfd(tiff, tiff.getUint32(ifd0.get(0x8769)!.valueAt, true));
    expect(ascii(tiff, exif.get(0x9003)!)).toBe('2026:12:10 15:42:07');
    expect(ascii(tiff, exif.get(0x9011)!)).toBe(exifDateTime(at).offset);

    const gps = readIfd(tiff, tiff.getUint32(ifd0.get(0x8825)!.valueAt, true));
    expect(ascii(tiff, gps.get(0x0001)!)).toBe('N');
    expect(ascii(tiff, gps.get(0x0003)!)).toBe('W');
    const [d, m, s] = rationals(tiff, gps.get(0x0002)!);
    expect(d! + m! / 60 + s! / 3600).toBeCloseTo(37.7749, 5);
    expect(rationals(tiff, gps.get(0x0006)!)[0]).toBeCloseTo(16.2, 2);
    expect(rationals(tiff, gps.get(0x001f)!)[0]).toBeCloseTo(8.5, 2);
  });

  it('omits the GPS IFD without a location', () => {
    const out = injectExif(sampleJpeg(), { capturedAt: 0 });
    const app0Len = (out[4]! << 8) | out[5]!;
    const tiff = new DataView(out.buffer, out.byteOffset + 4 + app0Len + 10);
    const ifd0 = readIfd(tiff, tiff.getUint32(4, true));
    expect(ifd0.has(0x8825)).toBe(false);
    expect(ifd0.has(0x8769)).toBe(true);
  });
});
