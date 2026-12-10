import type { Quat } from '../math/quat';

/**
 * Portable stitching contract: (frames, poses) → equirect. Implementations
 * (WebGL preview now, refined worker later, maybe a server someday) all
 * take this input and produce a StitchOutput.
 */
export interface StitchFrame {
  id: string;
  image: ImageBitmap;
  /** Camera→world pose. See src/math/orientation.ts. */
  quat: Quat;
  /** Focal length in this image's pixels. Principal point = image center. */
  focalPx: number;
  /** Per-channel exposure gain (stage hook; identity until gain compensation lands). */
  gain?: [number, number, number];
}

export type Blender = 'feather' | 'average' | 'nearest';

export interface StitchOptions {
  /** Equirect width; height = width / 2. */
  width: number;
  blender?: Blender;
  /** Render in bands of this many rows (bounds GPU memory). Default: whole image up to 4096×2048, else 1024. */
  bandHeight?: number;
}

export interface StitchOutput {
  width: number;
  height: number;
  /** RGBA8, rows top→bottom (v = 0 first). Alpha 0 = no coverage. */
  rgba: Uint8ClampedArray;
  /**
   * Per-pixel stats, RGBA8, same layout:
   *  r: 255 if covered
   *  g: luma std-dev across overlapping frames × 4 (0..1 luma → 0..255 clamps at 0.25)
   *  b: number of overlapping frames
   */
  stats: Uint8ClampedArray;
  ms: number;
}
