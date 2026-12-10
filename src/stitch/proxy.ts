/**
 * Scene proxy: the surface every output direction is assumed to hit, used
 * when the lens moves between shots (camera centers ≠ the pivot).
 *
 * Units: the proxy sphere's radius is 1, centered on the pivot (world
 * frame); camera origins, the eye and the floor are in those units. The
 * floor is the plane z = −floor (below the pivot).
 *
 * The panorama is drawn as seen from `eye` (the average lens position, i.e.
 * where the photographer's phone was), not from the pivot: from the pivot
 * near objects would be magnified and anything off the proxy warped. An
 * output direction d is the ray eye + s·d; it hits the proxy where it leaves
 * the sphere or meets the floor, whichever comes first. Each frame then
 * samples that point from its own camera center.
 *
 * Indoors that puts legs, chair bases and carpet where they are; outdoors
 * it's the ground; above the horizon everything stays on the sphere.
 */
import type { Vec3 } from '../math/quat';

export interface Proxy {
  /** This frame's camera center (world frame, proxy units). */
  origin?: Vec3;
  /** Floor depth below the pivot (proxy units); omit for sphere only. */
  floor?: number;
  /** Viewpoint of the output panorama (proxy units); default the pivot. */
  eye?: Vec3;
}

/** Point where the ray e + s·d (d unit) leaves the proxy. */
export function proxyPoint(d: Vec3, floor: number | undefined, e: Vec3 = [0, 0, 0]): Vec3 {
  const k = e[0] * d[0] + e[1] * d[1] + e[2] * d[2];
  const ee = e[0] * e[0] + e[1] * e[1] + e[2] * e[2];
  let s = -k + Math.sqrt(Math.max(0, k * k - ee + 1));
  if (floor !== undefined && d[2] < -1e-9) {
    const sf = (-floor - e[2]) / d[2];
    if (sf > 0 && sf < s) s = sf;
  }
  return [e[0] + s * d[0], e[1] + s * d[1], e[2] + s * d[2]];
}

/** Direction from a frame's camera center to the proxy point seen along d. */
export function viewDir(d: Vec3, p: Proxy): Vec3 {
  const o = p.origin;
  if (!o) return d; // pure rotation: the proxy doesn't matter
  const x = proxyPoint(d, p.floor, p.eye);
  return [x[0] - o[0], x[1] - o[1], x[2] - o[2]];
}

/** GLSL version of viewDir (floorDepth ≤ 0 = no floor). */
export const VIEW_DIR_GLSL = `
vec3 viewDir(vec3 d, vec3 origin, float floorDepth, vec3 eye) {
  float k = dot(eye, d);
  float s = -k + sqrt(max(0.0, k * k - dot(eye, eye) + 1.0));
  if (floorDepth > 0.0 && d.z < -1e-6) {
    float sf = (-floorDepth - eye.z) / d.z;
    if (sf > 0.0 && sf < s) s = sf;
  }
  return eye + s * d - origin;
}
`;
