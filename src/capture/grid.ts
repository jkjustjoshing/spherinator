import type { Vec3 } from '../math/quat';
import { dirFromYawPitch } from '../math/orientation';

export interface RingConfig {
  pitch: number;
  count: number;
  /** Yaw of the first target in the ring, degrees. */
  yawOffset?: number;
}

export interface GridConfig {
  /** Rings in guided capture order. */
  rings: RingConfig[];
}

/** Portrait hold, ~67°×53° FOV: 12 @ 0°, 8 @ ±45°, zenith, nadir = 30 frames. */
export const DEFAULT_GRID: GridConfig = {
  rings: [
    { pitch: 0, count: 12 },
    { pitch: 45, count: 8 },
    { pitch: -45, count: 8 },
    { pitch: 90, count: 1 },
    { pitch: -90, count: 1 },
  ],
};

export interface Target {
  /** Stable id, e.g. "p+45_y090". Used for filenames. */
  id: string;
  ring: number;
  yaw: number;
  pitch: number;
  dir: Vec3;
}

export function targetId(pitch: number, yaw: number): string {
  const p = (pitch >= 0 ? '+' : '-') + String(Math.abs(pitch)).padStart(2, '0');
  return `p${p}_y${String(Math.round(yaw)).padStart(3, '0')}`;
}

export function buildTargets(grid: GridConfig): Target[] {
  const out: Target[] = [];
  grid.rings.forEach((r, ring) => {
    for (let i = 0; i < r.count; i++) {
      const yaw = ((r.yawOffset ?? 0) + (360 / r.count) * i) % 360;
      out.push({ id: targetId(r.pitch, yaw), ring, yaw, pitch: r.pitch, dir: dirFromYawPitch(yaw, r.pitch) });
    }
  });
  return out;
}
