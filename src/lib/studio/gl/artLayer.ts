/**
 * The drawing on the graphics card, like Figma's canvas: every shape's triangles in a few big buffers, drawn in a
 * handful of calls a frame, whatever the number of shapes. Zoom and pan only change one matrix; sliding picked shapes
 * only changes another. It draws through the card (see card.ts), so it runs the same on WebGPU and WebGL 2.
 *
 * Paint modes:
 * - plain: triangles that never overlap (cut fills, opaque strokes), batched with their neighbours;
 * - once: a see-through stroke whose pieces overlap at joins, drawn so each pixel takes it once (stencil);
 * - nonzero / evenodd: a fill whose outline crosses itself, filled by its fill rule through the stencil, as SVG does.
 *
 * Paints: a flat colour per point; a gradient (each one a strip of 256 colours in one texture, looked up per pixel by
 * where the pixel sits along it); a picture (its own texture, drawn in its own call).
 */
import type { Matrix } from './handleLayer';
import { KIND, type Card, type Mesh, type Texture } from './card';
import { createCard } from './createCard';
import { effectsReach, FxPass, type Rect, type Target } from './fxPass';
import { gradientStrip, imageFit } from './paint';
import type { FxLayer, ScenePaint } from './scene';

/**
 * How a paint is drawn: plain triangles; once (a see-through stroke, each pixel taken once); nonzero / evenodd (a fill
 * by its rule through the stencil); inside / outside (a stroke kept to one side of its shape: the shape's windings go
 * in the stencil first, then the stroke draws where they are, or aren't).
 */
export const PAINT = { plain: 0, once: 1, nonzero: 2, evenodd: 3, inside: 4, outside: 5 } as const;

type Run = {
  first: number;
  count: number;
  mode: number;
  coverFirst: number;
  coverCount: number;
  /** For a stroke on one side: the box to wipe the stencil with after, and the shape's fill rule. */
  extraFirst: number;
  extraCount: number;
  evenOdd: boolean;
  clip: boolean;
  /**
   * Every shape in it is one solid colour: drawn without blending. It looks the same (edges are smoothed by samples),
   * and lets the card skip what a later shape hides, where blending has it paint every shape under every other.
   */
  opaque: boolean;
  image?: ScenePaint['fill'] & { kind: 'image' };
  /** The layers it's drawn inside (see ScenePaint.fx), and their ids as text. */
  fx?: FxLayer[];
  /** Drawn into the innermost masked layer's mask, not its picture (see FxLayer.mask). */
  masker?: boolean;
  fxKey: string;
};

/**
 * A layer drawn as one picture: its vertices, and the box (drawing units) its shapes cover (`own`) and that with the
 * effects of layers inside it (`full`).
 */
type FxInfo = { layer: FxLayer; first: number; end: number; own: [number, number, number, number]; full: [number, number, number, number] };

/**
 * A layer being drawn into its own picture: where (`r`, device pixels), what its effects may cover (`cut`); for a
 * masked layer, its mask's picture too (`mt`), and whether the mask is what's being drawn now (`masking`).
 */
type Level = { info: FxInfo; t: Target | null; r: Rect; cut: Rect | null; clip: boolean; slid?: boolean; mt: Target | null; masking: boolean };

/** From this many layers with effects, a drawing keeps its drawn pictures too (each layer takes a few passes). */
const KEEP_FX_FROM = 24;

/**
 * A drawn picture kept on the card (Figma keeps its drawn tiles the same way): `m` is the view it was drawn at (drawing
 * units → CSS pixels of a `w` × `h` canvas), `view` that view as text, `ver` the drawing it shows, `span` which drag.
 */
type Kept = {
  tex: Texture;
  pw: number;
  ph: number;
  m: Matrix;
  w: number;
  h: number;
  view: string;
  ver: number;
  art: number;
  span: string;
  /**
   * The whole drawing's kept picture reaches `margin` device pixels past the canvas all round (`big` holds it, `uw` ×
   * `uh` of its texture used): what panning brings in is there already. The part past the canvas is drawn once the
   * view has been still a moment (`edges`: when it was kept, till then), like Figma's tiles round the screen: a few
   * frames' worth at a time into `next` (`at`: how far it has got, in vertices), so no frame stalls; then it takes
   * `big`'s place.
   */
  big?: Target;
  margin?: number;
  dpr?: number;
  uw?: number;
  uh?: number;
  edges?: number;
  next?: Target;
  at?: number;
};

/** How long the view stays still before the kept picture's edges past the canvas are drawn (ms). */
const EDGES_AFTER = 250;
/** How much of the drawing the edges take per frame (vertices), so each frame stays short. */
const EDGE_VERTICES = 240_000;

/** The longest side (pixels) of a heavy drawing's small picture of all of it (see drawFar), and how long after the last change it's made (ms). */
const FAR_SIDE = 2048;
/** The same for each artboard that isn't open: there are many. */
const FAR_SIDE_GUEST = 1024;
const FAR_AFTER = 400;

/** From this many triangles, a drawing keeps its drawn pictures (redrawing it all each frame would be slow). */
export const KEEP_FROM = 60_000;
/** Up to this many (in few enough draws) it's still drawn anew at every step of a zoom, so it stays sharp all through it. */
const LIVE_TO = 500_000;
const LIVE_RUNS = 5_000;
/**
 * Many big shapes cost the card not their triangles but their fill: 2,000 of them zoomed in are painted over each other
 * hundreds of screens deep. Past this many pixels a frame (see fills), what was drawn is shown moved and scaled while
 * the view moves, and drawn anew at every doubling of the zoom and once it settles.
 */
export const FILL_PX = 20e6;
/**
 * What a layer with effects costs, in the same pixels: so much for its passes alone (each layer is drawn into a
 * picture of its own, blurred and put back), and so many times its box. 960 small shadows took 250 ms a frame while
 * their shapes' area said next to nothing, so a zoom worked every one of them out again at each step.
 */
const FX_PX = 250_000;
const FX_PASSES = 6;
/** The longest side of an artboard's sharp picture (see drawCrisp); bigger on screen, few of its layers show. */
const CRISP_SIDE = 2048;

/** Where a page of `w` × `h` CSS pixels is looked at from: `k` CSS pixels a unit, its zero at `x`, `y`. */
type Spot = { k: number; x: number; y: number; w: number; h: number; dpr: number };

/**
 * Where a picture kept at view `kept` lies at view `v`: whole device pixels from the bottom left, just inside its edges,
 * cut to the canvas. Null when it's to be drawn anew: another size, zoomed too far from it (in more than `most` times
 * or less than `least`), or too little of the canvas (`share`) left under it. `margin`: how far past its canvas it reaches,
 * in its device pixels.
 */
export function reached(kept: Spot, v: Spot, margin = 0, most = 2, least = 0.5, share = 0.4): Rect | null {
  const s = v.k / kept.k;
  if (kept.w !== v.w || kept.h !== v.h || kept.dpr !== v.dpr || !(s <= most && s >= least)) return null;
  const [W, H] = [Math.round(v.w * v.dpr), Math.round(v.h * v.dpr)];
  const x = (v.x - kept.x * s) * v.dpr - margin * s;
  const y = (v.y - kept.y * s) * v.dpr - margin * s;
  const r = x + (W + 2 * margin) * s;
  const b = y + (H + 2 * margin) * s;
  const x0 = x > 0 ? Math.ceil(x) + 1 : 0;
  const x1 = r < W ? Math.floor(r) - 1 : W;
  const top = y > 0 ? Math.ceil(y) + 1 : 0;
  const foot = b < H ? Math.floor(b) - 1 : H;
  if ((x1 - x0) * (foot - top) < share * W * H || x1 <= x0 || foot <= top) return null;
  return [x0, H - foot, x1, H - top];
}

/** What of a `w` × `h` canvas lies round a box: up to four strips. */
export const around = ([x0, y0, x1, y1]: Rect, w: number, h: number): Rect[] =>
  (
    [
      [0, y1, w, h],
      [0, 0, w, y0],
      [0, y0, x0, y1],
      [x1, y0, w, y1],
    ] as Rect[]
  ).filter((r) => r[2] > r[0] && r[3] > r[1]);

/** A picture on the card: its texture once loaded, and its size. */
type Picture = { tex: Texture | null; w: number; h: number; failed?: boolean };

/** How far a layer's effects reach past its shapes, in drawing units (x, y). */
function reachOf(l: FxLayer): [number, number] {
  const r = effectsReach(l.effects);
  // A background blur reads as far past the layer as it blurs (what it shows stays inside its shapes).
  if (l.backdrop) {
    const b = 3 * Math.max(l.backdrop.r, l.backdrop.to ?? 0) + (l.backdrop.glass ? l.backdrop.glass.deep : 0);
    r.x += b;
    r.y += b;
  }
  return [r.x * l.unit + 1e-6, r.y * l.unit + 1e-6];
}

/**
 * A scene packed for the card: every vertex's place, colour, paint and anchor in one array each, and the runs
 * to draw them in (see packScene). Plain data, so the cutting worker can pack it off the page's thread.
 */
export type Packed = {
  n: number;
  pos: Float32Array;
  col: Uint8Array;
  pnt: Float32Array;
  anc: Float32Array;
  runs: Run[];
  ranges: { first: number; count: number }[];
  strips: Uint8Array[];
  focals: number[];
  fxInfo: Map<number, FxInfo>;
  /** What painting it all costs, as an area in drawing units (see paintCost), its effect layers' boxes, and the box it's all in. */
  area: number;
  fxArea: number;
  bounds: [number, number, number, number];
  /** The pictures (image fills) it uses. */
  hrefs: string[];
};

/** One solid colour, drawn as plain triangles: it hides what's under it (see Run.opaque). */
const isOpaque = (p: ScenePaint) => p.mode === PAINT.plain && !p.fill && Math.round(p.color[3] * 255) === 255;

/** A solid shape's share of what a blended one of its size costs (measured on an M5 Pro: 0.35 to 0.4). */
const OPAQUE_COST = 0.4;
/** What painting shapes costs: the area of their triangles, a solid one's counted for less; and the box they're in. */
export function paintCost(paints: ScenePaint[]): Pick<Packed, 'area' | 'bounds'> {
  let area = 0;
  let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const p of paints) {
    let a = 0;
    for (const t of [p.tris, p.cover, p.extra])
      if (t)
        for (let i = 0; i + 5 < t.length; i += 6) {
          a += Math.abs((t[i + 2] - t[i]) * (t[i + 5] - t[i + 1]) - (t[i + 4] - t[i]) * (t[i + 3] - t[i + 1])) / 2;
          x0 = Math.min(x0, t[i], t[i + 2], t[i + 4]);
          x1 = Math.max(x1, t[i], t[i + 2], t[i + 4]);
          y0 = Math.min(y0, t[i + 1], t[i + 3], t[i + 5]);
          y1 = Math.max(y1, t[i + 1], t[i + 3], t[i + 5]);
        }
    area += isOpaque(p) ? a * OPAQUE_COST : a;
  }
  return { area, bounds: [x0, y0, x1, y1] };
}

/** Packs the paints for the card (`guest`: a layer beside another, which keeps no anchors and no paint of its own unless filled). */
export function packScene(paints: ScenePaint[], clipped: number, guest: boolean): Packed {
  let n = 0;
  for (const p of paints) n += (p.tris.length + (p.cover?.length ?? 0) + (p.extra?.length ?? 0)) / 2;
  const pos = new Float32Array(n * 2);
  const col = new Uint8Array(n * 4);
  const hrefs: string[] = [];
  // (Only what's needed goes to the card: no paint array without a gradient or picture, no anchors when no point
  // has one of its own, since then they're the points themselves. Uploading them all for a huge drawing took 100 ms.)
  const pnt = new Float32Array(paints.some((p) => p.fill) ? n * 4 : 0);
  const anc = new Float32Array(!guest && paints.some((p) => p.anchors && p.anchors.length === p.tris.length) ? n * 2 : 0);
  const runs: Run[] = [];
  const ranges: { first: number; count: number }[] = [];
  // One strip per different gradient.
  const rows = new Map<string, number>();
  const strips: Uint8Array[] = [];
  const focals: number[] = [];
  const fxInfo = new Map<number, FxInfo>();
  // Each layer drawn as one picture, and the one it sits in.
  const inner = new Map<number, number>();
  let at = 0;
  const put = (tris: Float32Array, c: [number, number, number, number], fill: ScenePaint['fill'], anchors?: Float32Array) => {
    const first = at;
    pos.set(tris, at * 2);
    if (anc.length) anc.set(anchors && anchors.length === tris.length ? anchors : tris, at * 2);
    const k = tris.length / 2;
    if (fill) {
      let kind: number = KIND.image;
      let row = 0;
      if (fill.kind !== 'image') {
        kind = (fill.kind === 'linear' ? KIND.linear : KIND.radial) + 10 * fill.spread;
        let r = rows.get(fill.key);
        if (r === undefined) {
          r = strips.length;
          rows.set(fill.key, r);
          strips.push(gradientStrip(fill.stops));
          focals.push(...(fill.focal ? [fill.focal[0], fill.focal[1], fill.focal[2], 1] : [0, 0, 0, 0]));
        }
        row = r;
      }
      const [a, b, cc, d, e, f] = fill.m;
      for (let i = 0; i < k; i++) {
        const x = tris[i * 2];
        const y = tris[i * 2 + 1];
        const o = (at + i) * 4;
        pnt[o] = kind;
        pnt[o + 1] = a * x + cc * y + e;
        pnt[o + 2] = b * x + d * y + f;
        pnt[o + 3] = row;
      }
    }
    const r = Math.round(c[0] * 255);
    const g = Math.round(c[1] * 255);
    const b = Math.round(c[2] * 255);
    const a = Math.round(c[3] * 255);
    for (let i = 0; i < k; i++) {
      const o = (at + i) * 4;
      col[o] = r;
      col[o + 1] = g;
      col[o + 2] = b;
      col[o + 3] = a;
    }
    at += k;
    return first;
  };
  paints.forEach((p, i) => {
    const clip = i < clipped;
    const first = put(p.tris, p.color, p.fill, p.anchors);
    const count = p.tris.length / 2;
    const coverFirst = p.cover ? put(p.cover, p.color, p.fill) : 0;
    const coverCount = p.cover ? p.cover.length / 2 : 0;
    const extraFirst = p.extra ? put(p.extra, p.color, p.fill) : 0;
    const extraCount = p.extra ? p.extra.length / 2 : 0;
    ranges.push({ first, count: count + coverCount + extraCount });
    const image = p.fill?.kind === 'image' ? p.fill : undefined;
    if (image) hrefs.push(image.href);
    const last = runs[runs.length - 1];
    const fxKey = p.fx ? p.fx.map((l) => l.id).join(' ') : '';
    const opaque = isOpaque(p);
    if (p.fx) {
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const t of [p.tris, p.cover, p.extra])
        if (t)
          for (let j = 0; j < t.length; j += 2) {
            if (t[j] < x0) x0 = t[j];
            if (t[j] > x1) x1 = t[j];
            if (t[j + 1] < y0) y0 = t[j + 1];
            if (t[j + 1] > y1) y1 = t[j + 1];
          }
      for (const l of p.fx) {
        const f = fxInfo.get(l.id);
        const end = first + count + coverCount + extraCount;
        // A mask's shapes stretch the layer's run, not its box (a filter's region is the layer's own).
        if (p.masker) {
          if (!f) fxInfo.set(l.id, { layer: l, first, end, own: [Infinity, Infinity, -Infinity, -Infinity], full: [Infinity, Infinity, -Infinity, -Infinity] });
          else f.end = Math.max(f.end, end);
        } else if (!f) fxInfo.set(l.id, { layer: l, first, end, own: [x0, y0, x1, y1], full: [x0, y0, x1, y1] });
        else {
          f.end = Math.max(f.end, end);
          f.own = [Math.min(f.own[0], x0), Math.min(f.own[1], y0), Math.max(f.own[2], x1), Math.max(f.own[3], y1)];
          f.full = [...f.own];
        }
      }
      for (let j = 1; j < p.fx.length; j++) inner.set(p.fx[j].id, p.fx[j - 1].id);
    }
    // Plain paints batch with their neighbours; a picture needs its own texture, so its own call.
    if (
      !image &&
      p.mode === PAINT.plain &&
      last &&
      last.mode === PAINT.plain &&
      !last.image &&
      last.clip === clip &&
      last.opaque === opaque &&
      last.fxKey === fxKey &&
      !!last.masker === !!p.masker &&
      last.first + last.count === first
    )
      last.count += count;
    else
      runs.push({
        first,
        count,
        mode: p.mode,
        coverFirst,
        coverCount,
        extraFirst,
        extraCount,
        evenOdd: p.rule === 'evenodd',
        clip,
        opaque,
        image,
        fx: p.fx,
        fxKey,
        masker: p.masker,
      });
  });
  // Each layer's box takes in how far the effects of the layers inside it reach (innermost first).
  const depth = (id: number) => {
    let d = 0;
    for (let k = inner.get(id); k !== undefined; k = inner.get(k)) d++;
    return d;
  };
  for (const f of [...fxInfo.values()].sort((a, b) => depth(b.layer.id) - depth(a.layer.id))) {
    const parent = inner.get(f.layer.id);
    const up = parent === undefined ? null : fxInfo.get(parent);
    if (!up) continue;
    const [rx, ry] = reachOf(f.layer);
    up.full = [
      Math.min(up.full[0], f.full[0] - rx),
      Math.min(up.full[1], f.full[1] - ry),
      Math.max(up.full[2], f.full[2] + rx),
      Math.max(up.full[3], f.full[3] + ry),
    ];
  }
  const cost = paintCost(paints);
  let fxArea = 0;
  let [x0, y0, x1, y1] = cost.bounds;
  for (const f of fxInfo.values()) {
    if (!Number.isFinite(f.full[0])) continue;
    const [rx, ry] = reachOf(f.layer);
    const box = [f.full[0] - rx, f.full[1] - ry, f.full[2] + rx, f.full[3] + ry];
    fxArea += (box[2] - box[0]) * (box[3] - box[1]);
    [x0, y0, x1, y1] = [Math.min(x0, box[0]), Math.min(y0, box[1]), Math.max(x1, box[2]), Math.max(y1, box[3])];
  }
  return { n, pos, col, pnt, anc, runs, ranges, strips, focals, fxInfo, hrefs, area: cost.area, fxArea, bounds: [x0, y0, x1, y1] };
}

export class ArtLayer {
  private runs: Run[] = [];
  private vertices = 0;
  private paints: ScenePaint[] = [];
  private cost: Pick<Packed, 'area' | 'fxArea' | 'bounds'> = { area: 0, fxArea: 0, bounds: [0, 0, 0, 0] };
  private ranges: { first: number; count: number }[] = [];
  private glideM: number[] | null = null;
  /** The drawing's vertices on the card, once set. */
  private mesh: Mesh | null = null;
  private gradRows = 1;
  private pictures = new Map<string, Picture>();
  /** Which drawing is uploaded (a kept picture of an older one is stale). */
  private ver = 0;
  /** Which drawing it is, however finely it's cut. */
  private art = 0;
  private of: unknown = null;
  /** The moved paints' vertices and what lies between them, while sliding, and which slide this is. */
  private span: [number, number] = [0, 0];
  private slides = 0;
  private kept: { whole: Kept | null; below: Kept | null; above: Kept | null } = { whole: null, below: null, above: null };
  /** All of a heavy drawing at a middling size: round the kept picture while the view moves (see drawFar). */
  private far: { ver: number; art: number; since: number; at: number; done: boolean; k: Kept } | null = null;
  private fxInfo = new Map<number, FxInfo>();
  private fx: FxPass | null = null;
  /** The layer whose canvas it draws on, when that's another's (see beside). */
  private host: ArtLayer | null = null;
  /** How the last frame was drawn (for tests): live, kept (a moved kept picture) or fresh. */
  lastDraw: 'live' | 'kept' | 'fresh' | 'slide' = 'live';
  /** Called when a picture has loaded (the drawing needs drawing again). */
  onReady: () => void = () => {};
  private constructor(readonly card: Card) {}

  static create(canvas: HTMLCanvasElement): ArtLayer | null {
    const card = createCard(canvas, { msaa: true, stencil: true });
    return card && new ArtLayer(card);
  }

  /**
   * Another drawing on the same canvas, with buffers of its own: `over` puts it where it's told, over what's there. It
   * never slides, so it keeps only what drawing it takes.
   */
  static beside(base: ArtLayer): ArtLayer {
    const l = new ArtLayer(base.card);
    l.host = base;
    return l;
  }

  /**
   * The drawing to show, in paint order. The first `clipped` paints are inside the artboard (cut to its edges when
   * it clips); the rest sit on the canvas around it. `of`: the same one each time it's the same drawing.
   */
  setScene(paints: ScenePaint[], clipped: number, of: unknown = paints) {
    // (Cut finer or coarser for another zoom it's the same drawing: its kept pictures still do while the view moves.)
    if (of !== this.of) this.art++;
    this.of = of;
    this.setPacked(packScene(paints, clipped, !!this.host), paints);
  }

  /** Puts a packed scene on the card (`paints` only for a layer of its own: a guest keeps none). */
  setPacked(packed: Packed, paints: ScenePaint[] = []) {
    const { n, pos, col, pnt, anc, runs, ranges, strips, focals, fxInfo, hrefs } = packed;
    const guest = !!this.host;
    for (const href of hrefs) this.picture(href);
    this.fxInfo = fxInfo;
    const card = this.card;
    // New buffers each time: filling one the card is still drawing from made the browser wait for it (100 ms on a
    // huge drawing). The old ones go once the card is done with them.
    const old = this.mesh;
    this.mesh = card.art.mesh({ n, pos, col, pnt, anc }, guest);
    if (old) card.art.deleteMesh(old);
    // The gradient strips: one row each, smooth between colours, held at the ends; and each one's focal point.
    this.gradRows = Math.max(1, strips.length);
    const data = new Uint8Array(256 * 4 * this.gradRows);
    strips.forEach((s, i) => data.set(s, i * 256 * 4));
    const foc = new Float32Array(4 * this.gradRows);
    foc.set(focals.slice(0, 4 * this.gradRows));
    card.art.gradients(this.mesh, data, this.gradRows, foc);
    // Pictures no longer used are let go.
    const used = new Set(hrefs);
    for (const [href, pic] of this.pictures)
      if (!used.has(href)) {
        if (pic.tex) card.deleteTexture(pic.tex);
        this.pictures.delete(href);
      }
    this.runs = runs;
    this.cost = { area: packed.area, fxArea: packed.fxArea, bounds: packed.bounds };
    this.simple = null;
    this.filled = pnt.length > 0;
    this.ver++;
    this.vertices = n;
    this.paints = guest ? [] : paints;
    this.ranges = guest ? [] : ranges;
    this.glideM = null;
  }

  /** A picture's texture, loading it the first time (the drawing is drawn again once it's there). */
  private picture(href: string): Picture {
    let pic = this.pictures.get(href);
    if (pic) return pic;
    pic = { tex: null, w: 0, h: 0 };
    this.pictures.set(href, pic);
    const img = new Image();
    img.decoding = 'async';
    // A picture from another site: asked for plainly, so the card may read it (one that says no stays blank).
    if (!href.startsWith('data:')) img.crossOrigin = 'anonymous';
    img.src = href;
    const p = pic;
    img
      .decode()
      .then(() => {
        if (this.pictures.get(href) !== p) return;
        const max = this.card.max;
        let src: TexImageSource = img;
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        // Bigger than the card holds: shrunk to fit first.
        if (w > max || h > max) {
          const s = max / Math.max(w, h);
          const c = document.createElement('canvas');
          c.width = Math.max(1, Math.floor(w * s));
          c.height = Math.max(1, Math.floor(h * s));
          c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
          src = c;
          w = c.width;
          h = c.height;
        }
        p.tex = this.card.image(src, w, h);
        p.w = img.naturalWidth;
        p.h = img.naturalHeight;
        this.ver++;
        this.art++;
        this.onReady();
      })
      .catch(() => {
        p.failed = true;
        this.onReady();
      });
    return pic;
  }

  /** Whether it uses pictures. */
  get pictured() {
    return this.pictures.size > 0;
  }

  /** Whether every picture the drawing uses is on the card (for tests). */
  get picturesReady() {
    return [...this.pictures.values()].every((p) => p.tex || p.failed);
  }

  /**
   * Slides the paints `moves` picks by `m` (a drawing-units matrix, [a b c d e f]) until called with null. The
   * picked paints are marked once; each later call only changes the matrix.
   */
  setGlide(moves: ((p: ScenePaint) => boolean) | null, m: [number, number, number, number, number, number] | null) {
    if (!moves || !m) {
      if (this.glideM && this.mesh) this.card.art.glide(this.mesh, null);
      this.glideM = null;
      return;
    }
    if (!this.glideM) {
      const flags = new Uint32Array(this.vertices);
      let lo = this.vertices;
      let hi = 0;
      this.paints.forEach((p, i) => {
        if (!moves(p)) return;
        const r = this.ranges[i];
        flags.fill(0x01010101, r.first, r.first + r.count);
        lo = Math.min(lo, r.first);
        hi = Math.max(hi, r.first + r.count);
      });
      // A layer drawn as one picture slides whole (its effects are worked out on all of it).
      for (let grew = lo < hi; grew;) {
        grew = false;
        for (const f of this.fxInfo.values())
          if (f.first < hi && f.end > lo && (f.first < lo || f.end > hi)) {
            lo = Math.min(lo, f.first);
            hi = Math.max(hi, f.end);
            grew = true;
          }
      }
      this.span = lo < hi ? [lo, hi] : [0, 0];
      this.slides++;
      if (this.mesh) this.card.art.glide(this.mesh, flags);
    }
    this.glideM = [m[0], m[1], 0, m[2], m[3], 0, m[4], m[5], 1];
  }

  get canvas() {
    return this.card.canvas;
  }

  /** Which backend draws it (for the page's data attributes and tests). */
  get backend() {
    return this.card.backend;
  }

  get gliding() {
    return !!this.glideM;
  }

  /**
   * Draws the drawing: `m` maps drawing units to CSS pixels of a canvas `w` × `h` CSS pixels at `dpr`; `clip` is the
   * artboard (drawing units) its art is cut to, or null. A heavy drawing keeps what it drew: while the view moves
   * (`settled` false) that picture is moved instead of drawing it all again, and while shapes slide only they (and
   * what lies between them) are drawn, between kept pictures of what's under and over them. Returns whether the frame
   * is sharp (false: a moved picture, to be drawn again once the view has settled).
   */
  draw(m: Matrix, w: number, h: number, dpr: number, clip: [number, number, number, number] | null, settled = true): boolean {
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    this.card.begin(pw, ph, !this.glideM && this.plain);
    const sharp = this.drawFrame(m, w, h, dpr, clip, settled, pw, ph);
    this.card.end();
    return sharp;
  }

  private drawFrame(
    m: Matrix,
    w: number,
    h: number,
    dpr: number,
    clip: [number, number, number, number] | null,
    settled: boolean,
    pw: number,
    ph: number,
  ): boolean {
    const all: [number, number] = [0, this.vertices];
    const deep = this.fills(m, w, h, dpr) > FILL_PX;
    const few = this.vertices / 3 < KEEP_FROM && !deep;
    // A bigger one, while the zoom changes: drawn anew too. (Only moved, its kept picture is as sharp, and quicker.)
    if (!few && !deep && !settled && !this.glideM && this.vertices / 3 < LIVE_TO && this.runs.length < LIVE_RUNS && this.fxInfo.size < KEEP_FX_FROM) {
      const k = this.kept.whole;
      if (!k || k.ver !== this.ver || !k.view.startsWith(`${m.a},${m.b},${m.c},${m.d},`)) {
        this.clear();
        this.paintRange(m, w, h, dpr, clip, all);
        this.lastDraw = 'live';
        return false;
      }
    }
    if (few && this.fxInfo.size < KEEP_FX_FROM) {
      this.clear();
      this.paintRange(m, w, h, dpr, clip, all);
      this.lastDraw = 'live';
      return !settled || this.drawFar(clip);
    }
    const view = `${m.a},${m.b},${m.c},${m.d},${m.e},${m.f},${w},${h},${dpr},${clip}`;
    // A kept picture still shows this drawing, and this view (or the view is still moving: shown moved till it stops,
    // while it covers enough of the canvas).
    const fresh = (k: Kept | null, span: string): k is Kept =>
      !!k &&
      k.span === span &&
      ((k.ver === this.ver && k.view === view) || (!settled && (span ? k.ver === this.ver : k.art === this.art) && !!this.covers(k, m, w, h, dpr)));
    if (!this.glideM) {
      const k = this.kept.whole;
      if (fresh(k, '')) {
        this.clear();
        const sharp = k.view === view && k.ver === this.ver;
        if (sharp) this.showKept(k, m, w, h);
        else if (!this.showFar(k, m, w, h, dpr)) this.showMoved(k, m, w, h, dpr, clip, all);
        this.lastDraw = sharp ? 'fresh' : 'kept';
        // Still a moment: the edges past the canvas (asked again each frame till then).
        if (sharp && k.edges) {
          if (performance.now() - k.edges < EDGES_AFTER) return false;
          this.drawEdges(k, m, w, h, dpr, clip);
          return false;
        }
        return sharp && this.drawFar(clip);
      }
      this.clear();
      // Zoomed out past what's kept: the small picture of all of it does until the view stops.
      const last: Kept | null = this.kept.whole;
      if (!settled && deep && last && last.art === this.art && m.a < last.m.a && this.showFar(last, m, w, h, dpr)) {
        this.lastDraw = 'kept';
        return false;
      }
      this.paintRange(m, w, h, dpr, clip, all);
      this.kept.whole = this.keepWhole(k, m, w, h, pw, ph, dpr, view);
      this.lastDraw = 'fresh';
      return false;
    }
    const span = `${this.slides}`;
    const [lo, hi] = this.span;
    if (!fresh(this.kept.below, span) || !fresh(this.kept.above, span)) {
      this.clear();
      this.paintRange(m, w, h, dpr, clip, [0, lo]);
      this.kept.below = this.keep(this.kept.below, m, w, h, pw, ph, view, span);
      this.clear();
      this.paintRange(m, w, h, dpr, clip, [hi, this.vertices]);
      this.kept.above = this.keep(this.kept.above, m, w, h, pw, ph, view, span);
    }
    this.clear();
    this.showMoved(this.kept.below!, m, w, h, dpr, clip, [0, lo]);
    this.paintRange(m, w, h, dpr, clip, [lo, hi]);
    this.showMoved(this.kept.above!, m, w, h, dpr, clip, [hi, this.vertices]);
    this.lastDraw = 'slide';
    return this.kept.below!.view === view;
  }

  /** Starts a frame that several drawings go into (see beside): the canvas at its size, empty. */
  begin(w: number, h: number, dpr: number, once = false) {
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    this.card.begin(pw, ph, once);
    this.clear();
  }
  /** Ends a frame started with begin: what's drawn goes to the card. */
  end() {
    this.card.end();
  }
  /** Empties a box of the canvas (CSS pixels: left, top, right, bottom). */
  wipe([x0, y0, x1, y1]: [number, number, number, number], w: number, h: number, dpr: number) {
    const ph = Math.max(1, Math.round(h * dpr));
    const [l, t, r, b] = [Math.round(x0 * dpr), Math.round(y0 * dpr), Math.round(x1 * dpr), Math.round(y1 * dpr)];
    this.card.scissor([l, ph - b, Math.max(l, r), Math.max(ph - b, ph - t)]);
    this.clear();
    this.card.scissor(null);
  }
  /** Keeps what the canvas shows at view `m`, for `showPage` (a base layer's, which draws nothing of its own). */
  keepPage(m: Matrix, w: number, h: number, dpr: number) {
    this.kept.whole = this.keep(this.kept.whole, m, w, h, Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr)), '', '');
  }
  /** Draws the kept canvas where it lies at view `m`. */
  showPage(m: Matrix, w: number, h: number) {
    if (this.kept.whole) this.showKept(this.kept.whole, m, w, h);
  }
  /** About how many pixels painting it at a view fills (see FILL_PX): its shapes' area there, as much of it as shows. */
  fills(m: Matrix, w: number, h: number, dpr: number): number {
    const [x0, y0, x1, y1] = this.cost.bounds;
    const [l, r] = [m.a * x0 + m.e, m.a * x1 + m.e];
    const [t, b] = [m.d * y0 + m.f, m.d * y1 + m.f];
    if (!(r > l && b > t)) return 0;
    const seen = (Math.max(0, Math.min(r, w) - Math.max(l, 0)) * Math.max(0, Math.min(b, h) - Math.max(t, 0))) / ((r - l) * (b - t));
    return this.costAt(Math.abs(m.a * m.d) * dpr * dpr) * seen;
  }
  /** What all of it costs, drawn at `s2` device pixels a square unit. */
  private costAt(s2: number): number {
    return this.cost.area * s2 + this.fxCostAt(s2);
  }
  private fxCostAt(s2: number): number {
    return this.cost.fxArea * s2 * FX_PASSES + this.fxInfo.size * FX_PX;
  }

  /** Its sharp picture at the size it has on screen, whole or under way (see drawCrisp). */
  private crisp: { ver: number; a: number; d: number; at: number; done: boolean; k: Kept; ms: Target | null } | null = null;

  /** Whether its effects are worth keeping as a sharp picture at this view (many of them, and not too big on screen). */
  wantsCrisp(m: Matrix, dpr: number): boolean {
    const [x0, y0, x1, y1] = this.cost.bounds;
    const side = Math.max((x1 - x0) * m.a, (y1 - y0) * m.d) * dpr;
    return m.a > 0 && m.d > 0 && side + 2 < Math.min(CRISP_SIDE, this.card.max) && this.fxCostAt(m.a * m.d * dpr * dpr) > FILL_PX / 8;
  }
  /** Its sharp picture is there for this zoom. */
  crispAt(m: Matrix, dpr: number): boolean {
    const c = this.crisp;
    return !!c?.done && c.ver === this.ver && c.a === m.a * dpr && c.d === m.d * dpr;
  }
  /**
   * All of it with its effects, drawn once as sharp as it is at this view, a frame's worth a call, on no canvas: then
   * the frames that show it lay one picture down. Returns whether it's done.
   */
  drawCrisp(view: Matrix, dpr: number, clip: [number, number, number, number] | null): boolean {
    if (this.crispAt(view, dpr)) return true;
    const fx = this.fxReady();
    const [x0, y0, x1, y1] = this.cost.bounds;
    const [a, d] = [view.a * dpr, view.d * dpr];
    let c = this.crisp;
    if (!c || c.ver !== this.ver || c.a !== a || c.d !== d || c.done) {
      this.dropCrisp();
      // (On whole device pixels as it lies in this view, a pixel spare all round.)
      const [l, t] = [Math.floor(x0 * a + view.e * dpr) - 1, Math.floor(y0 * d + view.f * dpr) - 1];
      const m: Matrix = { a, b: 0, c: 0, d, e: view.e * dpr - l, f: view.f * dpr - t };
      const W = Math.ceil((x1 - x0) * a) + 3;
      const H = Math.ceil((y1 - y0) * d) + 3;
      const big = fx.take(W, H, false, 0, 0);
      const ms = fx.take(W, H, true, 0, 0);
      const k: Kept = { tex: big.tex!, pw: W, ph: H, m, w: W, h: H, view: '', ver: this.ver, art: this.art, span: '', big, uw: W / big.tw, uh: H / big.th };
      c = this.crisp = { ver: this.ver, a, d, at: 0, done: false, k, ms };
    }
    const { k } = c;
    const to = this.edgeCut(c.at + Math.max(3, Math.ceil((this.vertices * FILL_PX) / 2 / this.costAt(a * d))));
    this.paintRange(k.m, k.pw, k.ph, 1, clip, [c.at, to], c.ms, [0, 0, k.pw, k.ph]);
    c.at = to;
    if (to >= this.vertices) {
      this.card.resolve(c.ms!, k.big!, k.pw, k.ph);
      fx.give(c.ms);
      c.ms = null;
      c.done = true;
    }
    this.card.bind(null);
    return c.done;
  }
  /** Lays that picture down where it lies in the view, on whole device pixels. */
  overCrisp(m: Matrix, w: number, h: number, dpr: number) {
    const c = this.crisp;
    if (!c) return;
    const snap = (e: number, e0: number) => (Math.round(e * dpr - e0) + e0) / dpr;
    this.showKept(c.k, { ...m, e: snap(m.e, c.k.m.e), f: snap(m.f, c.k.m.f) }, w, h);
  }
  dropCrisp() {
    if (!this.crisp) return;
    const fx = this.fxReady();
    fx.give(this.crisp.ms);
    fx.give(this.crisp.k.big ?? null);
    this.crisp = null;
  }
  /** Draws it over what the canvas holds. */
  over(m: Matrix, w: number, h: number, dpr: number, clip: [number, number, number, number] | null) {
    if (!this.runs.length || !this.mesh) return;
    if (!this.plain) return this.paintRange(m, w, h, dpr, clip, [0, this.vertices]);
    // Only plain shapes (nearly every icon): the least there is to say to the card.
    const card = this.card;
    const sx = 2 / w;
    const sy = -2 / h;
    card.art.use(this.mesh);
    card.art.set({ view: [m.a * sx, m.b * sy, 0, m.c * sx, m.d * sy, 0, m.e * sx - 1, m.f * sy + 1, 1], tile: [1, 1, 0, 0], rows: this.gradRows });
    card.blend('over');
    card.stencil('off');
    if (clip) {
      const ph = Math.max(1, Math.round(h * dpr));
      const x0 = Math.round((m.a * clip[0] + m.e) * dpr);
      const x1 = Math.round((m.a * (clip[0] + clip[2]) + m.e) * dpr);
      const y0 = Math.round((m.d * clip[1] + m.f) * dpr);
      const y1 = Math.round((m.d * (clip[1] + clip[3]) + m.f) * dpr);
      card.scissor([x0, ph - y1, Math.max(x0, x1), Math.max(ph - y1, ph - y0)]);
    }
    for (const r of this.runs) {
      card.blend(r.opaque ? 'off' : 'over');
      card.art.draw(r.first, r.count);
    }
    card.blend('over');
    card.scissor(null);
  }
  private simple: boolean | null = null;
  /** Only plain shapes: all of it drawn straight on the canvas, in one pass. */
  get plain(): boolean {
    return (this.simple ??= this.runs.every((r) => r.mode === PAINT.plain && !r.image && !r.fx));
  }
  private filled = false;
  /** How many calls drawing it takes (for tests). */
  get calls() {
    return this.runs.length;
  }

  private clear() {
    this.card.clear(true, true);
  }

  /** What the canvas shows now, kept in a texture (reusing the last one's when it's the same size). */
  private keep(old: Kept | null, m: Matrix, w: number, h: number, pw: number, ph: number, view: string, span: string): Kept {
    const card = this.card;
    let tex = old?.tex ?? null;
    if (tex && (old!.pw !== pw || old!.ph !== ph)) {
      card.deleteTexture(tex);
      tex = null;
    }
    if (!tex) tex = card.texture(pw, ph, 'linear');
    card.copyCanvas(tex, 0, 0, 0, 0, pw, ph);
    return { tex, pw, ph, m: { ...m }, w, h, view, ver: this.ver, art: this.art, span };
  }

  /**
   * The whole drawing's kept picture: what the canvas shows now, in the middle of a bigger picture whose edges (past
   * the canvas) are drawn once the view is still (see drawEdges). Without the effects passes it is just the canvas (see keep).
   */
  private keepWhole(old: Kept | null, m: Matrix, w: number, h: number, pw: number, ph: number, dpr: number, view: string): Kept {
    const card = this.card;
    const fx = this.fxReady();
    if (!fx) return this.keep(old?.big ? null : old, m, w, h, pw, ph, view, '');
    let margin = Math.min(1024, Math.round(0.4 * Math.max(pw, ph)));
    margin = Math.max(0, Math.min(margin, Math.floor((fx.max - Math.max(pw, ph)) / 2)));
    const W = pw + 2 * margin;
    const H = ph + 2 * margin;
    let big = old?.big;
    // Edges half drawn for the old view are let go.
    if (old?.next) fx.give(old.next);
    if (big && (big.tw < W || big.th < H)) {
      fx.give(big);
      big = undefined;
    }
    if (old && !old.big) card.deleteTexture(old.tex);
    // (take leaves its picture bound: the canvas is bound again, and copied from, not from the picture into itself.)
    if (!big) {
      big = fx.take(W, H, false, -margin, -margin, 1, true);
      card.bind(null);
    } else {
      big.ox = big.oy = -margin;
      big.vw = W;
      big.vh = H;
      card.bind(big);
      card.scissor(null);
      card.clear(true, false);
      card.bind(null);
    }
    // The canvas, into the middle.
    card.copyCanvas(big.tex!, margin, margin, 0, 0, pw, ph);
    return {
      tex: big.tex!,
      pw,
      ph,
      m: { ...m },
      w,
      h,
      view,
      ver: this.ver,
      art: this.art,
      span: '',
      big,
      margin,
      dpr,
      uw: W / big.tw,
      uh: H / big.th,
      edges: margin ? performance.now() : 0,
    };
  }

  /**
   * The kept picture's edges past the canvas, a frame's worth at a time (the drawing in paint order, `EDGE_VERTICES`
   * a frame) into a picture of their own (rough-edged: it's only seen while the view moves, and drawn sharp again once
   * it stops); once all of it is in, the canvas's sharp picture goes back in the middle and it takes the kept
   * picture's place. Till then the kept picture is shown as it was. Returns whether the edges are done.
   */
  private drawEdges(k: Kept, m: Matrix, w: number, h: number, dpr: number, clip: [number, number, number, number] | null): boolean {
    const card = this.card;
    const fx = this.fx;
    const big = k.big;
    if (!fx || !big) {
      k.edges = 0;
      return true;
    }
    const margin = k.margin ?? 0;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    if (!k.next) {
      k.next = fx.take(pw + 2 * margin, ph + 2 * margin, false, -margin, -margin, 1, true);
      k.at = 0;
      card.bind(k.next);
      card.scissor(null);
      card.clear(true, true);
    }
    const next = k.next;
    const from = k.at ?? 0;
    const to = this.edgeCut(from + EDGE_VERTICES);
    this.paintRange(m, w, h, dpr, clip, [from, to], next, [-margin, -margin, pw + margin, ph + margin]);
    card.bind(null);
    k.at = to;
    if (to < this.vertices) return false;
    // All in: the canvas shows the kept picture at this very view, so its sharp middle goes back in.
    card.copyCanvas(next.tex!, margin, margin, 0, 0, pw, ph);
    fx.give(big);
    k.big = next;
    k.tex = next.tex!;
    k.uw = next.vw / next.tw;
    k.uh = next.vh / next.th;
    k.next = undefined;
    k.edges = 0;
    return true;
  }

  /**
   * Where a frame's share of the edges may end, at or past `want` (vertices): never inside a stencilled shape (drawn
   * whole) or a layer drawn as one picture (its effects need all of it).
   */
  private edgeCut(want: number): number {
    let q = Math.min(this.vertices, Math.ceil(want / 3) * 3);
    for (let moved = true; moved && q < this.vertices;) {
      moved = false;
      for (const i of this.fxInfo.values())
        if (i.first < q && q < i.end) {
          q = i.end;
          moved = true;
        }
      for (const r of this.runs)
        if (r.mode !== PAINT.plain && r.first < q && q < r.first + r.count) {
          q = r.first + r.count;
          moved = true;
        }
    }
    return Math.min(q, this.vertices);
  }

  /** The effects passes (made the first time they're needed). */
  private fxReady(): FxPass {
    if (this.host) return (this.fx = this.host.fxReady());
    if (!this.fx) this.fx = new FxPass(this.card);
    return this.fx;
  }

  /** The part of the canvas a kept picture covers at view `m` (see reached). */
  private covers(k: Kept, m: Matrix, w: number, h: number, dpr: number): Rect | null {
    // (The view never turns or stretches. Till its edges are drawn, the picture ends where its canvas did.)
    const spot = (o: Matrix, sw: number, sh: number): Spot => ({ k: o.a, x: o.e, y: o.f, w: sw, h: sh, dpr });
    return reached(spot(k.m, k.w, k.h), spot(m, w, h), k.edges ? 0 : k.margin, this.vertices / 3 < LIVE_TO ? 2 : Infinity);
  }

  /**
   * A kept picture where it lies now, and round it, where zooming out or panning shows more than it holds, the
   * drawing itself (its paints in `range`). Shown alone, the canvas round it stayed empty till the zoom stopped.
   */
  private showMoved(k: Kept, m: Matrix, w: number, h: number, dpr: number, clip: [number, number, number, number] | null, range: [number, number]) {
    const hole = this.covers(k, m, w, h, dpr);
    if (!hole) return this.showKept(k, m, w, h);
    this.card.limit(hole);
    this.showKept(k, m, w, h);
    for (const r of around(hole, Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr)))) {
      this.card.limit(r);
      this.paintRange(m, w, h, dpr, clip, range, null, r);
    }
    this.card.limit(null);
  }

  /**
   * A heavy drawing's small picture of all of it, like Figma's coarser tiles: made while nothing moves, a frame's worth of
   * paint at a time, so zooming out has something to show at once round what's kept. (Painting what came into view, its
   * shapes lying over each other hundreds of screens deep, took 25 to 40 ms a frame.) Returns whether there's nothing left to do.
   */
  drawFar(clip: [number, number, number, number] | null): boolean {
    const [x0, y0, x1, y1] = this.cost.bounds;
    const side = Math.max(x1 - x0, y1 - y0);
    const s = Math.min(this.host ? FAR_SIDE_GUEST : FAR_SIDE, this.card.max) / side;
    const fill = this.costAt(s * s);
    if (!(side > 0) || !Number.isFinite(side) || fill < (this.host ? FILL_PX / 8 : FILL_PX)) return true;
    if (this.far?.done && this.far.art === this.art) return true;
    const now = performance.now();
    const W = Math.max(1, Math.ceil((x1 - x0) * s));
    const H = Math.max(1, Math.ceil((y1 - y0) * s));
    const m: Matrix = { a: s, b: 0, c: 0, d: s, e: -x0 * s, f: -y0 * s };
    const fx = this.fxReady();
    if (!this.far || this.far.ver !== this.ver) {
      if (this.far) fx.give(this.far.k.big ?? null);
      const big = fx.take(W, H, false, 0, 0, 1, true);
      this.card.bind(null);
      const k: Kept = { tex: big.tex!, pw: W, ph: H, m, w: W, h: H, view: '', ver: this.ver, art: this.art, span: '', big, uw: W / big.tw, uh: H / big.th };
      this.far = { ver: this.ver, art: this.art, since: now, at: 0, done: false, k };
    }
    const far = this.far;
    // (Those that aren't open wait all together, see BoardPainter's readyFar: one after another, 20 took 10 s.)
    if (!this.host && now - far.since < FAR_AFTER) return false;
    const to = this.edgeCut(far.at + Math.max(3, Math.min(EDGE_VERTICES, Math.ceil((this.vertices * FILL_PX) / 2 / fill))));
    this.paintRange(m, W, H, 1, clip, [far.at, to], far.k.big, [0, 0, W, H]);
    this.card.bind(null);
    far.at = to;
    far.done = to >= this.vertices;
    return far.done;
  }

  /** Whether its small picture of all of it is there. */
  get hasFar(): boolean {
    return !!this.far?.done && this.far.art === this.art;
  }
  /** Draws that picture over what the canvas holds. */
  overFar(m: Matrix, w: number, h: number) {
    if (this.far) this.showKept(this.far.k, m, w, h);
  }
  dropFar() {
    if (this.far) this.fxReady().give(this.far.k.big ?? null);
    this.far = null;
  }
  /** Takes the small picture of `from`, the same drawing cut for another zoom. */
  takeFar(from: ArtLayer) {
    if (!from.hasFar) return;
    this.dropFar();
    this.far = { ...from.far!, ver: this.ver, art: this.art };
    from.far = null;
  }

  /** The kept picture where it lies now, and round it the small picture of all of it. False: there's none (yet). */
  private showFar(k: Kept, m: Matrix, w: number, h: number, dpr: number): boolean {
    if (!this.hasFar || !this.far) return false;
    const [W, H] = [Math.max(1, Math.round(w * dpr)), Math.max(1, Math.round(h * dpr))];
    const spot = (o: Matrix, sw: number, sh: number): Spot => ({ k: o.a, x: o.e, y: o.f, w: sw, h: sh, dpr });
    const hole = reached(spot(k.m, k.w, k.h), spot(m, w, h), k.edges ? 0 : k.margin, Infinity, 0, 0);
    for (const r of hole ? around(hole, W, H) : [[0, 0, W, H] as Rect]) {
      this.card.limit(r);
      this.showKept(this.far.k, m, w, h);
    }
    if (hole) {
      this.card.limit(hole);
      this.showKept(k, m, w, h);
    }
    this.card.limit(null);
    return true;
  }

  /** A kept picture, placed where its drawing sits in the view `m` now. */
  private showKept(k: Kept, m: Matrix, w: number, h: number) {
    const card = this.card;
    // The kept canvas's corners in drawing units (the view never turns, so it's a box), and past them its margin.
    const ix = (x: number) => (x - k.m.e) / k.m.a;
    const iy = (y: number) => (y - k.m.f) / k.m.d;
    const mc = (k.margin ?? 0) / (k.dpr ?? 1);
    const x0 = ix(-mc);
    const x1 = ix(k.w + mc);
    const y0 = iy(-mc);
    const y1 = iy(k.h + mc);
    const u = k.uw ?? 1;
    const v = k.uh ?? 1;
    const quad = new Float32Array([x0, y0, 0, v, x1, y0, u, v, x1, y1, u, 0, x0, y0, 0, v, x1, y1, u, 0, x0, y1, 0, 0]);
    const sx = 2 / w;
    const sy = -2 / h;
    card.kept.use();
    card.kept.set([m.a * sx, m.b * sy, 0, m.c * sx, m.d * sy, 0, m.e * sx - 1, m.f * sy + 1, 1]);
    card.kept.texture(k.tex);
    card.blend('over');
    card.stencil('off');
    card.scissor(null);
    card.kept.quad(quad);
  }

  /** The paints whose vertices lie in `[lo, hi)`, drawn over what the canvas holds. */
  private paintRange(
    m: Matrix,
    w: number,
    h: number,
    dpr: number,
    clip: [number, number, number, number] | null,
    [lo, hi]: [number, number],
    base: Target | null = null,
    area?: Rect,
  ) {
    const card = this.card;
    const mesh = this.mesh;
    if (!this.runs.length || lo >= hi || !mesh) return;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    // Drawing units → CSS pixels → clip space (y down on screen, up in clip space).
    const sx = 2 / w;
    const sy = -2 / h;
    card.art.use(mesh);
    card.art.set({
      view: [m.a * sx, m.b * sy, 0, m.c * sx, m.d * sy, 0, m.e * sx - 1, m.f * sy + 1, 1],
      glide: this.glideM ?? [1, 0, 0, 0, 1, 0, 0, 0, 1],
      rows: this.gradRows,
    });
    // The artboard's edges in device pixels (the view never turns, so it stays a box), from the bottom left.
    let board: Rect | null = null;
    if (clip) {
      const x0 = (m.a * clip[0] + m.e) * dpr;
      const x1 = (m.a * (clip[0] + clip[2]) + m.e) * dpr;
      const y0 = (m.d * clip[1] + m.f) * dpr;
      const y1 = (m.d * (clip[1] + clip[3]) + m.f) * dpr;
      board = [Math.round(Math.min(x0, x1)), ph - Math.round(Math.max(y0, y1)), Math.round(Math.max(x0, x1)), ph - Math.round(Math.min(y0, y1))];
    }
    // Layers drawn as one picture, outermost first; what's drawn now goes into the innermost one's picture.
    const stack: Level[] = [];
    const into = () => {
      for (let k = stack.length - 1; k >= 0; k--) {
        if (stack[k].masking) return stack[k].mt;
        if (stack[k].t) return stack[k].t;
      }
      return base;
    };
    let clipOn = false;
    // The shapes' program, drawing into the current picture (or the canvas).
    const main = () => {
      const t = into();
      const tile = this.fx ? this.fx.bind(t, pw, ph) : ([1, 1, 0, 0] as [number, number, number, number]);
      if (!this.fx) card.bind(null);
      card.art.use(mesh);
      card.art.set({ tile });
      card.blend('over');
      card.scissor(null);
      clipOn = false;
    };
    const view = { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f, dpr };
    // A box in drawing units → device pixels from the bottom left (moved by the slide when it's sliding).
    const toDevice = (b: [number, number, number, number], slid: boolean): Rect => {
      const pts: [number, number][] = [
        [b[0], b[1]],
        [b[2], b[1]],
        [b[2], b[3]],
        [b[0], b[3]],
      ];
      if (slid && this.glideM) {
        const g = this.glideM;
        for (const [x, y] of pts.slice()) pts.push([g[0] * x + g[3] * y + g[6], g[1] * x + g[4] * y + g[7]]);
      }
      let x0 = Infinity;
      let y0 = Infinity;
      let x1 = -Infinity;
      let y1 = -Infinity;
      for (const [x, y] of pts) {
        const px = (m.a * x + m.c * y + m.e) * dpr;
        const py = ph - (m.b * x + m.d * y + m.f) * dpr;
        x0 = Math.min(x0, px);
        x1 = Math.max(x1, px);
        y0 = Math.min(y0, py);
        y1 = Math.max(y1, py);
      }
      return [Math.floor(x0) - 2, Math.floor(y0) - 2, Math.ceil(x1) + 2, Math.ceil(y1) + 2];
    };
    const push = (layer: FxLayer, clipped: boolean) => {
      const info = this.fxInfo.get(layer.id)!;
      const fx = this.fx;
      const skip = !fx || stack.some((l) => !l.t);
      if (skip || !Number.isFinite(info.own[0])) {
        stack.push({ info, t: null, r: [0, 0, 0, 0], cut: null, clip: clipped, mt: null, masking: false });
        return;
      }
      const [rx, ry] = reachOf(layer);
      const f = info.full;
      const slid = !!this.glideM && info.first < this.span[1] && info.end > this.span[0];
      const reach = toDevice([f[0] - rx, f[1] - ry, f[2] + rx, f[3] + ry], slid);
      // SVG cuts a filter's result to its region: the layer's box and half as much again all round.
      let cut: Rect | null = null;
      if (layer.effects.length) {
        const o = info.own;
        const hx = (o[2] - o[0]) / 2;
        const hy = (o[3] - o[1]) / 2;
        cut = toDevice([o[0] - hx, o[1] - hy, o[2] + hx, o[3] + hy], slid);
      }
      if (clipped && board)
        cut = cut ? [Math.max(cut[0], board[0]), Math.max(cut[1], board[1]), Math.min(cut[2], board[2]), Math.min(cut[3], board[3])] : board;
      // Only what can show: the canvas, and as far past it as the effects pull in from.
      const padX = (reach[2] - reach[0]) / 2;
      const padY = (reach[3] - reach[1]) / 2;
      const ex = Math.min(padX, Math.max(0, rx * Math.hypot(m.a, m.b) * dpr));
      const ey = Math.min(padY, Math.max(0, ry * Math.hypot(m.c, m.d) * dpr));
      const [ax0, ay0, ax1, ay1] = area ?? [0, 0, pw, ph];
      let r: Rect = [Math.max(reach[0], ax0 - ex), Math.max(reach[1], ay0 - ey), Math.min(reach[2], ax1 + ex), Math.min(reach[3], ay1 + ey)];
      if (cut) r = [Math.max(r[0], cut[0]), Math.max(r[1], cut[1]), Math.min(r[2], cut[2]), Math.min(r[3], cut[3])];
      // Lined up on 64 pixels, so blurs at a smaller size stay on whole pixels.
      const x0 = Math.floor(r[0] / 64) * 64;
      const y0 = Math.floor(r[1] / 64) * 64;
      r = [x0, y0, Math.min(x0 + fx.max, Math.ceil(r[2])), Math.min(y0 + fx.max, Math.ceil(r[3]))];
      if (r[2] <= r[0] || r[3] <= r[1]) {
        stack.push({ info, t: null, r, cut, clip: clipped, mt: null, masking: false });
        return;
      }
      const t = fx.take(r[2] - r[0], r[3] - r[1], true, r[0], r[1]);
      const mt = layer.mask || layer.backdrop ? fx.take(r[2] - r[0], r[3] - r[1], true, r[0], r[1]) : null;
      stack.push({ info, t, r, cut, clip: clipped, slid, mt, masking: false });
      main();
    };
    const pop = () => {
      const l = stack.pop()!;
      const fx = this.fx;
      if (!l.t || !fx) {
        fx?.give(l.mt);
        return;
      }
      const layer = l.info.layer;
      const src = fx.resolve(l.t, l.r);
      fx.give(l.t);
      let out = fx.apply(src, l.r, layer, { ...view, glide: l.slid ? this.glideM : null }, pw, ph);
      let cut = l.cut;
      if (layer.backdrop && l.mt) {
        // What's behind, blurred, under the layer where its shapes are (then the layer itself over it).
        const mk = fx.resolve(l.mt, l.r);
        fx.give(l.mt);
        const bd = layer.backdrop;
        const zoom = Math.sqrt(Math.abs(m.a * m.d - m.b * m.c)) * dpr;
        const px = (n: number) => n * layer.unit * zoom;
        const own = l.info.own;
        const ob = toDevice(own, !!l.slid);
        const line = bd.line
          ? ([
              ob[0] + bd.line[0] * (ob[2] - ob[0]),
              ob[1] + bd.line[1] * (ob[3] - ob[1]),
              ob[0] + bd.line[2] * (ob[2] - ob[0]),
              ob[1] + bd.line[3] * (ob[3] - ob[1]),
            ] as [number, number, number, number])
          : undefined;
        // (Device rows run upwards; the layer's line runs down its box, so its shares turn over.)
        const dline = line ? ([line[0], ob[3] - (line[1] - ob[1]), line[2], ob[3] - (line[3] - ob[1])] as [number, number, number, number]) : undefined;
        const glass = bd.glass
          ? {
              ks: [0, 1, 2].map((i) => 1 / (1 - Math.min(0.6, bd.glass!.bend + (bd.glass!.split > 0 ? (i - 1) * bd.glass!.split : 0)) * 0.6)) as [
                number,
                number,
                number,
              ],
              deep: px(bd.glass.deep),
              centre: [(ob[0] + ob[2]) / 2, (ob[1] + ob[3]) / 2] as [number, number],
            }
          : null;
        fx.backdrop(
          mk,
          l.r,
          into(),
          pw,
          ph,
          cut,
          { fill: bd.fill, board: toDevice(bd.board, false), sigma: px(bd.r), ...(bd.to !== undefined ? { sigma2: px(bd.to), line: dline } : {}) },
          glass,
        );
        fx.give(mk);
      } else if (layer.mask && l.mt) {
        // Seen through its mask (after its effects, before its opacity, as SVG does), inside the mask's area.
        const mk = fx.resolve(l.mt, l.r);
        fx.give(l.mt);
        const seen = fx.masked(out, mk, l.r, layer.mask.kind, pw, ph);
        if (out !== src) fx.give(out);
        fx.give(mk);
        out = seen;
        if (layer.mask.area) {
          const ar = toDevice(layer.mask.area, !!l.slid);
          cut = cut ? [Math.max(cut[0], ar[0]), Math.max(cut[1], ar[1]), Math.min(cut[2], ar[2]), Math.min(cut[3], ar[3])] : ar;
        }
      }
      if (layer.blend) fx.blendPut(out, l.r, layer.opacity, into(), pw, ph, cut, layer.blend);
      else fx.put(out, l.r, layer.opacity, into(), pw, ph, cut);
      if (out !== src) fx.give(out);
      fx.give(src);
      main();
    };
    main();
    for (const run of this.runs) {
      // Only the part of a batched run inside the range; a stencilled run is one paint, wholly in or out.
      const first = Math.max(run.first, lo);
      const end = Math.min(run.first + run.count, hi);
      if (run.mode === PAINT.plain ? first >= end : run.first < lo || run.first >= hi) continue;
      // Into the layers it's drawn inside: out of those it isn't, then into the new ones.
      const want = run.fx ?? [];
      if (want.length || stack.length) {
        if (want.length) this.fxReady();
        let k = 0;
        while (k < stack.length && k < want.length && stack[k].info.layer.id === want[k].id) k++;
        while (stack.length > k) pop();
        while (stack.length < want.length) push(want[stack.length], run.clip);
        // A layer that can't show (off screen, or no effects on this card): nothing in it is drawn.
        if (stack.some((l) => !l.t)) continue;
        // A mask's shapes go into the innermost masked layer's mask; anything else into the pictures.
        let mi = -1;
        if (run.masker)
          for (let j = stack.length - 1; j >= 0; j--)
            if (stack[j].info.layer.mask || stack[j].info.layer.backdrop) {
              mi = j;
              break;
            }
        if (run.masker && (mi < 0 || !stack[mi].mt)) continue;
        let changed = false;
        stack.forEach((l, j) => {
          const want = j === mi;
          if (l.masking !== want) {
            l.masking = want;
            changed = true;
          }
        });
        if (changed) main();
      }
      const t = into();
      const wantClip = run.clip && !!board;
      if (wantClip !== clipOn) {
        if (wantClip) {
          const ox = t?.ox ?? 0;
          const oy = t?.oy ?? 0;
          card.scissor([board![0] - ox, board![1] - oy, Math.max(board![0], board![2]) - ox, Math.max(board![1], board![3]) - oy]);
        } else card.scissor(null);
        clipOn = wantClip;
      }
      if (run.image) {
        // A picture: its texture, and how it fits its box now its size is known (not drawn till it has loaded).
        const pic = this.pictures.get(run.image.href);
        if (!pic?.tex) continue;
        card.art.image(pic.tex, !!run.image.sharp);
        card.art.set({ fit: imageFit(run.image.fit, run.image.boxW, run.image.boxH, pic.w, pic.h) });
      }
      if (run.mode === PAINT.plain) {
        card.stencil('off');
        if (run.opaque) card.blend('off');
        card.art.draw(first, end - first);
        if (run.opaque) card.blend('over');
        continue;
      }
      if (run.mode === PAINT.inside || run.mode === PAINT.outside) {
        // The shape's windings into the stencil; the stroke where it's inside (or outside), each pixel once; then wiped.
        card.colorWrite(false);
        card.stencil(run.evenOdd ? 'invert' : 'count');
        card.art.draw(run.coverFirst, run.coverCount);
        card.colorWrite(true);
        card.stencil(run.mode === PAINT.inside ? 'ne0zero' : 'eq0incr');
        card.art.draw(run.first, run.count);
        card.colorWrite(false);
        card.stencil('zero');
        card.art.draw(run.extraFirst, run.extraCount);
        card.colorWrite(true);
        continue;
      }
      if (run.mode === PAINT.once) {
        // Each pixel takes the stroke once, then the marks are wiped for the next shape.
        card.stencil('eq0incr');
        card.art.draw(run.first, run.count);
        card.colorWrite(false);
        card.stencil('zero');
        card.art.draw(run.first, run.count);
        card.colorWrite(true);
        continue;
      }
      // Fill by rule: count windings in the stencil, then paint (and wipe) where it's inside.
      card.colorWrite(false);
      card.stencil(run.mode === PAINT.evenodd ? 'invert' : 'count');
      card.art.draw(run.first, run.count);
      card.colorWrite(true);
      card.stencil('ne0zero');
      card.art.draw(run.coverFirst, run.coverCount);
    }
    while (stack.length) pop();
    card.bind(null);
    card.stencil('off');
    card.scissor(null);
  }

  /** The kept picture's margin past the canvas, and whether its edges are drawn, as "margin/yes", "margin/no" or "margin/<done>of<all>" (for tests). */
  get tiles() {
    const k = this.kept.whole;
    return k ? `${k.margin ?? 0}/${k.edges ? (k.next ? `${k.at}of${this.vertices}` : 'no') : 'yes'}` : '';
  }

  /** How many layers are drawn as one picture (for tests). */
  get layers() {
    return this.fxInfo.size;
  }

  dispose() {
    const card = this.card;
    if (this.mesh) card.art.deleteMesh(this.mesh);
    this.mesh = null;
    for (const pic of this.pictures.values()) if (pic.tex) card.deleteTexture(pic.tex);
    this.pictures.clear();
    for (const k of Object.values(this.kept)) if (k && !k.big) card.deleteTexture(k.tex);
    if (this.host) {
      this.dropCrisp();
      return this.dropFar();
    }
    this.fx?.dispose();
    card.dispose();
  }
}
