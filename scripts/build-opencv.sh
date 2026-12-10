#!/usr/bin/env bash
# Build a trimmed, SIMD-enabled OpenCV.js for the refinement worker.
#
#   scripts/build-opencv.sh          # → vendor/opencv/opencv.js
#
# Pinned: OpenCV 4.12.0, emsdk 3.1.64 (2.0.10, used for the 4.x docs build,
# lacks the WASM SIMD intrinsics OpenCV 4.12 needs). Only core, imgproc, features2d and calib3d bindings are
# exported. Output is single-file (WASM embedded) so it loads the same way as
# the stock build. Takes ~15–30 min.
set -euo pipefail

OPENCV_VERSION=4.12.0
EMSDK_IMAGE="${EMSDK_IMAGE:-emscripten/emsdk:3.1.64}"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORK="${WORK:-$ROOT/.opencv-build}"
mkdir -p "$WORK"
rm -rf "$WORK/build_wasm"

if [ ! -d "$WORK/opencv" ]; then
  git clone --depth 1 --branch "$OPENCV_VERSION" https://github.com/opencv/opencv.git "$WORK/opencv"
fi

# Trimmed bindings whitelist: keep the upstream per-module dicts, export only ours.
python3 - "$WORK/opencv/platforms/js/opencv_js.config.py" "$WORK/opencv_js.trimmed.py" <<'PY'
import re, sys
src, dst = sys.argv[1], sys.argv[2]
text = open(src).read()
text = re.sub(r"white_list\s*=\s*makeWhiteList\(\[.*?\]\)",
              "white_list = makeWhiteList([core, imgproc, features2d, calib3d])",
              text, flags=re.S)
open(dst, "w").write(text)
PY

docker run --rm \
  -v "$WORK:/work" \
  -u "$(id -u):$(id -g)" \
  -e HOME=/tmp \
  "$EMSDK_IMAGE" \
  python3 /work/opencv/platforms/js/build_js.py /work/build_wasm \
    --build_wasm --simd \
    --config /work/opencv_js.trimmed.py

cp "$WORK/build_wasm/bin/opencv.js" "$ROOT/vendor/opencv/opencv.js"
ls -lh "$ROOT/vendor/opencv/opencv.js"
echo "OpenCV $OPENCV_VERSION ($EMSDK_IMAGE, simd, trimmed) → vendor/opencv/opencv.js"
