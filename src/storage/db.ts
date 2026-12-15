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

/** A GPS fix from the Geolocation API. */
export interface GeoFix {
  lat: number;
  lon: number;
  /** Metres (95% radius per the Geolocation spec). */
  accuracy: number;
  altitude: number | null;
  /** Wall-clock ms the fix was taken. */
  at: number;
}

/** Reverse-geocoded place label, keyed to the coordinates it was looked up for. */
export interface PlaceInfo {
  label: string;
  lat: number;
  lon: number;
  fetchedAt: number;
}

export interface SessionRecord {
  id: string;
  createdAt: number;
  updatedAt: number;
  /** Time of the latest frame currently in the session (retakes move it). */
  capturedAt: number;
  status: SessionStatus;
  /** User-chosen name; unset means "use the computed default". */
  name?: string;
  /** Latest GPS fix during capture (at or before the final frame). */
  location?: GeoFix;
  place?: PlaceInfo;
  grid: GridConfig;
  frameCount: number;
  /** Total bytes of stored frame blobs. */
  bytes: number;
  device: {
    trackSettings: Record<string, unknown>;
    /** MediaStreamTrack label (absent on sessions saved before it was recorded). */
    cameraLabel?: string;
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

export type OutputKind = 'preview' | 'refined' | 'thumb';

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
/** Running as an installed app (Home Screen / PWA window) rather than a browser tab. */
export function isInstalledApp(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    (typeof matchMedia === 'function' && matchMedia('(display-mode: standalone)').matches)
  );
}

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

  /** Merge fields into an existing session record. No-op if it's gone. */
  async updateSession(id: string, patch: Partial<Omit<SessionRecord, 'id'>>): Promise<SessionRecord | undefined> {
    const tx = this.db.transaction('sessions', 'readwrite');
    const rec = await tx.store.get(id);
    if (!rec) return undefined;
    const next = { ...rec, ...patch, ...stamp };
    for (const [k, v] of Object.entries(patch)) if (v === undefined) delete (next as Record<string, unknown>)[k];
    await tx.store.put(next);
    await tx.done;
    return next;
  }

  /** Most recently captured first. */
  async listSessions(): Promise<SessionRecord[]> {
    const all = await this.db.getAll('sessions');
    return all.sort((a, b) => (b.capturedAt ?? b.createdAt) - (a.capturedAt ?? a.createdAt));
  }

  /**
   * Bring stored records up to SCHEMA_VERSION.
   *  v1 → v2: backfill `capturedAt` from frames; drop sessions with no frames.
   */
  async migrate(): Promise<void> {
    for (const rec of await this.db.getAll('sessions')) {
      if (rec.schemaVersion >= SCHEMA_VERSION && rec.frameCount > 0) continue;
      const frames = await this.getFrames(rec.id);
      if (frames.length === 0) {
        await this.deleteSession(rec.id);
        continue;
      }
      const { schemaVersion: _v, appVersion: _a, ...rest } = rec;
      await this.putSession({ ...rest, capturedAt: Math.max(...frames.map((f) => f.capturedAt)) });
    }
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
