/**
 * Stitching harness CLI.
 *
 *   pnpm stitch                         # every fixture in fixtures/
 *   pnpm stitch synthetic-noisy indoor  # selected fixtures
 *   pnpm stitch --pose quatTrue         # synthetic: stitch with ground-truth poses
 *   pnpm stitch --update-baseline       # accept current metrics as baseline
 *
 * Options: --width 4096  --resolution preview|full  --blender feather|average|nearest  --stitcher preview|refined
 *          --true-focal (synthetic: use true focal length)  --seams (seam-cut blending)
 *          --refine '{"match":{"gatePx":200}}' (RefineOptions override)  --tag name (experiment suffix)
 *
 * Writes out/<fixture>/{stitch.jpg, seams.png, crop-N.jpg, zenith.jpg, nadir.jpg, metrics.json}
 * and compares against harness/baselines/<fixture>.json.
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer } from 'vite';
import { chromium } from '@playwright/test';
import type { RunOptions } from './page';
import type { FixturePoses } from '../src/fixture/format';
import { DEG, type Quat, qangle, qconj, qmul } from '../src/math/quat';

type Metrics = Record<string, unknown> & { [k: string]: number | unknown };

function parseArgs(argv: string[]) {
  const flags: Record<string, string | boolean> = {};
  const names: string[] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith('--') && !['update-baseline', 'true-focal', 'gain', 'seams'].includes(k)) {
        flags[k] = next;
        i++;
      } else flags[k] = true;
    } else names.push(a);
  }
  return { flags, names };
}

/** Pose error vs ground truth, after removing the best global yaw (gauge freedom). */
function poseError(poses: FixturePoses): Record<string, number> | null {
  const fr = poses.frames.filter((f) => f.quatTrue);
  if (!fr.length) return null;
  // Global offset ≈ average of per-frame relative rotations (small angles: average quats).
  const rel = fr.map((f) => qmul(f.quat, qconj(f.quatTrue as Quat)));
  const avg = rel.reduce<number[]>((s, q) => {
    const sign = q[3] < 0 ? -1 : 1;
    return s.map((v, i) => v + sign * q[i]!);
  }, [0, 0, 0, 0]);
  const n = Math.hypot(...avg);
  const g = avg.map((v) => v / n) as Quat;
  const errs = fr.map((f) => qangle(f.quat, qmul(g, f.quatTrue as Quat)) / DEG).sort((a, b) => a - b);
  return {
    poseErrMeanDeg: errs.reduce((a, b) => a + b, 0) / errs.length,
    poseErrMaxDeg: errs.at(-1)!,
    poseGlobalOffsetDeg: qangle(g, [0, 0, 0, 1]) / DEG,
  };
}

/** For each metric: which direction is better. Others are informational. */
const DIRECTION: Record<string, 'lower' | 'higher'> = {
  coverage: 'higher',
  seamErrorRaw: 'lower',
  seamErrorRawP95: 'lower',
  gtMAE: 'lower',
  gtPSNR: 'higher',
  holeZenith: 'lower',
  holeNadir: 'lower',
  reprojMedianDeg: 'lower',
  seamErrorCompensated: 'lower',
  reprojP95Deg: 'lower',
  poseErrMeanDeg: 'lower',
  seamDiff: 'lower',
};
/** Relative tolerance before a change counts as a regression. */
const TOLERANCE = 0.02;

function fmt(v: unknown): string {
  return typeof v === 'number' ? (Math.abs(v) < 10 ? v.toFixed(4) : v.toFixed(1)) : String(v);
}

async function main() {
  const { flags, names } = parseArgs(process.argv.slice(2));
  const fixtures = names.length
    ? names
    : readdirSync('fixtures').filter((d) => existsSync(join('fixtures', d, 'poses.json')));
  if (!fixtures.length) throw new Error('no fixtures (see fixtures/README.md, or run `pnpm synth`)');

  const variant = [
    flags.stitcher === 'refined' ? 'refined' : '',
    flags.pose === 'quatTrue' ? 'truepose' : '',
    flags['true-focal'] ? 'truefocal' : '',
    flags.resolution === 'full' ? 'full' : '',
    flags.gain ? 'gain' : '',
    flags.seams ? 'seams' : '',
    flags.width && Number(flags.width) !== 4096 ? `w${flags.width}` : '',
    typeof flags.tag === 'string' ? flags.tag : '',
  ]
    .filter(Boolean)
    .join('-');

  const server = await createServer({ server: { port: 5199, strictPort: false }, logLevel: 'error' });
  await server.listen();
  const url = server.resolvedUrls!.local[0]!;
  const browser = await chromium.launch({ args: ['--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage();
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('[page]', m.text());
  });
  await page.goto(`${url}harness/`);
  await page.waitForFunction(() => 'harness' in window);

  let regressions = 0;
  try {
    for (const name of fixtures) {
      const opts: RunOptions = {
        fixture: `/fixtures/${name}`,
        width: Number(flags.width ?? 4096),
        resolution: (flags.resolution as RunOptions['resolution']) ?? 'preview',
        pose: (flags.pose as RunOptions['pose']) ?? 'quat',
        trueFocal: Boolean(flags['true-focal']),
        blender: (flags.blender as RunOptions['blender']) ?? 'feather',
        stitcher: (flags.stitcher as RunOptions['stitcher']) ?? 'preview',
        bandHeight: flags.band ? Number(flags.band) : undefined,
        gain: Boolean(flags.gain),
        seams: Boolean(flags.seams),
        seamOpts: typeof flags['seam-opts'] === 'string' ? JSON.parse(flags['seam-opts']) : undefined,
        refine: typeof flags.refine === 'string' ? JSON.parse(flags.refine) : undefined,
      };
      const r = await page.evaluate((o) => window.harness.run(o), opts);
      const outDir = join('out', variant ? `${name}--${variant}` : name);
      mkdirSync(outDir, { recursive: true });
      for (const [k, dataUrl] of Object.entries(r.images)) {
        const [head, b64] = dataUrl.split(',');
        const ext = head!.includes('png') ? 'png' : 'jpg';
        writeFileSync(join(outDir, `${k}.${ext}`), Buffer.from(b64!, 'base64'));
      }
      const poses = JSON.parse(readFileSync(join('fixtures', name, 'poses.json'), 'utf8')) as FixturePoses;
      if (r.refinedQuats) poses.frames.forEach((f, k) => (f.quat = r.refinedQuats![k]!));
      if (r.refinedQuats) writeFileSync(join(outDir, 'poses.json'), JSON.stringify(r.refinedQuats));
      const metrics: Metrics = { ...r.metrics, ...(poseError(poses) ?? {}), options: opts };
      writeFileSync(join(outDir, 'metrics.json'), JSON.stringify(metrics, null, 2));

      // Baseline comparison (default options only).
      const baselinePath = join('harness', 'baselines', `${name}${variant ? `--${variant}` : ''}.json`);
      const base = existsSync(baselinePath) ? (JSON.parse(readFileSync(baselinePath, 'utf8')) as Metrics) : null;
      console.log(`\n${name}${variant ? ` (${variant})` : ''} → ${outDir}`);
      const keys = [
        'coverage', 'overlap', 'holeZenith', 'holeNadir', 'seamErrorRaw', 'seamErrorRawP95',
        'seamErrorCompensated', 'gainResidualMax', 'gtMAE', 'gtPSNR',
        'poseErrMeanDeg', 'poseErrMaxDeg', 'reprojBeforeMedianDeg', 'reprojMedianDeg', 'reprojP95Deg',
        'matchCount', 'pairsMatched', 'pairsTried', 'focalScale', 'refineMs', 'stitchMs',
      ];
      for (const k of keys) {
        if (!(k in metrics)) continue;
        const v = metrics[k] as number;
        const b = base?.[k] as number | undefined;
        let mark = '';
        const dir = DIRECTION[k];
        if (b !== undefined && dir) {
          const worse = dir === 'lower' ? v > b * (1 + TOLERANCE) + 1e-6 : v < b * (1 - TOLERANCE) - 1e-6;
          const better = dir === 'lower' ? v < b * (1 - TOLERANCE) : v > b * (1 + TOLERANCE);
          mark = worse ? '  ✗ REGRESSED' : better ? '  ✓ improved' : '';
          if (worse) regressions++;
        }
        console.log(`  ${k.padEnd(16)} ${fmt(v).padStart(10)}${b !== undefined ? `  (baseline ${fmt(b)})` : ''}${mark}`);
      }
      if (flags['update-baseline'] || !base) {
        mkdirSync(join('harness', 'baselines'), { recursive: true });
        const { options: _o, worstTiles: _w, weakPairs: _p, ...keep } = metrics as Record<string, unknown>;
        writeFileSync(baselinePath, JSON.stringify(keep, null, 2) + '\n');
        console.log(`  baseline ${base ? 'updated' : 'created'}: ${baselinePath}`);
      }
      if (Array.isArray(metrics.weakPairs) && metrics.weakPairs.length) {
        console.log(`  weak pairs (<12 inliers): ${(metrics.weakPairs as string[]).length}`);
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
  if (regressions && !flags['update-baseline']) {
    console.error(`\n${regressions} metric regression(s)`);
    process.exit(1);
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
