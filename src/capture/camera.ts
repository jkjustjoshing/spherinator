import { CAMERA_LONG_SIDE_FOV_DEG } from '../config';
import { focalFromFov } from '../math/orientation';

export interface CameraInfo {
  stream: MediaStream;
  track: MediaStreamTrack;
  settings: MediaTrackSettings;
}

export async function startCamera(video: HTMLVideoElement): Promise<CameraInfo> {
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      facingMode: 'environment',
      // Ask for full-sensor 4:3; iOS grants the closest supported format.
      width: { ideal: 4032 },
      height: { ideal: 3024 },
      aspectRatio: { ideal: 4 / 3 },
    },
  });
  video.srcObject = stream;
  await video.play().catch(() => undefined);
  if (!video.videoWidth) {
    await new Promise<void>((r) => video.addEventListener('loadedmetadata', () => r(), { once: true }));
  }
  const track = stream.getVideoTracks()[0]!;
  return { stream, track, settings: track.getSettings() };
}

/**
 * Focal length in video-frame pixels (frame as oriented on screen), for a lens
 * with the given long-side FOV (see capture/lens.ts for per-device values).
 */
export function videoFocalPx(videoWidth: number, videoHeight: number, fovDeg = CAMERA_LONG_SIDE_FOV_DEG): number {
  return focalFromFov(fovDeg, Math.max(videoWidth, videoHeight));
}

/** Long-side FOV (deg) implied by a focal length in frame pixels. */
export function fovFromFocal(focalPx: number, videoWidth: number, videoHeight: number): number {
  return ((2 * Math.atan(Math.max(videoWidth, videoHeight) / 2 / focalPx)) * 180) / Math.PI;
}

/** FOV (deg) of the video frame along its width and height. */
export function videoFovDeg(
  videoWidth: number,
  videoHeight: number,
  fovDeg = CAMERA_LONG_SIDE_FOV_DEG,
): { h: number; v: number } {
  const f = videoFocalPx(videoWidth, videoHeight, fovDeg);
  const fov = (extent: number) => ((2 * Math.atan(extent / 2 / f)) * 180) / Math.PI;
  return { h: fov(videoWidth), v: fov(videoHeight) };
}

/**
 * The on-screen focal length (CSS px) and principal point for a video
 * element using object-fit: cover, so overlays line up with the feed.
 */
export function displayedCamera(
  video: HTMLVideoElement,
  fovDeg = CAMERA_LONG_SIDE_FOV_DEG,
): { f: number; cx: number; cy: number } {
  const W = video.clientWidth || window.innerWidth;
  const H = video.clientHeight || window.innerHeight;
  const vw = video.videoWidth || 3;
  const vh = video.videoHeight || 4;
  const scale = Math.max(W / vw, H / vh);
  return { f: videoFocalPx(vw, vh, fovDeg) * scale, cx: W / 2, cy: H / 2 };
}

/** Grab the current video frame as an ImageBitmap at full stream resolution. */
export async function grabFrame(video: HTMLVideoElement): Promise<ImageBitmap> {
  try {
    return await createImageBitmap(video);
  } catch {
    // Older WebKit: createImageBitmap(video) unsupported; go through a canvas.
    const c = document.createElement('canvas');
    c.width = video.videoWidth;
    c.height = video.videoHeight;
    c.getContext('2d')!.drawImage(video, 0, 0);
    return createImageBitmap(c);
  }
}
