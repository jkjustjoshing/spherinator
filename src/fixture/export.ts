import { zipSync, strToU8 } from 'fflate';
import { APP_VERSION, CAPTURE, SCHEMA_VERSION } from '../config';
import { lensFor } from '../capture/lens';
import type { GridConfig } from '../capture/grid';
import type { CaptureSession } from '../capture/session';
import type { Quat } from '../math/quat';
import type { GeoFix, PlaceInfo } from '../storage/db';
import { videoFocalPx, videoFovDeg } from '../capture/camera';
import { CONVENTIONS, type FixtureMeta, type FixturePoses } from './format';

export interface ExportContext {
  grid: GridConfig;
  trackSettings: MediaTrackSettings | Record<string, unknown>;
  yawZeroing: Quat;
  userAgent: string;
  screen: { width: number; height: number; devicePixelRatio: number };
  name?: string;
  location?: GeoFix | null;
  place?: PlaceInfo;
}

export function fixtureName(createdAt: number): string {
  const d = new Date(createdAt);
  const p = (n: number) => String(n).padStart(2, '0');
  return `spherinator-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

export async function buildFixtureZip(session: CaptureSession, ctx: ExportContext): Promise<Uint8Array> {
  const frames = session.ordered();
  const first = frames[0];
  const fw = first?.width ?? 0;
  const fh = first?.height ?? 0;
  const fov = lensFor(session.cameraLabel).fovDeg;

  const meta: FixtureMeta = {
    kind: 'spherinator-fixture',
    schemaVersion: SCHEMA_VERSION,
    appVersion: APP_VERSION,
    sessionId: session.id,
    createdAt: new Date(session.createdAt).toISOString(),
    capturedAt: frames.length ? new Date(Math.max(...frames.map((f) => f.capturedAt))).toISOString() : undefined,
    ...(ctx.name ? { name: ctx.name } : {}),
    ...(ctx.location ? { location: ctx.location } : {}),
    ...(ctx.place ? { place: ctx.place } : {}),
    exportedAt: new Date().toISOString(),
    frameCount: frames.length,
    grid: ctx.grid,
    capture: { ...CAPTURE },
    device: { userAgent: ctx.userAgent, screen: ctx.screen },
    camera: {
      trackSettings: { ...ctx.trackSettings },
      frameWidth: fw,
      frameHeight: fh,
      longSideFovDeg: fov,
      fovDeg: fw ? videoFovDeg(fw, fh, fov) : { h: 0, v: 0 },
      focalPx: fw ? videoFocalPx(fw, fh, fov) : 0,
    },
    yawZeroing: ctx.yawZeroing,
    conventions: CONVENTIONS,
  };

  const poses: FixturePoses = {
    schemaVersion: SCHEMA_VERSION,
    frames: frames.map((f) => ({
      targetId: f.targetId,
      file: `frames/${f.targetId}.jpg`,
      preview: `previews/${f.targetId}.jpg`,
      target: f.target,
      quat: f.quat,
      quatRaw: f.quatRaw,
      euler: f.euler,
      roll: f.roll,
      speedDegPerSec: f.speedDegPerSec,
      capturedAt: new Date(f.capturedAt).toISOString(),
      width: f.width,
      height: f.height,
    })),
  };

  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {
    'meta.json': strToU8(JSON.stringify(meta, null, 2)),
    'poses.json': strToU8(JSON.stringify(poses, null, 2)),
  };
  for (const f of frames) {
    // JPEGs don't compress; store them (level 0) to keep zipping fast.
    files[`frames/${f.targetId}.jpg`] = [new Uint8Array(await f.full.arrayBuffer()), { level: 0 }];
    files[`previews/${f.targetId}.jpg`] = [new Uint8Array(await f.preview.arrayBuffer()), { level: 0 }];
  }
  return zipSync(files);
}
