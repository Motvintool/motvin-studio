/**
 * Effects on the graphics card, as Figma draws them: a layer with a blur, shadow or glow (or a see-through group) is
 * drawn into its own picture, only as big as it and its effects reach; the effects are worked out on that picture
 * (blurs at a smaller size when they're wide, so a big blur costs no more than a small one); then the picture is put
 * back where the layer sits, faded by its opacity. The steps follow the SVG filters the editor makes (warp's
 * filterChain), in sRGB like them, so the card and the exported SVG look the same. It draws through the card (see
 * card.ts): the same on WebGPU (where the blurs run on a compute shader) and WebGL 2.
 */
import { BLEND_MODES, FX, NOISE_W, type Card, type Target } from './card';
import type { CardEffect, FxLayer } from './scene';

export type { Target } from './card';

/** A box of device pixels, from the canvas's bottom left: [x0, y0, x1, y1]. */
export type Rect = [number, number, number, number];

/** How far a layer's effects reach past its shapes, in its own units (a blur reaches about three deviations). */
export function effectsReach(effects: CardEffect[]): { x: number; y: number } {
  let x = 0;
  let y = 0;
  for (const e of effects) {
    if (e.kind === 'blur' || e.kind === 'glow') {
      x += 3 * e.r;
      y += 3 * e.r;
    } else if (e.kind === 'texture') {
      x += e.radius;
      y += e.radius;
    } else if (e.kind === 'soft') {
      const g = 3 * e.r + Math.max(0, e.spread);
      x += g + Math.abs(e.dx);
      y += g + Math.abs(e.dy);
    } else if (e.kind === 'matrix') continue;
  }
  return { x, y };
}

/**
 * The view, for the effects: drawing units → CSS pixels, device pixels per CSS pixel, and the slide the layer is
 * moved by (a 3 × 3 matrix by columns), if any.
 */
export type FxView = { a: number; b: number; c: number; d: number; e: number; f: number; dpr: number; glide?: number[] | null };

type Affine = [number, number, number, number, number, number];
/** `p` then `q`. */
const then = (p: Affine, q: Affine): Affine => [
  q[0] * p[0] + q[2] * p[1],
  q[1] * p[0] + q[3] * p[1],
  q[0] * p[2] + q[2] * p[3],
  q[1] * p[2] + q[3] * p[3],
  q[0] * p[4] + q[2] * p[5] + q[4],
  q[1] * p[4] + q[3] * p[5] + q[5],
];

/**
 * SVG's turbulence tables for a seed (the SVG spec's own init: its random numbers, gradients and lattice), as a
 * 514 × 3 float picture: rows 0 and 1 the four channels' gradients, row 2 the lattice.
 */
export function turbulenceTable(seed: number): Float32Array {
  const B = 256;
  const M = 2147483647;
  const rnd = (s: number) => {
    const r = 16807 * (s % 127773) - 2836 * Math.floor(s / 127773);
    return r <= 0 ? r + M : r;
  };
  let s = seed <= 0 ? -(seed % (M - 1)) + 1 : seed;
  if (s > M - 1) s = M - 1;
  const lat = new Array<number>(B + B + 2).fill(0);
  const g = [0, 1, 2, 3].map(() => Array.from({ length: B + B + 2 }, () => [0, 0]));
  let i = 0;
  for (let k = 0; k < 4; k++)
    for (i = 0; i < B; i++) {
      lat[i] = i;
      for (let j = 0; j < 2; j++) {
        s = rnd(s);
        g[k][i][j] = ((s % (B + B)) - B) / B;
      }
      const l = Math.hypot(g[k][i][0], g[k][i][1]);
      g[k][i][0] /= l;
      g[k][i][1] /= l;
    }
  while (--i) {
    const k = lat[i];
    s = rnd(s);
    const j = s % B;
    lat[i] = lat[j];
    lat[j] = k;
  }
  for (i = 0; i < B + 2; i++) {
    lat[B + i] = lat[i];
    for (let k = 0; k < 4; k++) g[k][B + i] = [...g[k][i]];
  }
  const W = NOISE_W;
  const out = new Float32Array(W * 3 * 4);
  for (i = 0; i < W; i++) {
    out.set([g[0][i][0], g[0][i][1], g[1][i][0], g[1][i][1]], i * 4);
    out.set([g[2][i][0], g[2][i][1], g[3][i][0], g[3][i][1]], (W + i) * 4);
    out[(2 * W + i) * 4] = lat[i];
  }
  return out;
}

export class FxPass {
  private pool: Target[] = [];

  constructor(private card: Card) {}

  /** The biggest picture side the card takes. */
  get max() {
    return this.card.max;
  }

  /**
   * A free picture at least `w` × `h`: smooth-edged (many samples a pixel, for drawing shapes into) or plain; a plain
   * one with `stencil` can have shapes drawn into it too (with rough edges).
   */
  take(w: number, h: number, msaa: boolean, ox: number, oy: number, s = 1, stencil = false): Target {
    const card = this.card;
    let t = this.pool.find((p) => !p.busy && p.msaa === msaa && (msaa || p.stencil === stencil) && p.tw >= w && p.th >= h);
    if (!t) {
      const tw = Math.min(card.max, Math.ceil(w / 128) * 128);
      const th = Math.min(card.max, Math.ceil(h / 128) * 128);
      t = card.target(tw, th, msaa, stencil);
      this.pool.push(t);
    }
    t.busy = true;
    t.ox = ox;
    t.oy = oy;
    t.s = s;
    t.vw = w / s;
    t.vh = h / s;
    card.bind(t);
    card.scissor(null);
    card.clear(true, t.stencil);
    return t;
  }

  give(t: Target | null) {
    if (t) t.busy = false;
  }

  /**
   * Draws into `t` (null: the canvas). Returns how the canvas's clip space maps onto it (x, y scale, then offset):
   * what's drawn in the canvas's device pixels lands in place, even past the canvas's edges.
   */
  bind(t: Target | null, pw: number, ph: number): [number, number, number, number] {
    this.card.bind(t);
    if (!t) return [1, 1, 0, 0];
    return [pw / t.vw, ph / t.vh, (pw - 2 * t.ox) / t.vw - 1, (ph - 2 * t.oy) / t.vh - 1];
  }

  /** The smooth-edged picture `src` (covering `r`) as a plain one, to work on. */
  resolve(src: Target, r: Rect): Target {
    const w = r[2] - r[0];
    const h = r[3] - r[1];
    const out = this.take(w, h, false, src.ox, src.oy);
    this.card.resolve(src, out, w, h);
    this.card.bind(null);
    return out;
  }

  /** The passes' program, drawing in the canvas's device pixels into `into` (null: the canvas). */
  private use(into: Target | null, pw: number, ph: number) {
    const card = this.card;
    card.fx.use(into ? [into.ox, into.oy, into.vw, into.vh] : [0, 0, pw, ph]);
    card.stencil('off');
    card.scissor(null);
  }

  private source(name: 'a' | 'b' | 's', t: Target) {
    this.card.fx.source(name, t);
  }

  private quad(r: Rect) {
    this.card.fx.quad(r);
  }

  /** One step from `a` into a new picture at scale `s` covering `r` (blending off: it's written, not laid over). */
  private step(a: Target, r: Rect, s: number, pw: number, ph: number, set: () => void): Target {
    const w = Math.ceil((r[2] - r[0]) * s);
    const h = Math.ceil((r[3] - r[1]) * s);
    const out = this.take(Math.max(1, w), Math.max(1, h), false, r[0], r[1], s);
    this.bind(out, pw, ph);
    this.use(out, pw, ph);
    this.card.blend('off');
    this.source('a', a);
    set();
    this.quad(r);
    return out;
  }

  /** `src` blurred by `sigma` device pixels (smaller first when wide). */
  private blur(src: Target, r: Rect, sigma: number, pw: number, ph: number): Target {
    const fx = this.card.fx;
    if (sigma < 0.3) return src;
    let cur = src;
    let s = src.s;
    // Halved till the blur is at most 6 texels wide: as smooth, far fewer taps.
    while (sigma * s > 6 && s > 1 / 64) {
      const prev = cur;
      s /= 2;
      cur = this.step(prev, r, s, pw, ph, () => fx.set({ mode: FX.copy, alpha: 1 }));
      if (prev !== src) this.give(prev);
    }
    const st = sigma * s;
    const taps = Math.min(64, Math.ceil(3 * st));
    for (const dir of [
      [1 / s, 0],
      [0, 1 / s],
    ] as [number, number][]) {
      const prev = cur;
      if (fx.blur) {
        // On a compute shader: texel to texel, the same taps and weights.
        const w = Math.max(1, Math.ceil((r[2] - r[0]) * s));
        const h = Math.max(1, Math.ceil((r[3] - r[1]) * s));
        cur = this.take(w, h, false, r[0], r[1], s);
        fx.blur(prev, cur, [Math.sign(dir[0]), Math.sign(dir[1])], taps, st, w, h);
      } else cur = this.step(prev, r, s, pw, ph, () => fx.set({ mode: FX.blur, dir, taps, sigma: st }));
      if (prev !== src) this.give(prev);
    }
    return cur;
  }

  /** The alpha of `src` grown (`px` > 0) or shrunk by `px` device pixels, as a square (as SVG's feMorphology does). */
  private morph(src: Target, r: Rect, px: number, pw: number, ph: number): Target {
    const fx = this.card.fx;
    const rad = Math.abs(px);
    if (rad < 0.5) return src;
    const taps = Math.min(64, Math.round(rad));
    const stepPx = rad / taps;
    let cur = src;
    for (const dir of [
      [stepPx, 0],
      [0, stepPx],
    ] as [number, number][]) {
      const prev = cur;
      cur = this.step(prev, r, src.s, pw, ph, () => fx.set({ mode: FX.morph, dir, taps, alpha: px }));
      if (prev !== src) this.give(prev);
    }
    return cur;
  }

  /**
   * The layer's effects on its drawn picture `src` (covering `r`), in order, as the SVG filter chain runs them: a
   * blur blurs what's there so far; glows and shadows are cast by the layer as drawn. Returns the result (`src`
   * itself when there are none).
   */
  apply(src: Target, r: Rect, layer: FxLayer, v: FxView, pw: number, ph: number): Target {
    const fx = this.card.fx;
    const zoom = Math.sqrt(Math.abs(v.a * v.d - v.b * v.c)) * v.dpr;
    const px = (n: number) => n * layer.unit * zoom;
    // An offset in the layer's units → device pixels (from the bottom left, so y turns over).
    const off = (dx: number, dy: number): [number, number] => {
      const [la, lb, lc, ld] = layer.lin;
      const x = la * dx + lc * dy;
      const y = lb * dx + ld * dy;
      return [(v.a * x + v.c * y) * v.dpr, -(v.b * x + v.d * y) * v.dpr];
    };
    let cur = src;
    for (const e of layer.effects) {
      if (e.kind === 'grain' || e.kind === 'texture') {
        const next = this.grain(cur, src, r, e, layer, v, pw, ph);
        if (next !== cur && cur !== src) this.give(cur);
        cur = next;
        continue;
      }
      if (e.kind === 'blur') {
        const next = this.blur(cur, r, px(e.r), pw, ph);
        if (next !== cur && cur !== src) this.give(cur);
        cur = next;
        continue;
      }
      if (e.kind === 'matrix') {
        const m = e.values;
        const prev = cur;
        cur = this.step(prev, r, 1, pw, ph, () =>
          fx.set({
            mode: FX.matrix,
            // Column-major: each row of SVG's matrix is a row here too.
            m4: [m[0], m[5], m[10], m[15], m[1], m[6], m[11], m[16], m[2], m[7], m[12], m[17], m[3], m[8], m[13], m[18]],
            k4: [m[4], m[9], m[14], m[19]],
          }),
        );
        if (prev !== src) this.give(prev);
        continue;
      }
      let shape = src;
      if (e.kind !== 'glow' && e.spread) shape = this.morph(src, r, (e.kind === 'soft' ? 1 : -1) * px(e.spread), pw, ph);
      const b = this.blur(shape, r, px(e.r), pw, ph);
      if (shape !== src && shape !== b) this.give(shape);
      const prev = cur;
      const o: [number, number] = e.kind === 'glow' ? [0, 0] : off(e.dx, e.dy);
      cur = this.step(prev, r, 1, pw, ph, () => {
        this.source('b', b);
        this.source('s', src);
        fx.set({
          mode: e.kind === 'glow' ? FX.glow : e.kind === 'soft' ? FX.shadow : FX.inner,
          color: [e.color[0], e.color[1], e.color[2], e.color[3]],
          off: o,
        });
      });
      if (b !== src) this.give(b);
      if (prev !== src) this.give(prev);
    }
    return cur;
  }

  /** Noise or texture on `cur` (with the layer as drawn, `src`), as the editor's filter makes them. */
  private grain(cur: Target, src: Target, r: Rect, e: Extract<CardEffect, { kind: 'grain' | 'texture' }>, layer: FxLayer, v: FxView, pw: number, ph: number) {
    const fx = this.card.fx;
    // The layer's units → device pixels from the canvas's bottom left (through its slide, if it's sliding), and back.
    const g = v.glide;
    let f: Affine = layer.m;
    if (g) f = then(f, [g[0], g[1], g[3], g[4], g[6], g[7]]);
    f = then(f, [v.a, v.b, v.c, v.d, v.e, v.f]);
    f = then(f, [v.dpr, 0, 0, -v.dpr, 0, ph]);
    const det = f[0] * f[3] - f[1] * f[2];
    if (!det) return cur;
    const iv: Affine = [f[3] / det, -f[1] / det, -f[2] / det, f[0] / det, (f[2] * f[5] - f[3] * f[4]) / det, (f[1] * f[4] - f[0] * f[5]) / det];
    const seed = e.kind === 'grain' ? 7 : 3;
    return this.step(cur, r, 1, pw, ph, () => {
      fx.noise(seed, () => turbulenceTable(seed));
      this.source('s', src);
      fx.set({ ux: [iv[0], iv[2], iv[4]], uy: [iv[1], iv[3], iv[5]], fwd: [f[0], f[1], f[2], f[3]] });
      if (e.kind === 'grain') fx.set({ mode: FX.noise, freq: 0.85 / (e.size || 1), oct: 3, alpha: e.amount, color: [e.color[0], e.color[1], e.color[2], 1] });
      else fx.set({ mode: FX.texture, freq: 1 / Math.max(0.1, e.size), oct: 2, alpha: e.radius * 2, clip: e.clip ? 1 : 0 });
    });
  }

  /** `src` seen through `mask` (both covering `r`): by the mask's alpha, or its luminance. */
  masked(src: Target, mask: Target, r: Rect, kind: 'alpha' | 'luma', pw: number, ph: number): Target {
    const fx = this.card.fx;
    return this.step(src, r, 1, pw, ph, () => {
      this.source('b', mask);
      fx.set({ mode: FX.mask, alpha: kind === 'alpha' ? 1 : 0 });
    });
  }

  /** What's already drawn in `box` of `into` (null: the canvas), as a picture to read. */
  private copyOut(into: Target | null, box: Rect, pw: number, ph: number): Target {
    const card = this.card;
    const w = box[2] - box[0];
    const h = box[3] - box[1];
    const out = this.take(w, h, false, box[0], box[1]);
    if (into) {
      card.copy(into, box[0] - into.ox, box[1] - into.oy, w, h, out, 0, 0);
      card.bind(null);
    } else {
      // The canvas itself: read straight off it (within the canvas; what's past it stays clear).
      card.bind(null);
      const x0 = Math.max(0, box[0]);
      const y0 = Math.max(0, box[1]);
      const x1 = Math.min(pw, box[2]);
      const y1 = Math.min(ph, box[3]);
      if (x1 > x0 && y1 > y0) card.copyCanvas(out.tex!, x0 - box[0], y0 - box[1], x0, y0, x1 - x0, y1 - y0);
    }
    return out;
  }

  /**
   * What's behind a layer, seen through it: what's drawn so far in `into` within `r` (over the artboard's fill
   * `look.fill` inside `board`), blurred by `sigma` device pixels (to `sigma2` along `line`, device points), shown
   * where `mask` is, laid into `into`. A glass pulls it in at the rim too (`glass`, with sizes in device pixels).
   */
  backdrop(
    mask: Target,
    r: Rect,
    into: Target | null,
    pw: number,
    ph: number,
    cut: Rect | null,
    look: { fill: [number, number, number, number] | null; board: Rect | null; sigma: number; sigma2?: number; line?: [number, number, number, number] },
    glass: { ks: [number, number, number]; deep: number; centre: [number, number] } | null,
  ) {
    const card = this.card;
    const fx = card.fx;
    const bg = this.copyOut(into, r, pw, ph);
    if (look.fill && look.board) {
      // The artboard's own fill under what's drawn (only the canvas's board, which the SVG draws under the card).
      const b: Rect = [Math.max(r[0], look.board[0]), Math.max(r[1], look.board[1]), Math.min(r[2], look.board[2]), Math.min(r[3], look.board[3])];
      if (b[2] > b[0] && b[3] > b[1]) {
        this.bind(bg, pw, ph);
        this.use(bg, pw, ph);
        card.blend('under');
        fx.set({ mode: FX.flat, color: [look.fill[0], look.fill[1], look.fill[2], look.fill[3]] });
        this.quad(b);
        card.blend('over');
      }
    }
    // A progressive blur grows along the line: blurs at a few strengths, each faded into the next across its band.
    const bands = look.sigma2 !== undefined && look.line ? 8 : 0;
    const [lx1, ly1, lx2, ly2] = look.line ?? [0, 0, 0, 0];
    const vx = lx2 - lx1;
    const vy = ly2 - ly1;
    const vv = vx * vx + vy * vy || 1;
    const sigmaAt = (k: number) => look.sigma + ((look.sigma2 ?? look.sigma) - look.sigma) * (k / Math.max(1, bands));
    let cur = this.blur(bg, r, sigmaAt(0), pw, ph);
    for (let k = 1; k <= bands; k++) {
      const next = this.blur(bg, r, sigmaAt(k), pw, ph);
      const prev = cur;
      // t runs 0 → 1 across band k alone: (t_line - (k - 1) / bands) * bands.
      cur = this.step(prev, r, 1, pw, ph, () => {
        this.source('b', next);
        fx.set({ mode: FX.mix, dir: [(vx / vv) * bands, (vy / vv) * bands], sigma: (-(lx1 * vx + ly1 * vy) / vv - (k - 1) / bands) * bands, alpha: 1 });
      });
      if (prev !== bg) this.give(prev);
      if (next !== bg) this.give(next);
    }
    // Solid again where it thinned (SVG's slope on the alpha).
    const firm = this.step(cur, r, 1, pw, ph, () => {
      this.source('b', cur);
      fx.set({ mode: FX.mix, dir: [0, 0], sigma: 0, alpha: 2 });
    });
    if (cur !== bg) this.give(cur);
    const seen = this.masked(firm, mask, r, 'alpha', pw, ph);
    this.give(firm);
    this.put(seen, r, 1, into, pw, ph, cut);
    this.give(seen);
    if (glass) {
      // The rim: the shape less its shrunk, softened copy; what's behind (frosted) pulled in through it.
      const shrunk = this.morph(mask, r, -glass.deep * 0.35, pw, ph);
      const softEdge = this.blur(shrunk, r, glass.deep * 0.3, pw, ph);
      if (shrunk !== mask && shrunk !== softEdge) this.give(shrunk);
      const frost = this.blur(bg, r, look.sigma * 0.6, pw, ph);
      const rim = this.step(frost, r, 1, pw, ph, () => {
        this.source('b', mask);
        this.source('s', softEdge);
        fx.set({ mode: FX.rim, off: glass.centre, ux: glass.ks });
      });
      if (frost !== bg) this.give(frost);
      if (softEdge !== mask) this.give(softEdge);
      this.put(rim, r, 1, into, pw, ph, cut);
      this.give(rim);
    }
    this.give(bg);
  }

  /** Lays `src` over what's bound in `mode` (a CSS blend mode), faded by `alpha`: the backdrop is read and written back blended. */
  blendPut(src: Target, r: Rect, alpha: number, into: Target | null, pw: number, ph: number, cut: Rect | null, mode: string) {
    const card = this.card;
    const box: Rect = cut ? [Math.max(r[0], cut[0]), Math.max(r[1], cut[1]), Math.min(r[2], cut[2]), Math.min(r[3], cut[3])] : r;
    if (box[2] <= box[0] || box[3] <= box[1]) return;
    const back = this.copyOut(into, box, pw, ph);
    this.bind(into, pw, ph);
    this.use(into, pw, ph);
    card.blend('off');
    this.source('a', src);
    this.source('b', back);
    card.fx.set({ mode: FX.blend, blend: BLEND_MODES[mode] ?? 0, alpha });
    this.quad(box);
    this.give(back);
  }

  /** Lays `src` over what's bound, faded by `alpha`, in `r` (cut to `cut` when given). */
  put(src: Target, r: Rect, alpha: number, into: Target | null, pw: number, ph: number, cut: Rect | null) {
    const card = this.card;
    const box: Rect = cut ? [Math.max(r[0], cut[0]), Math.max(r[1], cut[1]), Math.min(r[2], cut[2]), Math.min(r[3], cut[3])] : r;
    if (box[2] <= box[0] || box[3] <= box[1]) return;
    this.bind(into, pw, ph);
    this.use(into, pw, ph);
    card.blend('over');
    this.source('a', src);
    card.fx.set({ mode: FX.copy, alpha });
    this.quad(box);
  }

  dispose() {
    for (const t of this.pool) this.card.deleteTarget(t);
    this.pool = [];
  }
}
