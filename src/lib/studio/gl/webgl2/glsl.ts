/**
 * The WebGL 2 shaders. Each has a WGSL twin in ../webgpu/wgsl.ts, written line for line from the same design; the
 * numbers they share (paint kinds, effect modes) come from card.ts, so neither can drift from the other on those.
 */
import { FX, KIND } from '../card';

export const KEPT_VS = `#version 300 es
in vec2 a_pos;
in vec2 a_uv;
uniform mat3 u_view;
out vec2 v_uv;
void main() {
  gl_Position = vec4((u_view * vec3(a_pos, 1.0)).xy, 0.0, 1.0);
  v_uv = a_uv;
}`;
export const KEPT_FS = `#version 300 es
precision mediump float;
in vec2 v_uv;
uniform sampler2D u_tex;
out vec4 o;
void main() { o = texture(u_tex, v_uv); }`;

export const ART_VS = `#version 300 es
in vec2 a_pos;
in vec4 a_col;
in vec4 a_glide;
in vec4 a_paint;
in vec2 a_anchor;
uniform mat3 u_view;
uniform mat3 u_glide;
// Drawing into a picture that covers another part of the canvas's space (a tile, an effect's layer): clip space moved.
uniform vec4 u_tile;
out vec4 v_col;
out vec4 v_paint;
void main() {
  vec2 p = a_pos;
  if (a_glide.x > 0.5) {
    // Slid, turned or stretched: a line's middle moves, and its edge stays as far from it (Figma keeps a stretched
    // line's width). The way out from the middle turns as the stretch turns the line (its inverse transpose).
    vec2 c = (u_glide * vec3(a_anchor, 1.0)).xy;
    vec2 o = a_pos - a_anchor;
    float a = u_glide[0][0], b = u_glide[0][1], cc = u_glide[1][0], d = u_glide[1][1];
    vec2 n = vec2(d * o.x - b * o.y, -cc * o.x + a * o.y) / (a * d - b * cc);
    float ln = length(n);
    p = c + (ln > 1e-12 ? n * (length(o) / ln) : vec2(0.0));
  }
  gl_Position = vec4((u_view * vec3(p, 1.0)).xy * u_tile.xy + u_tile.zw, 0.0, 1.0);
  v_col = a_col;
  v_paint = a_paint;
}`;
// a_paint: kind (+10 × spread), the point in the paint's space (u, v), and its gradient strip's row.
export const ART_FS = `#version 300 es
precision highp float;
in vec4 v_col;
in vec4 v_paint;
uniform sampler2D u_grad;
uniform float u_rows;
uniform sampler2D u_img;
uniform highp sampler2D u_foc;
uniform vec4 u_fit;
out vec4 o;
// SVG's radial gradient with a focal point: the ring through p, from the focal circle (f, fr) out to the edge (0, 1).
float conical(vec2 p, vec3 f) {
  vec2 e = p - f.xy;
  vec2 d = -f.xy;
  float dr = 1.0 - f.z;
  float a = dot(d, d) - dr * dr;
  float b = dot(e, d) + f.z * dr;
  float c = dot(e, e) - f.z * f.z;
  if (abs(a) < 1e-6) return b != 0.0 ? c / (2.0 * b) : 0.0;
  float disc = b * b - a * c;
  if (disc < 0.0) return 0.0;
  float q = sqrt(disc);
  float t1 = (b + q) / a;
  float t2 = (b - q) / a;
  float t = max(t1, t2);
  if (f.z + t * dr < 0.0) t = min(t1, t2);
  return t;
}
void main() {
  float k = mod(v_paint.x, 10.0);
  if (k < ${KIND.color}.5) { o = v_col; return; }
  if (k < ${KIND.radial}.5) {
    vec4 foc = texelFetch(u_foc, ivec2(0, int(v_paint.w + 0.5)), 0);
    float t = k < ${KIND.linear}.5 ? v_paint.y : foc.w > 0.5 ? conical(v_paint.yz, foc.xyz) : length(v_paint.yz);
    float s = floor(v_paint.x / 10.0 + 0.01);
    t = s < 0.5 ? clamp(t, 0.0, 1.0) : s < 1.5 ? 1.0 - abs(mod(t, 2.0) - 1.0) : fract(t);
    o = texture(u_grad, vec2((t * 255.0 + 0.5) / 256.0, (v_paint.w + 0.5) / u_rows)) * v_col.a;
    return;
  }
  vec2 uv = vec2(v_paint.y * u_fit.x - u_fit.z, v_paint.z * u_fit.y - u_fit.w);
  if (uv.x < 0.0 || uv.y < 0.0 || uv.x > 1.0 || uv.y > 1.0) { o = vec4(0.0); return; }
  o = texture(u_img, uv) * v_col.a;
}`;

export const FX_VS = `#version 300 es
in vec2 a_pos;
uniform vec4 u_rect;
out vec2 v_px;
void main() {
  v_px = a_pos;
  gl_Position = vec4((a_pos - u_rect.xy) / u_rect.zw * 2.0 - 1.0, 0.0, 1.0);
}`;

// Modes: see FX in card.ts. A is the picture so far, B the blurred alpha, S the layer as drawn. Noise and texture
// use SVG's own turbulence (feTurbulence, as the SVG spec writes it, from the same seed), worked out at each pixel's
// place in the layer's own units, so the grain is the one the exported SVG shows.
export const FX_FS = `#version 300 es
precision highp float;
in vec2 v_px;
uniform sampler2D u_a;
uniform vec4 u_am;
uniform sampler2D u_b;
uniform vec4 u_bm;
uniform sampler2D u_s;
uniform vec4 u_sm;
uniform int u_mode;
uniform vec2 u_dir;
uniform int u_taps;
uniform float u_sigma;
uniform vec4 u_color;
uniform vec2 u_off;
uniform float u_alpha;
uniform highp sampler2D u_noise;
uniform vec3 u_ux;
uniform vec3 u_uy;
uniform vec4 u_fwd;
uniform float u_freq;
uniform int u_oct;
uniform float u_clip;
uniform int u_blend;
uniform mat4 u_m4;
uniform vec4 u_k4;
out vec4 o;
float lum(vec3 c) { return dot(c, vec3(0.3, 0.59, 0.11)); }
vec3 clipColor(vec3 c) {
  float l = lum(c);
  float n = min(c.r, min(c.g, c.b));
  float x = max(c.r, max(c.g, c.b));
  if (n < 0.0) c = l + (c - l) * l / max(l - n, 1e-6);
  if (x > 1.0) c = l + (c - l) * (1.0 - l) / max(x - l, 1e-6);
  return c;
}
vec3 setLum(vec3 c, float l) { return clipColor(c + (l - lum(c))); }
float sat(vec3 c) { return max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b)); }
vec3 setSat(vec3 c, float s) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  if (mx <= mn) return vec3(0.0);
  return (c - mn) * s / (mx - mn);
}
float sep(int mode, float b, float s) {
  if (mode == 1) return b * s;
  if (mode == 2) return b + s - b * s;
  if (mode == 3) return b <= 0.5 ? s * 2.0 * b : s + (2.0 * b - 1.0) - s * (2.0 * b - 1.0);
  if (mode == 4) return min(b, s);
  if (mode == 5) return max(b, s);
  if (mode == 6) return b == 0.0 ? 0.0 : s >= 1.0 ? 1.0 : min(1.0, b / (1.0 - s));
  if (mode == 7) return b >= 1.0 ? 1.0 : s <= 0.0 ? 0.0 : 1.0 - min(1.0, (1.0 - b) / s);
  if (mode == 8) return s <= 0.5 ? b * 2.0 * s : b + (2.0 * s - 1.0) - b * (2.0 * s - 1.0);
  if (mode == 9) {
    if (s <= 0.5) return b - (1.0 - 2.0 * s) * b * (1.0 - b);
    float d = b <= 0.25 ? ((16.0 * b - 12.0) * b + 4.0) * b : sqrt(b);
    return b + (2.0 * s - 1.0) * (d - b);
  }
  if (mode == 10) return abs(b - s);
  if (mode == 11) return b + s - 2.0 * b * s;
  return s;
}
vec3 blendOf(int mode, vec3 b, vec3 s) {
  if (mode == 12) return setLum(setSat(s, sat(b)), lum(b));
  if (mode == 13) return setLum(setSat(b, sat(s)), lum(b));
  if (mode == 14) return setLum(s, lum(b));
  if (mode == 15) return setLum(b, lum(s));
  return vec3(sep(mode, b.r, s.r), sep(mode, b.g, s.g), sep(mode, b.b, s.b));
}
vec2 grad(int ch, int i) {
  vec4 t = texelFetch(u_noise, ivec2(i, ch / 2), 0);
  return ch % 2 == 0 ? t.xy : t.zw;
}
int lat(int i) { return int(texelFetch(u_noise, ivec2(i, 2), 0).x + 0.5); }
float noise2(int ch, vec2 v) {
  float tx = v.x + 4096.0;
  float ty = v.y + 4096.0;
  int bx0 = int(tx) & 255;
  int bx1 = (bx0 + 1) & 255;
  int by0 = int(ty) & 255;
  int by1 = (by0 + 1) & 255;
  float rx0 = tx - float(int(tx));
  float ry0 = ty - float(int(ty));
  float rx1 = rx0 - 1.0;
  float ry1 = ry0 - 1.0;
  int i = lat(bx0);
  int j = lat(bx1);
  int b00 = lat(i + by0);
  int b10 = lat(j + by0);
  int b01 = lat(i + by1);
  int b11 = lat(j + by1);
  float sx = rx0 * rx0 * (3.0 - 2.0 * rx0);
  float sy = ry0 * ry0 * (3.0 - 2.0 * ry0);
  vec2 q = grad(ch, b00);
  float u = rx0 * q.x + ry0 * q.y;
  q = grad(ch, b10);
  float w = rx1 * q.x + ry0 * q.y;
  float a = mix(u, w, sx);
  q = grad(ch, b01);
  u = rx0 * q.x + ry1 * q.y;
  q = grad(ch, b11);
  w = rx1 * q.x + ry1 * q.y;
  float b = mix(u, w, sx);
  return mix(a, b, sy);
}
float turb(int ch, vec2 p) {
  float s = 0.0;
  float r = 1.0;
  vec2 v = p * u_freq;
  for (int k = 0; k < u_oct; k++) {
    s += noise2(ch, v) / r;
    v *= 2.0;
    r *= 2.0;
  }
  return clamp((s + 1.0) / 2.0, 0.0, 1.0);
}
vec4 A(vec2 p) { return texture(u_a, (p - u_am.xy) * u_am.zw); }
vec4 B(vec2 p) { return texture(u_b, (p - u_bm.xy) * u_bm.zw); }
vec4 S(vec2 p) { return texture(u_s, (p - u_sm.xy) * u_sm.zw); }
void main() {
  if (u_mode == ${FX.copy}) { o = A(v_px) * u_alpha; return; }
  if (u_mode == ${FX.blend}) {
    vec4 s = A(v_px) * u_alpha;
    vec4 b = B(v_px);
    vec3 cs = s.a > 0.0 ? s.rgb / s.a : vec3(0.0);
    vec3 cb = b.a > 0.0 ? b.rgb / b.a : vec3(0.0);
    vec3 mixed = (1.0 - b.a) * cs + b.a * blendOf(u_blend, cb, cs);
    o = vec4(s.a * mixed + (1.0 - s.a) * b.rgb, s.a + b.a * (1.0 - s.a));
    return;
  }
  if (u_mode == ${FX.matrix}) {
    // A colour matrix on straight colour, then premultiplied again.
    vec4 c = A(v_px);
    vec4 u = c.a > 0.0 ? vec4(c.rgb / c.a, c.a) : vec4(0.0);
    vec4 r = clamp(u_m4 * u + u_k4, 0.0, 1.0);
    o = vec4(r.rgb * r.a, r.a);
    return;
  }
  if (u_mode == ${FX.flat}) { o = u_color; return; }
  if (u_mode == ${FX.mix}) {
    // Two pictures mixed along a line (a progressive blur), made more solid by u_alpha (SVG's slope on the alpha).
    float t = clamp(dot(v_px, u_dir) + u_sigma, 0.0, 1.0);
    vec4 r = mix(A(v_px), B(v_px), t) * u_alpha;
    float a = min(1.0, r.a);
    o = vec4(r.rgb * (r.a > 0.0 ? a / r.a : 0.0), a);
    return;
  }
  if (u_mode == ${FX.rim}) {
    // A glass's rim: what's behind pulled in towards the middle, each colour by its own amount, where the rim is
    // (the shape's alpha less its shrunk, softened copy).
    float rm = clamp(B(v_px).a - S(v_px).a, 0.0, 1.0);
    vec2 d = v_px - u_off;
    vec4 c0 = A(u_off + d / u_ux.x);
    vec4 c1 = A(u_off + d / u_ux.y);
    vec4 c2 = A(u_off + d / u_ux.z);
    o = vec4(c0.r, c1.g, c2.b, (c0.a + c1.a + c2.a) / 3.0) * rm;
    return;
  }
  if (u_mode == ${FX.mask}) {
    vec4 mk = B(v_px);
    // (Premultiplied: the luminance comes out already scaled by the mask's alpha, as SVG wants it.)
    float k = u_alpha > 0.5 ? mk.a : dot(mk.rgb, vec3(0.2125, 0.7154, 0.0721));
    o = A(v_px) * k;
    return;
  }
  if (u_mode == ${FX.blur}) {
    vec4 sum = vec4(0.0);
    float ws = 0.0;
    float k = -1.0 / (2.0 * u_sigma * u_sigma);
    for (int i = -u_taps; i <= u_taps; i++) {
      float w = exp(float(i * i) * k);
      sum += A(v_px + float(i) * u_dir) * w;
      ws += w;
    }
    o = sum / ws;
    return;
  }
  if (u_mode == ${FX.morph}) {
    float v = u_alpha > 0.0 ? 0.0 : 1.0;
    for (int i = -u_taps; i <= u_taps; i++) {
      float a = A(v_px + float(i) * u_dir).a;
      v = u_alpha > 0.0 ? max(v, a) : min(v, a);
    }
    o = vec4(v);
    return;
  }
  vec4 c = A(v_px);
  // The pixel's place in the layer's own units (the turbulence's space).
  // (The browser's turbulence sits half a unit further along both ways; matched here.)
  vec2 pu = vec2(dot(u_ux, vec3(v_px, 1.0)), dot(u_uy, vec3(v_px, 1.0))) + 0.5;
  if (u_mode == ${FX.noise}) {
    float k = clamp(u_alpha * 1.6 * turb(0, pu) - u_alpha * 0.5, 0.0, 1.0);
    vec4 m = vec4(u_color.rgb * k, k) * S(v_px).a;
    o = m + c * (1.0 - m.a);
    return;
  }
  if (u_mode == ${FX.texture}) {
    vec2 d = u_alpha * (vec2(turb(0, pu), turb(1, pu)) - 0.5);
    // The nearest pixel, as the browser takes it (not blended), so the edges stay as rough.
    vec2 at = v_px + vec2(u_fwd.x * d.x + u_fwd.z * d.y, u_fwd.y * d.x + u_fwd.w * d.y);
    vec4 t = A(floor(at - 0.5) + 0.5);
    o = u_clip > 0.5 ? t * S(v_px).a : t;
    return;
  }
  if (u_mode == ${FX.glow}) {
    vec4 e = u_color * B(v_px).a;
    vec4 g = e + e * (1.0 - e.a);
    o = c + g * (1.0 - c.a);
    return;
  }
  if (u_mode == ${FX.shadow}) {
    vec4 e = u_color * B(v_px - u_off).a;
    o = c + e * (1.0 - c.a);
    return;
  }
  float i = clamp(S(v_px).a - B(v_px - u_off).a, 0.0, 1.0);
  vec4 e = u_color * i;
  o = e + c * (1.0 - e.a);
}`;

export const PAPERS_VS = `#version 300 es
in vec2 a_at;
in vec4 a_box;
in vec4 a_look;
uniform vec2 u_size;
uniform float u_line;
flat out vec4 v_box;
flat out vec4 v_look;
void main() {
  // (Its outer grid lines sit half outside.)
  float out_ = a_look.w > 0.0 ? ceil(u_line * 0.5) : 0.0;
  vec2 p = mix(a_box.xy - out_, a_box.zw + out_, a_at);
  gl_Position = vec4(p.x / u_size.x * 2.0 - 1.0, 1.0 - p.y / u_size.y * 2.0, 0.0, 1.0);
  v_box = a_box;
  v_look = a_look;
}`;
export const PAPERS_FS = `#version 300 es
precision highp float;
flat in vec4 v_box;
flat in vec4 v_look;
uniform vec2 u_size;
uniform float u_line;
uniform vec4 u_grid;
uniform vec4 u_strong;
out vec4 o;
// How much of this pixel a line that far away covers.
float cover(float d) { return clamp(u_line * 0.5 - abs(d) + 0.5, 0.0, 1.0); }
// Zoomed out, lines too close to tell apart fade away (together they made the artboard a grey block), the fine ones first;
// the artboard's edge stays. Same numbers as the open artboard's in icon-studio.css (.mvs-grid).
vec2 fade(float s) { return clamp(vec2(s / u_line - 3.0, 4.0 * s / u_line - 6.0) / vec2(3.0, 6.0), 0.0, 1.0); }
// Lines every step across a side of this length: every fourth one is a strong one.
vec2 lines(float at, float len, float s) {
  float n = floor(len / s + 0.5);
  float i = clamp(floor(at / s + 0.5), 0.0, n);
  float strong = clamp(floor(at / (4.0 * s) + 0.5), 0.0, floor(n / 4.0)) * 4.0;
  float thin = mod(i, 4.0) > 0.5 ? cover(at - i * s) : max(cover(at - (i + 1.0) * s) * step(i + 0.5, n), cover(at - (i - 1.0) * s) * step(0.5, i));
  vec2 f = fade(s);
  return vec2(thin * f.x, mix(max(cover(at), cover(at - len)), cover(at - strong * s), f.y));
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, u_size.y - gl_FragCoord.y) - v_box.xy;
  vec2 len = v_box.zw - v_box.xy;
  float inX = step(0.0, p.x) * step(p.x, len.x);
  float inY = step(0.0, p.y) * step(p.y, len.y);
  o = vec4(v_look.rgb, 1.0) * inX * inY;
  if (v_look.w <= 0.0) return;
  vec2 x = lines(p.x, len.x, v_look.w) * inY;
  vec2 y = lines(p.y, len.y, v_look.w) * inX;
  vec2 c = 1.0 - (1.0 - x) * (1.0 - y);
  o = u_grid * c.x + o * (1.0 - u_grid.a * c.x);
  o = u_strong * c.y + o * (1.0 - u_strong.a * c.y);
}`;

export const DOT_VS = `#version 300 es
in vec2 a_corner;
in vec2 a_at;
in float a_r;
in float a_style;
uniform mat3 u_m;
uniform vec2 u_view;
uniform float u_scale;
out vec2 v_local;
out float v_rpx;
flat out int v_style;
void main() {
  float rpx = a_r * u_scale;
  float pad = rpx + 3.0;
  vec2 px = (u_m * vec3(a_at, 1.0)).xy + a_corner * pad;
  v_local = a_corner * pad;
  v_rpx = rpx;
  v_style = int(a_style + 0.5);
  vec2 clip = px / u_view * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

export const DOT_FS = `#version 300 es
precision highp float;
in vec2 v_local;
in float v_rpx;
flat in int v_style;
uniform vec4 u_fill[7];
uniform vec4 u_stroke[7];
uniform float u_sw[7];
out vec4 color;
float cover(float edge, float d) { return clamp(edge - d + 0.5, 0.0, 1.0); }
void main() {
  float d = length(v_local);
  vec4 fill = u_fill[v_style];
  vec4 st = u_stroke[v_style];
  float w = u_sw[v_style];
  float outer = v_rpx + w * 0.5;
  float inner = v_rpx - w * 0.5;
  float cov = cover(outer, d);
  float inStroke = w > 0.0 ? 1.0 - cover(inner, d) : 0.0;
  vec4 c = mix(fill, st, inStroke);
  float a = c.a * cov;
  if (a <= 0.0) discard;
  color = vec4(c.rgb * a, a);
}`;

export const LINE_VS = `#version 300 es
in vec2 a_corner;
in vec2 a_p1;
in vec2 a_p2;
in float a_style;
uniform mat3 u_m;
uniform vec2 u_view;
uniform float u_dpr;
out float v_along;
out float v_side;
flat out int v_style;
void main() {
  vec2 p1 = (u_m * vec3(a_p1, 1.0)).xy;
  vec2 p2 = (u_m * vec3(a_p2, 1.0)).xy;
  vec2 dir = p2 - p1;
  float len = length(dir);
  vec2 n = len > 0.0 ? vec2(-dir.y, dir.x) / len : vec2(0.0, 1.0);
  float half_w = 1.5 * u_dpr;
  vec2 px = mix(p1, p2, a_corner.x) + n * a_corner.y * half_w;
  v_along = a_corner.x * len;
  v_side = a_corner.y * half_w;
  v_style = int(a_style + 0.5);
  vec2 clip = px / u_view * 2.0 - 1.0;
  gl_Position = vec4(clip.x, -clip.y, 0.0, 1.0);
}`;

export const LINE_FS = `#version 300 es
precision highp float;
in float v_along;
in float v_side;
flat in int v_style;
uniform vec4 u_color;
uniform float u_dpr;
out vec4 color;
void main() {
  float w = (v_style == 1 ? 1.25 : 1.0) * u_dpr;
  float cov = clamp(w * 0.5 - abs(v_side) + 0.5, 0.0, 1.0);
  if (v_style == 0 && mod(v_along, 6.0 * u_dpr) >= 3.0 * u_dpr) discard;
  float a = u_color.a * cov;
  if (a <= 0.0) discard;
  color = vec4(u_color.rgb * a, a);
}`;
