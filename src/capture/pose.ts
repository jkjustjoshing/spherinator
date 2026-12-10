import { DEG, type Quat, IDENTITY, qangle, qfromDeviceOrientation, qmul } from '../math/quat';
import { yawZeroing } from '../math/orientation';
import { CAPTURE } from '../config';

export interface RawEuler {
  alpha: number;
  beta: number;
  gamma: number;
}

export interface PoseSample {
  /** Camera→world, yaw-zeroed at session start. */
  q: Quat;
  /** Device quaternion before yaw zeroing (debugging/fixtures). */
  qRaw: Quat;
  euler: RawEuler;
  /** Smoothed angular speed, deg/s. */
  speedDegPerSec: number;
  /** performance.now() at which speed last dropped below the still threshold, or null if moving. */
  stillSince: number | null;
  t: number;
}

/**
 * Turns DeviceOrientationEvents into yaw-zeroed camera poses plus an angular
 * speed estimate. Gyro-relative only: webkitCompassHeading is deliberately
 * ignored (magnetometer drift; stitching only needs frames consistent with
 * each other).
 */
export class PoseTracker {
  private zero: Quat | null = null;
  latest: PoseSample | null = null;

  /** Feed one orientation reading. `t` in ms (performance.now()). */
  update(euler: RawEuler, t: number): PoseSample {
    const qRaw = qfromDeviceOrientation(euler.alpha, euler.beta, euler.gamma);
    if (!this.zero) this.zero = yawZeroing(qRaw);
    const q = qmul(this.zero, qRaw);

    const prev = this.latest;
    let speed = prev?.speedDegPerSec ?? 0;
    if (prev) {
      const dt = (t - prev.t) / 1000;
      if (dt > 0.001) {
        const inst = qangle(prev.qRaw, qRaw) / DEG / dt;
        // EMA; sensor events are ~60Hz on iOS.
        speed += 0.35 * (inst - speed);
      }
    }
    const still = speed < CAPTURE.stillDegPerSec;
    const stillSince = still ? (prev?.stillSince ?? t) : null;

    this.latest = { q, qRaw, euler, speedDegPerSec: speed, stillSince, t };
    return this.latest;
  }

  get zeroing(): Quat {
    return this.zero ?? IDENTITY;
  }

  reset(): void {
    this.zero = null;
    this.latest = null;
  }
}
