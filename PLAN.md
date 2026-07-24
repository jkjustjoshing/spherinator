# Photo Sphere PWA — Plan

## Goal
A PWA that captures a set of phone photos in a spiral/dome pattern and stitches them into a full equirectangular photo sphere, viewable in-browser.

## Pipeline
1. **Capture UI** (prototype: `index.html`)
   - Live camera feed (`getUserMedia`, `facingMode: environment`)
   - `DeviceOrientationEvent` tracks phone heading/pitch
   - CSS 3D target markers (`preserve-3d`, `rotateY/rotateX/translateZ`) appear fixed in world-space as the world container rotates opposite the device
   - Nearest un-captured marker highlights; auto-captures when phone is aligned within ~14°; manual shutter also works
   - Target grid: 8 yaw steps × 3 pitch rings (-30/0/30) + zenith/nadir poles = 26 frames
   - Each frame should be stored with its orientation (yaw/pitch at capture time)

2. **Storage (not yet built)**
   - Move captures from in-memory to **IndexedDB**: blob + orientation metadata per frame
   - Use `navigator.storage.persist()` so a session survives backgrounding/reload

3. **Stitching (not yet built)**
   - **OpenCV.js** (OpenCV compiled to WASM) run inside a **Web Worker**
   - Use `cv.Stitcher` in `PANORAMA` mode as the first pass
   - Feed stored orientation quaternions as an initial pose estimate if using the lower-level `cv.detail` APIs — helps convergence at the poles, where feature matching alone is weak
   - Two-pass: low-res quick preview stitch, then full-res background stitch once composition looks right
   - Lazy-load the OpenCV.js WASM binary (~8–10MB) only when stitching starts; cache it via service worker after first load

4. **Viewer**
   - **Photo Sphere Viewer** (or Pannellum) to display the final equirectangular image
   - Also useful mid-flow: let the user spot gaps/misalignment before finalizing

## PWA specifics
- Service worker: cache app shell + OpenCV.js WASM after first fetch
- HTTPS required throughout (camera + orientation sensors won't work otherwise) — Netlify handles this by default

## Known rough edges (from prototype testing)
- `webkitCompassHeading` (iOS) vs `alpha` (Android) fallback drift differently — compass heading isn't fully reliable cross-browser, may need periodic re-calibration or a "reset heading" gesture
- Pitch-zero calibration assumes phone held upright; should calibrate against actual hold angle at session start
- Marker density/threshold (26 frames, 14°) is a starting point — more overlap helps stitching but costs more captures

## Immediate next steps
- [ ] Wire captured frames + orientation into IndexedDB
- [ ] Add OpenCV.js worker scaffold, wire up `cv.Stitcher` on a test set of frames
- [ ] Add Photo Sphere Viewer for output display
- [ ] Service worker + manifest for installability
