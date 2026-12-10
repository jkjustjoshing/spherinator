/**
 * IndexedDB persistence.
 *
 * Versioning (see PLAN.md):
 *  - DB_VERSION drives `upgrade()` for object-store / index changes.
 *  - Every record carries `schemaVersion` (data-shape version, bumped on
 *    breaking changes; migrations key off it) and `appVersion` (the build
 *    that wrote it, for debugging).
 */
import { type DBSchema, type IDBPDatabase, openDB } from 'idb';
import { APP_VERSION, SCHEMA_VERSION } from '../config';
import type { GridConfig } from '../capture/grid';
import type { CapturedFrame } from '../capture/session';
import type { Quat } from '../math/quat';

export const DB_NAME = 'spherinator';
export const DB_VERSION = 1;

export type SessionStatus = 'capturing' | 'captured' | 'stitched';

export interface SessionRecord {
  id: string;
  createdAt: number;
  updatedAt: number;
  status: SessionStatus;
  name?: string;
  grid: GridConfig;
  frameCount: number;
  /** Total bytes of stored frame blobs. */
  bytes: number;
  device: {
    trackSettings: Record<string, unknown>;
    userAgent: string;
    screen: { width: number; height: number; devicePixelRatio: number };
  };
  yawZeroing: Quat;
  schemaVersion: number;
  appVersion: string;
}

export interface FrameRecord extends CapturedFrame {
  sessionId: string;
  schemaVersion: number;
  appVersion: string;
}

export type OutputKind = 'preview' | 'refined';

export interface OutputRecord {
  sessionId: string;
  kind: OutputKind;
  blob: Blob;
  width: number;
  height: number;
  createdAt: number;
  /** Stitch metrics and anything else worth keeping (e.g. gaps). */
  metrics: Record<string, unknown>;
  schemaVersion: number;
  appVersion: string;
}

interface Schema extends DBSchema {
  sessions: { key: string; value: SessionRecord; indexes: { byCreated: number } };
  frames: { key: [string, string]; value: FrameRecord; indexes: { bySession: string } };
  outputs: { key: [string, string]; value: OutputRecord; indexes: { bySession: string } };
}

export type DB = IDBPDatabase<Schema>;

export function openDb(): Promise<DB> {
  return openDB<Schema>(DB_NAME, DB_VERSION, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
        const s = db.createObjectStore('sessions', { keyPath: 'id' });
        s.createIndex('byCreated', 'createdAt');
        const f = db.createObjectStore('frames', { keyPath: ['sessionId', 'targetId'] });
        f.createIndex('bySession', 'sessionId');
        const o = db.createObjectStore('outputs', { keyPath: ['sessionId', 'kind'] });
        o.createIndex('bySession', 'sessionId');
      }
      // Future: `if (oldVersion < 2) { ... }`
    },
  });
}

const stamp = { schemaVersion: SCHEMA_VERSION, appVersion: APP_VERSION };

/** Ask the browser not to evict our data (best honored for installed PWAs). */
export async function requestPersistence(): Promise<boolean> {
  try {
    return (await navigator.storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

export class Store {
  constructor(private db: DB) {}

  async putSession(s: Omit<SessionRecord, 'schemaVersion' | 'appVersion'>): Promise<void> {
    await this.db.put('sessions', { ...s, ...stamp });
  }

  getSession(id: string): Promise<SessionRecord | undefined> {
    return this.db.get('sessions', id);
  }

  /** Newest first. */
  async listSessions(): Promise<SessionRecord[]> {
    return (await this.db.getAllFromIndex('sessions', 'byCreated')).reverse();
  }

  async putFrame(sessionId: string, f: CapturedFrame): Promise<void> {
    await this.db.put('frames', { ...f, sessionId, ...stamp });
  }

  async deleteFrame(sessionId: string, targetId: string): Promise<void> {
    await this.db.delete('frames', [sessionId, targetId]);
  }

  getFrames(sessionId: string): Promise<FrameRecord[]> {
    return this.db.getAllFromIndex('frames', 'bySession', sessionId);
  }

  async putOutput(o: Omit<OutputRecord, 'schemaVersion' | 'appVersion'>): Promise<void> {
    await this.db.put('outputs', { ...o, ...stamp });
  }

  getOutput(sessionId: string, kind: OutputKind): Promise<OutputRecord | undefined> {
    return this.db.get('outputs', [sessionId, kind]);
  }

  async deleteOutputs(sessionId: string): Promise<void> {
    const tx = this.db.transaction('outputs', 'readwrite');
    for (const k of await tx.store.index('bySession').getAllKeys(sessionId)) await tx.store.delete(k);
    await tx.done;
  }

  async deleteSession(id: string): Promise<void> {
    const tx = this.db.transaction(['sessions', 'frames', 'outputs'], 'readwrite');
    await tx.objectStore('sessions').delete(id);
    const frames = tx.objectStore('frames');
    for (const k of await frames.index('bySession').getAllKeys(id)) await frames.delete(k);
    const outputs = tx.objectStore('outputs');
    for (const k of await outputs.index('bySession').getAllKeys(id)) await outputs.delete(k);
    await tx.done;
  }
}
