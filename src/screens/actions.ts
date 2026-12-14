/** Per-capture actions, shared by the list row menu and the viewer's ⋯ menu. */
import type { App } from '../app/context';
import { canMakeFull, displayName, mapsUrl, qualityOf } from '../app/names';
import { track } from '../app/analytics';
import { isAbort } from '../app/refine-jobs';
import type { SessionRecord } from '../storage/db';
import { loadSession } from '../storage/persistence';
import { openExport } from './export-sheet';
import { openShare, shareInfoFor } from './share-sheet';
import { type MenuItem, notify, openConfirm, openMenu, openRename } from './sheets';

export interface ActionHooks {
  /** Called after the record changed (rename, refine started, …). */
  changed: () => void;
  deleted: () => void;
}

export async function renameSession(app: App, rec: SessionRecord, hooks: Pick<ActionHooks, 'changed'>): Promise<void> {
  const store = app.store();
  if (!store) return;
  const next = await openRename(rec.name, displayName({ ...rec, name: undefined }));
  if (next === null) return;
  track('rename', { cleared: !next });
  await store.updateSession(rec.id, { name: next || undefined, updatedAt: Date.now() });
  hooks.changed();
}

export async function shareSession(app: App, rec: SessionRecord): Promise<void> {
  const store = app.store();
  const loaded = store && (await loadSession(store, rec.id));
  if (!loaded) return notify('Capture not found');
  track('share-open', { from: 'menu', quality: qualityOf(rec) });
  await openShare(app, loaded.session, shareInfoFor(loaded.session, loaded.record));
}

export async function refineSession(app: App, rec: SessionRecord, hooks: Pick<ActionHooks, 'changed'>): Promise<void> {
  const store = app.store();
  const loaded = store && (await loadSession(store, rec.id));
  if (!loaded) return notify('Capture not found');
  track('refine-requested', { from: 'list' });
  if (app.jobs.busy && !app.jobs.status(rec.id)) notify('Queued: another sphere is being finished first');
  app.jobs.run(loaded.session).then(
    () => hooks.changed(),
    (err: unknown) => {
      if (!isAbort(err)) {
        console.error(err);
        notify(`Couldn't create the full-quality sphere: ${String(err)}`, 6000);
      }
      hooks.changed();
    },
  );
  hooks.changed();
}

export async function exportSession(app: App, rec: SessionRecord): Promise<void> {
  const store = app.store();
  const loaded = store && (await loadSession(store, rec.id));
  if (!loaded) return notify('Capture not found');
  const r = loaded.record;
  track('export-raw');
  await openExport(loaded.session, {
    grid: r.grid,
    trackSettings: r.device.trackSettings,
    yawZeroing: r.yawZeroing,
    userAgent: r.device.userAgent,
    screen: r.device.screen,
    name: r.name,
    location: r.location,
    place: r.place,
  });
}

export async function deleteSession(app: App, rec: SessionRecord, hooks: Pick<ActionHooks, 'deleted'>): Promise<void> {
  const store = app.store();
  if (!store) return;
  const running = !!app.jobs.status(rec.id);
  const extra = running ? ' Its full-quality version is still being created; that will stop.' : '';
  const ok = await openConfirm({
    title: `Delete “${displayName(rec)}”?`,
    message: `This can't be undone.${extra}`,
    confirmLabel: 'Delete',
    danger: true,
  });
  if (!ok) return;
  track('delete', { quality: qualityOf(rec), refining: running });
  if (running) await app.jobs.cancel(rec.id);
  await store.deleteSession(rec.id);
  app.outputs.invalidate(rec.id);
  hooks.deleted();
}

export function openInMaps(rec: SessionRecord): void {
  if (!rec.location) return;
  track('open-maps');
  window.open(mapsUrl(rec.location.lat, rec.location.lon, rec.place?.label), '_blank', 'noopener');
}

/** Show the ⋯ menu for a capture. `exclude` drops items the caller already shows as buttons. */
export function openSessionMenu(app: App, rec: SessionRecord, hooks: ActionHooks, exclude: string[] = []): void {
  const items: (MenuItem & { key: string })[] = [
    { key: 'view', label: 'View', act: () => app.router.push({ name: 'viewer', id: rec.id }) },
    { key: 'rename', label: 'Rename', act: () => void renameSession(app, rec, hooks) },
    { key: 'share', label: 'Share sphere', act: () => void shareSession(app, rec) },
  ];
  if (qualityOf(rec) === 'preview' && !app.jobs.status(rec.id) && canMakeFull(rec)) {
    items.push({ key: 'refine', label: 'Make full quality', act: () => void refineSession(app, rec, hooks) });
  }
  if (rec.location) items.push({ key: 'maps', label: 'Open in Maps', act: () => openInMaps(rec) });
  items.push(
    { key: 'export', label: 'Export raw photos', secondary: true, act: () => void exportSession(app, rec) },
    { key: 'delete', label: 'Delete', danger: true, act: () => void deleteSession(app, rec, hooks) },
  );
  openMenu(
    displayName(rec),
    items.filter((i) => !exclude.includes(i.key)),
  );
}
