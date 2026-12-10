/**
 * Procedural equirectangular test scene. Deterministic from a seed.
 *
 * Content is defined on the sphere (3D value noise, angular discs/rings),
 * so it has no seam at the yaw wrap and no pinching at the poles, and gives
 * dense texture everywhere for feature matching. Grid lines every 30° of yaw
 * and 15° of pitch make misalignment easy to see.
 */
import { dirFromEquirect } from '../../src/stitch/equirect';
import { DEG, type Vec3 } from '../../src/math/quat';
import { dirFromYawPitch } from '../../src/math/orientation';

export interface Image {
  width: number;
  height: number;
  /** RGBA, 8-bit. */
  data: Uint8ClampedArray;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3(x: number, y: number, z: number, seed: number): number {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + seed * 144665) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function valueNoise3(x: number, y: number, z: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const zi = Math.floor(z);
  const xf = x - xi;
  const yf = y - yi;
  const zf = z - zi;
  const s = (t: number) => t * t * (3 - 2 * t);
  const u = s(xf);
  const v = s(yf);
  const w = s(zf);
  const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
  const c = (dx: number, dy: number, dz: number) => hash3(xi + dx, yi + dy, zi + dz, seed);
  return lerp(
    lerp(lerp(c(0, 0, 0), c(1, 0, 0), u), lerp(c(0, 1, 0), c(1, 1, 0), u), v),
    lerp(lerp(c(0, 0, 1), c(1, 0, 1), u), lerp(c(0, 1, 1), c(1, 1, 1), u), v),
    w,
  );
}

function fbm(d: Vec3, seed: number): number {
  let sum = 0;
  let amp = 0.5;
  let f = 6;
  for (let o = 0; o < 5; o++) {
    sum += amp * valueNoise3(d[0] * f, d[1] * f, d[2] * f, seed + o);
    f *= 2.3;
    amp *= 0.5;
  }
  return sum;
}

interface Disc {
  dir: Vec3;
  cosR: number;
  cosInner: number;
  yaw: number;
  pitch: number;
  rDeg: number;
  color: [number, number, number];
}

export function generateScene(width: number, seed = 1): Image {
  const height = width / 2;
  const data = new Uint8ClampedArray(width * height * 4);
  const rnd = mulberry32(seed);

  // Low-frequency noise on a quarter-res grid (bilinear-upsampled below): the
  // full-res fbm would take minutes; fine detail comes from the discs.
  const nw = width / 4;
  const nh = height / 4;
  const noise = new Float32Array((nw + 1) * (nh + 1));
  for (let y = 0; y <= nh; y++)
    for (let x = 0; x <= nw; x++) noise[y * (nw + 1) + x] = fbm(dirFromEquirect(x / nw, y / nh), seed);
  const noiseAt = (u: number, v: number) => {
    const x = u * nw;
    const y = v * nh;
    const x0 = Math.min(nw - 1, Math.floor(x));
    const y0 = Math.min(nh - 1, Math.floor(y));
    const fx = x - x0;
    const fy = y - y0;
    const g = (xx: number, yy: number) => noise[yy * (nw + 1) + xx]!;
    const top = g(x0, y0) + (g(x0 + 1, y0) - g(x0, y0)) * fx;
    const bot = g(x0, y0 + 1) + (g(x0 + 1, y0 + 1) - g(x0, y0 + 1)) * fx;
    return top + (bot - top) * fy;
  };

  // Base: sky / ground + noise texture + grid.
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    const pitch = (0.5 - v) * 180;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const n = noiseAt(u, v);
      let r: number, g: number, b: number;
      if (pitch >= 0) {
        const t = pitch / 90;
        r = 110 + 60 * t;
        g = 150 + 50 * t;
        b = 210 + 30 * t;
      } else {
        const t = -pitch / 90;
        r = 120 - 40 * t;
        g = 105 + 20 * t;
        b = 70;
      }
      const k = 0.55 + 0.9 * n;
      r *= k;
      g *= k;
      b *= k;
      // Grid: 30° yaw meridians, 15° parallels. Width in degrees of arc.
      const yaw = (u - 0.5) * 360;
      const cp = Math.max(Math.cos(pitch * DEG), 1e-3);
      const dYaw = Math.abs(yaw - 30 * Math.round(yaw / 30));
      const dPitch = Math.abs(pitch - 15 * Math.round(pitch / 15));
      const meridian = Math.abs(pitch) < 75 && dYaw * cp < 0.12;
      const parallel = dPitch < 0.12;
      if (meridian || parallel) {
        r = g = b = 20;
      }
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }

  // Discs and rings of random colors and sizes, drawn on the sphere.
  const discs: Disc[] = [];
  for (let k = 0; k < 2500; k++) {
    const yaw = rnd() * 360;
    const pitch = (Math.asin(rnd() * 2 - 1) * 180) / Math.PI; // uniform on sphere
    const rDeg = 0.25 + Math.pow(rnd(), 3) * 6;
    const ring = rnd() < 0.3;
    discs.push({
      dir: dirFromYawPitch(yaw, pitch),
      cosR: Math.cos(rDeg * DEG),
      cosInner: ring ? Math.cos(rDeg * 0.6 * DEG) : 2,
      yaw,
      pitch,
      rDeg,
      color: [Math.floor(rnd() * 256), Math.floor(rnd() * 256), Math.floor(rnd() * 256)],
    });
  }
  for (const s of discs) {
    const y0 = Math.max(0, Math.floor(((90 - (s.pitch + s.rDeg)) / 180) * height));
    const y1 = Math.min(height - 1, Math.ceil(((90 - (s.pitch - s.rDeg)) / 180) * height));
    const maxLat = Math.min(89.9, Math.abs(s.pitch) + s.rDeg);
    const halfYaw = maxLat >= 89 ? 180 : s.rDeg / Math.cos(maxLat * DEG) + 0.5;
    const span = Math.min(width, Math.ceil((halfYaw / 360) * width * 2) + 2);
    const xc = Math.floor(((s.yaw + 180) / 360) * width); // yaw in [0,360) -> u
    for (let y = y0; y <= y1; y++) {
      const v = (y + 0.5) / height;
      for (let j = -Math.ceil(span / 2); j <= Math.ceil(span / 2); j++) {
        const x = (((xc + j) % width) + width) % width;
        const d = dirFromEquirect((x + 0.5) / width, v);
        const c = d[0] * s.dir[0] + d[1] * s.dir[1] + d[2] * s.dir[2];
        if (c < s.cosR || c > s.cosInner) continue;
        const i = (y * width + x) * 4;
        data[i] = s.color[0];
        data[i + 1] = s.color[1];
        data[i + 2] = s.color[2];
      }
    }
  }
  return { width, height, data };
}
