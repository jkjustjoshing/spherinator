/**
 * App-level refinement jobs, independent of which screen is showing.
 * One runs at a time; others queue. Holds a screen wake lock while running
 * (iOS suspends backgrounded pages, so the app must stay open).
 */
import type { CaptureSession } from '../capture/session';
import { renderRefinedInWorker } from '../stitch/client';
import type { Store } from '../storage/db';
import type { CachedOutput, Outputs } from './outputs';
import { errorKind, photoBucket, secondsBucket, track } from './analytics';

const PHASE_LABEL = {
  matching: 'Lining up photos',
  stitching: 'Blending at full resolution',
  encoding: 'Saving',
};

export function isAbort(err: unknown): boolean {
  return (err as Error | undefined)?.name === 'AbortError';
}

export interface JobStatus {
  /** Short label, e.g. "Blending at full resolution… 42%". */
  text: string;
  /** 0..1 overall-ish progress for compact displays. */
  fraction: number;
  queued: boolean;
}

export class RefineJobs extends EventTarget {
  private jobs = new Map<string, { status: JobStatus; promise: Promise<CachedOutput>; abort: AbortController }>();
  private tail: Promise<unknown> = Promise.resolve();

  constructor(
    private outputs: Outputs,
    private getStore: () => Store | null,
  ) {
    super();
  }

  status(id: string): JobStatus | null {
    return this.jobs.get(id)?.status ?? null;
  }

  get busy(): boolean {
    return this.jobs.size > 0;
  }

  private emit(id: string) {
    this.dispatchEvent(new CustomEvent('change', { detail: id }));
  }

  /** Refine `sess` (deduped per session). Resolves with the refined output. */
  run(sess: CaptureSession): Promise<CachedOutput> {
    const existing = this.jobs.get(sess.id);
    if (existing) return existing.promise;
    const job = {
      status: { text: 'Waiting for another sphere to finish…', fraction: 0, queued: true } as JobStatus,
      promise: null as unknown as Promise<CachedOutput>,
      abort: new AbortController(),
    };
    const set = (s: JobStatus) => {
      job.status = s;
      this.emit(sess.id);
    };
    job.promise = this.tail.then(() => this.execute(sess, set, job.abort.signal));
    this.tail = job.promise.catch(() => undefined);
    this.jobs.set(sess.id, job);
    this.emit(sess.id);
    void job.promise
      .finally(() => {
        this.jobs.delete(sess.id);
        this.emit(sess.id);
      })
      .catch(() => undefined);
    return job.promise;
  }

  /** Stop a running or queued job (e.g. its capture is being deleted). Resolves once it has settled. */
  async cancel(id: string): Promise<void> {
    const job = this.jobs.get(id);
    if (!job) return;
    job.abort.abort(new DOMException('Cancelled', 'AbortError'));
    await job.promise.catch(() => undefined);
  }

  private async execute(sess: CaptureSession, set: (s: JobStatus) => void, signal: AbortSignal): Promise<CachedOutput> {
    signal.throwIfAborted();
    let lock: WakeLockSentinel | null = null;
    try {
      lock = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;
    } catch {
      lock = null;
    }
    const weight = { matching: [0, 0.25], stitching: [0.25, 0.65], encoding: [0.9, 0.1] } as const;
    const started = performance.now();
    const device = {
      photos: photoBucket(sess.frames.size),
      cores: navigator.hardwareConcurrency || 0,
      memory: (navigator as { deviceMemory?: number }).deviceMemory ?? 0,
    };
    const duration = () => secondsBucket((performance.now() - started) / 1000);
    try {
      set({ text: 'Starting…', fraction: 0, queued: false });
      const gaps = (await this.outputs.get(sess.id, 'preview'))?.gaps ?? [];
      const r = await renderRefinedInWorker(
        sess,
        (phase, x) => {
          const [a, w] = weight[phase];
          set({ text: `${PHASE_LABEL[phase]}… ${Math.round(x * 100)}%`, fraction: a + w * x, queued: false });
        },
        undefined,
        signal,
      );
      signal.throwIfAborted();
      const saved = await this.outputs
        .save(sess.id, 'refined', r.blob, r.width, r.height, {
          ...r.metrics,
          gaps,
          quats: r.quats,
          focalScale: r.focalScale,
        })
        .then(
          () => true,
          (err: unknown) => {
            // Still usable this session (in-memory cache); just not persisted.
            console.error('refined render not saved', err);
            return false;
          },
        );
      if (saved) await this.getStore()?.updateSession(sess.id, { status: 'stitched', updatedAt: Date.now() });
      console.info('refined', r.metrics);
      track('refine-done', { ...device, duration: duration(), saved });
      return { blob: r.blob, gaps };
    } catch (err) {
      if (isAbort(err)) track('refine-cancelled', { ...device, duration: duration() });
      else track('refine-failed', { ...device, duration: duration(), kind: errorKind(err) });
      throw err;
    } finally {
      void lock?.release().catch(() => undefined);
    }
  }
}
