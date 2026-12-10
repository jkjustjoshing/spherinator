/**
 * Sphere viewer. Two modes:
 *  - live:   overlay inside the capture screen; gap markers → retake.
 *  - stored: the #/s/:id route; title (tap to rename), Share, ⋯ menu.
 */
import type { Target } from '../capture/grid';
import type { CaptureSession } from '../capture/session';
import type { App } from '../app/context';
import { displayName } from '../app/names';
import type { CachedOutput, StoredGap } from '../app/outputs';
import { ensurePlace } from '../app/places';
import type { GeoFix, SessionRecord } from '../storage/db';
import { type SphereViewer, openSphereViewer } from '../viewer/viewer';
import { openSessionMenu, renameSession } from './actions';
import { openShare, shareInfoFor } from './share-sheet';
import { notify } from './sheets';

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

export type ViewerMode =
  | { kind: 'live'; onRetake: (targetId: string) => void; location: () => GeoFix | null }
  | { kind: 'stored'; record: SessionRecord };

export function describeTarget(t: Target): string {
  if (t.pitch === 90) return 'straight-up';
  if (t.pitch === -90) return 'straight-down';
  const ring = t.pitch === 0 ? 'horizon' : t.pitch > 0 ? 'upper' : 'lower';
  return `${ring} ${Math.round(t.yaw)}°`;
}

export class ViewerScreen {
  private sess: CaptureSession | null = null;
  private mode: ViewerMode | null = null;
  private sphere: SphereViewer | null = null;
  private panoUrl: string | null = null;
  private shownKind: 'preview' | 'refined' | null = null;
  private token = 0;

  private els = {
    sheet: $('viewer-sheet'),
    viewer: $('viewer'),
    status: $('viewer-status'),
    close: $<HTMLButtonElement>('viewer-close'),
    badge: $('viewer-badge'),
    refine: $<HTMLButtonElement>('refine-btn'),
    share: $<HTMLButtonElement>('share-pano-btn'),
    more: $<HTMLButtonElement>('viewer-more'),
    title: $<HTMLButtonElement>('viewer-title'),
    refineStatus: $('refine-status'),
  };

  constructor(
    private app: App,
    /** Live-mode close (back to the camera). */
    private onLiveClose: () => void = () => undefined,
  ) {
    const e = this.els;
    e.close.addEventListener('click', () => {
      if (this.mode?.kind === 'stored') app.router.back();
      else {
        this.close();
        this.onLiveClose();
      }
    });
    e.refine.addEventListener('click', () => this.refine());
    e.share.addEventListener('click', () => this.share());
    e.title.addEventListener('click', () => {
      const m = this.mode;
      if (m?.kind === 'stored') void renameSession(app, m.record, { changed: () => void this.reloadRecord() });
    });
    e.more.addEventListener('click', () => {
      const m = this.mode;
      if (m?.kind !== 'stored') return;
      openSessionMenu(
        app,
        m.record,
        {
          changed: () => void this.reloadRecord(),
          deleted: () => app.router.replace({ name: 'list' }),
        },
        ['view', 'share'],
      );
    });
    app.jobs.addEventListener('change', (ev) => {
      if (this.sess && (ev as CustomEvent<string>).detail === this.sess.id) void this.onJobChange();
    });
  }

  get isOpen(): boolean {
    return this.sess !== null;
  }

  get session(): CaptureSession | null {
    return this.sess;
  }

  get isLive(): boolean {
    return this.mode?.kind === 'live';
  }

  async open(sess: CaptureSession, mode: ViewerMode): Promise<void> {
    if (sess.frames.size === 0) return;
    this.close();
    const my = ++this.token;
    this.sess = sess;
    this.mode = mode;
    const e = this.els;
    const stored = mode.kind === 'stored';
    e.sheet.classList.add('show');
    e.sheet.classList.toggle('stored', stored);
    e.close.textContent = stored ? '←' : '✕';
    e.close.setAttribute('aria-label', stored ? 'Back to captures' : 'Close viewer');
    e.title.hidden = !stored;
    e.more.hidden = !stored;
    e.refine.hidden = true;
    e.share.hidden = true;
    e.badge.textContent = '';
    if (stored) this.setTitle(mode.record);
    e.status.textContent = 'Stitching preview…';
    void this.onJobChange();
    if (stored) void this.fillPlace(mode.record);
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    try {
      const refined = await this.app.outputs.get(sess.id, 'refined');
      const use = refined ?? (await this.app.outputs.ensurePreview(sess));
      if (my !== this.token) return;
      await this.show(use, refined ? 'refined' : 'preview', my);
    } catch (err) {
      if (my === this.token) e.status.textContent = `Preview failed: ${String(err)}`;
      console.error(err);
    }
  }

  close(): void {
    this.token++;
    this.sess = null;
    this.mode = null;
    this.shownKind = null;
    this.sphere?.destroy();
    this.sphere = null;
    if (this.panoUrl) URL.revokeObjectURL(this.panoUrl);
    this.panoUrl = null;
    this.els.sheet.classList.remove('show');
    this.els.refineStatus.hidden = true;
  }

  private setTitle(rec: SessionRecord) {
    this.els.title.textContent = displayName(rec);
  }

  private async fillPlace(rec: SessionRecord) {
    const store = this.app.store();
    const next = store && (await ensurePlace(store, rec));
    if (next && this.mode?.kind === 'stored' && this.mode.record.id === next.id) {
      this.mode = { kind: 'stored', record: next };
      this.setTitle(next);
    }
  }

  private async reloadRecord() {
    const m = this.mode;
    if (m?.kind !== 'stored') return;
    const rec = await this.app.store()?.getSession(m.record.id);
    if (!rec || this.mode?.kind !== 'stored' || this.mode.record.id !== rec.id) return;
    this.mode = { kind: 'stored', record: rec };
    this.setTitle(rec);
    this.updateButtons();
  }

  private updateButtons() {
    const e = this.els;
    const sess = this.sess;
    if (!sess || !this.shownKind) return;
    const running = !!this.app.jobs.status(sess.id);
    e.badge.textContent = this.shownKind === 'refined' ? 'Refined' : 'Preview';
    e.refine.hidden = this.shownKind === 'refined' || sess.frames.size < 2;
    e.refine.disabled = running;
    // Stored: Share always (refines first if needed). Live: only once refined.
    e.share.hidden = this.mode?.kind === 'live' && this.shownKind !== 'refined';
  }

  private async show(out: CachedOutput, kind: 'preview' | 'refined', my: number) {
    const sess = this.sess!;
    const mode = this.mode!;
    this.sphere?.destroy();
    if (this.panoUrl) URL.revokeObjectURL(this.panoUrl);
    this.shownKind = kind;
    this.panoUrl = URL.createObjectURL(out.blob);
    this.els.status.textContent = '';
    this.updateButtons();
    const name = (id: string) => {
      const t = sess.targets.find((x) => x.id === id);
      return t ? describeTarget(t) : id;
    };
    const live = mode.kind === 'live';
    const sphere = await openSphereViewer(
      this.els.viewer,
      this.panoUrl,
      out.gaps.map((g: StoredGap) => ({
        id: g.id,
        yaw: g.yaw,
        pitch: g.pitch,
        tooltip: live ? `Gap: tap to retake the ${name(g.id)} frame` : `Gap near the ${name(g.id)} frame`,
      })),
      (id) => {
        if (mode.kind !== 'live' || this.app.jobs.status(sess.id)) return;
        if (sess.frames.has(id) && !confirm(`Retake the ${name(id)} frame?`)) return;
        mode.onRetake(id);
        this.close();
        this.onLiveClose();
      },
    );
    if (my !== this.token) sphere.destroy();
    else this.sphere = sphere;
  }

  private async onJobChange() {
    const sess = this.sess;
    if (!sess) return;
    const s = this.app.jobs.status(sess.id);
    const st = this.els.refineStatus;
    if (s) {
      st.hidden = false;
      st.textContent = s.queued ? s.text : `${s.text} · keep the app open`;
    } else {
      st.hidden = true;
      if (this.shownKind === 'preview') {
        const refined = await this.app.outputs.get(sess.id, 'refined');
        if (refined && this.sess === sess) await this.show(refined, 'refined', this.token);
        await this.reloadRecord();
      }
    }
    this.updateButtons();
  }

  private refine() {
    const sess = this.sess;
    if (!sess) return;
    this.app.jobs.run(sess).catch((err: unknown) => {
      console.error(err);
      notify(`Refinement failed: ${String(err)}`, 8000);
    });
  }

  private share() {
    const sess = this.sess;
    const m = this.mode;
    if (!sess || !m) return;
    const info = m.kind === 'stored' ? shareInfoFor(sess, m.record) : shareInfoFor(sess, undefined, m.location());
    void openShare(this.app, sess, info);
  }
}
