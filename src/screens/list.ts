/** Home screen (#/): every stored capture, newest first, plus the Capture button. */
import type { App } from '../app/context';
import { track } from '../app/analytics';
import { APP_URL } from '../config';
import { canMakeFull, coverageText, displayName, formatBytes, formatDate, qualityOf } from '../app/names';
import { ensurePlace } from '../app/places';
import { type SessionRecord, isInstalledApp, requestPersistence } from '../storage/db';
import { openSessionMenu, refineSession } from './actions';
import { notify } from './sheets';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export class ListScreen {
  private records = new Map<string, SessionRecord>();
  private thumbUrls = new Map<string, string>();
  private renderToken = 0;

  constructor(private app: App) {
    $('session-list').addEventListener('click', (e) => this.onClick(e));
    $('capture-fab').addEventListener('click', () => app.router.push({ name: 'capture' }));
    $('share-app-btn').addEventListener('click', () => void shareApp());
    app.jobs.addEventListener('change', (e) => this.updateProgress((e as CustomEvent<string>).detail));
  }

  private get visible(): boolean {
    return this.app.router.route?.name === 'list';
  }

  async render(): Promise<void> {
    const my = ++this.renderToken;
    const store = this.app.store();
    const list = store ? await store.listSessions() : [];
    if (my !== this.renderToken) return;
    this.records = new Map(list.map((r) => [r.id, r]));
    $('list-empty').hidden = list.length > 0 || !store;
    $('list-unavailable').hidden = !!store;
    $('session-list').replaceChildren(...list.map((r) => this.row(r)));
    for (const r of list) this.updateProgress(r.id);
    void this.storageInfo();
    void this.fillLazy(list, my);
  }

  private row(r: SessionRecord): HTMLLIElement {
    const li = document.createElement('li');
    li.dataset.id = r.id;
    li.innerHTML = `
      <button type="button" class="row-main" data-act="open">
        <span class="thumb"><img alt="" hidden /></span>
        <span class="meta">
          <b class="name"></b>
          <span class="sub"></span>
          <span class="state"><span class="chip"></span><span class="detail"></span></span>
          <span class="progress" hidden><span class="progress-bar"><span></span></span><span class="ptext"></span></span>
        </span>
      </button>
      <button type="button" class="row-more" data-act="more" aria-label="More actions">⋯</button>
      <div class="row-cta" hidden>
        <button type="button" class="primary small" data-act="make-full">Make full quality</button>
      </div>`;
    this.fillRow(li, r);
    const url = this.thumbUrls.get(r.id);
    if (url) this.setThumb(li, url);
    return li;
  }

  private fillRow(li: HTMLElement, r: SessionRecord) {
    const q = (s: string) => li.querySelector<HTMLElement>(s)!;
    const name = displayName(r);
    const when = formatDate(r.capturedAt);
    const where = r.place?.label && r.place.label !== name ? r.place.label : '';
    q('.name').textContent = name;
    q('.sub').textContent = [when !== name ? when : '', where].filter(Boolean).join(' · ');
    q('.sub').hidden = !q('.sub').textContent;
    const quality = qualityOf(r);
    li.dataset.quality = quality;
    const chip = q('.state .chip');
    chip.className = `chip ${quality}`;
    chip.textContent = quality === 'full' ? 'Full quality' : 'Preview';
    q('.detail').textContent = coverageText(r) ?? formatBytes(r.bytes);
    this.updateCta(li, r);
  }

  /** Unrefined captures get a prominent "Make full quality" button. */
  private updateCta(li: HTMLElement, r: SessionRecord) {
    const running = !!this.app.jobs.status(r.id);
    li.querySelector<HTMLElement>('.row-cta')!.hidden = qualityOf(r) === 'full' || running || !canMakeFull(r);
  }

  private setThumb(li: HTMLElement, url: string) {
    const img = li.querySelector('img')!;
    img.src = url;
    img.hidden = false;
  }

  /** Thumbnails and place names, filled in after the first paint. */
  private async fillLazy(list: SessionRecord[], my: number) {
    const store = this.app.store();
    if (!store) return;
    for (const r of list) {
      if (my !== this.renderToken) return;
      const li = this.li(r.id);
      // Always refetch: the viewer may have upgraded the thumbnail since.
      const blob = await this.app.outputs.thumb(r.id).catch(() => null);
      if (my !== this.renderToken) return;
      if (blob) {
        this.forgetThumb(r.id);
        const url = URL.createObjectURL(blob);
        this.thumbUrls.set(r.id, url);
        const el = this.li(r.id) ?? li;
        if (el) this.setThumb(el, url);
      }
      void ensurePlace(store, r).then((next) => {
        if (!next) return;
        this.records.set(next.id, next);
        const el = this.li(next.id);
        if (el) this.fillRow(el, next);
      });
    }
  }

  /** Drop the cached thumbnail (outputs changed, e.g. after a retake). */
  forgetThumb(id: string) {
    const url = this.thumbUrls.get(id);
    if (url) URL.revokeObjectURL(url);
    this.thumbUrls.delete(id);
  }

  private li(id: string): HTMLElement | null {
    return $('session-list').querySelector(`li[data-id="${CSS.escape(id)}"]`);
  }

  private updateProgress(id: string) {
    const li = this.li(id);
    if (!li) return;
    const s = this.app.jobs.status(id);
    const p = li.querySelector<HTMLElement>('.progress')!;
    const wasRunning = !p.hidden;
    p.hidden = !s;
    const rec = this.records.get(id);
    if (rec) this.updateCta(li, rec);
    if (s) {
      (p.querySelector('.progress-bar > span') as HTMLElement).style.width = `${Math.round(s.fraction * 100)}%`;
      p.querySelector('.ptext')!.textContent = s.queued
        ? 'Waiting to create full quality…'
        : `Creating full quality… ${Math.round(s.fraction * 100)}%`;
    } else if (wasRunning && this.visible) {
      // Finished: status/badge (and maybe thumbnail) changed.
      void this.render();
    }
  }

  private async storageInfo() {
    const est = await navigator.storage?.estimate?.().catch(() => undefined);
    const installed = isInstalledApp();
    let persisted = (await navigator.storage?.persisted?.().catch(() => false)) ?? false;
    // Installed apps get persistence without a prompt, but only once asked.
    if (!persisted && installed) persisted = await requestPersistence();
    const note = persisted
      ? 'persistent'
      : installed
        ? 'may be cleared if storage runs low'
        : 'may be evicted (install to Home Screen)';
    $('storage-info').textContent = est ? `${formatBytes(est.usage ?? 0)} used · ${note}` : '';
  }

  private onClick(e: MouseEvent) {
    const btn = (e.target as HTMLElement).closest('button');
    const id = btn?.closest('li')?.dataset.id;
    const rec = id ? this.records.get(id) : undefined;
    if (!btn || !rec) return;
    const hooks = {
      changed: () => void this.render(),
      deleted: () => {
        this.forgetThumb(rec.id);
        void this.render();
      },
    };
    if (btn.dataset.act === 'open') this.app.router.push({ name: 'viewer', id: rec.id });
    else if (btn.dataset.act === 'make-full') void refineSession(this.app, rec, hooks);
    else openSessionMenu(this.app, rec, hooks);
  }
}

/** Open the system share sheet for the app's URL; copy it where sharing isn't supported. */
async function shareApp(): Promise<void> {
  const data: ShareData = {
    title: 'Spherinator',
    text: 'Make 360° photo spheres right in your browser. Free, nothing to install, and your photos never leave your phone.',
    url: APP_URL,
  };
  if (navigator.share && (navigator.canShare?.(data) ?? true)) {
    try {
      await navigator.share(data);
      track('share-app', { method: 'share' });
      return;
    } catch (err) {
      if ((err as Error).name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(APP_URL);
    track('share-app', { method: 'copy' });
    notify('Link copied. Paste it to share with friends.');
  } catch {
    notify(`Share this link: ${APP_URL}`, 5000);
  }
}
