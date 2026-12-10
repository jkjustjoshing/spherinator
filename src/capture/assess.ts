import { DEG, angleBetween3 } from '../math/quat';
import { forwardOf, rollOf, yawPitchFromDir } from '../math/orientation';
import { CAPTURE } from '../config';
import type { Target } from './grid';
import type { PoseSample } from './pose';

export type CaptureStatus = 'complete' | 'search' | 'level' | 'steady' | 'fire';

export interface Assessment {
  status: CaptureStatus;
  /** Target the UI should guide toward (ring-ordered). */
  guided: Target | null;
  /** Nearest uncaptured target of any ring, and its angular distance. */
  nearest: Target | null;
  nearestDeg: number;
  yaw: number;
  pitch: number;
  roll: number | null;
  rollOk: boolean;
}

/**
 * Pure capture-gate logic: given a pose and what's been captured, decide
 * what the user should do and whether to auto-fire.
 */
export function assess(
  pose: PoseSample,
  targets: readonly Target[],
  captured: ReadonlySet<string>,
  now: number,
): Assessment {
  const f = forwardOf(pose.q);
  const { yaw, pitch } = yawPitchFromDir(f);
  const roll = rollOf(pose.q);
  const rollOk =
    Math.abs(pitch) >= CAPTURE.rollGateMaxPitchDeg || roll === null || Math.abs(roll) <= CAPTURE.rollDeg;

  let nearest: Target | null = null;
  let nearestDeg = Infinity;
  for (const t of targets) {
    if (captured.has(t.id)) continue;
    const d = angleBetween3(f, t.dir) / DEG;
    if (d < nearestDeg) {
      nearestDeg = d;
      nearest = t;
    }
  }

  // Guide within the first ring that still has uncaptured targets.
  let guided: Target | null = null;
  const pending = targets.filter((t) => !captured.has(t.id));
  if (pending.length) {
    const ring = Math.min(...pending.map((t) => t.ring));
    let best = Infinity;
    for (const t of pending) {
      if (t.ring !== ring) continue;
      const d = angleBetween3(f, t.dir) / DEG;
      if (d < best) {
        best = d;
        guided = t;
      }
    }
  }

  let status: CaptureStatus;
  if (!nearest) status = 'complete';
  else if (nearestDeg > CAPTURE.alignDeg) status = 'search';
  else if (!rollOk) status = 'level';
  else if (pose.stillSince === null || now - pose.stillSince < CAPTURE.stillMs) status = 'steady';
  else status = 'fire';

  return { status, guided, nearest, nearestDeg, yaw, pitch, roll, rollOk };
}
