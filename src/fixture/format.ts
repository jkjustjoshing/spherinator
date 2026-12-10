import type { Quat } from '../math/quat';
import type { GridConfig } from '../capture/grid';
import type { RawEuler } from '../capture/pose';
import type { GeoFix, PlaceInfo } from '../storage/db';

/**
 * On-disk fixture format: a zip (or directory) containing
 *   meta.json, poses.json, frames/<targetId>.jpg, previews/<targetId>.jpg
 */
export interface FixtureMeta {
  kind: 'spherinator-fixture';
  schemaVersion: number;
  appVersion: string;
  sessionId: string;
  createdAt: string;
  /** v2+: time of the latest frame. */
  capturedAt?: string;
  /** v2+: user-chosen session name. */
  name?: string;
  /** v2+: GPS fix during capture. Private: fixtures are gitignored. */
  location?: GeoFix;
  place?: PlaceInfo;
  exportedAt: string;
  frameCount: number;
  grid: GridConfig;
  capture: Record<string, number>;
  device: {
    userAgent: string;
    screen: { width: number; height: number; devicePixelRatio: number };
  };
  camera: {
    trackSettings: Record<string, unknown>;
    frameWidth: number;
    frameHeight: number;
    /** Assumed FOV along the frame's long side (constant until measured). */
    longSideFovDeg: number;
    fovDeg: { h: number; v: number };
    focalPx: number;
  };
  /** World-frame yaw correction applied to raw device quaternions. */
  yawZeroing: Quat;
  conventions: Record<string, string>;
  /** Present on synthetic fixtures: ground-truth generator details. */
  synthetic?: Record<string, unknown>;
}

export interface FixturePose {
  targetId: string;
  file: string;
  preview: string;
  target: { yaw: number; pitch: number };
  quat: Quat;
  quatRaw: Quat;
  euler: RawEuler;
  roll: number | null;
  speedDegPerSec: number;
  capturedAt: string;
  width: number;
  height: number;
  /** Synthetic fixtures only: true pose before simulated sensor noise. */
  quatTrue?: Quat;
}

export interface FixturePoses {
  schemaVersion: number;
  frames: FixturePose[];
}

export const CONVENTIONS: Record<string, string> = {
  quaternion: '[x, y, z, w], unit, maps camera-frame vectors to world frame',
  world: 'right-handed; +Z up (gravity); +Y = forward at session start (yaw 0); +X = right',
  camera: 'OpenGL style: +X image right, +Y image up, looks down -Z (portrait hold == W3C device frame)',
  yaw: 'degrees clockwise from +Y toward +X, seen from above',
  pitch: 'degrees above horizon',
  intrinsics: 'pinhole, principal point at image center, square pixels, focalPx in full-frame pixels',
};
