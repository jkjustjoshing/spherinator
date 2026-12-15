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

/** In-memory capture session; persisted by storage/persistence.ts. */
export class CaptureSession {
  readonly id: string;
  readonly createdAt: number;
  readonly frames = new Map<string, CapturedFrame>();
  /** MediaStreamTrack label of the camera that took the frames (keys the lens calibration). */
  cameraLabel?: string;

  constructor(
    readonly targets: readonly Target[],
    init?: { id: string; createdAt: number; frames?: Iterable<CapturedFrame>; cameraLabel?: string },
  ) {
    this.id = init?.id ?? crypto.randomUUID();
    this.cameraLabel = init?.cameraLabel;
    this.createdAt = init?.createdAt ?? Date.now();
    for (const f of init?.frames ?? []) this.frames.set(f.targetId, f);
  }

  /** Total bytes of frame blobs. */
  get bytes(): number {
    let n = 0;
    for (const f of this.frames.values()) n += f.full.size + f.preview.size;
    return n;
  }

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
