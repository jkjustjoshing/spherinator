/**
 * Minimal EXIF (APP1) writer: capture time and GPS, so Photos / Google Photos
 * place a shared sphere on the map and timeline. Little-endian TIFF with
 * IFD0 → Exif IFD (DateTimeOriginal, OffsetTimeOriginal) and GPS IFD.
 */
import type { GeoFix } from '../storage/db';

const BYTE = 1;
const ASCII = 2;
const LONG = 4;
const RATIONAL = 5;
const TYPE_SIZE: Record<number, number> = { [BYTE]: 1, [ASCII]: 1, 3: 2, [LONG]: 4, [RATIONAL]: 8 };

interface Entry {
  tag: number;
  type: number;
  /** BYTE/LONG: numbers; ASCII: string (NUL added); RATIONAL: [num, den] pairs. */
  value: number[] | string | [number, number][];
}

export interface ExifInput {
  /** Wall-clock ms; written as local time plus its UTC offset. */
  capturedAt: number;
  location?: GeoFix | null;
}

function pad2(n: number) {
  return String(n).padStart(2, '0');
}

export function exifDateTime(t: number): { dateTime: string; offset: string } {
  const d = new Date(t);
  const dateTime = `${d.getFullYear()}:${pad2(d.getMonth() + 1)}:${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
  const off = -d.getTimezoneOffset();
  const offset = `${off >= 0 ? '+' : '-'}${pad2(Math.floor(Math.abs(off) / 60))}:${pad2(Math.abs(off) % 60)}`;
  return { dateTime, offset };
}

/** Decimal degrees → [deg, min, sec] rationals. */
export function toDms(deg: number): [number, number][] {
  const a = Math.abs(deg);
  const d = Math.floor(a);
  const mFloat = (a - d) * 60;
  const m = Math.floor(mFloat);
  const s = Math.round((mFloat - m) * 60 * 10_000);
  return [
    [d, 1],
    [m, 1],
    [s, 10_000],
  ];
}

function rational(x: number, den = 100): [number, number] {
  return [Math.round(Math.abs(x) * den), den];
}

function entryBytes(e: Entry): Uint8Array {
  const size = TYPE_SIZE[e.type]!;
  if (e.type === ASCII) {
    const s = new TextEncoder().encode(`${e.value as string}\0`);
    return s;
  }
  const vals = e.value as number[] | [number, number][];
  const out = new Uint8Array(vals.length * size);
  const dv = new DataView(out.buffer);
  vals.forEach((v, i) => {
    if (e.type === BYTE) dv.setUint8(i, v as number);
    else if (e.type === LONG) dv.setUint32(i * 4, v as number, true);
    else if (e.type === RATIONAL) {
      const [n, d] = v as [number, number];
      dv.setUint32(i * 8, n, true);
      dv.setUint32(i * 8 + 4, d, true);
    }
  });
  return out;
}

function ifdSize(entries: Entry[]): number {
  let data = 0;
  for (const e of entries) {
    const n = entryBytes(e).length;
    if (n > 4) data += n + (n & 1);
  }
  return 2 + 12 * entries.length + 4 + data;
}

function writeIfd(buf: DataView, bytes: Uint8Array, at: number, entries: Entry[]): void {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  buf.setUint16(at, sorted.length, true);
  let data = at + 2 + 12 * sorted.length + 4;
  sorted.forEach((e, i) => {
    const p = at + 2 + 12 * i;
    const v = entryBytes(e);
    buf.setUint16(p, e.tag, true);
    buf.setUint16(p + 2, e.type, true);
    buf.setUint32(p + 4, v.length / TYPE_SIZE[e.type]!, true);
    if (v.length <= 4) bytes.set(v, p + 8);
    else {
      buf.setUint32(p + 8, data, true);
      bytes.set(v, data);
      data += v.length + (v.length & 1);
    }
  });
  buf.setUint32(at + 2 + 12 * sorted.length, 0, true); // no next IFD
}

/** TIFF body of an EXIF segment (without the "Exif\0\0" header). */
export function buildExifTiff(input: ExifInput): Uint8Array {
  const { dateTime, offset } = exifDateTime(input.capturedAt);
  const exif: Entry[] = [
    { tag: 0x9003, type: ASCII, value: dateTime }, // DateTimeOriginal
    { tag: 0x9011, type: ASCII, value: offset }, // OffsetTimeOriginal
  ];
  const loc = input.location;
  const gps: Entry[] = loc
    ? [
        { tag: 0x0000, type: BYTE, value: [2, 3, 0, 0] }, // GPSVersionID
        { tag: 0x0001, type: ASCII, value: loc.lat >= 0 ? 'N' : 'S' },
        { tag: 0x0002, type: RATIONAL, value: toDms(loc.lat) },
        { tag: 0x0003, type: ASCII, value: loc.lon >= 0 ? 'E' : 'W' },
        { tag: 0x0004, type: RATIONAL, value: toDms(loc.lon) },
        ...(loc.altitude != null
          ? [
              { tag: 0x0005, type: BYTE, value: [loc.altitude >= 0 ? 0 : 1] }, // AltitudeRef
              { tag: 0x0006, type: RATIONAL, value: [rational(loc.altitude)] },
            ]
          : []),
        { tag: 0x001f, type: RATIONAL, value: [rational(loc.accuracy)] }, // GPSHPositioningError
      ]
    : [];

  // IFD0 holds only the sub-IFD pointers (placeholders sized now, filled below).
  const ifd0: Entry[] = [
    { tag: 0x0132, type: ASCII, value: dateTime }, // DateTime
    { tag: 0x8769, type: LONG, value: [0] },
    ...(gps.length ? [{ tag: 0x8825, type: LONG, value: [0] }] : []),
  ];
  const ifd0At = 8;
  const exifAt = ifd0At + ifdSize(ifd0);
  const gpsAt = exifAt + ifdSize(exif);
  ifd0[1]!.value = [exifAt];
  if (gps.length) ifd0[2]!.value = [gpsAt];
  const total = gpsAt + (gps.length ? ifdSize(gps) : 0);

  const bytes = new Uint8Array(total);
  const dv = new DataView(bytes.buffer);
  bytes.set([0x49, 0x49, 0x2a, 0x00], 0); // "II", 42
  dv.setUint32(4, ifd0At, true);
  writeIfd(dv, bytes, ifd0At, ifd0);
  writeIfd(dv, bytes, exifAt, exif);
  if (gps.length) writeIfd(dv, bytes, gpsAt, gps);
  return bytes;
}

/** Returns a new JPEG with an EXIF APP1 segment after SOI (and APP0/JFIF if present). */
export function injectExif(jpeg: Uint8Array, input: ExifInput): Uint8Array {
  if (jpeg[0] !== 0xff || jpeg[1] !== 0xd8) throw new Error('not a JPEG');
  const tiff = buildExifTiff(input);
  const header = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif\0\0"
  const segLen = 2 + header.length + tiff.length;
  let at = 2;
  if (jpeg[2] === 0xff && jpeg[3] === 0xe0) at = 4 + ((jpeg[4]! << 8) | jpeg[5]!);
  const out = new Uint8Array(jpeg.length + 2 + segLen);
  out.set(jpeg.subarray(0, at), 0);
  out.set([0xff, 0xe1, segLen >> 8, segLen & 0xff, ...header], at);
  out.set(tiff, at + 4 + header.length);
  out.set(jpeg.subarray(at), at + 2 + segLen);
  return out;
}
