/**
 * The WebGPU shaders: each the twin of one in ../webgl2/glsl.ts, written line for line from the same design, with the
 * shared numbers (paint kinds, effect modes) from card.ts. One difference runs through them: `flip`, −1 when drawing
 * into a picture (WebGPU puts a picture's first row at the top; the card's conventions, like WebGL's, put it at the
 * bottom, so clip space is turned over on the way in) and 1 on the canvas.
 *
 * Sampling in a branch (per-pixel paint kinds, effect modes) is what the design needs; WGSL's uniformity check is
 * told so (the GLSL does the same without a word).
 */
import { FX, KIND, NOISE_W } from '../card';

const QUIET = 'diagnostic(off, derivative_uniformity);';

/** The shapes' program. `paint`: the points carry a paint; `full`: they carry slide flags and anchors (not a guest's). */
export function artWgsl(paint: boolean, full: boolean): string {
  return `${QUIET}
struct U {
  view: mat3x3f,
  glide: mat3x3f,
  tile: vec4f,
  fit: vec4f,
  rows: f32,
  flip: f32,
  pad: vec2f,
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var gradS: sampler;
@group(0) @binding(2) var gradT: texture_2d<f32>;
@group(0) @binding(3) var<storage, read> foc: array<vec4f>;
@group(1) @binding(0) var imgS: sampler;
@group(1) @binding(1) var imgT: texture_2d<f32>;
struct VIn {
  @location(0) pos: vec2f,
  @location(1) col: vec4f,
  ${full ? '@location(2) glide: vec4<u32>,\n  @location(4) anchor: vec2f,' : ''}
  ${paint ? '@location(3) paint: vec4f,' : ''}
}
struct VOut {
  @builtin(position) p: vec4f,
  @location(0) col: vec4f,
  @location(1) paint: vec4f,
}
@vertex fn vs(i: VIn) -> VOut {
  var p = i.pos;
  ${
    full
      ? `if (i.glide.x > 0u) {
    // Slid, turned or stretched: a line's middle moves, and its edge stays as far from it (Figma keeps a stretched
    // line's width). The way out from the middle turns as the stretch turns the line (its inverse transpose).
    let c = (u.glide * vec3f(i.anchor, 1.0)).xy;
    let o = i.pos - i.anchor;
    let a = u.glide[0][0]; let b = u.glide[0][1]; let cc = u.glide[1][0]; let d = u.glide[1][1];
    let n = vec2f(d * o.x - b * o.y, -cc * o.x + a * o.y) / (a * d - b * cc);
    let ln = length(n);
    p = c + select(vec2f(0.0), n * (length(o) / ln), ln > 1e-12);
  }`
      : ''
  }
  let c2 = (u.view * vec3f(p, 1.0)).xy * u.tile.xy + u.tile.zw;
  var o: VOut;
  o.p = vec4f(c2.x, c2.y * u.flip, 0.0, 1.0);
  o.col = i.col;
  o.paint = ${paint ? 'i.paint' : 'vec4f(0.0)'};
  return o;
}
// SVG's radial gradient with a focal point: the ring through p, from the focal circle (f, fr) out to the edge (0, 1).
fn conical(p: vec2f, f: vec3f) -> f32 {
  let e = p - f.xy;
  let d = -f.xy;
  let dr = 1.0 - f.z;
  let a = dot(d, d) - dr * dr;
  let b = dot(e, d) + f.z * dr;
  let c = dot(e, e) - f.z * f.z;
  if (abs(a) < 1e-6) { return select(0.0, c / (2.0 * b), b != 0.0); }
  let disc = b * b - a * c;
  if (disc < 0.0) { return 0.0; }
  let q = sqrt(disc);
  let t1 = (b + q) / a;
  let t2 = (b - q) / a;
  var t = max(t1, t2);
  if (f.z + t * dr < 0.0) { t = min(t1, t2); }
  return t;
}
// paint: kind (+10 × spread), the point in the paint's space (u, v), and its gradient strip's row.
@fragment fn fs(v: VOut) -> @location(0) vec4f {
  let k = v.paint.x % 10.0;
  if (k < ${KIND.color}.5) { return v.col; }
  if (k < ${KIND.radial}.5) {
    let fc = foc[i32(v.paint.w + 0.5)];
    var t = select(select(length(v.paint.yz), conical(v.paint.yz, fc.xyz), fc.w > 0.5), v.paint.y, k < ${KIND.linear}.5);
    let s = floor(v.paint.x / 10.0 + 0.01);
    // (GLSL's mod floors; WGSL's % truncates, so a reflected gradient takes the floored one.)
    t = select(select(fract(t), 1.0 - abs(t - 2.0 * floor(t / 2.0) - 1.0), s < 1.5), clamp(t, 0.0, 1.0), s < 0.5);
    return textureSample(gradT, gradS, vec2f((t * 255.0 + 0.5) / 256.0, (v.paint.w + 0.5) / u.rows)) * v.col.a;
  }
  let uv = vec2f(v.paint.y * u.fit.x - u.fit.z, v.paint.z * u.fit.y - u.fit.w);
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { return vec4f(0.0); }
  return textureSample(imgT, imgS, uv) * v.col.a;
}`;
}

/** A kept picture (a texture) as a quad. */
export const KEPT_WGSL = `
struct U { view: mat3x3f, flip: f32, pad: vec3f }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var t: texture_2d<f32>;
struct VOut { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@location(0) pos: vec2f, @location(1) uv: vec2f) -> VOut {
  var o: VOut;
  let c = (u.view * vec3f(pos, 1.0)).xy;
  o.p = vec4f(c.x, c.y * u.flip, 0.0, 1.0);
  o.uv = uv;
  return o;
}
@fragment fn fs(v: VOut) -> @location(0) vec4f { return textureSample(t, s, v.uv); }`;

/**
 * Copies into a picture: a quad in the picture's texels (rows from the bottom, as the card counts them), either the
 * canvas's pixels (`src`: x add, y from, 1/pw, 1/ph) or nothing (to wipe a box).
 */
export const BLIT_WGSL = `
struct U { src: vec4f, size: vec2f, flip: f32, pad: f32 }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var s: sampler;
@group(0) @binding(2) var t: texture_2d<f32>;
struct VOut { @builtin(position) p: vec4f, @location(0) px: vec2f }
@vertex fn vs(@location(0) pos: vec2f) -> VOut {
  var o: VOut;
  let c = pos / u.size * 2.0 - 1.0;
  o.p = vec4f(c.x, c.y * u.flip, 0.0, 1.0);
  o.px = pos;
  return o;
}
@fragment fn copy(v: VOut) -> @location(0) vec4f {
  // The canvas's rows run from the top; the picture's from the bottom.
  return textureSample(t, s, vec2f((v.px.x + u.src.x) * u.src.z, (u.src.y - v.px.y) * u.src.w));
}
@fragment fn zero(v: VOut) -> @location(0) vec4f { return vec4f(0.0); }`;

/** The effects program (see FX in card.ts for the modes). */
export const FX_WGSL = `${QUIET}
struct U {
  am: vec4f,
  bm: vec4f,
  sm: vec4f,
  rect: vec4f,
  color: vec4f,
  fwd: vec4f,
  k4: vec4f,
  m4: mat4x4f,
  ux: vec3f,
  mode: i32,
  uy: vec3f,
  taps: i32,
  dir: vec2f,
  off: vec2f,
  oct: i32,
  blend: i32,
  sigma: f32,
  alpha: f32,
  freq: f32,
  clip: f32,
  flip: f32,
  pad: f32,
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var smp: sampler;
@group(0) @binding(2) var ta: texture_2d<f32>;
@group(0) @binding(3) var tb: texture_2d<f32>;
@group(0) @binding(4) var ts: texture_2d<f32>;
@group(0) @binding(5) var<storage, read> noise: array<vec4f>;
struct VOut { @builtin(position) p: vec4f, @location(0) px: vec2f }
@vertex fn vs(@location(0) pos: vec2f) -> VOut {
  var o: VOut;
  let c = (pos - u.rect.xy) / u.rect.zw * 2.0 - 1.0;
  o.p = vec4f(c.x, c.y * u.flip, 0.0, 1.0);
  o.px = pos;
  return o;
}
fn lum(c: vec3f) -> f32 { return dot(c, vec3f(0.3, 0.59, 0.11)); }
fn clipColor(c0: vec3f) -> vec3f {
  var c = c0;
  let l = lum(c);
  let n = min(c.r, min(c.g, c.b));
  let x = max(c.r, max(c.g, c.b));
  if (n < 0.0) { c = l + (c - l) * l / max(l - n, 1e-6); }
  if (x > 1.0) { c = l + (c - l) * (1.0 - l) / max(x - l, 1e-6); }
  return c;
}
fn setLum(c: vec3f, l: f32) -> vec3f { return clipColor(c + (l - lum(c))); }
fn sat(c: vec3f) -> f32 { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
fn setSat(c: vec3f, s: f32) -> vec3f {
  let mx = max(c.r, max(c.g, c.b));
  let mn = min(c.r, min(c.g, c.b));
  if (mx <= mn) { return vec3f(0.0); }
  return (c - mn) * s / (mx - mn);
}
fn sep(mode: i32, b: f32, s: f32) -> f32 {
  if (mode == 1) { return b * s; }
  if (mode == 2) { return b + s - b * s; }
  if (mode == 3) { return select(s + (2.0 * b - 1.0) - s * (2.0 * b - 1.0), s * 2.0 * b, b <= 0.5); }
  if (mode == 4) { return min(b, s); }
  if (mode == 5) { return max(b, s); }
  if (mode == 6) { return select(select(min(1.0, b / (1.0 - s)), 1.0, s >= 1.0), 0.0, b == 0.0); }
  if (mode == 7) { return select(select(1.0 - min(1.0, (1.0 - b) / s), 0.0, s <= 0.0), 1.0, b >= 1.0); }
  if (mode == 8) { return select(b + (2.0 * s - 1.0) - b * (2.0 * s - 1.0), b * 2.0 * s, s <= 0.5); }
  if (mode == 9) {
    if (s <= 0.5) { return b - (1.0 - 2.0 * s) * b * (1.0 - b); }
    let d = select(sqrt(b), ((16.0 * b - 12.0) * b + 4.0) * b, b <= 0.25);
    return b + (2.0 * s - 1.0) * (d - b);
  }
  if (mode == 10) { return abs(b - s); }
  if (mode == 11) { return b + s - 2.0 * b * s; }
  return s;
}
fn blendOf(mode: i32, b: vec3f, s: vec3f) -> vec3f {
  if (mode == 12) { return setLum(setSat(s, sat(b)), lum(b)); }
  if (mode == 13) { return setLum(setSat(b, sat(s)), lum(b)); }
  if (mode == 14) { return setLum(s, lum(b)); }
  if (mode == 15) { return setLum(b, lum(s)); }
  return vec3f(sep(mode, b.r, s.r), sep(mode, b.g, s.g), sep(mode, b.b, s.b));
}
fn grad(ch: i32, i: i32) -> vec2f {
  let t = noise[(ch / 2) * ${NOISE_W} + i];
  return select(t.zw, t.xy, ch % 2 == 0);
}
fn lat(i: i32) -> i32 { return i32(noise[2 * ${NOISE_W} + i].x + 0.5); }
fn noise2(ch: i32, v: vec2f) -> f32 {
  let tx = v.x + 4096.0;
  let ty = v.y + 4096.0;
  let bx0 = i32(tx) & 255;
  let bx1 = (bx0 + 1) & 255;
  let by0 = i32(ty) & 255;
  let by1 = (by0 + 1) & 255;
  let rx0 = tx - f32(i32(tx));
  let ry0 = ty - f32(i32(ty));
  let rx1 = rx0 - 1.0;
  let ry1 = ry0 - 1.0;
  let i = lat(bx0);
  let j = lat(bx1);
  let b00 = lat(i + by0);
  let b10 = lat(j + by0);
  let b01 = lat(i + by1);
  let b11 = lat(j + by1);
  let sx = rx0 * rx0 * (3.0 - 2.0 * rx0);
  let sy = ry0 * ry0 * (3.0 - 2.0 * ry0);
  var q = grad(ch, b00);
  var uu = rx0 * q.x + ry0 * q.y;
  q = grad(ch, b10);
  var w = rx1 * q.x + ry0 * q.y;
  let a = mix(uu, w, sx);
  q = grad(ch, b01);
  uu = rx0 * q.x + ry1 * q.y;
  q = grad(ch, b11);
  w = rx1 * q.x + ry1 * q.y;
  let b = mix(uu, w, sx);
  return mix(a, b, sy);
}
fn turb(ch: i32, p: vec2f) -> f32 {
  var s = 0.0;
  var r = 1.0;
  var v = p * u.freq;
  for (var k = 0; k < u.oct; k++) {
    s += noise2(ch, v) / r;
    v *= 2.0;
    r *= 2.0;
  }
  return clamp((s + 1.0) / 2.0, 0.0, 1.0);
}
fn A(p: vec2f) -> vec4f { return textureSample(ta, smp, (p - u.am.xy) * u.am.zw); }
fn B(p: vec2f) -> vec4f { return textureSample(tb, smp, (p - u.bm.xy) * u.bm.zw); }
fn S(p: vec2f) -> vec4f { return textureSample(ts, smp, (p - u.sm.xy) * u.sm.zw); }
@fragment fn fs(v: VOut) -> @location(0) vec4f {
  let px = v.px;
  if (u.mode == ${FX.copy}) { return A(px) * u.alpha; }
  if (u.mode == ${FX.blend}) {
    let s = A(px) * u.alpha;
    let b = B(px);
    let cs = select(vec3f(0.0), s.rgb / s.a, s.a > 0.0);
    let cb = select(vec3f(0.0), b.rgb / b.a, b.a > 0.0);
    let mixed = (1.0 - b.a) * cs + b.a * blendOf(u.blend, cb, cs);
    return vec4f(s.a * mixed + (1.0 - s.a) * b.rgb, s.a + b.a * (1.0 - s.a));
  }
  if (u.mode == ${FX.matrix}) {
    // A colour matrix on straight colour, then premultiplied again.
    let c = A(px);
    let uu = select(vec4f(0.0), vec4f(c.rgb / c.a, c.a), c.a > 0.0);
    let r = clamp(u.m4 * uu + u.k4, vec4f(0.0), vec4f(1.0));
    return vec4f(r.rgb * r.a, r.a);
  }
  if (u.mode == ${FX.flat}) { return u.color; }
  if (u.mode == ${FX.mix}) {
    // Two pictures mixed along a line (a progressive blur), made more solid by alpha (SVG's slope on the alpha).
    let t = clamp(dot(px, u.dir) + u.sigma, 0.0, 1.0);
    let r = mix(A(px), B(px), t) * u.alpha;
    let a = min(1.0, r.a);
    return vec4f(r.rgb * select(0.0, a / r.a, r.a > 0.0), a);
  }
  if (u.mode == ${FX.rim}) {
    // A glass's rim: what's behind pulled in towards the middle, each colour by its own amount, where the rim is
    // (the shape's alpha less its shrunk, softened copy).
    let rm = clamp(B(px).a - S(px).a, 0.0, 1.0);
    let d = px - u.off;
    let c0 = A(u.off + d / u.ux.x);
    let c1 = A(u.off + d / u.ux.y);
    let c2 = A(u.off + d / u.ux.z);
    return vec4f(c0.r, c1.g, c2.b, (c0.a + c1.a + c2.a) / 3.0) * rm;
  }
  if (u.mode == ${FX.mask}) {
    let mk = B(px);
    // (Premultiplied: the luminance comes out already scaled by the mask's alpha, as SVG wants it.)
    let k = select(dot(mk.rgb, vec3f(0.2125, 0.7154, 0.0721)), mk.a, u.alpha > 0.5);
    return A(px) * k;
  }
  if (u.mode == ${FX.blur}) {
    var sum = vec4f(0.0);
    var ws = 0.0;
    let k = -1.0 / (2.0 * u.sigma * u.sigma);
    for (var i = -u.taps; i <= u.taps; i++) {
      let w = exp(f32(i * i) * k);
      sum += A(px + f32(i) * u.dir) * w;
      ws += w;
    }
    return sum / ws;
  }
  if (u.mode == ${FX.morph}) {
    var v2 = select(1.0, 0.0, u.alpha > 0.0);
    for (var i = -u.taps; i <= u.taps; i++) {
      let a = A(px + f32(i) * u.dir).a;
      v2 = select(min(v2, a), max(v2, a), u.alpha > 0.0);
    }
    return vec4f(v2);
  }
  let c = A(px);
  // The pixel's place in the layer's own units (the turbulence's space).
  // (The browser's turbulence sits half a unit further along both ways; matched here.)
  let pu = vec2f(dot(u.ux, vec3f(px, 1.0)), dot(u.uy, vec3f(px, 1.0))) + 0.5;
  if (u.mode == ${FX.noise}) {
    let k = clamp(u.alpha * 1.6 * turb(0, pu) - u.alpha * 0.5, 0.0, 1.0);
    let m = vec4f(u.color.rgb * k, k) * S(px).a;
    return m + c * (1.0 - m.a);
  }
  if (u.mode == ${FX.texture}) {
    let d = u.alpha * (vec2f(turb(0, pu), turb(1, pu)) - 0.5);
    // The nearest pixel, as the browser takes it (not blended), so the edges stay as rough.
    let at = px + vec2f(u.fwd.x * d.x + u.fwd.z * d.y, u.fwd.y * d.x + u.fwd.w * d.y);
    let t = A(floor(at - 0.5) + 0.5);
    return select(t, t * S(px).a, u.clip > 0.5);
  }
  if (u.mode == ${FX.glow}) {
    let e = u.color * B(px).a;
    let g = e + e * (1.0 - e.a);
    return c + g * (1.0 - c.a);
  }
  if (u.mode == ${FX.shadow}) {
    let e = u.color * B(px - u.off).a;
    return c + e * (1.0 - c.a);
  }
  let i = clamp(S(px).a - B(px - u.off).a, 0.0, 1.0);
  let e = u.color * i;
  return e + c * (1.0 - e.a);
}`;

/** A one-way blur on a compute shader, texel to texel (the same taps and weights as FX.blur). */
export function blurWgsl(format: string): string {
  return `
struct U { dir: vec2i, taps: i32, sigma: f32, size: vec2i, pad: vec2i }
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var src: texture_2d<f32>;
@group(0) @binding(2) var dst: texture_storage_2d<${format}, write>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) id: vec3u) {
  if (i32(id.x) >= u.size.x || i32(id.y) >= u.size.y) { return; }
  let dims = vec2i(textureDimensions(src)) - 1;
  var sum = vec4f(0.0);
  var ws = 0.0;
  let k = -1.0 / (2.0 * u.sigma * u.sigma);
  for (var i = -u.taps; i <= u.taps; i++) {
    let w = exp(f32(i * i) * k);
    let c = clamp(vec2i(id.xy) + i * u.dir, vec2i(0), dims);
    sum += textureLoad(src, c, 0) * w;
    ws += w;
  }
  textureStore(dst, vec2i(id.xy), sum / ws);
}`;
}

/** Mipmaps: a level drawn from the one above it, smoothed. */
export const MIP_WGSL = `
@group(0) @binding(0) var s: sampler;
@group(0) @binding(1) var t: texture_2d<f32>;
struct VOut { @builtin(position) p: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> VOut {
  var o: VOut;
  let uv = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  o.p = vec4f(uv * 2.0 - 1.0, 0.0, 1.0);
  o.uv = vec2f(uv.x, 1.0 - uv.y);
  return o;
}
@fragment fn fs(v: VOut) -> @location(0) vec4f { return textureSample(t, s, v.uv); }`;

/** The artboards' backgrounds and grids (the canvas only, rows from the top: no flip). */
export const PAPERS_WGSL = `
struct U { size: vec2f, line: f32, pad: f32, grid: vec4f, strong: vec4f }
@group(0) @binding(0) var<uniform> u: U;
struct VOut {
  @builtin(position) p: vec4f,
  @location(0) @interpolate(flat) box: vec4f,
  @location(1) @interpolate(flat) look: vec4f,
}
@vertex fn vs(@location(0) at: vec2f, @location(1) box: vec4f, @location(2) look: vec4f) -> VOut {
  // (Its outer grid lines sit half outside.)
  let out_ = select(0.0, ceil(u.line * 0.5), look.w > 0.0);
  let p = mix(box.xy - out_, box.zw + out_, at);
  var o: VOut;
  o.p = vec4f(p.x / u.size.x * 2.0 - 1.0, 1.0 - p.y / u.size.y * 2.0, 0.0, 1.0);
  o.box = box;
  o.look = look;
  return o;
}
// How much of this pixel a line that far away covers.
fn cover(d: f32) -> f32 { return clamp(u.line * 0.5 - abs(d) + 0.5, 0.0, 1.0); }
// Zoomed out, lines too close to tell apart fade away (together they made the artboard a grey block), the fine ones first;
// the artboard's edge stays. Same numbers as the open artboard's in icon-studio.css (.mvs-grid).
fn fade(s: f32) -> vec2f { return clamp(vec2f(s / u.line - 3.0, 4.0 * s / u.line - 6.0) / vec2f(3.0, 6.0), vec2f(0.0), vec2f(1.0)); }
// Lines every step across a side of this length: every fourth one is a strong one.
fn lines(at: f32, len: f32, s: f32) -> vec2f {
  let n = floor(len / s + 0.5);
  let i = clamp(floor(at / s + 0.5), 0.0, n);
  let strong = clamp(floor(at / (4.0 * s) + 0.5), 0.0, floor(n / 4.0)) * 4.0;
  let thin = select(max(cover(at - (i + 1.0) * s) * step(i + 0.5, n), cover(at - (i - 1.0) * s) * step(0.5, i)), cover(at - i * s), i % 4.0 > 0.5);
  let f = fade(s);
  return vec2f(thin * f.x, mix(max(cover(at), cover(at - len)), cover(at - strong * s), f.y));
}
@fragment fn fs(v: VOut) -> @location(0) vec4f {
  let p = v.p.xy - v.box.xy;
  let len = v.box.zw - v.box.xy;
  let inX = step(0.0, p.x) * step(p.x, len.x);
  let inY = step(0.0, p.y) * step(p.y, len.y);
  var o = vec4f(v.look.rgb, 1.0) * inX * inY;
  if (v.look.w <= 0.0) { return o; }
  let x = lines(p.x, len.x, v.look.w) * inY;
  let y = lines(p.y, len.y, v.look.w) * inX;
  let c = 1.0 - (1.0 - x) * (1.0 - y);
  o = u.grid * c.x + o * (1.0 - u.grid.a * c.x);
  o = u.strong * c.y + o * (1.0 - u.strong.a * c.y);
  return o;
}`;

/** Point-editing dots (the canvas only). */
export const DOT_WGSL = `
struct U { m: mat3x3f, view: vec2f, scale: f32, pad: f32, fill: array<vec4f, 7>, stroke: array<vec4f, 7>, sw: array<vec4f, 7> }
@group(0) @binding(0) var<uniform> u: U;
struct VOut {
  @builtin(position) p: vec4f,
  @location(0) local: vec2f,
  @location(1) rpx: f32,
  @location(2) @interpolate(flat) style: i32,
}
@vertex fn vs(@location(0) corner: vec2f, @location(1) at: vec2f, @location(2) r: f32, @location(3) style: f32) -> VOut {
  let rpx = r * u.scale;
  let pad = rpx + 3.0;
  let px = (u.m * vec3f(at, 1.0)).xy + corner * pad;
  var o: VOut;
  o.local = corner * pad;
  o.rpx = rpx;
  o.style = i32(style + 0.5);
  let clip = px / u.view * 2.0 - 1.0;
  o.p = vec4f(clip.x, -clip.y, 0.0, 1.0);
  return o;
}
fn cover(edge: f32, d: f32) -> f32 { return clamp(edge - d + 0.5, 0.0, 1.0); }
@fragment fn fs(v: VOut) -> @location(0) vec4f {
  let d = length(v.local);
  let fill = u.fill[v.style];
  let st = u.stroke[v.style];
  let w = u.sw[v.style].x;
  let outer = v.rpx + w * 0.5;
  let inner = v.rpx - w * 0.5;
  let cov = cover(outer, d);
  let inStroke = select(0.0, 1.0 - cover(inner, d), w > 0.0);
  let c = mix(fill, st, inStroke);
  let a = c.a * cov;
  if (a <= 0.0) { discard; }
  return vec4f(c.rgb * a, a);
}`;

/** Handle lines (the canvas only). */
export const LINE_WGSL = `
struct U { m: mat3x3f, view: vec2f, dpr: f32, pad: f32, color: vec4f }
@group(0) @binding(0) var<uniform> u: U;
struct VOut {
  @builtin(position) p: vec4f,
  @location(0) along: f32,
  @location(1) side: f32,
  @location(2) @interpolate(flat) style: i32,
}
@vertex fn vs(@location(0) corner: vec2f, @location(1) p1: vec2f, @location(2) p2: vec2f, @location(3) style: f32) -> VOut {
  let q1 = (u.m * vec3f(p1, 1.0)).xy;
  let q2 = (u.m * vec3f(p2, 1.0)).xy;
  let dir = q2 - q1;
  let len = length(dir);
  let n = select(vec2f(0.0, 1.0), vec2f(-dir.y, dir.x) / len, len > 0.0);
  let half_w = 1.5 * u.dpr;
  let px = mix(q1, q2, corner.x) + n * corner.y * half_w;
  var o: VOut;
  o.along = corner.x * len;
  o.side = corner.y * half_w;
  o.style = i32(style + 0.5);
  let clip = px / u.view * 2.0 - 1.0;
  o.p = vec4f(clip.x, -clip.y, 0.0, 1.0);
  return o;
}
@fragment fn fs(v: VOut) -> @location(0) vec4f {
  let w = select(1.0, 1.25, v.style == 1) * u.dpr;
  let cov = clamp(w * 0.5 - abs(v.side) + 0.5, 0.0, 1.0);
  if (v.style == 0 && (v.along % (6.0 * u.dpr)) >= 3.0 * u.dpr) { discard; }
  let a = u.color.a * cov;
  if (a <= 0.0) { discard; }
  return vec4f(u.color.rgb * a, a);
}`;
