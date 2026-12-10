/**
 * App-level refinement jobs, independent of which screen is showing.
 * One runs at a time; others queue. Holds a screen wake lock while running
 * (iOS suspends backgrounded pages, so the app must stay open).
 */
import type { CaptureSession } from '../capture/session';
import { renderRefinedInWorker } from '../stitch/client';
import type { Store } from '../storage/db';
import type { CachedOutput, Outputs } from './outputs';

const PHASE_LABEL = { matching: 'Matching features', stitching: 'Stitching full resolution', encoding: 'Encoding' };

export interface JobStatus {
  /** Short label, e.g. "Stitching full resolution… 42%". */
  text: string;
  /** 0..1 overall-ish progress for compact displays. */
  fraction: number;
  queued: boolean;
}

export class RefineJobs extends EventTarget {
  private jobs = new Map<string, { status: JobStatus; promise: Promise<CachedOutput> }>();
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
      status: { text: 'Waiting for another refinement…', fraction: 0, queued: true } as JobStatus,
      promise: null as unknown as Promise<CachedOutput>,
    };
    const set = (s: JobStatus) => {
      job.status = s;
      this.emit(sess.id);
    };
    job.promise = this.tail.then(() => this.execute(sess, set));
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

  private async execute(sess: CaptureSession, set: (s: JobStatus) => void): Promise<CachedOutput> {
    let lock: WakeLockSentinel | null = null;
    try {
      lock = (await navigator.wakeLock?.request('screen').catch(() => null)) ?? null;
    } catch {
      lock = null;
    }
    const weight = { matching: [0, 0.25], stitching: [0.25, 0.65], encoding: [0.9, 0.1] } as const;
    try {
      set({ text: 'Starting…', fraction: 0, queued: false });
      const gaps = (await this.outputs.get(sess.id, 'preview'))?.gaps ?? [];
      const r = await renderRefinedInWorker(sess, (phase, x) => {
        const [a, w] = weight[phase];
        set({ text: `${PHASE_LABEL[phase]}… ${Math.round(x * 100)}%`, fraction: a + w * x, queued: false });
      });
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
      return { blob: r.blob, gaps };
    } finally {
      void lock?.release().catch(() => undefined);
    }
  }
}
