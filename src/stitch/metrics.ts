/**
 * Stitch quality metrics from StitchOutput.stats. All sphere averages are
 * area-weighted (equirect pixel area ∝ cos(latitude)).
 */
import type { StitchOutput } from './types';

export interface TileScore {
  /** Tile bounds in equirect pixels. */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Mean luma std-dev in overlap pixels, 0..255 units. */
  seam: number;
  /** Fraction of the tile (area-weighted) that is overlap. */
  overlap: number;
}

export interface StitchMetrics {
  /** Fraction of the sphere covered by ≥1 frame. */
  coverage: number;
  /** Fraction of the sphere covered by ≥2 frames. */
  overlap: number;
  /** Uncovered fraction within 20° of zenith / nadir. */
  holeZenith: number;
  holeNadir: number;
  /** Mean luma std-dev across overlapping frames (0..255), before gain compensation. */
  seamErrorRaw: number;
  /** 95th percentile of the same. */
  seamErrorRawP95: number;
  /** Worst tiles by seam error (for crops). */
  worstTiles: TileScore[];
}

/** stats.g = sd × 4 (sd in 0..1 luma) × 255, so sd in 0..255 units = g / 4. */
const G_TO_SD = 1 / 4;

export function computeMetrics(out: StitchOutput, tilesX = 32, tilesY = 16, worst = 6): StitchMetrics {
  const { width: W, height: H, stats } = out;
  let area = 0;
  let covered = 0;
  let overlapA = 0;
  let seamSum = 0;
  let zenA = 0;
  let zenHole = 0;
  let nadA = 0;
  let nadHole = 0;
  const hist = new Float64Array(256);

  const tw = W / tilesX;
  const th = H / tilesY;
  const tSeam = new Float64Array(tilesX * tilesY);
  const tOver = new Float64Array(tilesX * tilesY);
  const tArea = new Float64Array(tilesX * tilesY);

  for (let y = 0; y < H; y++) {
    const lat = (0.5 - (y + 0.5) / H) * 180;
    const wgt = Math.cos((lat * Math.PI) / 180);
    const ty = Math.min(tilesY - 1, Math.floor(y / th));
    for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4;
      const cov = stats[i]! > 0;
      const n = stats[i + 2]!;
      area += wgt;
      const ti = ty * tilesX + Math.min(tilesX - 1, Math.floor(x / tw));
      tArea[ti]! += wgt;
      if (lat > 70) {
        zenA += wgt;
        if (!cov) zenHole += wgt;
      } else if (lat < -70) {
        nadA += wgt;
        if (!cov) nadHole += wgt;
      }
      if (!cov) continue;
      covered += wgt;
      if (n >= 2) {
        const g = stats[i + 1]!;
        overlapA += wgt;
        seamSum += g * wgt;
        hist[g]! += wgt;
        tSeam[ti]! += g * wgt;
        tOver[ti]! += wgt;
      }
    }
  }

  let p95 = 0;
  let acc = 0;
  for (let g = 0; g < 256; g++) {
    acc += hist[g]!;
    if (acc >= 0.95 * overlapA) {
      p95 = g;
      break;
    }
  }

  const tiles: TileScore[] = [];
  for (let ty = 0; ty < tilesY; ty++) {
    for (let tx = 0; tx < tilesX; tx++) {
      const ti = ty * tilesX + tx;
      if (tOver[ti]! < 0.05 * tArea[ti]!) continue;
      tiles.push({
        x: Math.round(tx * tw),
        y: Math.round(ty * th),
        w: Math.round(tw),
        h: Math.round(th),
        seam: (tSeam[ti]! / tOver[ti]!) * G_TO_SD,
        overlap: tOver[ti]! / tArea[ti]!,
      });
    }
  }
  tiles.sort((a, b) => b.seam - a.seam);

  return {
    coverage: covered / area,
    overlap: overlapA / area,
    holeZenith: zenA ? zenHole / zenA : 0,
    holeNadir: nadA ? nadHole / nadA : 0,
    seamErrorRaw: overlapA ? (seamSum / overlapA) * G_TO_SD : 0,
    seamErrorRawP95: p95 * G_TO_SD,
    worstTiles: tiles.slice(0, worst),
  };
}
