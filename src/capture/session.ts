import type { Quat } from '../math/quat';
import type { RawEuler } from './pose';
import type { Target } from './grid';

export interface CapturedFrame {
  targetId: string;
  target: { yaw: number; pitch: number };
  /** Camera→world pose (yaw-zeroed). See src/math/orientation.ts for conventions. */
  quat: Quat;
  /** Device quaternion before yaw zeroing. */
  quatRaw: Quat;
  euler: RawEuler;
  roll: number | null;
  speedDegPerSec: number;
  /** Wall-clock ms since epoch. */
  capturedAt: number;
  width: number;
  height: number;
  full: Blob;
  preview: Blob;
}

/** In-memory capture session (IndexedDB persistence lands in milestone 3). */
export class CaptureSession {
  readonly id = crypto.randomUUID();
  readonly createdAt = Date.now();
  readonly frames = new Map<string, CapturedFrame>();

  constructor(readonly targets: readonly Target[]) {}

  get capturedIds(): ReadonlySet<string> {
    return new Set(this.frames.keys());
  }

  add(frame: CapturedFrame): void {
    this.frames.set(frame.targetId, frame);
  }

  remove(targetId: string): void {
    this.frames.delete(targetId);
  }

  get complete(): boolean {
    return this.frames.size >= this.targets.length;
  }

  /** Frames in grid order. */
  ordered(): CapturedFrame[] {
    return this.targets.flatMap((t) => this.frames.get(t.id) ?? []);
  }
}
