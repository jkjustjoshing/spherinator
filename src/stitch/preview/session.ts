import type { CaptureSession } from '../../capture/session';
import { videoFocalPx } from '../../capture/camera';
import type { StitchFrame, StitchOutput } from '../types';
import { stitchEquirect } from './webgl';
import { gainsForImages } from '../gain';

/** Stitch a capture session's 1024px previews into an equirect. */
export async function stitchSessionPreview(session: CaptureSession, width = 4096): Promise<StitchOutput> {
  const frames: StitchFrame[] = await Promise.all(
    session.ordered().map(async (f) => {
      const image = await createImageBitmap(f.preview);
      return {
        id: f.targetId,
        image,
        width: image.width,
        height: image.height,
        quat: f.quat,
        focalPx: videoFocalPx(f.width, f.height) * (image.width / f.width),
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

/** Encode stitch RGBA to a JPEG blob. */
export async function encodeEquirect(out: StitchOutput, quality = 0.9): Promise<Blob> {
  const c = new OffscreenCanvas(out.width, out.height);
  c.getContext('2d')!.putImageData(new ImageData(out.rgba as Uint8ClampedArray<ArrayBuffer>, out.width, out.height), 0, 0);
  return c.convertToBlob({ type: 'image/jpeg', quality });
}
