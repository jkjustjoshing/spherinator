/**
 * Minimal quaternion / vector math.
 *
 * Quaternions are `[x, y, z, w]` (scalar last), unit length, and represent
 * active rotations: `rotate(q, v)` rotates vector `v` by `q`.
 */

export type Vec3 = [number, number, number];
export type Quat = [number, number, number, number];

export const DEG = Math.PI / 180;

export const IDENTITY: Quat = [0, 0, 0, 1];

export function dot3(a: Vec3, b: Vec3): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

export function scale3(a: Vec3, s: number): Vec3 {
  return [a[0] * s, a[1] * s, a[2] * s];
}

export function sub3(a: Vec3, b: Vec3): Vec3 {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function len3(a: Vec3): number {
  return Math.hypot(a[0], a[1], a[2]);
}

export function normalize3(a: Vec3): Vec3 {
  const l = len3(a);
  return l === 0 ? [0, 0, 0] : [a[0] / l, a[1] / l, a[2] / l];
}

/** Angle between two unit vectors, radians. Numerically safe. */
export function angleBetween3(a: Vec3, b: Vec3): number {
  return Math.atan2(len3(cross3(a, b)), dot3(a, b));
}

export function qmul(a: Quat, b: Quat): Quat {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function qconj(q: Quat): Quat {
  return [-q[0], -q[1], -q[2], q[3]];
}

export function qnormalize(q: Quat): Quat {
  const l = Math.hypot(q[0], q[1], q[2], q[3]);
  return l === 0 ? IDENTITY : [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** Rotation of `angle` radians about unit `axis` (right-hand rule). */
export function qfromAxisAngle(axis: Vec3, angle: number): Quat {
  const s = Math.sin(angle / 2);
  const n = normalize3(axis);
  return [n[0] * s, n[1] * s, n[2] * s, Math.cos(angle / 2)];
}

/** Rotate vector `v` by unit quaternion `q`. */
export function qrotate(q: Quat, v: Vec3): Vec3 {
  // v' = v + 2w(u×v) + 2u×(u×v), u = q.xyz
  const u: Vec3 = [q[0], q[1], q[2]];
  const w = q[3];
  const uv = cross3(u, v);
  const uuv = cross3(u, uv);
  return [
    v[0] + 2 * (w * uv[0] + uuv[0]),
    v[1] + 2 * (w * uv[1] + uuv[1]),
    v[2] + 2 * (w * uv[2] + uuv[2]),
  ];
}

/** Smallest angle (radians) of the relative rotation between two orientations. */
export function qangle(a: Quat, b: Quat): number {
  const d = Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3]);
  return 2 * Math.acos(Math.min(1, d));
}

/**
 * W3C DeviceOrientationEvent angles (degrees) → quaternion.
 *
 * Spec: device frame is rotated from the earth frame by intrinsic Z-X'-Y''
 * rotations of alpha, beta, gamma: R = Rz(alpha) · Rx(beta) · Ry(gamma).
 * The result maps device-frame vectors into the earth frame
 * (x east-ish, y north-ish, z up; on iOS alpha's zero is arbitrary).
 */
export function qfromDeviceOrientation(alphaDeg: number, betaDeg: number, gammaDeg: number): Quat {
  const qz = qfromAxisAngle([0, 0, 1], alphaDeg * DEG);
  const qx = qfromAxisAngle([1, 0, 0], betaDeg * DEG);
  const qy = qfromAxisAngle([0, 1, 0], gammaDeg * DEG);
  return qnormalize(qmul(qmul(qz, qx), qy));
}

/** Row-major 3×3 rotation matrix of a unit quaternion. */
export function qtoMat3(q: Quat): number[] {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}

/**
 * Inverse of qfromDeviceOrientation: quaternion → W3C (alpha, beta, gamma)
 * in degrees, with beta in [-90, 90]. (Any rotation has such a representation.)
 */
export function deviceOrientationFromQuat(q: Quat): { alpha: number; beta: number; gamma: number } {
  const m = qtoMat3(q);
  // R = Rz(a)Rx(b)Ry(g): m[7] = sin b, m[1] = -sa cb, m[4] = ca cb, m[6] = -cb sg, m[8] = cb cg
  const beta = Math.asin(Math.max(-1, Math.min(1, m[7]!)));
  let alpha = Math.atan2(-m[1]!, m[4]!);
  const gamma = Math.atan2(-m[6]!, m[8]!);
  if (alpha < 0) alpha += 2 * Math.PI;
  return { alpha: alpha / DEG, beta: beta / DEG, gamma: gamma / DEG };
}
