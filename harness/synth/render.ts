import type { Quat } from '../../src/math/quat';
import { qrotate } from '../../src/math/quat';
import { equirectFromDir } from '../../src/stitch/equirect';
import type { Image } from './scene';

/**
 * Render a pinhole view of an equirect image (bilinear sampling).
 * Pixel (i, j) covers [i, i+1]×[j, j+1]; principal point at (w/2, h/2);
 * camera frame per src/math/orientation.ts (+x right, +y up, looks −z).
 */
export function renderView(src: Image, q: Quat, w: number, h: number, f: number, gain = 1): Image {
  const out = new Uint8ClampedArray(w * h * 4);
  const { width: sw, height: sh, data: s } = src;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const cx = (i + 0.5 - w / 2) / f;
      const cy = -(j + 0.5 - h / 2) / f;
      const d = qrotate(q, [cx, cy, -1]);
      const { u, v } = equirectFromDir(d);
      // Continuous source coords, pixel centers at +0.5.
      const x = u * sw - 0.5;
      const y = Math.min(sh - 1, Math.max(0, v * sh - 0.5));
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const fx = x - x0;
      const fy = y - y0;
      const xa = ((x0 % sw) + sw) % sw;
      const xb = (xa + 1) % sw;
      const ya = y0;
      const yb = Math.min(sh - 1, y0 + 1);
      const o = (j * w + i) * 4;
      for (let c = 0; c < 3; c++) {
        const p00 = s[(ya * sw + xa) * 4 + c]!;
        const p10 = s[(ya * sw + xb) * 4 + c]!;
        const p01 = s[(yb * sw + xa) * 4 + c]!;
        const p11 = s[(yb * sw + xb) * 4 + c]!;
        const top = p00 + (p10 - p00) * fx;
        const bot = p01 + (p11 - p01) * fx;
        out[o + c] = (top + (bot - top) * fy) * gain;
      }
      out[o + 3] = 255;
    }
  }
  return { width: w, height: h, data: out };
}

/** Box-downsample by an integer factor. */
export function downsample(src: Image, factor: number): Image {
  const w = Math.floor(src.width / factor);
  const h = Math.floor(src.height / factor);
  const out = new Uint8ClampedArray(w * h * 4);
  const n = factor * factor;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < 4; c++) {
        let sum = 0;
        for (let dy = 0; dy < factor; dy++)
          for (let dx = 0; dx < factor; dx++)
            sum += src.data[((y * factor + dy) * src.width + x * factor + dx) * 4 + c]!;
        out[(y * w + x) * 4 + c] = sum / n;
      }
    }
  }
  return { width: w, height: h, data: out };
}

/** Resize (bilinear) to fit the long side. Used for previews. */
export function resizeLongSide(src: Image, long: number): Image {
  const s = long / Math.max(src.width, src.height);
  const w = Math.round(src.width * s);
  const h = Math.round(src.height * s);
  const out = new Uint8ClampedArray(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const x = Math.min(src.width - 1, Math.max(0, (i + 0.5) / s - 0.5));
      const y = Math.min(src.height - 1, Math.max(0, (j + 0.5) / s - 0.5));
      const x0 = Math.floor(x);
      const y0 = Math.floor(y);
      const x1 = Math.min(src.width - 1, x0 + 1);
      const y1 = Math.min(src.height - 1, y0 + 1);
      const fx = x - x0;
      const fy = y - y0;
      for (let c = 0; c < 4; c++) {
        const g = (xx: number, yy: number) => src.data[(yy * src.width + xx) * 4 + c]!;
        const top = g(x0, y0) + (g(x1, y0) - g(x0, y0)) * fx;
        const bot = g(x0, y1) + (g(x1, y1) - g(x0, y1)) * fx;
        out[(j * w + i) * 4 + c] = top + (bot - top) * fy;
      }
    }
  }
  return { width: w, height: h, data: out };
}
