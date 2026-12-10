import type { CaptureSession, CapturedFrame } from '../capture/session';
import { type GridConfig, buildTargets } from '../capture/grid';
import type { Quat } from '../math/quat';
import { CaptureSession as Session } from '../capture/session';
import type { SessionRecord, Store } from './db';

export interface SessionContext {
  grid: GridConfig;
  device: () => SessionRecord['device'];
  yawZeroing: () => Quat;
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
    await this.store.putSession({
      id: s.id,
      createdAt: s.createdAt,
      updatedAt: Date.now(),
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
    frames: frames.map(({ sessionId: _s, schemaVersion: _v, appVersion: _a, ...f }) => f),
  });
  return { record, session };
}
