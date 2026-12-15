/**
 * Per-device lens calibration.
 *
 * The camera's field of view seeds everything (target spacing, live overlay,
 * stitching), but phones differ: 24–28mm-equivalent main cameras span about
 * 62–75° across the long side. CAMERA_LONG_SIDE_FOV_DEG (iPhone 16) is only
 * the starting guess. Each good refinement solves the focal length; its result
 * is stored here (localStorage, per camera) and used as the next starting
 * point, with a tighter prior as samples agree.
 */
import { CAMERA_LONG_SIDE_FOV_DEG } from '../config';

export interface Lens {
  /** Long-side field of view, degrees. */
  fovDeg: number;
  /** Prior std-dev of log(focal / initial focal) for bundle adjustment. */
  priorFocal: number;
  /** Calibration samples behind fovDeg (0 = the uncalibrated default). */
  samples: number;
}

export interface LensQuality {
  frames: number;
  pairsMatched: number;
  reprojMedianDeg: number;
}

interface Entry {
  samples: number[];
  updatedAt: number;
}

const STORAGE_KEY = 'spherinator.lens.v1';
const MAX_SAMPLES = 7;
/** Anything outside this is a wrong lens (ultrawide, zoom) or a failed solve, not a calibration. */
const FOV_RANGE: [number, number] = [45, 95];

/**
 * Prior width by number of samples. Uncalibrated: wide enough to reach a
 * different phone's lens; calibrated: the ±2% spread seen across far-scene
 * fixtures, so near-object parallax can't drag the focal (see ba.ts).
 */
export function priorForSamples(n: number): number {
  return n === 0 ? 0.15 : n === 1 ? 0.06 : n === 2 ? 0.04 : 0.02;
}

/** Calibrations are per camera; the label identifies it ("Back Camera", "camera2 0, facing back"). */
function key(label: string | undefined): string {
  return label?.trim() || 'environment';
}

function storage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function load(s: Storage | null): Record<string, Entry> {
  try {
    const v = JSON.parse(s?.getItem(STORAGE_KEY) ?? '{}') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, Entry>) : {};
  } catch {
    return {};
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

/**
 * Lens for a camera. Without a label (sessions saved before labels were
 * recorded) use this device's most recent calibration: it's the same phone.
 */
export function lensFor(label: string | undefined, s: Storage | null = storage()): Lens {
  const all = load(s);
  const entry =
    label !== undefined
      ? all[key(label)]
      : Object.values(all).sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const samples = entry?.samples.filter((x) => Number.isFinite(x)) ?? [];
  if (!samples.length) return { fovDeg: CAMERA_LONG_SIDE_FOV_DEG, priorFocal: priorForSamples(0), samples: 0 };
  return { fovDeg: median(samples), priorFocal: priorForSamples(samples.length), samples: samples.length };
}

/** Only well-constrained solves calibrate: enough matched pairs and a tight fit. */
export function isGoodSample(fovDeg: number, q: LensQuality): boolean {
  return (
    Number.isFinite(fovDeg) &&
    fovDeg >= FOV_RANGE[0] &&
    fovDeg <= FOV_RANGE[1] &&
    q.pairsMatched >= Math.max(12, 0.5 * q.frames) &&
    q.reprojMedianDeg <= 0.35
  );
}

/** Record a refined FOV for a camera. Returns whether it was kept. */
export function recordLensSample(
  label: string | undefined,
  fovDeg: number,
  q: LensQuality,
  s: Storage | null = storage(),
  now = Date.now(),
): boolean {
  if (!s || !isGoodSample(fovDeg, q)) return false;
  const all = load(s);
  const k = key(label);
  all[k] = { samples: [...(all[k]?.samples ?? []), fovDeg].slice(-MAX_SAMPLES), updatedAt: now };
  try {
    s.setItem(STORAGE_KEY, JSON.stringify(all));
    return true;
  } catch {
    return false;
  }
}
