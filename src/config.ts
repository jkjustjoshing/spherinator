/** Bump on any breaking change to stored/exported data shapes. */
export const SCHEMA_VERSION = 2;
/** Oldest fixture schema the harness still reads (v2 only added optional fields). */
export const MIN_FIXTURE_SCHEMA_VERSION = 1;

/** Public URL shared by the "Share app" button. */
export const APP_URL = 'https://spherinator.app';

export const APP_VERSION: string = typeof __APP_VERSION__ === 'string' ? __APP_VERSION__ : 'dev';

export const CAPTURE = {
  /** Max angle between camera axis and target for auto-capture. */
  alignDeg: 6,
  /** Max |roll| from level portrait. Ignored near the poles. */
  rollDeg: 10,
  /** Roll gate only applies when |pitch| is below this. */
  rollGateMaxPitchDeg: 60,
  /** Angular speed must stay below this... */
  stillDegPerSec: 10,
  /** ...for this long before auto-capture fires. */
  stillMs: 150,
  /** Manual shutter assigns to the nearest uncaptured target within this angle. */
  manualMaxDeg: 25,
  jpegQuality: 0.92,
  previewLongSide: 1024,
  previewQuality: 0.85,
} as const;

/**
 * iPhone 16 main camera, 26mm-equivalent on a 4:3 sensor: FOV across the
 * LONG side of the frame. Short-side FOV is derived from the actual stream
 * aspect. Nominal 26mm is 67.3°. Bundle adjustment on real fixtures:
 *   outdoor-1-partial (far scene, matches mostly on distant buildings): ×1.018 → 66.4°
 *   indoor-1 (near objects): ×1.067 → 63.9°, biased: pivoting around the body
 *     instead of the lens adds parallax that BA absorbs as a longer focal.
 * Use the far-scene value. Refinement still solves focal per session.
 *
 * Only the starting guess: other phones' lenses differ by ~±10%. capture/lens.ts
 * stores each refinement's solved FOV per camera and uses that instead.
 */
export const CAMERA_LONG_SIDE_FOV_DEG = 66.4;
