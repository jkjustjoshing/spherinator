import type { Target } from '../../capture/grid';
import { videoFocalPx } from '../../capture/camera';
import { CAMERA_LONG_SIDE_FOV_DEG } from '../../config';
import type { StitchFrame, StitchOutput } from '../types';
import type { JobFrame } from '../job';
import { stitchEquirect } from './webgl';
import { gainsForImages } from '../gain';
import { findGaps } from '../gaps';

export interface PreviewGap {
  id: string;
  yaw: number;
  pitch: number;
}

export interface PreviewRender {
  blob: Blob;
  width: number;
  height: number;
  gaps: PreviewGap[];
  ms: number;
}

/** Stitch captured frames' 1024px previews into an equirect (sensor poses). */
export async function stitchPreviewFrames(
  captured: JobFrame[],
  fovDeg = CAMERA_LONG_SIDE_FOV_DEG,
  width = 4096,
): Promise<StitchOutput> {
  const frames: StitchFrame[] = await Promise.all(
    captured.map(async (f) => {
      const image = await createImageBitmap(f.preview);
      return {
        id: f.targetId,
        image,
        width: image.width,
        height: image.height,
        quat: f.quat,
        focalPx: videoFocalPx(f.width, f.height, fovDeg) * (image.width / f.width),
      };
    }),
  );
  try {
    const gains = gainsForImages(frames.map((f) => ({ image: f.image!, quat: f.quat, focalPx: f.focalPx })));
    frames.forEach((f, k) => (f.gain = gains[k]));
    return await stitchEquirect(frames, { width, blender: 'feather' });
  } finally {
    frames.forEach((f) => f.image?.close());
  }
}

/** Preview stitch → JPEG + coverage gaps (runs inside the stitch worker). */
export async function renderPreview(
  captured: JobFrame[],
  targets: readonly Target[],
  fovDeg = CAMERA_LONG_SIDE_FOV_DEG,
  width = 4096,
): Promise<PreviewRender> {
  const out = await stitchPreviewFrames(captured, fovDeg, width);
  const gaps = findGaps(out, targets).map((g) => ({ id: g.target.id, yaw: g.yaw, pitch: g.pitch }));
  return { blob: await encodeEquirect(out), width: out.width, height: out.height, gaps, ms: out.ms };
}

/** Encode stitch RGBA to a JPEG blob. */
export async function encodeEquirect(out: StitchOutput, quality = 0.9): Promise<Blob> {
  const c = new OffscreenCanvas(out.width, out.height);
  c.getContext('2d')!.putImageData(new ImageData(out.rgba as Uint8ClampedArray<ArrayBuffer>, out.width, out.height), 0, 0);
  return c.convertToBlob({ type: 'image/jpeg', quality });
}
