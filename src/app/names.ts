import type { SessionRecord } from '../storage/db';

export function formatDate(t: number): string {
  return new Date(t).toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: new Date(t).getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

export function formatBytes(n: number): string {
  if (n < 1e6) return `${Math.max(1, Math.round(n / 1e3))} KB`;
  return `${(n / 1e6).toFixed(n < 1e7 ? 1 : 0)} MB`;
}

type Nameable = Pick<SessionRecord, 'name' | 'place' | 'capturedAt' | 'createdAt'>;

/** User name if set, else the place label, else the capture time. */
export function displayName(r: Nameable): string {
  return r.name?.trim() || r.place?.label || formatDate(r.capturedAt || r.createdAt);
}

/** Filesystem-safe slug of the display name for shared files. */
export function fileSlug(r: Nameable): string {
  const d = new Date(r.capturedAt || r.createdAt);
  const p = (n: number) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}`;
  const base = (r.name?.trim() || r.place?.label || '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^A-Za-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .toLowerCase();
  return base ? `${base}-${stamp}` : `spherinator-${stamp}`;
}

export function totalTargets(r: Pick<SessionRecord, 'grid'>): number {
  return r.grid.rings.reduce((n, x) => n + x.count, 0);
}

/**
 * 'preview' = only the quick sensor-pose stitch exists; 'full' = the
 * generated full-quality (refined) sphere exists.
 */
export type Quality = 'preview' | 'full';

export function qualityOf(r: Pick<SessionRecord, 'status'>): Quality {
  return r.status === 'stitched' ? 'full' : 'preview';
}

/** "12 of 30 photos" when the grid isn't fully covered, else null. */
export function coverageText(r: Pick<SessionRecord, 'grid' | 'frameCount'>): string | null {
  const total = totalTargets(r);
  return r.frameCount < total ? `${r.frameCount} of ${total} photos` : null;
}

/** Full quality needs at least two photos to line up. */
export function canMakeFull(r: Pick<SessionRecord, 'frameCount'>): boolean {
  return r.frameCount > 1;
}

/** Apple Maps link: opens Maps on iOS, maps.apple.com elsewhere. */
export function mapsUrl(lat: number, lon: number, label?: string): string {
  const q = label ? `&q=${encodeURIComponent(label)}` : '';
  return `https://maps.apple.com/?ll=${lat.toFixed(6)},${lon.toFixed(6)}${q}`;
}
