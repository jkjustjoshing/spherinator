import { describe, expect, it } from 'vitest';
import { assess } from './assess';
import { DEFAULT_GRID, buildTargets } from './grid';
import { PoseTracker } from './pose';
import { DEG, qfromAxisAngle, qmul } from '../math/quat';

const targets = buildTargets(DEFAULT_GRID);

/** Feed a steady pose for `ms` at 60Hz; returns the tracker and last time. */
function hold(alpha: number, beta: number, gamma: number, ms: number, tracker = new PoseTracker(), t0 = 0) {
  let t = t0;
  for (; t <= t0 + ms; t += 16) tracker.update({ alpha, beta, gamma }, t);
  return { tracker, t: t - 16 };
}

describe('assess', () => {
  it('fires when aligned, level and still long enough', () => {
    const { tracker, t } = hold(0, 90, 0, 300);
    const a = assess(tracker.latest!, targets, new Set(), t);
    expect(a.status).toBe('fire');
    expect(a.nearest!.id).toBe('p+00_y000');
  });

  it('waits for stillness', () => {
    const { tracker, t } = hold(0, 90, 0, 100);
    expect(assess(tracker.latest!, targets, new Set(), t).status).toBe('steady');
  });

  it('moving fast is not still', () => {
    const tr = new PoseTracker();
    let t = 0;
    for (let i = 0; i < 30; i++, t += 16) tr.update({ alpha: i * 1.5, beta: 90, gamma: 0 }, t); // ~94°/s
    expect(tr.latest!.stillSince).toBeNull();
  });

  it('requires level roll near the horizon', () => {
    const { tracker, t } = hold(0, 90, 0, 300);
    const p = tracker.latest!;
    const rolled = { ...p, q: qmul(p.q, qfromAxisAngle([0, 0, 1], 20 * DEG)) };
    expect(assess(rolled, targets, new Set(), t).status).toBe('level');
  });

  it('searches when off-target, guides within the first incomplete ring', () => {
    // zero at yaw 0, then turn 15° (between equator targets at 0 and 30)
    const { tracker } = hold(0, 90, 0, 50);
    const { t } = hold(-15, 90, 0, 300, tracker, 100);
    const captured = new Set(['p+00_y000']);
    const a = assess(tracker.latest!, targets, captured, t);
    expect(a.status).toBe('search');
    expect(a.guided!.id).toBe('p+00_y030');
  });

  it('ignores the roll gate at the zenith', () => {
    const { tracker } = hold(0, 90, 0, 50);
    const { t } = hold(40, 180, 0, 600, tracker, 100); // spun 40° about the view axis
    const a = assess(tracker.latest!, targets, new Set(), t);
    expect(a.nearest!.pitch).toBe(90);
    expect(a.status).toBe('fire');
  });

  it('complete when all captured', () => {
    const { tracker, t } = hold(0, 90, 0, 300);
    expect(assess(tracker.latest!, targets, new Set(targets.map((x) => x.id)), t).status).toBe('complete');
  });
});
