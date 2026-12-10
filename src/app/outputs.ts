/**
 * Cached stitch outputs (preview, refined, thumb) for a session: IndexedDB
 * when available, with an in-memory fallback.
 */
import type { CaptureSession } from '../capture/session';
import { stitchPreviewInWorker } from '../stitch/client';
import type { OutputKind, Store } from '../storage/db';

export interface StoredGap {
  id: string;
  yaw: number;
  pitch: number;
}

export interface CachedOutput {
  blob: Blob;
  gaps: StoredGap[];
}

export type StitchKind = 'preview' | 'refined';

const THUMB_WIDTH = 512;

export async function makeThumb(src: Blob, maxWidth = THUMB_WIDTH): Promise<Blob> {
  let bmp: ImageBitmap;
  try {
    // Decode straight to thumbnail size where supported (cheap for 8192 renders).
    const probe = await createImageBitmap(src);
    const w = Math.min(maxWidth, probe.width);
    const h = Math.round((probe.height * w) / probe.width);
    probe.close();
    bmp = await createImageBitmap(src, { resizeWidth: w, resizeHeight: h, resizeQuality: 'medium' });
  } catch {
    bmp = await createImageBitmap(src);
  }
  const w = Math.min(maxWidth, bmp.width);
  const h = Math.round((bmp.height * w) / bmp.width);
  const c = new OffscreenCanvas(w, h);
  c.getContext('2d')!.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}

export class Outputs {
  private memory = new Map<string, CachedOutput>();

  constructor(private getStore: () => Store | null) {}

  private key(id: string, kind: OutputKind) {
    return `${id}:${kind}`;
  }

  invalidate(sessionId: string): void {
    for (const k of ['preview', 'refined', 'thumb'] as const) this.memory.delete(this.key(sessionId, k));
  }

  async get(sessionId: string, kind: OutputKind): Promise<CachedOutput | null> {
    const o = await this.getStore()?.getOutput(sessionId, kind);
    if (o) return { blob: o.blob, gaps: (o.metrics.gaps as StoredGap[] | undefined) ?? [] };
    return this.memory.get(this.key(sessionId, kind)) ?? null;
  }

  async save(
    sessionId: string,
    kind: OutputKind,
    blob: Blob,
    width: number,
    height: number,
    metrics: Record<string, unknown>,
  ): Promise<void> {
    this.memory.set(this.key(sessionId, kind), { blob, gaps: (metrics.gaps as StoredGap[]) ?? [] });
    const store = this.getStore();
    if (store && (await store.getSession(sessionId))) {
      await store.putOutput({ sessionId, kind, blob, width, height, createdAt: Date.now(), metrics });
    }
    // Upgrade a missing or single-frame thumbnail once a stitch exists.
    if (kind !== 'thumb' && (await this.thumbSource(sessionId)) !== 'stitch') {
      await this.saveThumb(sessionId, blob, 'stitch').catch((err: unknown) => console.warn('thumb failed', err));
    }
  }

  private async thumbSource(sessionId: string): Promise<'stitch' | 'frame' | null> {
    const o = await this.getStore()?.getOutput(sessionId, 'thumb');
    if (o) return (o.metrics.source as 'stitch' | 'frame' | undefined) ?? 'stitch';
    return this.memory.has(this.key(sessionId, 'thumb')) ? 'stitch' : null;
  }

  private async saveThumb(sessionId: string, src: Blob, source: 'stitch' | 'frame'): Promise<Blob> {
    const thumb = await makeThumb(src);
    const bmp = await createImageBitmap(thumb);
    const { width, height } = bmp;
    bmp.close();
    await this.save(sessionId, 'thumb', thumb, width, height, { source });
    return thumb;
  }

  /** Stitched preview, computing and caching it if needed. */
  async ensurePreview(sess: CaptureSession): Promise<CachedOutput> {
    const cached = await this.get(sess.id, 'preview');
    if (cached) return cached;
    const out = await stitchPreviewInWorker(sess);
    await this.save(sess.id, 'preview', out.blob, out.width, out.height, { gaps: out.gaps, stitchMs: out.ms }).catch(
      (err: unknown) => console.error('preview not saved', err),
    );
    return { blob: out.blob, gaps: out.gaps };
  }

  /** Thumbnail for the list: cached, else from a stitch output, else from the first horizon frame. */
  async thumb(sessionId: string): Promise<Blob | null> {
    const cached = await this.get(sessionId, 'thumb');
    if (cached) return cached.blob;
    const src = (await this.get(sessionId, 'preview')) ?? (await this.get(sessionId, 'refined'));
    if (src) return this.saveThumb(sessionId, src.blob, 'stitch');
    const frames = (await this.getStore()?.getFrames(sessionId)) ?? [];
    if (!frames.length) return null;
    const pick = frames.find((f) => f.target.pitch === 0 && f.target.yaw === 0) ?? frames.find((f) => f.target.pitch === 0) ?? frames[0]!;
    return this.saveThumb(sessionId, pick.preview, 'frame');
  }
}
