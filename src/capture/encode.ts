import { CAPTURE } from '../config';

export interface EncodedFrame {
  full: Blob;
  preview: Blob;
  width: number;
  height: number;
}

/** Encode a frame to full-res JPEG + a downscaled preview JPEG. Closes the bitmap. */
export async function encodeBitmap(bitmap: ImageBitmap): Promise<EncodedFrame> {
  const { width, height } = bitmap;
  try {
    const full = new OffscreenCanvas(width, height);
    full.getContext('2d')!.drawImage(bitmap, 0, 0);
    const fullBlob = await full.convertToBlob({ type: 'image/jpeg', quality: CAPTURE.jpegQuality });

    const s = Math.min(1, CAPTURE.previewLongSide / Math.max(width, height));
    const pw = Math.round(width * s);
    const ph = Math.round(height * s);
    const prev = new OffscreenCanvas(pw, ph);
    const ctx = prev.getContext('2d')!;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, pw, ph);
    const previewBlob = await prev.convertToBlob({ type: 'image/jpeg', quality: CAPTURE.previewQuality });

    return { full: fullBlob, preview: previewBlob, width, height };
  } finally {
    bitmap.close();
  }
}
