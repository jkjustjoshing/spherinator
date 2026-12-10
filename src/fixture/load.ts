import { type DecodeSize, decodeBlob } from '../stitch/types';
import type { FixtureMeta, FixturePose, FixturePoses } from './format';
import type { StitchFrame } from '../stitch/types';
import { MIN_FIXTURE_SCHEMA_VERSION, SCHEMA_VERSION } from '../config';

export interface LoadedFixture {
  base: string;
  meta: FixtureMeta;
  poses: FixturePose[];
}

export async function loadFixture(base: string): Promise<LoadedFixture> {
  const get = async <T>(p: string) => {
    const r = await fetch(`${base}/${p}`);
    if (!r.ok) throw new Error(`${base}/${p}: ${r.status}`);
    return (await r.json()) as T;
  };
  const [meta, poses] = await Promise.all([get<FixtureMeta>('meta.json'), get<FixturePoses>('poses.json')]);
  if (meta.schemaVersion < MIN_FIXTURE_SCHEMA_VERSION || meta.schemaVersion > SCHEMA_VERSION) {
    throw new Error(
      `fixture schemaVersion ${meta.schemaVersion} outside ${MIN_FIXTURE_SCHEMA_VERSION}..${SCHEMA_VERSION}; needs migration`,
    );
  }
  return { base, meta, poses: poses.frames };
}

export interface FrameLoadOptions {
  /** 'preview' (1024px) or 'full'. */
  resolution: 'preview' | 'full';
  /** Synthetic fixtures: use ground-truth poses instead of measured ones. */
  pose?: 'quat' | 'quatTrue';
  /** Override focal length (full-frame px), e.g. the synthetic true focal. */
  focalPx?: number;
  /** Decode on demand inside the stitcher instead of up front (full-res memory). */
  lazy?: boolean;
}

export async function loadFrames(fx: LoadedFixture, opts: FrameLoadOptions): Promise<StitchFrame[]> {
  const fullFocal = opts.focalPx ?? fx.meta.camera.focalPx;
  return Promise.all(
    fx.poses.map(async (p) => {
      const path = opts.resolution === 'preview' ? p.preview : p.file;
      const fetchBitmap = async (size?: DecodeSize) => {
        const r = await fetch(`${fx.base}/${path}`);
        if (!r.ok) throw new Error(`${path}: ${r.status}`);
        return decodeBlob(await r.blob(), size);
      };
      const quat = opts.pose === 'quatTrue' && p.quatTrue ? p.quatTrue : p.quat;
      if (opts.lazy && opts.resolution === 'full') {
        return { id: p.targetId, load: fetchBitmap, width: p.width, height: p.height, quat, focalPx: fullFocal };
      }
      const image = await fetchBitmap(undefined);
      return {
        id: p.targetId,
        image,
        width: image.width,
        height: image.height,
        quat,
        focalPx: fullFocal * (image.width / p.width),
      };
    }),
  );
}
