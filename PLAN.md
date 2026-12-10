# Photo Sphere PWA — Plan

## Goal
A PWA that captures a set of phone photos in a dome pattern and stitches them into a full equirectangular photo sphere, viewable in-browser.

**Scope:** personal learning project. MVP targets **iPhone 16 / iOS Safari only**. Android and other devices are post-MVP nice-to-haves; constants (e.g. camera FOV) may be hardcoded to the iPhone 16 for now.

## Stack
- **Vite + TypeScript**, vanilla DOM (no UI framework unless a gallery/settings UI grows later)
- **Vitest** for unit tests (quaternion/projection math, bundle adjustment)
- **Playwright** for the headless stitching harness
- **`idb`** (IndexedDB wrapper), **`fflate`** (zip export)
- **Photo Sphere Viewer v5** (gyroscope + markers plugins)
- **`vite-plugin-pwa`** (Workbox)
- **OpenCV.js** in a Web Worker (refinement only)
- **Netlify**: `main` = production, branch deploy previews for on-phone milestone checks

### Layout
```
src/
  capture/      camera, pose, markers, auto-capture
  math/         quat, projection (shared by capture + stitch)
  stitch/
    preview/    WebGL sensor-only reprojection
    refine/     worker + OpenCV.js + bundle adjustment
  storage/      IndexedDB
  viewer/       Photo Sphere Viewer wrapper
harness/        Playwright CLI, metrics, seam crops, baselines
scripts/        build-opencv.sh
vendor/opencv/  committed custom OpenCV.js build (.js + .wasm)
fixtures/       real capture sessions (gitignored — private photos)
```

## 1. Capture
- **Camera:** `getUserMedia` rear camera, request 4:3 at max resolution (`ideal` 4032×3024). Verify granted resolution on device.
- **Frame grab:** draw current video frame to `OffscreenCanvas` → JPEG q0.92 full-res blob, plus a ~1024px derivative for preview/matching. Blobs, not dataURLs.
- **Hold:** portrait. Approx FOV 67°(v) × 53°(h); measure actual (video stabilization crop) from first fixture; refinement also solves for focal length.
- **Grid (30 frames, in config):**

  | Ring | Yaw count | Step |
  |---|---|---|
  | +45° | 8 | 45° |
  | 0° | 12 | 30° |
  | −45° | 8 | 45° |
  | ±90° poles | 1 each | — |

- **Pose model:** full quaternion from `alpha/beta/gamma` (W3C Z-X'-Y'' order) + fixed device→camera rotation. Gyro-relative only — **no `webkitCompassHeading`**. Yaw zeroed at first captured frame (gravity already gives pitch/roll). The same quaternion drives the CSS 3D marker world (`matrix3d`) and what's stored.
- **Auto-capture gates:** within **6°** of target, roll within **±10°** of upright portrait, angular velocity < **10°/s for ~150ms**. Manual shutter still available.
- **Feedback:** Web Audio shutter click (no Vibration API on iOS), screen flash, marker fill animation, tilt indicator.
- **Guidance:** suggested ring order (equator → +45 → −45 → poles); splash coaching to pivot the phone around a fixed point (minimize parallax).
- **Permissions:** `DeviceOrientationEvent.requestPermission()` behind a tap; friendly camera permission screen (iOS standalone re-prompts often).
- **Retake:** tap a captured marker to clear and recapture.
- **Fixture export:** "download session" → zip of `frames/`, `poses.json`, `meta.json` via Web Share.
- **Deferred:** live mini-preview in HUD (after preview stitcher exists).

## 2. Storage
IndexedDB via `idb`:
```
sessions: { id, createdAt, capturedAt, status: 'capturing'|'captured'|'stitched',
            gridConfig, deviceMeta (resolution, FOV), name?, location?, place?,
            schemaVersion, appVersion }
frames:   { sessionId, targetId, quat, timestamp, angVel,
            fullBlob, previewBlob }
outputs:  { sessionId, kind: 'preview'|'refined'|'thumb', blob, metrics, appVersion }
```
- `capturedAt` = time of the latest frame currently in the session (retakes move it); the list sorts on it.
- `name` is unset until the user renames; the display name is computed (name → place label → capture time).
- `location` = latest GPS fix (`watchPosition` while capturing, optional); `place` = reverse-geocoded label (BigDataCloud keyless client API), dropped if the location moves >200m.
- Schema v2 (added the fields above). `Store.migrate()` backfills v1 `capturedAt` from frames and drops 0-frame sessions. Fixture loader accepts v1–v2.
- **Versioning:** `schemaVersion` (integer, bumped on breaking data changes, drives migrations) + `appVersion` (semver from `package.json`, injected by Vite) on records; IndexedDB `db.version` drives `upgrade()`. Fixture `meta.json` carries both so the harness can reject/migrate old fixtures.
- `navigator.storage.persist()` requested (best honored when installed to Home Screen).
- **No cross-reload resume for MVP** (iOS `alpha` reference resets on reload). Saved frames remain viewable/exportable. Later: resume with re-anchor step.

## 3. Stitching
Pipeline is a pure, portable function `(frames, poses, options) → equirect`, modeled as stages: **reproject → gain (per-frame `[r,g,b]`, identity for now) → blend (pluggable: `feather` now, `multiband` later)**. Keeps a server-side swap possible without a rewrite (not planned).

### Preview (sensor-only)
- WebGL reprojection of each frame using stored quaternion + FOV onto a **4096×2048** equirect, feather blend.
- Fast enough for immediate post-capture preview.

### Refined (background, on-device)
- Runs in a **Web Worker** while the app stays open (iOS suspends backgrounded tabs; no Background Sync/Fetch). "Keep app open" progress UI.
- Neighbor feature matching (adjacency known from grid) on downscaled frames — ORB/AKAZE via OpenCV.js `features2d` + `calib3d`.
- **Hand-written TS Levenberg–Marquardt rotation-only bundle adjustment** (30 rotations + focal), seeded from sensor poses.
- Reproject + blend in **tiles** (~2048²) to stay under iOS canvas/texture limits → **8192×4096** output.
- **OpenCV.js build:** start with stock prebuilt `opencv.js` for the spike; once pipeline works and before the iPhone perf check, switch to a trimmed custom build (`features2d`, `calib3d`, `imgproc`) via `scripts/build-opencv.sh` (pinned OpenCV tag + `emscripten/emsdk` Docker), **WASM SIMD on, threads off**, separate `.wasm`, committed to `vendor/opencv/`. Netlify does not rebuild it.

### Exposure / white balance (after stitching works)
iOS Safari can't lock exposure/WB, so neighbors differ in brightness/color.
- Later: gain compensation (least-squares per-frame RGB gains over overlaps) in both passes; multiband (Laplacian pyramid) blending in refined, tiled. Per-frame color stats computed from stored frames when needed.
- Built now (zero cost): the gain stage + pluggable blender hooks above, and harness reports `seamErrorRaw` from day one (`seamErrorCompensated` added when gains land).
- No HDR/bracketing for MVP.

## 3b. App navigation
Hash router, vanilla DOM (`src/app/router.ts`):

| Route | Screen | Notes |
|---|---|---|
| `#/` | Captures list (home) | thumb, name, time, place, badge (Incomplete n/30 · Preview · Refined), size, refine progress; ⋯ menu: View, Rename, Share sphere, Refine, Open in Maps, Export fixture, Delete; Capture button |
| `#/capture` | Capture | tips + Start (camera, motion, location prompts) → HUD; ✕ exits (confirm if partial). Live viewer (gap → retake), done banner and fixture export are overlays here. Reload → `#/` (no resume) |
| `#/s/:id` | Stored viewer | title (tap to rename), Share, ⋯ menu; missing id → `#/` + notice |

Transitions: list → capture / viewer push; Done → View sphere **replaces** capture with the viewer, so Back goes to the list. Refinement runs as an app-level job (`src/app/refine-jobs.ts`, one at a time, wake lock), independent of the screen. Share runs refinement first if needed, then adds EXIF (DateTimeOriginal + GPS) to the refined JPEG.

## 4. Output & Viewer
- **Output:** JPEG ~q0.9 with **GPano XMP** (`ProjectionType=equirectangular`, full pano dims) injected into APP1 by hand — recognized by Google Photos/Facebook/360 viewers.
- **Export:** Web Share API (`navigator.share({files})`) → save to Photos; download fallback. Shared file gets an EXIF APP1 (DateTimeOriginal/OffsetTimeOriginal, GPS) ahead of the GPano XMP, named from the capture's display name.
- **Nadir:** left as-is for MVP (feet/hand visible). Later: patch/blur.
- **Viewer:** Photo Sphere Viewer v5, lazy-loaded. Gyroscope plugin for look-around; equirect-tiles adapter for 8192 output; markers plugin to flag low-coverage regions on the post-capture preview → tap to retake.

## 5. PWA
- `vite-plugin-pwa`; manifest `display: standalone`, `orientation: portrait`, icons, dark theme. **Manifest + basic precache added early** so Home Screen install (and better storage persistence) is available from the first deploy.
- Precache app shell; runtime cache-first for `vendor/opencv/*.wasm` and the PSV chunk (versioned filenames).
- **Prompt-to-update**, shown only when not mid-capture/mid-stitch.
- Fully offline after first load.
- HTTPS everywhere (camera + motion sensors require it) — Netlify provides.

## 6. Dev loop: autonomous stitching iteration
Goal: the user captures fixtures once on the iPhone; Claude iterates on processing headlessly on the Mac without needing the phone.

- **Fixtures:** 3 sessions — indoor room (near objects, parallax-heavy), outdoors (far objects), deliberately sloppy capture. Stored in gitignored `fixtures/<session>/` (`frames/*.jpg`, `poses.json`, `meta.json`).
- **Harness:** Playwright runs the real browser code (WebGL + Worker + WASM) in headless Chrome. CLI, e.g. `npm run stitch -- fixtures/foo --out out/foo.png`, writes equirect PNG + `metrics.json` + seam crops.
- **Metrics:** neighbor feature reprojection error (degrees, median + p95), seam photometric error, sphere coverage % (+ pole hole detection), runtime, peak memory.
- **Visual check:** Claude reviews the output plus auto-generated crops at worst seams and zenith/nadir, writes a short note per fixture.
- **Regression gate:** baseline `metrics.json` per fixture; a change must not regress any fixture.

### Done criteria (initial guesses — re-tune after first real numbers)
| Metric | Preview | Refined |
|---|---|---|
| Reprojection error, median | report only (baseline) | **< 0.15°** |
| Reprojection error, p95 | report only | **< 0.5°** |
| Seam photometric error | report only | **≥ 50% lower than preview** |
| Coverage | **≥ 99%** | **≥ 99%** |
| Refine runtime (desktop headless) | — | **< 30s** |
| Peak memory | — | **< 500MB** |

- Parallax ghosting on near objects (indoor) is accepted as a capture limitation; only rotation-model misalignment counts as failure.
- **Loop rules:** iterate until all fixtures meet targets, or stop after 3 iterations without metric improvement and report blockers with crops. Never regress a passing fixture.
- **Phone verification** only at milestones via Netlify deploy preview (iOS WASM memory/perf can't be reproduced headless).

## Milestones
Status (2026-12-10): 1–4 done (PRs #2, #3, #4, #6), 5 mostly done, 6 gain compensation done (multiband deferred). Everything verified on synthetic fixtures + headless Chromium; **not yet on an iPhone**.

1. ✅ **Scaffold + Capture v2** — Vite/TS project, port prototype, quaternion pose, 4:3 full-res grab, 30-frame grid, gates/feedback, zip fixture export, versioning, manifest + basic precache, Netlify deploy. → **User captures 3 fixtures.**
2. ✅ **Preview stitcher + Viewer + Harness** (+ synthetic fixtures with ground truth: `pnpm synth`) — stage-based pipeline, WebGL reprojection, PSV viewer, Playwright harness/metrics/crops/baselines.
3. ✅ **Storage** — IndexedDB sessions/frames/outputs, session list, retake, `persist()`.
4. ✅ **Refinement worker** (iPhone perf/memory check pending) — stock OpenCV.js spike → feature matching + LM bundle adjustment + tiled 8192 output → custom trimmed SIMD build → iPhone perf/memory check.
5. 🟡 **PWA polish** — done: OpenCV runtime cache, idle-gated update prompt, offline e2e, GPano XMP + Web Share export. Open: PSV/three.js chunk still precached (fine, ~630kB).
6. 🟡 **Exposure** — gain compensation done. Multiband blending deferred: feather + gains already reaches the oracle seam floor on synthetic data; revisit with real fixtures.
7. ✅ **App navigation** — captures list as home, rename, GPS + place names, share with EXIF, routes (see 3b).

## Deviations from the original plan
- Capture markers are projected in JS from the pose quaternion (not a CSS `matrix3d` world) — same single source of truth, simpler and exact.
- Yaw is zeroed at the first orientation reading after Begin (not the first capture).
- OpenCV.js is loaded as a raw asset + evaluated (bundlers can't digest the UMD); custom build (emsdk 3.1.64, not 2.0.10) stays single-file (WASM embedded): 7.3MB, refine ~28% faster than stock.
- Synthetic fixtures (procedural scene, known poses/gains/FOV error) added so stitching could be developed before real captures existed.

## Post-MVP ideas
- Android / cross-device support (FOV calibration, `alpha` quirks)
- Cross-reload session resume with re-anchor
- Nadir patch/blur
- Live mini-preview during capture (may land earlier, after milestone 2)
- Threads (COOP/COEP) if refinement is too slow
- Server-side refinement swap
- `cloudflared` tunnel for tight on-phone UX iteration
