# Spherinator

Capture a photo sphere on your phone and stitch it in the browser. Personal PWA, built for an iPhone 16 / iOS Safari. Design and roadmap: [PLAN.md](PLAN.md).

## Commands

```sh
pnpm install
pnpm dev            # http://localhost:5173 (desktop; no sensors)
pnpm dev:lan        # HTTPS on the LAN for testing on a phone (self-signed cert)
pnpm test           # unit tests (Vitest)
pnpm e2e            # end-to-end (Playwright, fake camera + simulated orientation)
pnpm build          # typecheck + production build → dist/

pnpm synth          # generate synthetic fixtures with ground truth → fixtures/synthetic-*
pnpm stitch [fixtures…] [--stitcher refined] [--gain] [--resolution full --width 8192]
                    # stitching harness → out/<fixture>/, compares to harness/baselines/

scripts/build-opencv.sh   # trimmed SIMD OpenCV.js via Docker → vendor/opencv/opencv.js
```

## Real fixtures
Capture on the phone → **Export** → unzip into `fixtures/<name>/` (see `fixtures/README.md`), then `pnpm stitch <name> --stitcher refined --gain`.

## Analytics

Usage counts go to Umami Cloud (cookieless) via `src/app/analytics.ts`, which posts straight to its API: no third-party script. Only event names, counts, coarse buckets and a random per-device ID are sent: never photos, coordinates, place names or the names people type. The ID (in localStorage) lets Umami count returning users across visits. Events queue in localStorage while offline. Nothing is sent from dev, `localhost` or automated browsers; there `window.__analytics.log` shows what would have been sent.

Events: `capture-start`, `permission-denied`, `camera-failed`, `capture-ready`, `no-motion-data`, `first-photo`, `photo-failed`, `retake`, `capture-complete`, `capture-left`, `capture-saved-partial`, `name`, `done-choice`, `refine-requested`, `refine-done`, `refine-failed`, `refine-cancelled`, `share-open`, `share-sphere`, `share-app`, `export-raw`, `open-maps`, `rename`, `delete`, `storage-persist`, `storage-unavailable`, `app-installed`, `error`. Each also carries `platform` (ios/android/other) and `installed`.

## Layout
- `src/capture` camera, pose, capture gates, session
- `src/math` quaternions and shared conventions (`orientation.ts`)
- `src/stitch` preview (WebGL), refine (OpenCV.js + bundle adjustment), gains, metrics
- `src/storage` IndexedDB · `src/viewer` Photo Sphere Viewer · `src/output` JPEG + GPano
- `harness/` headless stitching harness and synthetic fixture generator
