import type { Quat, Vec3 } from '../math/quat';

/**
 * Portable stitching contract: (frames, poses) → equirect. Implementations
 * (WebGL preview now, refined worker later, maybe a server someday) all
 * take this input and produce a StitchOutput.
 */
export interface StitchFrame {
  id: string;
  /** Decoded image, or provide `load` to decode lazily (bounded memory for full-res). */
  image?: ImageBitmap;
  /**
   * Lazy decode. The stitcher passes the size it actually needs (sampling
   * density of the output), which is often well below full resolution.
   */
  load?: (size?: DecodeSize) => Promise<ImageBitmap>;
  width: number;
  height: number;
  /** Camera→world pose. See src/math/orientation.ts. */
  quat: Quat;
  /** Focal length in this image's pixels. Principal point = image center. */
  focalPx: number;
  /**
   * Camera center (world frame, proxy units) when the lens moved between
   * shots; omit for a pure rotation. See src/stitch/proxy.ts.
   */
  origin?: Vec3;
  /** Proxy floor depth and output viewpoint (proxy units), same for every frame. See proxy.ts. */
  floor?: number;
  eye?: Vec3;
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
  /** Skip the per-pixel stats readback (saves memory for final renders). */
  stats?: boolean;
  /**
   * Seam-cut blending: per-frame soft masks over an equirect grid (see
   * src/stitch/seams.ts), indexed like `frames`. Replaces feather weights.
   */
  seams?: { width: number; height: number; mask(k: number): Uint8Array };
  onProgress?: (fraction: number) => void;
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
  /** Lazy full-res decodes, time spent decoding / uploading (incl. mipmaps), band count. */
  timing?: { decodes: number; decodeMs: number; uploadMs: number; bands: number };
}

export interface DecodeSize {
  width: number;
  height: number;
}

/**
 * Decode a Blob, optionally straight to a smaller size (cheaper GPU upload
 * and mipmapping). 'low' quality: 'high'/'medium' resampling cost more than
 * a full decode in Chrome, with no visible difference after mipmapping.
 */
export function decodeBlob(blob: Blob, size?: DecodeSize): Promise<ImageBitmap> {
  return size
    ? createImageBitmap(blob, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: 'low' })
    : createImageBitmap(blob);
}
