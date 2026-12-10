/**
 * Sensor-only preview stitcher (WebGL2).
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
import { qconj, qtoMat3 } from '../../math/quat';
import type { Blender, StitchFrame, StitchOptions, StitchOutput } from '../types';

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
uniform vec2 imgSize;
uniform float focal;
uniform vec2 outSize;
uniform vec3 gain;
uniform int blender;
layout(location = 0) out vec4 accum;
layout(location = 1) out vec4 moments;
const float PI = 3.141592653589793;
void main() {
  vec2 uv = gl_FragCoord.xy / outSize;
  float yaw = (uv.x - 0.5) * 2.0 * PI;
  float pitch = (0.5 - uv.y) * PI;
  vec3 d = vec3(sin(yaw) * cos(pitch), cos(yaw) * cos(pitch), sin(pitch));
  vec3 c = worldToCam * d;
  if (c.z >= -1e-4) discard;
  vec2 p = vec2(focal * c.x / -c.z, -focal * c.y / -c.z) + imgSize * 0.5;
  if (p.x < 0.0 || p.y < 0.0 || p.x > imgSize.x || p.y > imgSize.y) discard;
  vec3 col = texture(img, p / imgSize).rgb * gain;
  // Tent weight: 1 at the image center, 0 at the edges.
  vec2 e = 1.0 - abs(2.0 * p / imgSize - 1.0);
  float w = blender == 0 ? e.x * e.y : 1.0;
  if (blender == 2) w = pow(e.x * e.y, 8.0); // approximates nearest-center
  w = max(w, 1e-4);
  accum = vec4(col * w, w);
  float l = dot(col, vec3(0.299, 0.587, 0.114));
  moments = vec4(1.0, l, l * l, 0.0);
}
`;

const RESOLVE_FS = `#version 300 es
precision highp float;
uniform sampler2D accumTex;
uniform sampler2D momentTex;
layout(location = 0) out vec4 color;
layout(location = 1) out vec4 stats;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy);
  vec4 a = texelFetch(accumTex, ip, 0);
  vec4 m = texelFetch(momentTex, ip, 0);
  if (a.a <= 0.0) { color = vec4(0.0); stats = vec4(0.0); return; }
  color = vec4(a.rgb / a.a, 1.0);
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

const BLENDERS: Record<Blender, number> = { feather: 0, average: 1, nearest: 2 };

export function stitchPreview(frames: readonly StitchFrame[], opts: StitchOptions): StitchOutput {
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

  // ---- Accumulate ----
  const accumTex = target(gl, W, H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
  const momentTex = target(gl, W, H, gl.RGBA16F, gl.RGBA, gl.HALF_FLOAT);
  const accumFb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, accumFb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, accumTex, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, momentTex, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('accum fbo');
  gl.viewport(0, 0, W, H);
  gl.clearColor(0, 0, 0, 0);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE);

  const accum = program(gl, ACCUM_FS);
  gl.useProgram(accum);
  const u = (n: string) => gl.getUniformLocation(accum, n);
  gl.uniform2f(u('outSize'), W, H);
  gl.uniform1i(u('img'), 0);
  gl.uniform1i(u('blender'), BLENDERS[opts.blender ?? 'feather']);

  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

  for (const f of frames) {
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, f.image);
    gl.generateMipmap(gl.TEXTURE_2D);
    // qtoMat3 is row-major; transpose=true converts to GLSL's column-major.
    gl.uniformMatrix3fv(u('worldToCam'), true, qtoMat3(qconj(f.quat)));
    gl.uniform2f(u('imgSize'), f.image.width, f.image.height);
    gl.uniform1f(u('focal'), f.focalPx);
    gl.uniform3fv(u('gain'), f.gain ?? [1, 1, 1]);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
  gl.disable(gl.BLEND);

  // ---- Resolve ----
  const colorTex = target(gl, W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const statsTex = target(gl, W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
  const outFb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, outFb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, colorTex, 0);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT1, gl.TEXTURE_2D, statsTex, 0);
  gl.drawBuffers([gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]);
  const resolve = program(gl, RESOLVE_FS);
  gl.useProgram(resolve);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, accumTex);
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, momentTex);
  gl.uniform1i(gl.getUniformLocation(resolve, 'accumTex'), 0);
  gl.uniform1i(gl.getUniformLocation(resolve, 'momentTex'), 1);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);

  const rgba = new Uint8ClampedArray(W * H * 4);
  const stats = new Uint8ClampedArray(W * H * 4);
  gl.readBuffer(gl.COLOR_ATTACHMENT0);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, rgba);
  gl.readBuffer(gl.COLOR_ATTACHMENT1);
  gl.readPixels(0, 0, W, H, gl.RGBA, gl.UNSIGNED_BYTE, stats);

  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return { width: W, height: H, rgba, stats, ms: performance.now() - t0 };
}
