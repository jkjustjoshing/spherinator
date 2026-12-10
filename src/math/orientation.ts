/**
 * Conventions shared by capture and stitching.
 *
 * WORLD frame: right-handed, +Z up (gravity), +Y = "forward" (the direction
 * the camera faced when the session's yaw was zeroed), +X = right of that.
 *
 * CAMERA frame (OpenGL style): +X right in the image, +Y up in the image,
 * camera looks down -Z. In portrait hold on a phone this is exactly the W3C
 * device frame for the rear camera, so device quaternion == camera quaternion.
 *
 * A pose quaternion maps camera-frame vectors into the world frame.
 *
 * yaw: degrees clockwise (seen from above) from +Y toward +X.
 * pitch: degrees above the horizon.
 */
import {
  DEG,
  type Quat,
  type Vec3,
  cross3,
  dot3,
  len3,
  normalize3,
  qconj,
  qfromAxisAngle,
  qmul,
  qrotate,
  scale3,
  sub3,
} from './quat';

export const CAMERA_FORWARD: Vec3 = [0, 0, -1];
export const CAMERA_UP: Vec3 = [0, 1, 0];
export const WORLD_UP: Vec3 = [0, 0, 1];

export function forwardOf(q: Quat): Vec3 {
  return qrotate(q, CAMERA_FORWARD);
}

export function upOf(q: Quat): Vec3 {
  return qrotate(q, CAMERA_UP);
}

export function dirFromYawPitch(yawDeg: number, pitchDeg: number): Vec3 {
  const y = yawDeg * DEG;
  const p = pitchDeg * DEG;
  return [Math.sin(y) * Math.cos(p), Math.cos(y) * Math.cos(p), Math.sin(p)];
}

export function yawPitchFromDir(d: Vec3): { yaw: number; pitch: number } {
  const n = normalize3(d);
  let yaw = Math.atan2(n[0], n[1]) / DEG;
  if (yaw < 0) yaw += 360;
  const pitch = Math.asin(Math.max(-1, Math.min(1, n[2]))) / DEG;
  return { yaw, pitch };
}

/**
 * Roll in degrees: rotation of the image about the view axis relative to
 * "level" (image up as close as possible to world up). 0 = level portrait.
 * Returns null near zenith/nadir where level is undefined.
 */
export function rollOf(q: Quat): number | null {
  const f = forwardOf(q);
  const u = upOf(q);
  const ideal = sub3(WORLD_UP, scale3(f, dot3(WORLD_UP, f)));
  if (len3(ideal) < 0.2) return null;
  const n = normalize3(ideal);
  return Math.atan2(dot3(cross3(n, u), f), dot3(n, u)) / DEG;
}

/**
 * Quaternion that, pre-multiplied onto `q`, rotates the world about +Z so
 * the camera's heading becomes yaw 0 (+Y).
 */
export function yawZeroing(q: Quat): Quat {
  const f = forwardOf(q);
  let h: Vec3 = [f[0], f[1], 0];
  if (len3(h) < 0.2) {
    // Looking nearly straight up/down: use the image-up direction instead.
    const u = upOf(q);
    h = f[2] < 0 ? [u[0], u[1], 0] : [-u[0], -u[1], 0];
  }
  const yaw = Math.atan2(h[0], h[1]);
  return qfromAxisAngle(WORLD_UP, yaw);
}

/** World direction → camera-frame vector for pose `q`. */
export function worldToCamera(q: Quat, d: Vec3): Vec3 {
  return qrotate(qconj(q), d);
}

/** Apply a world-frame correction `w` to a pose. */
export function applyWorld(w: Quat, q: Quat): Quat {
  return qmul(w, q);
}

/**
 * Project a camera-frame vector to pixel coords for a pinhole camera with
 * focal length `f` px, principal point at (cx, cy), image y pointing down.
 * Returns null if the point is behind the camera.
 */
export function projectPinhole(
  c: Vec3,
  f: number,
  cx: number,
  cy: number,
): { x: number; y: number } | null {
  if (c[2] >= -1e-6) return null;
  const z = -c[2];
  return { x: cx + (f * c[0]) / z, y: cy - (f * c[1]) / z };
}

/** Focal length in px from a field of view (degrees) spanning `extentPx`. */
export function focalFromFov(fovDeg: number, extentPx: number): number {
  return extentPx / 2 / Math.tan((fovDeg * DEG) / 2);
}
