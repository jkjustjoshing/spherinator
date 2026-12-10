/**
 * Scene proxy: the surface every output direction is assumed to hit, used
 * when the lens moves between shots (camera centers ≠ the pivot).
 *
 * Units: the proxy sphere's radius is 1 (centered on the pivot, world
 * frame); camera origins and the floor are expressed in those units. The
 * floor is the plane z = −floor (below the pivot). A direction d from the
 * pivot hits the floor before the sphere when −d.z > floor, i.e. the scene
 * point is d · min(1, floor / −d.z).
 *
 * Indoors that puts legs, chair bases and carpet where they are; outdoors
 * it's the ground; above the horizon everything stays on the sphere.
 */
import type { Vec3 } from '../math/quat';

export interface Proxy {
  /** Camera center (world frame, proxy units). */
  origin?: Vec3;
  /** Floor depth below the pivot (proxy units); omit for sphere only. */
  floor?: number;
}

/** Point on the proxy for unit direction d (from the pivot). */
export function proxyPoint(d: Vec3, floor: number | undefined): Vec3 {
  if (floor === undefined || d[2] >= 0) return d;
  const t = Math.min(1, floor / -d[2]);
  return [d[0] * t, d[1] * t, d[2] * t];
}

/** Direction from a frame's camera center to the proxy point of d. */
export function viewDir(d: Vec3, p: Proxy): Vec3 {
  const o = p.origin;
  if (!o) return d; // pure rotation: the proxy doesn't matter
  const x = proxyPoint(d, p.floor);
  return [x[0] - o[0], x[1] - o[1], x[2] - o[2]];
}

/** GLSL version of viewDir (uniforms: origin, floorDepth; floorDepth ≤ 0 = none). */
export const VIEW_DIR_GLSL = `
vec3 viewDir(vec3 d, vec3 origin, float floorDepth) {
  vec3 x = d;
  if (floorDepth > 0.0 && d.z < 0.0) x = d * min(1.0, floorDepth / -d.z);
  return x - origin;
}
`;
