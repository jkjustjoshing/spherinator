import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { Store, openDb } from './db';
import { SessionPersistence, loadSession } from './persistence';
import { CaptureSession } from '../capture/session';
import { DEFAULT_GRID, buildTargets } from '../capture/grid';
import { SCHEMA_VERSION } from '../config';

const targets = buildTargets(DEFAULT_GRID);

function frame(id: string) {
  return {
    targetId: id,
    target: { yaw: 0, pitch: 0 },
    quat: [0, 0, 0, 1] as [number, number, number, number],
    quatRaw: [0, 0, 0, 1] as [number, number, number, number],
    euler: { alpha: 0, beta: 90, gamma: 0 },
    roll: 0,
    speedDegPerSec: 1,
    capturedAt: 1,
    width: 3024,
    height: 4032,
    full: new Blob([new Uint8Array(100)]),
    preview: new Blob([new Uint8Array(10)]),
  };
}

let open: Awaited<ReturnType<typeof openDb>> | null = null;

const fix = { lat: 37.77, lon: -122.42, accuracy: 10, altitude: null, at: 5 };
let location: typeof fix | null = null;

async function setup() {
  location = null;
  open?.close();
  await new Promise<void>((res, rej) => {
    const r = indexedDB.deleteDatabase('spherinator');
    r.onsuccess = () => res();
    r.onerror = () => rej(r.error);
  });
  open = await openDb();
  const store = new Store(open);
  const session = new CaptureSession(targets);
  const p = new SessionPersistence(store, session, {
    grid: DEFAULT_GRID,
    device: () => ({ trackSettings: {}, userAgent: 'test', screen: { width: 1, height: 1, devicePixelRatio: 1 } }),
    yawZeroing: () => [0, 0, 0, 1],
    location: () => location,
  });
  return { store, session, p };
}

describe('storage', () => {
  it('creates the session on first frame and round-trips frames', async () => {
    const { store, session, p } = await setup();
    expect(await store.listSessions()).toEqual([]);

    for (const t of targets.slice(0, 2)) {
      const f = frame(t.id);
      session.add(f);
      await p.addFrame(f);
    }
    const list = await store.listSessions();
    expect(list).toHaveLength(1);
    expect(list[0]!.frameCount).toBe(2);
    expect(list[0]!.bytes).toBe(220);
    expect(list[0]!.status).toBe('capturing');
    expect(list[0]!.schemaVersion).toBe(SCHEMA_VERSION);

    const loaded = await loadSession(store, session.id);
    expect(loaded!.session.frames.size).toBe(2);
    expect(loaded!.session.ordered().map((f) => f.targetId)).toEqual(targets.slice(0, 2).map((t) => t.id));
    expect((await store.getFrames(session.id))[0]!.schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('removing the last frame deletes the session; retake invalidates outputs', async () => {
    const { store, session, p } = await setup();
    const f = frame(targets[0]!.id);
    session.add(f);
    await p.addFrame(f);
    await store.putOutput({ sessionId: session.id, kind: 'preview', blob: new Blob([]), width: 2, height: 1, createdAt: 0, metrics: {} });
    session.remove(f.targetId);
    await p.removeFrame(f.targetId);
    expect(await store.listSessions()).toEqual([]);
    expect(await store.getOutput(session.id, 'preview')).toBeUndefined();
  });

  it('deleteSession removes frames and outputs', async () => {
    const { store, session, p } = await setup();
    const f = frame(targets[0]!.id);
    session.add(f);
    await p.addFrame(f);
    await store.putOutput({ sessionId: session.id, kind: 'preview', blob: new Blob([]), width: 2, height: 1, createdAt: 0, metrics: {} });
    await store.deleteSession(session.id);
    expect(await store.getFrames(session.id)).toEqual([]);
    expect(await store.getOutput(session.id, 'preview')).toBeUndefined();
  });

  it('keeps name and place across frame writes; tracks capturedAt and location', async () => {
    const { store, session, p } = await setup();
    const a = { ...frame(targets[0]!.id), capturedAt: 1000 };
    session.add(a);
    await p.addFrame(a);
    expect((await store.getSession(session.id))!.location).toBeUndefined();

    location = fix;
    await store.updateSession(session.id, {
      name: 'Rooftop',
      place: { label: 'Mission, SF', lat: fix.lat, lon: fix.lon, fetchedAt: 1 },
    });
    const b = { ...frame(targets[1]!.id), capturedAt: 2000 };
    session.add(b);
    await p.addFrame(b);
    let rec = (await store.getSession(session.id))!;
    expect(rec.name).toBe('Rooftop');
    expect(rec.place?.label).toBe('Mission, SF');
    expect(rec.location).toEqual(fix);
    expect(rec.capturedAt).toBe(2000);

    // Retaking the latest frame moves capturedAt back; moving far drops the stale place.
    location = { ...fix, lat: fix.lat + 0.1 };
    session.remove(b.targetId);
    await p.removeFrame(b.targetId);
    rec = (await store.getSession(session.id))!;
    expect(rec.capturedAt).toBe(1000);
    expect(rec.place).toBeUndefined();
    expect(rec.name).toBe('Rooftop');
  });

  it('updateSession with undefined clears a field (rename back to default)', async () => {
    const { store, session, p } = await setup();
    const f = frame(targets[0]!.id);
    session.add(f);
    await p.addFrame(f);
    await store.updateSession(session.id, { name: 'X' });
    await store.updateSession(session.id, { name: undefined });
    expect('name' in (await store.getSession(session.id))!).toBe(false);
  });

  it('migrates v1 records: backfills capturedAt, drops sessions with no frames', async () => {
    const { store, session, p } = await setup();
    const f = { ...frame(targets[0]!.id), capturedAt: 4242 };
    session.add(f);
    await p.addFrame(f);
    const db = open!;
    const rec = (await db.get('sessions', session.id))!;
    const { capturedAt: _c, ...v1 } = rec;
    await db.put('sessions', { ...v1, schemaVersion: 1 } as typeof rec);
    await db.put('sessions', { ...v1, id: 'empty', schemaVersion: 1 } as typeof rec);

    await store.migrate();
    const list = await store.listSessions();
    expect(list.map((r) => r.id)).toEqual([session.id]);
    expect(list[0]!.capturedAt).toBe(4242);
    expect(list[0]!.schemaVersion).toBe(SCHEMA_VERSION);
  });

  it('lists most recently captured first', async () => {
    const { store } = await setup();
    const make = async (capturedAt: number) => {
      const s = new CaptureSession(targets);
      const pp = new SessionPersistence(store, s, {
        grid: DEFAULT_GRID,
        device: () => ({ trackSettings: {}, userAgent: 't', screen: { width: 1, height: 1, devicePixelRatio: 1 } }),
        yawZeroing: () => [0, 0, 0, 1],
      });
      const fr = { ...frame(targets[0]!.id), capturedAt };
      s.add(fr);
      await pp.addFrame(fr);
      return s.id;
    };
    const older = await make(100);
    const newer = await make(200);
    expect((await store.listSessions()).map((r) => r.id)).toEqual([newer, older]);
  });
});
