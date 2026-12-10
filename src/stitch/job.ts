import type { Quat } from '../math/quat';

/**
 * A captured frame as sent to the stitch worker: just data (Blobs are cheap
 * to post — they're shared, not copied).
 */
export interface JobFrame {
  targetId: string;
  /** Camera→world pose. */
  quat: Quat;
  /** Full-resolution size. */
  width: number;
  height: number;
  full: Blob;
  /** ~1024px derivative. */
  preview: Blob;
}
