import type { FixtureMeta, FixturePose, FixturePoses } from './format';
import type { StitchFrame } from '../stitch/types';
import { SCHEMA_VERSION } from '../config';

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
  if (meta.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(`fixture schemaVersion ${meta.schemaVersion} != ${SCHEMA_VERSION}; needs migration`);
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
}

export async function loadFrames(fx: LoadedFixture, opts: FrameLoadOptions): Promise<StitchFrame[]> {
  const fullFocal = opts.focalPx ?? fx.meta.camera.focalPx;
  return Promise.all(
    fx.poses.map(async (p) => {
      const path = opts.resolution === 'preview' ? p.preview : p.file;
      const r = await fetch(`${fx.base}/${path}`);
      if (!r.ok) throw new Error(`${path}: ${r.status}`);
      const image = await createImageBitmap(await r.blob());
      const quat = opts.pose === 'quatTrue' && p.quatTrue ? p.quatTrue : p.quat;
      return { id: p.targetId, image, quat, focalPx: fullFocal * (image.width / p.width) };
    }),
  );
}
