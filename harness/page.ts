/**
 * Browser side of the stitching harness. Runs the real app code (WebGL etc.)
 * in headless Chromium; harness/run.ts drives it via Playwright.
 */
import { loadFixture, loadFrames, type FrameLoadOptions } from '../src/fixture/load';
import { stitchEquirect } from '../src/stitch/preview/webgl';
import { computeMetrics } from '../src/stitch/metrics';
import { gainsForImages } from '../src/stitch/gain';
import type { Blender, StitchOutput } from '../src/stitch/types';
import { type Quat, qfromDeviceOrientation } from '../src/math/quat';
import { refineInWorker } from '../src/stitch/refine/client';
import type { RefineOptions } from '../src/stitch/refine/refine';
import { type SeamOptions, type SeamResult, seamsForImages } from '../src/stitch/seams';
import { renderView } from './synth/render';
import type { Image } from './synth/scene';

export interface RunOptions {
  fixture: string; // URL base, e.g. /fixtures/synthetic-clean
  width: number;
  resolution: FrameLoadOptions['resolution'];
  pose: 'quat' | 'quatTrue';
  trueFocal: boolean;
  blender: Blender;
  stitcher: 'preview' | 'refined';
  bandHeight?: number;
  gain: boolean;
  refine?: RefineOptions;
  seams?: boolean;
  seamOpts?: SeamOptions;
}

function pct(xs: number[], q: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))]!;
}

async function toDataUrl(img: Image, type = 'image/jpeg', quality = 0.9): Promise<string> {
  const c = new OffscreenCanvas(img.width, img.height);
  c.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(img.data), img.width, img.height), 0, 0);
  const blob = await c.convertToBlob({ type, quality });
  return new Promise((res) => {
    const fr = new FileReader();
    fr.onload = () => res(fr.result as string);
    fr.readAsDataURL(blob);
  });
}

function crop(src: Image, cx: number, cy: number, size: number): Image {
  const out = new Uint8ClampedArray(size * size * 4);
  for (let y = 0; y < size; y++) {
    const sy = Math.min(src.height - 1, Math.max(0, Math.round(cy - size / 2 + y)));
    for (let x = 0; x < size; x++) {
      const sx = (((Math.round(cx - size / 2 + x)) % src.width) + src.width) % src.width;
      const si = (sy * src.width + sx) * 4;
      out.set(src.data.subarray(si, si + 4), (y * size + x) * 4);
    }
  }
  return { width: size, height: size, data: out };
}

/** Seam heatmap: black = single coverage, blue→yellow = disagreement, magenta = hole. */
function seamMap(out: StitchOutput, scale: number): Image {
  const w = Math.floor(out.width / scale);
  const h = Math.floor(out.height / scale);
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = ((y * scale) * out.width + x * scale) * 4;
      const o = (y * w + x) * 4;
      if (!out.stats[i]) {
        data.set([255, 0, 255, 255], o);
        continue;
      }
      const n = out.stats[i + 2]!;
      const t = Math.min(1, out.stats[i + 1]! / 128);
      if (n < 2) data.set([0, 0, 0, 255], o);
      else data.set([255 * t, 255 * t, 255 * (1 - t) * 0.6 + 40, 255], o);
    }
  }
  return { width: w, height: h, data };
}

async function loadImage(url: string, w: number, h: number): Promise<Image | null> {
  const r = await fetch(url);
  if (!r.ok) return null;
  const bmp = await createImageBitmap(await r.blob(), { resizeWidth: w, resizeHeight: h, resizeQuality: 'high' });
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.drawImage(bmp, 0, 0);
  return { width: w, height: h, data: ctx.getImageData(0, 0, w, h).data };
}

/** Area-weighted mean abs error vs ground truth over covered pixels, 0..255. */
function compareToTruth(out: StitchOutput, gt: Image): { gtMAE: number; gtPSNR: number } {
  let wsum = 0;
  let abs = 0;
  let sq = 0;
  for (let y = 0; y < out.height; y++) {
    const wgt = Math.cos((0.5 - (y + 0.5) / out.height) * Math.PI);
    for (let x = 0; x < out.width; x++) {
      const i = (y * out.width + x) * 4;
      if (!out.rgba[i + 3]) continue;
      for (let c = 0; c < 3; c++) {
        const d = out.rgba[i + c]! - gt.data[i + c]!;
        abs += Math.abs(d) * wgt;
        sq += d * d * wgt;
      }
      wsum += 3 * wgt;
    }
  }
  const mse = sq / wsum;
  return { gtMAE: abs / wsum, gtPSNR: 10 * Math.log10((255 * 255) / mse) };
}

async function run(o: RunOptions) {
  const status = document.getElementById('status')!;
  status.textContent = `loading ${o.fixture}`;
  const fx = await loadFixture(o.fixture);
  const synthetic = fx.meta.synthetic as { trueFocalPx?: number; groundTruth?: string } | undefined;
  const t0 = performance.now();
  const frames = await loadFrames(fx, {
    resolution: o.resolution,
    pose: o.pose,
    focalPx: o.trueFocal && synthetic?.trueFocalPx ? synthetic.trueFocalPx : undefined,
    lazy: true,
  });
  const loadMs = performance.now() - t0;

  let refined: Record<string, unknown> = {};
  let refinedQuats: Quat[] | null = null;
  let refinedFocalScale = 1;
  if (o.stitcher === 'refined') {
    status.textContent = `refining ${o.fixture}`;
    // Match on previews regardless of stitch resolution.
    const previews =
      o.resolution === 'preview'
        ? frames
        : await loadFrames(fx, { resolution: 'preview', pose: o.pose });
    const r = await refineInWorker(previews.map((f) => ({ id: f.id, image: f.image!, quat: f.quat, focalPx: f.focalPx })), o.refine);
    refinedQuats = r.quats;
    refinedFocalScale = r.focalPx / previews[0]!.focalPx;
    frames.forEach((f, k) => {
      f.quat = r.quats[k]!;
      f.origin = r.origins[k];
      f.floor = r.floor;
      f.eye = r.eye;
      f.focalPx *= refinedFocalScale;
    });
    if (previews !== frames) previews.forEach((f) => f.image?.close());
    refined = {
      reprojBeforeMedianDeg: pct(r.residualsBeforeDeg, 0.5),
      reprojBeforeP95Deg: pct(r.residualsBeforeDeg, 0.95),
      reprojRotOnlyMedianDeg: pct(r.residualsRotationDeg, 0.5),
      reprojRotOnlyP95Deg: pct(r.residualsRotationDeg, 0.95),
      lensOffsetCm: Math.hypot(...r.offset) * 100,
      lensOffset: r.offset.map((v) => Math.round(v * 1000) / 10).join(',') as unknown as number,
      floorM: r.floorM ?? NaN,
      parallaxCostBefore: r.parallaxCost?.[0] ?? NaN,
      parallaxCostAfter: r.parallaxCost?.[1] ?? NaN,
      reprojMedianDeg: pct(r.residualsAfterDeg, 0.5),
      reprojP95Deg: pct(r.residualsAfterDeg, 0.95),
      matchCount: r.matchCount,
      pairsMatched: r.pairs.filter((p) => p.inliers >= 12).length,
      pairsTried: r.pairs.length,
      minKeypoints: Math.min(...r.keypoints),
      focalScale: refinedFocalScale,
      refineMs: r.ms.match + r.ms.ba,
      refineLoadMs: r.ms.load,
      weakPairs: r.pairs.filter((p) => p.inliers < 12).map((p) => `${fx.poses[p.i]!.targetId}~${fx.poses[p.j]!.targetId}:${p.inliers}`),
    };
  }

  status.textContent = `stitching ${o.fixture}`;
  const stitchOpts = { width: o.width, blender: o.blender, bandHeight: o.bandHeight };
  let gainMetrics: Record<string, number> = {};
  if (o.gain) {
    // Raw seam metric first (gains off), then compute gains from previews.
    const raw = computeMetrics(await stitchEquirect(frames, stitchOpts));
    const small =
      o.resolution === 'preview'
        ? frames
        : await loadFrames(fx, { resolution: 'preview', pose: o.pose });
    const gains = gainsForImages(
      small.map((f, k) => ({
        image: f.image!,
        quat: frames[k]!.quat,
        focalPx: frames[k]!.focalPx * (f.width / frames[k]!.width),
        origin: frames[k]!.origin,
        floor: frames[k]!.floor,
        eye: frames[k]!.eye,
      })),
    );
    if (small !== frames) small.forEach((f) => f.image?.close());
    frames.forEach((f, k) => (f.gain = gains[k]));
    gainMetrics = { seamErrorRawUncompensated: raw.seamErrorRaw, seamErrorRawUncompensatedP95: raw.seamErrorRawP95 };
    const truthGains = (fx.meta.synthetic as { gains?: number[] } | undefined)?.gains;
    if (truthGains) {
      const eff = gains.map((g, k) => g[1] * truthGains[k]!);
      const mean = eff.reduce((a, b) => a + b, 0) / eff.length;
      gainMetrics.gainResidualMax = Math.max(...eff.map((e) => Math.abs(e / mean - 1)));
    }
  }
  let seamMetrics: Record<string, number> = {};
  let seams: SeamResult | undefined;
  if (o.seams) {
    status.textContent = `seams ${o.fixture}`;
    const small =
      o.resolution === 'preview' ? frames : await loadFrames(fx, { resolution: 'preview', pose: o.pose });
    seams = await seamsForImages(
      small.map((f, k) => ({
        image: f.image!,
        quat: frames[k]!.quat,
        focalPx: frames[k]!.focalPx * (f.width / frames[k]!.width),
        gain: frames[k]!.gain,
        origin: frames[k]!.origin,
        floor: frames[k]!.floor,
        eye: frames[k]!.eye,
      })),
      o.seamOpts,
    );
    if (small !== frames) small.forEach((f) => f.image?.close());
    seamMetrics = {
      seamDiffInit: seams.stats.seamDiffInit,
      seamDiff: seams.stats.seamDiff,
      seamMs: seams.stats.ms,
      seamFillMs: seams.stats.fillMs,
      seamBuildMs: seams.stats.buildMs,
      seamFlowMs: seams.stats.flowMs,
    };
  }
  const out = await stitchEquirect(frames, { ...stitchOpts, seams });
  frames.forEach((f) => f.image?.close());
  const metrics = computeMetrics(out);

  const pano: Image = { width: out.width, height: out.height, data: out.rgba };
  const images: Record<string, string> = {
    stitch: await toDataUrl(pano),
    seams: await toDataUrl(seamMap(out, Math.max(1, out.width / 2048)), 'image/png'),
  };
  const cropSize = Math.round(out.width / 10);
  for (const [k, t] of metrics.worstTiles.entries()) {
    images[`crop-${k}`] = await toDataUrl(crop(pano, t.x + t.w / 2, t.y + t.h / 2, cropSize));
  }
  const f = 512 / Math.tan((50 * Math.PI) / 180); // 100° FOV, 1024px
  images.zenith = await toDataUrl(renderView(pano, qfromDeviceOrientation(0, 180, 0), 1024, 1024, f));
  images.nadir = await toDataUrl(renderView(pano, qfromDeviceOrientation(0, 0, 0), 1024, 1024, f));

  let truth = {};
  if (synthetic?.groundTruth) {
    const gt = await loadImage(`${o.fixture}/${synthetic.groundTruth}`, out.width, out.height);
    if (gt) truth = compareToTruth(out, gt);
  }
  status.textContent = 'done';
  // Naming: seamErrorRaw = without gain compensation; seamErrorCompensated = with.
  const seam = o.gain
    ? {
        seamErrorRaw: gainMetrics.seamErrorRawUncompensated,
        seamErrorRawP95: gainMetrics.seamErrorRawUncompensatedP95,
        seamErrorCompensated: metrics.seamErrorRaw,
        seamErrorCompensatedP95: metrics.seamErrorRawP95,
        gainResidualMax: gainMetrics.gainResidualMax,
      }
    : {};
  return { metrics: { ...metrics, ...seam, ...truth, ...refined, ...seamMetrics, stitchMs: out.ms, ...(out.timing ?? {}), loadMs }, images, refinedQuats };
}

declare global {
  interface Window {
    harness: { run: typeof run };
  }
}
window.harness = { run };
