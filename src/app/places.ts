import type { SessionRecord, Store } from '../storage/db';
import { reverseGeocode } from './geo';

const inflight = new Map<string, Promise<SessionRecord | null>>();

/**
 * Fill in `place` for a session with a location but no label yet. Returns the
 * updated record, or null if nothing changed (no location, offline, failure).
 */
export function ensurePlace(store: Store, rec: SessionRecord): Promise<SessionRecord | null> {
  if (!rec.location || rec.place) return Promise.resolve(null);
  const existing = inflight.get(rec.id);
  if (existing) return existing;
  const p = (async () => {
    const place = await reverseGeocode(rec.location!.lat, rec.location!.lon);
    if (!place) return null;
    return (await store.updateSession(rec.id, { place })) ?? null;
  })().finally(() => inflight.delete(rec.id));
  inflight.set(rec.id, p);
  return p;
}
