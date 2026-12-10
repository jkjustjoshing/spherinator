import { DEG, angleBetween3 } from '../math/quat';
import { dirFromYawPitch } from '../math/orientation';
import type { Target } from '../capture/grid';
import type { StitchOutput } from './types';

export interface Gap {
  yaw: number;
  pitch: number;
  /** Uncovered fraction of the cell. */
  missing: number;
  /** Nearest grid target: retaking it should fill the gap. */
  target: Target;
}

/**
 * Find uncovered regions on a coarse yaw/pitch grid and map each to the
 * nearest grid target (one gap per target, the worst cell wins).
 */
export function findGaps(out: StitchOutput, targets: readonly Target[], cellDeg = 10, minMissing = 0.25): Gap[] {
  const cols = Math.round(360 / cellDeg);
  const rows = Math.round(180 / cellDeg);
  const miss = new Float64Array(cols * rows);
  const tot = new Float64Array(cols * rows);
  const step = Math.max(1, Math.floor(out.width / 1024));
  for (let y = 0; y < out.height; y += step) {
    const r = Math.min(rows - 1, Math.floor((y / out.height) * rows));
    for (let x = 0; x < out.width; x += step) {
      const c = Math.min(cols - 1, Math.floor((x / out.width) * cols));
      tot[r * cols + c]! += 1;
      if (!out.stats[(y * out.width + x) * 4]) miss[r * cols + c]! += 1;
    }
  }
  const best = new Map<string, Gap>();
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const m = tot[i] ? miss[i]! / tot[i]! : 0;
      if (m < minMissing) continue;
      const yaw = ((c + 0.5) / cols - 0.5) * 360;
      const pitch = (0.5 - (r + 0.5) / rows) * 180;
      const d = dirFromYawPitch(yaw, pitch);
      let target = targets[0]!;
      let bestA = Infinity;
      for (const t of targets) {
        const a = angleBetween3(d, t.dir) / DEG;
        if (a < bestA) {
          bestA = a;
          target = t;
        }
      }
      const prev = best.get(target.id);
      if (!prev || m > prev.missing) best.set(target.id, { yaw, pitch, missing: m, target });
    }
  }
  return [...best.values()];
}
