/**
 * Generate synthetic fixtures with exact ground truth.
 *
 *   pnpm synth                 # all presets
 *   pnpm synth synthetic-noisy # one preset
 *
 * Each fixture mimics a real capture: frames rendered from a procedural
 * equirect scene at the grid targets plus "hand" jitter (the true pose),
 * while poses.json stores the true pose corrupted by simulated sensor error
 * (per-frame noise + yaw drift random walk). `quatTrue` keeps the truth.
 */
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import { DEFAULT_GRID, buildTargets } from '../../src/capture/grid';
import { CAMERA_LONG_SIDE_FOV_DEG, CAPTURE, SCHEMA_VERSION } from '../../src/config';
import {
  DEG,
  IDENTITY,
  type Quat,
  type Vec3,
  deviceOrientationFromQuat,
  normalize3,
  qfromAxisAngle,
  qfromDeviceOrientation,
  qmul,
} from '../../src/math/quat';
import { focalFromFov, rollOf } from '../../src/math/orientation';
import { CONVENTIONS, type FixtureMeta, type FixturePoses } from '../../src/fixture/format';
import { type Image, generateScene, mulberry32 } from './scene';
import { downsample, renderView, resizeLongSide } from './render';

interface Preset {
  seed: number;
  /** Std dev of hand jitter around each target (true pose), degrees. */
  handJitterDeg: number;
  /** Std dev of per-frame sensor error on each axis, degrees. */
  sensorNoiseDeg: number;
  /** Std dev of yaw drift added per frame (random walk), degrees. */
  yawDriftDeg: number;
  /** Max ± per-frame exposure gain deviation (0 = none). */
  exposure: number;
  /** FOV error: true long-side FOV = assumed × (1 + fovError). */
  fovError: number;
}

const PRESETS: Record<string, Preset> = {
  'synthetic-clean': { seed: 1, handJitterDeg: 2, sensorNoiseDeg: 0, yawDriftDeg: 0, exposure: 0, fovError: 0 },
  'synthetic-noisy': { seed: 2, handJitterDeg: 2, sensorNoiseDeg: 0.7, yawDriftDeg: 0.25, exposure: 0, fovError: 0 },
  'synthetic-hard': { seed: 3, handJitterDeg: 3, sensorNoiseDeg: 1.2, yawDriftDeg: 0.4, exposure: 0.2, fovError: -0.03 },
  // Other phones' lenses: a 24mm-equivalent main camera is ~11% wider than the
  // assumed iPhone 16 FOV; a 28mm one ~8% narrower.
  'synthetic-fov-wide': { seed: 4, handJitterDeg: 2, sensorNoiseDeg: 0.7, yawDriftDeg: 0.25, exposure: 0, fovError: 0.11 },
  'synthetic-fov-narrow': { seed: 5, handJitterDeg: 2, sensorNoiseDeg: 0.7, yawDriftDeg: 0.25, exposure: 0, fovError: -0.08 },
};

const FRAME_W = 1512; // portrait 3:4, half of iPhone 16 full res, keeps fixtures small
const FRAME_H = 2016;
const SCENE_W = 8192;

function gauss(rnd: () => number): number {
  const u = Math.max(rnd(), 1e-12);
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

/** Random small rotation with std dev `sigmaDeg` about each axis. */
function randomRotation(rnd: () => number, sigmaDeg: number): Quat {
  if (sigmaDeg === 0) return IDENTITY;
  const v: Vec3 = [gauss(rnd) * sigmaDeg, gauss(rnd) * sigmaDeg, gauss(rnd) * sigmaDeg];
  return qfromAxisAngle(normalize3(v), Math.hypot(v[0], v[1], v[2]) * DEG);
}

function toJpeg(img: Image, quality: number): Buffer {
  return jpeg.encode({ width: img.width, height: img.height, data: Buffer.from(img.data.buffer) }, quality).data;
}

function generate(name: string, p: Preset, scene: Image) {
  const dir = join('fixtures', name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(join(dir, 'frames'), { recursive: true });
  mkdirSync(join(dir, 'previews'), { recursive: true });

  const rnd = mulberry32(p.seed * 7919);
  const targets = buildTargets(DEFAULT_GRID);
  const assumedF = focalFromFov(CAMERA_LONG_SIDE_FOV_DEG, FRAME_H);
  const trueF = focalFromFov(CAMERA_LONG_SIDE_FOV_DEG * (1 + p.fovError), FRAME_H);

  let drift = 0;
  const frames: FixturePoses['frames'] = [];
  const gains: number[] = [];
  const t0 = Date.UTC(2026, 11, 9, 12, 0, 0);

  targets.forEach((t, k) => {
    // Upright portrait camera aimed at the target, then hand jitter.
    const aim = qfromDeviceOrientation(-t.yaw, 90 + t.pitch, 0);
    const qTrue = qmul(randomRotation(rnd, p.handJitterDeg), aim);
    drift += gauss(rnd) * p.yawDriftDeg;
    const qMeas = qmul(qmul(qfromAxisAngle([0, 0, 1], drift * DEG), randomRotation(rnd, p.sensorNoiseDeg)), qTrue);
    const gain = 1 + (rnd() * 2 - 1) * p.exposure;
    gains.push(gain);

    const img = renderView(scene, qTrue, FRAME_W, FRAME_H, trueF, gain);
    writeFileSync(join(dir, 'frames', `${t.id}.jpg`), toJpeg(img, 92));
    writeFileSync(join(dir, 'previews', `${t.id}.jpg`), toJpeg(resizeLongSide(img, CAPTURE.previewLongSide), 85));

    frames.push({
      targetId: t.id,
      file: `frames/${t.id}.jpg`,
      preview: `previews/${t.id}.jpg`,
      target: { yaw: t.yaw, pitch: t.pitch },
      quat: qMeas,
      quatRaw: qMeas,
      euler: deviceOrientationFromQuat(qMeas),
      roll: rollOf(qMeas),
      speedDegPerSec: 2,
      capturedAt: new Date(t0 + k * 3000).toISOString(),
      width: FRAME_W,
      height: FRAME_H,
      quatTrue: qTrue,
    });
    process.stdout.write('.');
  });

  const meta: FixtureMeta = {
    kind: 'spherinator-fixture',
    schemaVersion: SCHEMA_VERSION,
    appVersion: 'synthetic',
    sessionId: name,
    createdAt: new Date(t0).toISOString(),
    exportedAt: new Date(t0).toISOString(),
    frameCount: frames.length,
    grid: DEFAULT_GRID,
    capture: { ...CAPTURE },
    device: { userAgent: 'synthetic', screen: { width: 393, height: 852, devicePixelRatio: 3 } },
    camera: {
      trackSettings: {},
      frameWidth: FRAME_W,
      frameHeight: FRAME_H,
      longSideFovDeg: CAMERA_LONG_SIDE_FOV_DEG,
      fovDeg: {
        h: (2 * Math.atan(FRAME_W / 2 / assumedF)) / DEG,
        v: (2 * Math.atan(FRAME_H / 2 / assumedF)) / DEG,
      },
      focalPx: assumedF,
    },
    yawZeroing: IDENTITY,
    conventions: CONVENTIONS,
    synthetic: {
      preset: p,
      sceneWidth: SCENE_W,
      trueFocalPx: trueF,
      gains,
      groundTruth: 'ground-truth.jpg',
    },
  };
  writeFileSync(join(dir, 'meta.json'), JSON.stringify(meta, null, 2));
  writeFileSync(join(dir, 'poses.json'), JSON.stringify({ schemaVersion: SCHEMA_VERSION, frames }, null, 2));
  writeFileSync(join(dir, 'ground-truth.jpg'), toJpeg(downsample(scene, 2), 92));
  console.log(` ${name}`);
}

const wanted = process.argv.slice(2);
const names = wanted.length ? wanted : Object.keys(PRESETS);
const scenes = new Map<number, Image>();
for (const name of names) {
  const p = PRESETS[name];
  if (!p) throw new Error(`unknown preset ${name}; have ${Object.keys(PRESETS).join(', ')}`);
  if (!scenes.has(p.seed)) scenes.set(p.seed, generateScene(SCENE_W, p.seed));
  generate(name, p, scenes.get(p.seed)!);
}
