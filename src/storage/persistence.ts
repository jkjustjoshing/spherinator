import type { CaptureSession, CapturedFrame } from '../capture/session';
import { type GridConfig, buildTargets } from '../capture/grid';
import type { Quat } from '../math/quat';
import { CaptureSession as Session } from '../capture/session';
import type { GeoFix, SessionRecord, Store } from './db';

export interface SessionContext {
  grid: GridConfig;
  device: () => SessionRecord['device'];
  yawZeroing: () => Quat;
  /** Latest GPS fix, if location is available. */
  location?: () => GeoFix | null;
}

/** A cached place label is dropped once the capture location moves this far from it. */
const PLACE_STALE_METRES = 200;

export function distanceMetres(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const R = 6_371_000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/**
 * Mirrors a live CaptureSession into IndexedDB. The session record is created
 * lazily on the first frame so abandoned starts don't leave empty sessions.
 */
export class SessionPersistence {
  constructor(
    private store: Store,
    readonly session: CaptureSession,
    private ctx: SessionContext,
  ) {}

  private async writeRecord(): Promise<void> {
    const s = this.session;
    // Keep user/derived fields (name, place) that this writer doesn't own.
    const prev = await this.store.getSession(s.id);
    const location = this.ctx.location?.() ?? prev?.location;
    const place =
      prev?.place && location && distanceMetres(prev.place, location) <= PLACE_STALE_METRES ? prev.place : undefined;
    let capturedAt = 0;
    for (const f of s.frames.values()) capturedAt = Math.max(capturedAt, f.capturedAt);
    await this.store.putSession({
      ...(prev?.name !== undefined ? { name: prev.name } : {}),
      ...(location ? { location } : {}),
      ...(place ? { place } : {}),
      id: s.id,
      createdAt: s.createdAt,
      updatedAt: Date.now(),
      capturedAt,
      status: s.complete ? 'captured' : 'capturing',
      grid: this.ctx.grid,
      frameCount: s.frames.size,
      bytes: s.bytes,
      device: this.ctx.device(),
      yawZeroing: this.ctx.yawZeroing(),
    });
  }

  async addFrame(f: CapturedFrame): Promise<void> {
    await this.store.putFrame(this.session.id, f);
    // Frames changed: any cached stitch is stale.
    await this.store.deleteOutputs(this.session.id);
    await this.writeRecord();
  }

  async removeFrame(targetId: string): Promise<void> {
    await this.store.deleteFrame(this.session.id, targetId);
    await this.store.deleteOutputs(this.session.id);
    if (this.session.frames.size === 0) await this.store.deleteSession(this.session.id);
    else await this.writeRecord();
  }
}

/** Rebuild a CaptureSession (read-only use: view/export) from storage. */
export async function loadSession(
  store: Store,
  id: string,
): Promise<{ record: SessionRecord; session: CaptureSession } | null> {
  const record = await store.getSession(id);
  if (!record) return null;
  const frames = await store.getFrames(id);
  const session = new Session(buildTargets(record.grid), {
    id: record.id,
    createdAt: record.createdAt,
    cameraLabel: record.device.cameraLabel,
    frames: frames.map(({ sessionId: _s, schemaVersion: _v, appVersion: _a, ...f }) => f),
  });
  return { record, session };
}
