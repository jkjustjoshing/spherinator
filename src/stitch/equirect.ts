/**
 * Equirectangular convention (shared by stitcher, harness and synthetic fixtures):
 *
 *   u ∈ [0, 1) left→right: yaw = (u − 0.5) · 360°  (image center = yaw 0 = forward)
 *   v ∈ [0, 1] top→bottom: pitch = (0.5 − v) · 180°
 *
 * Seen from inside the sphere, moving right in the image turns right
 * (clockwise from above), matching standard 360° viewers.
 */
import type { Vec3 } from '../math/quat';
import { DEG } from '../math/quat';

export function dirFromEquirect(u: number, v: number): Vec3 {
  const yaw = (u - 0.5) * 2 * Math.PI;
  const pitch = (0.5 - v) * Math.PI;
  const cp = Math.cos(pitch);
  return [Math.sin(yaw) * cp, Math.cos(yaw) * cp, Math.sin(pitch)];
}

export function equirectFromDir(d: Vec3): { u: number; v: number } {
  const yaw = Math.atan2(d[0], d[1]);
  const pitch = Math.asin(Math.max(-1, Math.min(1, d[2] / Math.hypot(d[0], d[1], d[2]))));
  return { u: yaw / (2 * Math.PI) + 0.5, v: 0.5 - pitch / Math.PI };
}

export function equirectFromYawPitch(yawDeg: number, pitchDeg: number): { u: number; v: number } {
  let u = (yawDeg * DEG) / (2 * Math.PI) + 0.5;
  u -= Math.floor(u);
  return { u, v: 0.5 - pitchDeg / 180 };
}
