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

export type Badge = { kind: 'incomplete'; text: string } | { kind: 'preview' | 'refined'; text: string };

export function badgeFor(r: Pick<SessionRecord, 'grid' | 'frameCount' | 'status'>): Badge {
  const total = totalTargets(r);
  if (r.status === 'stitched') return { kind: 'refined', text: 'Refined' };
  if (r.frameCount < total) return { kind: 'incomplete', text: `Incomplete ${r.frameCount}/${total}` };
  return { kind: 'preview', text: 'Preview' };
}

/** Apple Maps link: opens Maps on iOS, maps.apple.com elsewhere. */
export function mapsUrl(lat: number, lon: number, label?: string): string {
  const q = label ? `&q=${encodeURIComponent(label)}` : '';
  return `https://maps.apple.com/?ll=${lat.toFixed(6)},${lon.toFixed(6)}${q}`;
}
