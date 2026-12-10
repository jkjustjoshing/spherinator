import { describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';
import { buildFixtureZip, fixtureName } from './export';
import { CaptureSession } from '../capture/session';
import { DEFAULT_GRID, buildTargets } from '../capture/grid';
import { SCHEMA_VERSION } from '../config';
import type { FixtureMeta, FixturePoses } from './format';

describe('buildFixtureZip', () => {
  it('writes meta, poses and one full + preview jpeg per frame', async () => {
    const targets = buildTargets(DEFAULT_GRID);
    const s = new CaptureSession(targets);
    for (const t of targets.slice(0, 3)) {
      s.add({
        targetId: t.id,
        target: { yaw: t.yaw, pitch: t.pitch },
        quat: [0, 0, 0, 1],
        quatRaw: [0, 0, 0, 1],
        euler: { alpha: 0, beta: 90, gamma: 0 },
        roll: 0,
        speedDegPerSec: 1,
        capturedAt: 0,
        width: 3024,
        height: 4032,
        full: new Blob([new Uint8Array([1, 2, 3])]),
        preview: new Blob([new Uint8Array([4])]),
      });
    }
    const zip = await buildFixtureZip(s, {
      grid: DEFAULT_GRID,
      trackSettings: { width: 4032, height: 3024 },
      yawZeroing: [0, 0, 0, 1],
      userAgent: 'test',
      screen: { width: 393, height: 852, devicePixelRatio: 3 },
    });
    const files = unzipSync(zip);
    const meta = JSON.parse(strFromU8(files['meta.json']!)) as FixtureMeta;
    const poses = JSON.parse(strFromU8(files['poses.json']!)) as FixturePoses;

    expect(meta.schemaVersion).toBe(SCHEMA_VERSION);
    expect(meta.appVersion).toMatch(/\d+\.\d+\.\d+/);
    expect(meta.frameCount).toBe(3);
    expect(meta.camera.fovDeg.v).toBeCloseTo(63.9, 1);
    expect(meta.camera.fovDeg.h).toBeLessThan(meta.camera.fovDeg.v);
    expect(poses.frames.map((f) => f.targetId)).toEqual(targets.slice(0, 3).map((t) => t.id));
    expect([...files[poses.frames[0]!.file]!]).toEqual([1, 2, 3]);
    expect([...files[poses.frames[0]!.preview]!]).toEqual([4]);
  });

  it('fixtureName is timestamped', () => {
    expect(fixtureName(new Date(2026, 11, 9, 8, 5, 3).getTime())).toBe('spherinator-20261209-080503');
  });
});
