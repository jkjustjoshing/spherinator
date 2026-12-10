/**
 * Equirect stitcher (WebGL2): used for the sensor-only preview and, with
 * refined poses and full-res frames, the final render.
 *
 * For each output equirect pixel, each frame is a pinhole camera with a known
 * pose: project the pixel's direction into the frame and sample it.
 *
 * Stages: reproject (per frame) → gain (per-frame RGB, identity for now)
 * → blend (accumulate weighted color) → normalize.
 *
 * Frames are drawn one at a time with additive blending into half-float
 * targets, so only one frame texture lives on the GPU at once (iOS memory).
 * A second target accumulates count / Σluma / Σluma² for seam statistics.
 */
import { DEG, qconj, qrotate, qtoMat3 } from '../../math/quat';
import { VIEW_DIR_GLSL } from '../proxy';
import type { Blender, DecodeSize, StitchFrame, StitchOptions, StitchOutput } from '../types';

const VS = `#version 300 es
in vec2 pos;
void main() { gl_Position = vec4(pos, 0.0, 1.0); }
`;

// Output pixel → direction uses the convention in src/stitch/equirect.ts.
// gl_FragCoord.y is used directly as v·H so that readPixels rows come out
// top-first (row 0 = v 0).
const ACCUM_FS = `#version 300 es
precision highp float;
uniform sampler2D img;
uniform mat3 worldToCam;
uniform vec3 origin;
uniform float floorDepth;
uniform vec3 eye;
uniform vec2 imgSize;
uniform float focal;
uniform vec2 outSize;
uniform float rowOffset;
uniform vec3 gain;
uniform int blender;
uniform sampler2D seamMask;
uniform int useMask;
uniform float lowLod;
layout(location = 0) out vec4 accum;
layout(location = 1) out vec4 moments;
layout(location = 2) out vec4 lowAccum;
const float PI = 3.141592653589793;
${VIEW_DIR_GLSL}
void main() {
  vec2 uv = vec2(gl_FragCoord.x, gl_FragCoord.y + rowOffset) / outSize;
  float yaw = (uv.x - 0.5) * 2.0 * PI;
  float pitch = (0.5 - uv.y) * PI;
  vec3 d = vec3(sin(yaw) * cos(pitch), cos(yaw) * cos(pitch), sin(pitch));
  vec3 c = worldToCam * viewDir(d, origin, floorDepth, eye);
  if (c.z >= -1e-4) discard;
  vec2 p = vec2(focal * c.x / -c.z, -focal * c.y / -c.z) + imgSize * 0.5;
  if (p.x < 0.0 || p.y < 0.0 || p.x > imgSize.x || p.y > imgSize.y) discard;
  vec3 col = texture(img, p / imgSize).rgb * gain;
  // Tent weight: 1 at the image center, 0 at the edges.
  vec2 e = 1.0 - abs(2.0 * p / imgSize - 1.0);
  float w = blender == 0 ? e.x * e.y : 1.0;
  if (blender == 2) w = pow(e.x * e.y, 8.0); // approximates nearest-center
  w = max(w, 1e-4);
  if (useMask == 1) {
    // Two-band blending: low frequencies (exposure, vignetting, haze) are
    // feather-blended wide; detail is taken from the seam-cut frame only, so
    // parallax/motion can't ghost. The low band is a high mip level.
    vec3 low = textureLod(img, p / imgSize, lowLod).rgb * gain;
    float ws = texture(seamMask, uv).r + 1e-3 * w;
    accum = vec4((col - low) * ws, ws);
    lowAccum = vec4(low * w, w);
  } else {
    accum = vec4(col * w, w);
    lowAccum = vec4(0.0);
  }
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  moments = vec4(1.0, l, l * l, 0.0);
}
`;

const RESOLVE_FS = `#version 300 es
precision highp float;
uniform sampler2D accumTex;
uniform sampler2D momentTex;
uniform sampler2D lowTex;
uniform int twoBand;
layout(location = 0) out vec4 color;
layout(location = 1) out vec4 stats;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 a = texelFetch(accumTex, ip, 0);
  vec4 m = texelFetch(momentTex, ip, 0);
  if (a.a <= 0.0) { color = vec4(0.0); stats = vec4(0.0); return; }
  if (twoBand == 1) {
    vec4 lo = texelFetch(lowTex, ip, 0);
    color = vec4(clamp(a.rgb / a.a + lo.rgb / max(lo.a, 1e-6), 0.0, 1.0), 1.0);
  } else color = vec4(a.rgb / a.a, 1.0);
  float n = m.r;
  float sd = 0.0;
  if (n >= 1.5) {
    float mean = m.g / n;
    sd = sqrt(max(m.b / n - mean * mean, 0.0));
  }
  stats = vec4(1.0, min(sd * 4.0, 1.0), min(n, 255.0) / 255.0, 1.0);
}
`;

function compile(gl: WebGL2RenderingContext, type: number, src: string): WebGLShader {
  const s = gl.createShader(type)!;
  gl.shaderSource(s, src);
  gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader');
  return s;
}

function program(gl: WebGL2RenderingContext, fs: string): WebGLProgram {
  const p = gl.createProgram()!;
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, VS));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.bindAttribLocation(p, 0, 'pos');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) ?? 'link');
  return p;
}

function target(gl: WebGL2RenderingContext, w: number, h: number, internal: number, format: number, type: number) {
  const t = gl.createTexture()!;
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return t;
}

/**
 * Size to decode a lazily-loaded frame at: just above the output's sampling
 * density (W/360 px per degree) at the frame center. Finer source pixels
 * would only be averaged away by the mip level the GPU picks anyway.
 */
function decodeSize(f: StitchFrame, outWidth: number): DecodeSize | undefined {
  const framePxPerDeg = f.focalPx * DEG; // at the image center
  const outPxPerDeg = outWidth / 360;
  const scale = Math.min(1, (DECODE_OVERSAMPLE * outPxPerDeg) / framePxPerDeg);
  if (scale > 0.9) return undefined;
  return { width: Math.round(f.width * scale), height: Math.round(f.height * scale) };
}
const DECODE_OVERSAMPLE = 1.25;

/** Scale separating the two bands in seam-cut blending. */
const LOW_BAND_DEG = 2;

const BLENDERS: Record<Blender, number> = { feather: 0, average: 1, nearest: 2 };

export async function stitchEquirect(frames: readonly StitchFrame[], opts: StitchOptions): Promise<StitchOutput> {
  const t0 = performance.now();
  const W = opts.width;
  const H = W / 2;
  const canvas = new OffscreenCanvas(1, 1);
  const gl = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: false });
  if (!gl) throw new Error('WebGL2 unavailable');
  if (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float')) {
    throw new Error('Float render targets unavailable');
  }
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  if (W > max) throw new Error(`Output ${W}px exceeds MAX_TEXTURE_SIZE ${max}`);

  const quad = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, quad);
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

  // Render in horizontal bands so GPU memory stays bounded at large output
  // sizes (8192×4096 in one pass would need ~0.5GB of float targets).
  // Per output pixel: accum + low band (RGBA16F) + color (RGBA8), plus
  // moments (RGBA16F) + stats (RGBA8) only when stats are wanted. 8192-wide
  // bands of 1024 rows without stats ≈ 168MB. Taller bands mean fewer
  // re-decodes of frames that span several bands.
  const wantStats = opts.stats ?? true;
  const bandH = Math.min(H, opts.bandHeight ?? (W * H <= 4096 * 2048 ? H : 1024));

  const accumTex = target(gl, W, bandH, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
  const sW = wantStats ? W : 1;
  const sH = wantStats ? bandH : 1;
  const momentTex = target(gl, sW, sH, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
  const lowTex = target(gl, W, bandH, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
  const accumFb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, accumFb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, accumTex, 0);
  if (wantStats) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, momentTex, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT2, gl.TEXTURE_2D, lowTex, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, wantStats ? gl.COLOR_ATTACHMENT1 : gl.NONE, gl.COLOR_ATTACHMENT2]);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('accum fbo');

  const colorTex = target(gl, W, bandH, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const statsTex = target(gl, sW, sH, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const outFb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, outFb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
  if (wantStats) gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, statsTex, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, wantStats ? gl.COLOR_ATTACHMENT1 : gl.NONE]);

  const accum = program(gl, ACCUM_FS);
  const resolve = program(gl, RESOLVE_FS);
  const u = (n: string) => gl.getUniformLocation(accum, n);
  gl.useProgram(accum);
  gl.uniform2f(u('outSize'), W, H);
  gl.uniform1i(u('img'), 0);
  gl.uniform1i(u('blender'), BLENDERS[opts.blender ?? 'feather']);
  gl.uniform1i(u('seamMask'), 3);
  gl.uniform1i(u('useMask'), opts.seams ? 1 : 0);
  gl.useProgram(resolve);
  gl.uniform1i(gl.getUniformLocation(resolve, 'accumTex'), 1);
  gl.uniform1i(gl.getUniformLocation(resolve, 'momentTex'), 2);
  gl.uniform1i(gl.getUniformLocation(resolve, 'lowTex'), 4);
  gl.uniform1i(gl.getUniformLocation(resolve, 'twoBand'), opts.seams ? 1 : 0);

  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, accumTex);
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, momentTex);
  const maskTex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE3);
  gl.bindTexture(gl.TEXTURE_2D, maskTex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.activeTexture(gl.TEXTURE4);
  gl.bindTexture(gl.TEXTURE_2D, lowTex);

  // Pitch range each frame can cover (conservative: half-diagonal FOV).
  const ranges = frames.map((f) => {
    const fwd = qrotate(f.quat, [0, 0, -1]);
    const pitch = Math.asin(Math.max(-1, Math.min(1, fwd[2]))) / DEG;
    const r = Math.atan(Math.hypot(f.width, f.height) / 2 / f.focalPx) / DEG;
    return [pitch - r, pitch + r] as const;
  });

  const rgba = new Uint8ClampedArray(W * H * 4);
  const stats = new Uint8ClampedArray(wantStats ? W * H * 4 : 0);
  let uploaded = -1;
  let decodes = 0;
  let decodeMs = 0;
  let uploadMs = 0;
  const nBands = Math.ceil(H / bandH);

  for (let y0 = 0; y0 < H; y0 += bandH) {
    const h = Math.min(bandH, H - y0);
    // Band covers v ∈ [y0, y0+h) → pitch ∈ (90 − 180·(y0+h)/H, 90 − 180·y0/H].
    const pMax = 90 - (180 * y0) / H;
    const pMin = 90 - (180 * (y0 + h)) / H;

    gl.bindFramebuffer(gl.FRAMEBUFFER, accumFb);
    gl.viewport(0, 0, W, h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.useProgram(accum);
    gl.uniform1f(u('rowOffset'), y0);
    gl.activeTexture(gl.TEXTURE0);

    const band = y0 / bandH;
    for (let k = 0; k < frames.length; k++) {
      const f = frames[k]!;
      const [lo, hi] = ranges[k]!;
      if (hi < pMin || lo > pMax) continue;
      opts.onProgress?.((band + k / frames.length) / nBands);
      if (uploaded !== k) {
        const td = performance.now();
        const img = f.image ?? (await f.load!(decodeSize(f, W)));
        if (!f.image) decodes++;
        const tu = performance.now();
        decodeMs += tu - td;
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, img);
        gl.generateMipmap(gl.TEXTURE_2D);
        uploadMs += performance.now() - tu;
        if (!f.image) img.close();
        uploaded = k;
      }
      if (opts.seams) {
        gl.activeTexture(gl.TEXTURE3);
        const sm = opts.seams;
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, sm.width, sm.height, 0, gl.RED, gl.UNSIGNED_BYTE, sm.mask(k));
        gl.activeTexture(gl.TEXTURE0);
      }
      gl.useProgram(accum);
      gl.bindFramebuffer(gl.FRAMEBUFFER, accumFb);
      // qtoMat3 is row-major; transpose=true converts to GLSL's column-major.
      gl.uniformMatrix3fv(u('worldToCam'), true, qtoMat3(qconj(f.quat)));
      gl.uniform3fv(u('origin'), f.origin ?? [0, 0, 0]);
      gl.uniform1f(u('floorDepth'), f.origin && f.floor !== undefined ? f.floor : 0);
      gl.uniform3fv(u('eye'), f.origin ? (f.eye ?? [0, 0, 0]) : [0, 0, 0]);
      gl.uniform2f(u('imgSize'), f.width, f.height);
      gl.uniform1f(u('focal'), f.focalPx);
      // Low band ≈ box blur of LOW_BAND_DEG: pick the mip whose texel spans it.
      gl.uniform1f(u('lowLod'), Math.max(0, Math.log2(f.focalPx * Math.tan(LOW_BAND_DEG * DEG))));
      gl.uniform3fv(u('gain'), f.gain ?? [1, 1, 1]);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    gl.disable(gl.BLEND);

    gl.bindFramebuffer(gl.FRAMEBUFFER, outFb);
    gl.useProgram(resolve);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, W, h, gl.RGBA, gl.UNSIGNED_BYTE, rgba.subarray(y0 * W * 4, (y0 + h) * W * 4));
    if (wantStats) {
      gl.readBuffer(gl.COLOR_ATTACHMENT1);
      gl.readPixels(0, 0, W, h, gl.RGBA, gl.UNSIGNED_BYTE, stats.subarray(y0 * W * 4, (y0 + h) * W * 4));
    }
    opts.onProgress?.((y0 / bandH + 1) / nBands);
  }

  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return { width: W, height: H, rgba, stats, ms: performance.now() - t0, timing: { decodes, decodeMs, uploadMs, bands: nBands } };
}
