import { describe, expect, it } from 'vitest';
import { DEG, type Quat, type Vec3, deviceOrientationFromQuat, qangle, qfromAxisAngle, qfromDeviceOrientation, qmul } from './quat';
import {
  dirFromYawPitch,
  focalFromFov,
  forwardOf,
  projectPinhole,
  rollOf,
  upOf,
  worldToCamera,
  yawPitchFromDir,
  yawZeroing,
} from './orientation';

function expectVec(a: Vec3, b: Vec3, eps = 1e-9) {
  for (let i = 0; i < 3; i++) expect(a[i]).toBeCloseTo(b[i]!, -Math.log10(eps));
}

/** Device orientation for an upright portrait camera at yaw/pitch (roll 0). */
function deviceFor(yaw: number, pitch: number): Quat {
  return qfromDeviceOrientation(-yaw, 90 + pitch, 0);
}

describe('qfromDeviceOrientation', () => {
  it('flat on a table: camera looks down, image up = north', () => {
    const q = qfromDeviceOrientation(0, 0, 0);
    expectVec(forwardOf(q), [0, 0, -1]);
    expectVec(upOf(q), [0, 1, 0]);
  });

  it('upright portrait (beta=90): camera looks north, image up = sky', () => {
    const q = qfromDeviceOrientation(0, 90, 0);
    expectVec(forwardOf(q), [0, 1, 0]);
    expectVec(upOf(q), [0, 0, 1]);
  });

  it('alpha rotates heading counter-clockwise (yaw = -alpha)', () => {
    const q = qfromDeviceOrientation(90, 90, 0);
    // CCW 90° from north = west = -X
    expectVec(forwardOf(q), [-1, 0, 0]);
    expect(yawPitchFromDir(forwardOf(q)).yaw).toBeCloseTo(270);
  });

  it('rotation about the view axis is roll', () => {
    const q = qmul(deviceFor(0, 0), qfromAxisAngle([0, 0, 1], 20 * DEG));
    expect(Math.abs(rollOf(q)!)).toBeCloseTo(20);
    expect(yawPitchFromDir(forwardOf(q)).pitch).toBeCloseTo(0);
  });

  it('at upright portrait, gamma acts as heading (gimbal lock)', () => {
    const q = qfromDeviceOrientation(0, 90, 20);
    expect(rollOf(q)).toBeCloseTo(0);
  });
});

describe('yaw/pitch round trip', () => {
  it.each([
    [0, 0],
    [30, 0],
    [315, 45],
    [180, -45],
    [90, 89],
  ])('yaw %d pitch %d', (yaw, pitch) => {
    const d = dirFromYawPitch(yaw, pitch);
    const r = yawPitchFromDir(d);
    expect(r.yaw).toBeCloseTo(yaw);
    expect(r.pitch).toBeCloseTo(pitch);
    const q = deviceFor(yaw, pitch);
    expectVec(forwardOf(q), d);
    expect(rollOf(q)).toBeCloseTo(0);
  });
});

describe('yawZeroing', () => {
  it('re-zeros heading while keeping pitch and roll', () => {
    const q = qfromDeviceOrientation(137, 100, 5);
    const z = yawZeroing(q);
    const q0 = qmul(z, q);
    const { yaw, pitch } = yawPitchFromDir(forwardOf(q0));
    expect(Math.min(yaw, 360 - yaw)).toBeCloseTo(0);
    expect(pitch).toBeCloseTo(yawPitchFromDir(forwardOf(q)).pitch);
    expect(rollOf(q0)).toBeCloseTo(rollOf(q)!);
  });

  it('is consistent: other poses keep their relative heading', () => {
    const a = qfromDeviceOrientation(50, 90, 0);
    const b = qfromDeviceOrientation(20, 90, 0); // 30° clockwise of a
    const z = yawZeroing(a);
    expect(yawPitchFromDir(forwardOf(qmul(z, b))).yaw).toBeCloseTo(30);
  });

  it('handles starting while pointing straight down', () => {
    const q = qfromDeviceOrientation(10, 0, 0);
    const z = yawZeroing(q);
    // image-up of a down-pointing phone becomes forward (+Y)
    expectVec(upOf(qmul(z, q)), [0, 1, 0]);
  });
});

describe('projection', () => {
  it('target straight ahead lands on principal point', () => {
    const q = deviceFor(30, 10);
    const c = worldToCamera(q, dirFromYawPitch(30, 10));
    const p = projectPinhole(c, 1000, 200, 400)!;
    expect(p.x).toBeCloseTo(200);
    expect(p.y).toBeCloseTo(400);
  });

  it('target to the right and above projects right and up (y down)', () => {
    const q = deviceFor(0, 0);
    const p = projectPinhole(worldToCamera(q, dirFromYawPitch(10, 5)), 1000, 0, 0)!;
    expect(p.x).toBeGreaterThan(0);
    expect(p.y).toBeLessThan(0);
    expect(p.x).toBeCloseTo(1000 * Math.tan(10 * DEG), 0);
  });

  it('target behind camera is null', () => {
    const q = deviceFor(0, 0);
    expect(projectPinhole(worldToCamera(q, dirFromYawPitch(180, 0)), 1000, 0, 0)).toBeNull();
  });

  it('focalFromFov', () => {
    expect(focalFromFov(90, 2000)).toBeCloseTo(1000);
  });
});

describe('qangle', () => {
  it('measures relative rotation', () => {
    const a = deviceFor(0, 0);
    const b = deviceFor(10, 0);
    expect(qangle(a, b) / DEG).toBeCloseTo(10);
    expect(qangle(a, a)).toBeCloseTo(0);
  });
});

describe('deviceOrientationFromQuat', () => {
  it.each([
    [10, 30, 5],
    [200, 80, -40],
    [359, -20, 70],
    [45, 89, 0],
  ])('round trips alpha %d beta %d gamma %d as a rotation', (a, b, g) => {
    const q = qfromDeviceOrientation(a, b, g);
    const e = deviceOrientationFromQuat(q);
    const q2 = qfromDeviceOrientation(e.alpha, e.beta, e.gamma);
    expect(qangle(q, q2)).toBeLessThan(1e-6);
  });
});
