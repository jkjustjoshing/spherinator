/** Home screen (#/): every stored capture, newest first, plus the Capture button. */
import type { App } from '../app/context';
import { badgeFor, displayName, formatBytes, formatDate } from '../app/names';
import { ensurePlace } from '../app/places';
import type { SessionRecord } from '../storage/db';
import { openSessionMenu } from './actions';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export class ListScreen {
  private records = new Map<string, SessionRecord>();
  private thumbUrls = new Map<string, string>();
  private renderToken = 0;

  constructor(private app: App) {
    $('session-list').addEventListener('click', (e) => this.onClick(e));
    $('capture-fab').addEventListener('click', () => app.router.push({ name: 'capture' }));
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
          <span class="when"></span>
          <span class="where"></span>
          <span class="info"><em class="badge"></em><span class="size"></span></span>
          <span class="progress" hidden><span class="bar"><span></span></span><span class="ptext"></span></span>
        </span>
      </button>
      <button type="button" class="row-more" data-act="more" aria-label="More actions">⋯</button>`;
    this.fillRow(li, r);
    const url = this.thumbUrls.get(r.id);
    if (url) this.setThumb(li, url);
    return li;
  }

  private fillRow(li: HTMLElement, r: SessionRecord) {
    const q = (s: string) => li.querySelector<HTMLElement>(s)!;
    const name = displayName(r);
    q('.name').textContent = name;
    q('.when').textContent = formatDate(r.capturedAt);
    q('.when').hidden = name === formatDate(r.capturedAt);
    q('.where').textContent = r.place?.label && r.place.label !== name ? r.place.label : r.location ? '' : 'No location';
    q('.where').hidden = !q('.where').textContent;
    const badge = badgeFor(r);
    q('.badge').textContent = badge.text;
    q('.badge').className = `badge ${badge.kind}`;
    q('.size').textContent = formatBytes(r.bytes);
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
    if (s) {
      (p.querySelector('.bar > span') as HTMLElement).style.width = `${Math.round(s.fraction * 100)}%`;
      p.querySelector('.ptext')!.textContent = s.queued ? 'Queued' : `Refining ${Math.round(s.fraction * 100)}%`;
    } else if (wasRunning && this.visible) {
      // Finished: status/badge (and maybe thumbnail) changed.
      void this.render();
    }
  }

  private async storageInfo() {
    const est = await navigator.storage?.estimate?.().catch(() => undefined);
    const persisted = await navigator.storage?.persisted?.().catch(() => false);
    $('storage-info').textContent = est
      ? `${formatBytes(est.usage ?? 0)} used${persisted ? ' · persistent' : ' · may be evicted (install to Home Screen)'}`
      : '';
  }

  private onClick(e: MouseEvent) {
    const btn = (e.target as HTMLElement).closest('button');
    const id = btn?.closest('li')?.dataset.id;
    const rec = id ? this.records.get(id) : undefined;
    if (!btn || !rec) return;
    if (btn.dataset.act === 'open') {
      this.app.router.push({ name: 'viewer', id: rec.id });
      return;
    }
    openSessionMenu(this.app, rec, {
      changed: () => void this.render(),
      deleted: () => {
        this.forgetThumb(rec.id);
        void this.render();
      },
    });
  }
}
