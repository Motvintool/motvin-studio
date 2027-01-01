import { parseSvg, viewBoxOf, type SvgDoc } from '../svgDoc';
import { around, ArtLayer, FILL_PX, type Packed, packScene, reached } from './artLayer';
import { cssColor } from './cssColor';
import { Papers, type Paper } from './papers';
import { cutLayers, planLayers, type Area, type SceneOptions } from './scene';
import { cutAway } from './cutWorker';
import { onTextFonts } from './textOutline';

/**
 * The artboards that aren't open, drawn by the graphics card like Figma's canvas: one picture the size of the screen,
 * with every artboard that shows drawn into it again each time the view moves. So it's sharp at every step of a zoom, and
 * takes the same memory at any. Each drawing's triangles are cut once, a few milliseconds a frame, and stay on the card.
 */

/** A box in CSS pixels: left, top, right, bottom. */
export type Part = [number, number, number, number];
export type Board = {
  id: string;
  source: string;
  ink: string;
  /** Where it is on the canvas (page units). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Background colours over the board's own, the bottom one first. */
  under: string[];
  /** Page units between its grid's lines; 0 for no grid. */
  grid: number;
  /**
   * A loose layer (a shape on the canvas outside every artboard): no background, nothing under it wiped, and not cut
   * to its box (a stroke may reach past it). A drawing pasted on the canvas is thousands of these, one a shape.
   */
  free?: boolean;
  /** Loose layers drawn as one (see Viewport's groupLoose): their ids, so each shows as drawn (isDrawn). */
  ids?: string[];
  /**
   * Drawn on the other canvas now (loose layers sit behind the open one or in front of it, see Viewport): kept ready on
   * this one's card, not shown. Which layer is open changes with every press, and those that change sides are there at once.
   */
  off?: boolean;
};
/** The theme's colours for what's under the drawings. */
export type Look = { board: string; grid: string; strong: string };
/** Page units → CSS pixels of the viewport: `x`, `y` is where the page's zero is. */
export type View = { k: number; x: number; y: number; w: number; h: number; dpr: number };

type Cut = {
  source: string;
  /** What's on the card now; null till it's cut the first time. */
  layer: ArtLayer | null;
  /** Cut, and waiting for its pictures to load. */
  next: ArtLayer | null;
  /** Its viewBox: x, y, width, height. */
  box: Part;
  tol: number;
  /** The size its pictures (text, patterns) were made for, as a `tolFor`. */
  size: number;
  /** Only the shapes in this part of it (its own units) are that fine; null for all of it. */
  near: Area | null;
  /** Any finer is too much for the card. */
  best: boolean;
  triangles: number;
  used: number;
};
type Want = { b: Board; tol: number; size: number; near: Area | null };
/** A cut under way: stepped here (`steps`), or being cut by the cutting worker (`job`, see cutWorker.ts). */
type Work = Omit<Want, 'b'> & { cut: Cut; opts: SceneOptions; doc: SvgDoc; steps: Generator<number> | null; job: number | null; triangles: number };

/** Milliseconds a frame spent on cutting shapes: while nothing moves, and while the view does. */
const SLICE = 7;
const SLICE_MOVING = 5;
/** The few that were just put there (an artboard that was closed) are cut before the frame shows, within this. */
const SLICE_NEW = 40;
/** From this many triangles on screen, they're kept to what the zoom needs. */
const HEAVY = 1_500_000;
/** Away from what shows, a big drawing's shapes are cut this much rougher. */
const FAR = 16;
/** The view is still once it hasn't moved for this long: then what's on screen is cut finer. */
const STILL = 120;
/**
 * The picture is drawn this much wider than the view on every side (CSS pixels), so a pan that stays within it moves
 * the picture instead of drawing it again (Figma keeps finished tiles the same way); past it, or on any other change,
 * the picture is drawn afresh round the new view. 0 for now: measured on the 103 MB test file (Dec 2026), a pan draws
 * in under 1 ms anyway, while a 128 px margin made zooming out worse (p95 50 ms against 17–33: a 1.7× bigger canvas to
 * fill and compose each frame). Worth turning on once drawing a frame costs more than that.
 */
export const MARGIN = 0;
/** An artboard of more triangles than this stays the browser's. */
const MOST = 1_500_000;
/** Triangles kept on the card in all; the ones longest off screen go first. */
const KEEP = 8_000_000;
/**
 * A drawing this short (letters) is cut on this thread, within the frame's slice, not sent to the cutting worker: the
 * worker takes one at a time, a frame each, and a drawing pasted on the canvas is thousands of one-shape layers, which
 * would take it half a minute; here, a frame cuts dozens.
 */
const SMALL = 3_000;

/**
 * Loose layers as last cut, by their source: both canvases take them from here, so each is cut once. The oldest go
 * past `PACKS_MOST` triangles.
 */
type Pack = { ink: string; dpr: number; tol: number; size: number; near: Area | null; packed: Packed; triangles: number };
const packs = new Map<string, Pack>();
let packsHold = 0;
const PACKS_MOST = 3_000_000;
function keepPack(source: string, pack: Pack) {
  dropPack(source);
  packs.set(source, pack);
  packsHold += pack.triangles;
  for (const old of packs.keys()) {
    if (packsHold <= PACKS_MOST) break;
    dropPack(old);
  }
}
function dropPack(source: string) {
  packsHold -= packs.get(source)?.triangles ?? 0;
  packs.delete(source);
}
/** From about this many pixels filled, a board shows its small picture where the view moves over what isn't kept (see ArtLayer.drawFar). */
const FAR_FROM = FILL_PX / 8;
/** They're made once the view has been still this long. */
const FAR_AFTER = 400;
/** The most boards with one (about 5 MB each on the card). */
const FAR_MOST = 32;
/** The most changed groups of loose layers cut before the frame shows (a press or a drop changes about four). */
const NEW_LOOSE = 24;

/** What the page draws differently from the card, or the card not at all. */
const PAGES = /<(?:foreignObject|use|style)\b|data-mvs-fill=/;
const never = new Set<string>();
const pages = new Map<string, boolean>();
export function cardCanDraw(source: string): boolean {
  if (never.has(source)) return false;
  let page = pages.get(source);
  if (page === undefined) {
    if (pages.size > 5000) pages.clear();
    pages.set(source, (page = PAGES.test(source)));
  }
  return !page;
}
/** Goes up when an artboard turns out to be the page's to draw. */
export const givenUp = () => never.size;

/** How finely curves are cut: within a quarter of a screen pixel, in steps of two so a small zoom changes nothing. */
export const tolFor = (unit: number) => 2 ** Math.floor(Math.log2(Math.max(1e-9, unit * 0.25)));

/**
 * How much finer than it has to be a drawing is cut, so its curves are still smooth further into a zoom: a lot for the
 * small ones (that costs next to nothing), less for the big ones.
 */
export const aheadFor = (letters: number) => (letters < 8_000 ? 16 : letters < 60_000 ? 8 : 2);
/** A big drawing of which less than this shows is cut finely only there. */
const NEAR_BELOW = 0.2;
const BIG = 60_000;

/** The part of a drawing that shows (its own units), and as much again all round. */
export function nearOf(b: Pick<Board, 'x' | 'y' | 'w' | 'h'>, box: Part, v: View, room = 1): Area {
  const [ux, uy] = [box[2] / b.w, box[3] / b.h];
  const x0 = box[0] + (-v.x / v.k - b.x) * ux;
  const y0 = box[1] + (-v.y / v.k - b.y) * uy;
  const [w, h] = [(v.w / v.k) * ux, (v.h / v.k) * uy];
  return [x0 - w * room, y0 - h * room, x0 + w * (1 + room), y0 + h * (1 + room)];
}
/** Which boards lie over an earlier one (what's under them is wiped before they're drawn). */
export function boardsOver(boards: Pick<Board, 'x' | 'y' | 'w' | 'h'>[], counts: (low: number) => boolean = () => true): Set<number> {
  const over = new Set<number>();
  const byX = boards.map((_, i) => i).sort((a, b) => boards[a].x - boards[b].x);
  let open: number[] = [];
  for (const i of byX) {
    const b = boards[i];
    open = open.filter((j) => boards[j].x + boards[j].w > b.x);
    for (const j of open) {
      const o = boards[j];
      if (o.y >= b.y + b.h || o.y + o.h <= b.y) continue;
      const [low, high] = i < j ? [i, j] : [j, i];
      if (counts(low)) over.add(high);
    }
    open.push(i);
  }
  return over;
}

/** The view and MARGIN round it: what the picture holds. */
const widen = (v: View): View => ({ ...v, x: v.x - MARGIN, y: v.y - MARGIN, w: v.w + 2 * MARGIN, h: v.h + 2 * MARGIN });

/** A board's drawing units (its viewBox `box`) → CSS pixels. */
function placeOf(b: Board, [x, y, w, h]: Part, v: View) {
  const a = (b.w * v.k) / w;
  const d = (b.h * v.k) / h;
  return { a, b: 0, c: 0, d, e: v.x + b.x * v.k - x * a, f: v.y + b.y * v.k - y * d };
}

/** Where a board is on screen (CSS pixels), or null when none of it is. */
export function onScreen(b: Pick<Board, 'x' | 'y' | 'w' | 'h'>, v: View): Part | null {
  const x = v.x + b.x * v.k;
  const y = v.y + b.y * v.k;
  const [r, t] = [x + b.w * v.k, y + b.h * v.k];
  return r <= 0 || t <= 0 || x >= v.w || y >= v.h ? null : [x, y, r, t];
}

/* -------------------------------------------------- which ones the card has drawn */

/** The painters there are (one a canvas: the artboards and the loose layers behind the open one, and those in front). */
const painters = new Set<BoardPainter>();
const listeners = new Set<() => void>();
/** The card shows this artboard (so its picture in the page can go). */
export const isDrawn = (id: string) => {
  for (const p of painters) if (p.shows.has(id)) return true;
  return false;
};
/**
 * The card is getting through the page's artboards (one came in the last `within` ms, or more are being cut), this one
 * too: it isn't the browser's to draw.
 */
export const cardAtWork = (source: string, within: number) => {
  if (never.has(source)) return false;
  for (const p of painters) if (p.atWork(within)) return true;
  return false;
};
export function onDrawn(tell: () => void): () => void {
  listeners.add(tell);
  return () => listeners.delete(tell);
}

/* ---------------------------------------------------------------------- drawing */

export class BoardPainter {
  private boards: Board[] = [];
  private over = new Set<number>();
  private cuts = new Map<string, Cut>();
  private work: Work | null = null;
  private ink = '';
  private old: Cut[] = [];
  private fresh = new Set<string>();
  /** The boards were changed since the last frame (not the first ones it got). */
  private changed = false;
  /** Nothing to show, and the canvas is empty. */
  private blank = false;
  private moved = 0;
  private last = '';
  /** The view the picture was drawn round (its origin), or null before the first picture. */
  private drawnAt: { k: number; x: number; y: number; w: number; h: number; dpr: number } | null = null;
  private dirty = true;
  /** The boards or colours themselves changed: drawn in this very frame. */
  private anew = true;
  /**
   * The view the kept picture shows, when drawing it all is heavy (see FILL_PX): while the view moves that picture is
   * shown moved and scaled, and only what it doesn't reach is drawn; null when each frame is drawn anew.
   */
  private kept: View | null = null;
  /** The canvas shows the kept picture scaled: drawn anew once the view is still. */
  private rough = false;
  /** A finer cut came: shown when next drawn, at the latest once the view is still. */
  private finer = false;
  /** Something looks different: drawn anew, the kept picture let go. */
  private touch() {
    this.dirty = true;
    this.kept = null;
  }
  private clock = 0;
  /** Triangles on screen. */
  private load = 0;
  private lost = false;
  /** The boards it shows now (see isDrawn). */
  readonly shows = new Set<string>();
  private constructor(
    private base: ArtLayer,
    private canvas: HTMLCanvasElement,
    private papers: Papers,
  ) {
    painters.add(this);
    // A font came: the artboards with text are cut again, their text as outlines now (see textOutline).
    this.offFonts = onTextFonts(() => {
      for (const c of this.cuts.values()) if (c.source.includes('<text')) this.forget(c);
      this.touch();
    });
  }
  private offFonts: () => void;

  /** Which backend draws it. */
  get backend() {
    return this.base.backend;
  }

  static create(canvas: HTMLCanvasElement): BoardPainter | null {
    const base = ArtLayer.create(canvas);
    return base && new BoardPainter(base, canvas, new Papers(base.card));
  }

  setLook(look: Look) {
    if (look.board === this.look.board && look.grid === this.look.grid && look.strong === this.look.strong) return;
    this.look = look;
    this.anew = true;
    this.colors.clear();
    this.touch();
  }
  private look: Look = { board: '#fff', grid: '#0000', strong: '#0000' };
  /** A board's background as one colour. */
  private colors = new Map<string, [number, number, number]>();
  private paperOf(b: Board): [number, number, number] {
    const key = b.under.join();
    let c = this.colors.get(key);
    if (!c) {
      c = [1, 1, 1];
      for (const css of [this.look.board, ...b.under]) {
        const over = cssColor(css);
        if (over) c = c.map((v, i) => v + (over[i] - v) * over[3]) as [number, number, number];
      }
      this.colors.set(key, c);
    }
    return c;
  }

  setBoards(boards: Board[]) {
    const had = new Set(this.boards.map((b) => b.id));
    this.fresh = new Set(boards.filter((b) => had.size && !had.has(b.id)).map((b) => b.id));
    if (this.fresh.size > 3) this.fresh.clear();
    this.changed = had.size > 0;
    // (Another theme's ink: all of it is cut again, each shown as it was till then.)
    if (boards.length && boards[0].ink !== this.ink) {
      this.ink = boards[0].ink;
      this.work = null;
      this.old = [...this.old, ...this.cuts.values()];
      this.cuts.clear();
    }
    this.boards = boards;
    this.anew = true;
    // (Only an artboard is wiped under, and they come before every loose layer.)
    this.over = boardsOver(boards.filter((b) => !b.free));
    this.touch();
  }

  private cutOf(b: Board): Cut {
    let c = this.cuts.get(b.source);
    if (!c) {
      const vb = /^[^>]*?\sviewBox="([^"]*)"/
        .exec(b.source.slice(b.source.indexOf('<svg')))?.[1]
        .split(/[\s,]+/)
        .map(Number);
      const box: Part = vb?.length === 4 && vb[2] > 0 && vb[3] > 0 ? (vb as Part) : [0, 0, b.w, b.h];
      this.cuts.set(
        b.source,
        (c = { source: b.source, layer: null, next: null, box, tol: 0, size: 0, near: null, best: false, triangles: 0, used: this.clock }),
      );
    }
    return c;
  }
  /** What to show of a board: its drawing, or the one it had till the new one is cut. */
  private shown = new Map<string, Cut>();

  /** Draws the view if anything changed, and cuts what's to be cut. */
  /** Cuts what the frame has time for and draws the view; gives where the picture stands against it (see show). */
  tick(view: View): { dx: number; dy: number } {
    if (this.lost) return { dx: 0, dy: 0 };
    const wide = widen(view);
    const now = performance.now();
    const still = now - this.moved > STILL;
    const seen = this.boards.filter((b) => !b.off && onScreen(b, wide));
    this.clock++;
    this.load = seen.reduce((n, b) => n + this.cutOf(b).triangles, 0);
    this.readyLoose(wide, seen);
    this.cutSome(wide, seen, still);
    const off = this.show(view);
    if (now - this.moved > FAR_AFTER && !this.work && !this.dirty && !this.rough && !this.finer) this.readyFar(wide, seen);
    return off;
  }

  /** See cardAtWork. */
  atWork(within: number): boolean {
    return !this.lost && (!!this.work || performance.now() - this.came < within);
  }
  /** When a drawing last came onto the card. */
  private came = -Infinity;

  /**
   * Before a sharp frame: the artboards on screen with many effects are made into sharp pictures first, a frame's worth
   * at a time, what's on the canvas staying there till then. False while that goes on. (All their blurs and shadows in
   * one frame held the card for a quarter of a second every time a zoom stopped.)
   */
  private readyCrisp(v: View): boolean {
    for (const b of this.boards) {
      if (b.off || b.free || never.has(b.source) || !onScreen(b, v)) continue;
      const cut = this.cuts.get(b.source);
      const layer = cut?.layer;
      if (!cut || !layer?.picturesReady) continue;
      const m = placeOf(b, cut.box, v);
      if (!layer.wantsCrisp(m, v.dpr) || layer.crispAt(m, v.dpr)) continue;
      const card = this.base.card;
      card.begin(Math.max(1, Math.round(v.w * v.dpr)), Math.max(1, Math.round(v.h * v.dpr)));
      layer.drawCrisp(m, v.dpr, cut.box);
      card.end();
      return false;
    }
    return true;
  }

  /** While nothing moves: the small pictures of the heavy boards on screen, a frame's worth at a time. */
  private readyFar(v: View, seen: Board[]) {
    const lacks = seen.find((b) => {
      const l = this.cuts.get(b.source)?.layer;
      return l && !l.hasFar && !this.light.has(l);
    });
    if (!lacks) return;
    const cut = this.cutOf(lacks);
    const layer = cut.layer!;
    const have = [...this.cuts.values()].filter((c) => c.layer?.hasFar).sort((a, b) => a.used - b.used);
    if (have.length >= FAR_MOST) {
      if (have[0].used >= this.clock) return;
      have[0].layer!.dropFar();
    }
    // (The canvas is drawn along with it: a card that starts a frame may give an empty one.)
    this.base.begin(v.w, v.h, v.dpr, this.plainNow());
    if (this.kept) this.base.showPage({ a: v.k, b: 0, c: 0, d: v.k, e: v.x, f: v.y }, v.w, v.h);
    else this.paint(v);
    if (layer.drawFar(lacks.free ? null : cut.box) && !layer.hasFar) this.light.add(layer);
    this.base.end();
  }
  /** Drawings too light to need a small picture. */
  private light = new WeakSet<ArtLayer>();
  /** Whether each heavy board on screen has its small picture. */
  private farThere(v: View): boolean {
    return this.boards.every((b) => {
      if (b.off || !onScreen(b, v)) return true;
      const l = this.shown.get(b.id)?.layer;
      return !l || l.hasFar || this.light.has(l);
    });
  }

  /**
   * Draws the view if anything changed, as a picture MARGIN wider on every side. A pan that stays within the margin
   * draws nothing: the picture is moved instead, by what's given (CSS pixels to shift the canvas by, from where it
   * would stand with no margin: -MARGIN on each axis when freshly drawn).
   */
  show(view: View): { dx: number; dy: number } {
    const off = { dx: -MARGIN, dy: -MARGIN };
    if (this.lost || !view.w || !view.h) return off;
    const key = `${view.k} ${view.x} ${view.y} ${view.w} ${view.h} ${view.dpr}`;
    if (key !== this.last) this.moved = performance.now();
    this.last = key;
    const d = this.drawnAt;
    const same = d && d.k === view.k && d.w === view.w && d.h === view.h && d.dpr === view.dpr;
    const moving = performance.now() - this.moved <= STILL;
    const due = this.dirty || (!moving && (this.rough || this.finer)) || (this.finer && !this.kept);
    if (same && !due && Math.abs(view.x - d.x) <= MARGIN && Math.abs(view.y - d.y) <= MARGIN) {
      return { dx: d.x - view.x - MARGIN, dy: d.y - view.y - MARGIN };
    }
    // (Nothing moved and only drawings came or a sharper frame is due: see readyCrisp.)
    if (same && !this.anew && view.x === d.x && view.y === d.y && !this.readyCrisp(widen(view))) return off;
    this.dirty = this.anew = false;
    this.drawnAt = { ...view };
    // Nothing to show: emptied once.
    const none = this.boards.every((b) => b.off);
    if (none && this.blank) return off;
    this.blank = none;
    this.draw(widen(view), moving);
    return off;
  }

  /** How it should be cut for this view. */
  private wanted(b: Board, view: View): Want {
    const c = this.cutOf(b);
    const size = tolFor(c.box[2] / (b.w * view.k));
    const at = onScreen(b, view);
    const part = at
      ? ((Math.min(at[2], view.w) - Math.max(at[0], 0)) * (Math.min(at[3], view.h) - Math.max(at[1], 0))) / ((at[2] - at[0]) * (at[3] - at[1]))
      : 1;
    const near = b.source.length > BIG && part < NEAR_BELOW ? nearOf(b, c.box, view) : null;
    return { b, size, near, tol: size / (near ? 2 : aheadFor(b.source.length)) };
  }
  /** How far what's on the card is from what this view needs: 1 and up needs cutting again. */
  private lack(b: Board, view: View): number {
    const c = this.cutOf(b);
    if (!c.layer || c.next || never.has(b.source)) return 0;
    const { size, tol, near } = this.wanted(b, view);
    // (What shows has left the part that's fine.)
    const out = (() => {
      if (!c.near) return false;
      const n = nearOf(b, c.box, view, 0);
      const [x0, y0, x1, y1] = [Math.max(n[0], c.box[0]), Math.max(n[1], c.box[1]), Math.min(n[2], c.box[0] + c.box[2]), Math.min(n[3], c.box[1] + c.box[3])];
      return x0 < c.near[0] || y0 < c.near[1] || x1 > c.near[2] || y1 > c.near[3];
    })();
    if (out) return 2 + (c.tol * FAR) / size;
    if (c.layer.pictured && c.size > size) return c.size / size;
    if (c.tol > size && !(c.best && !near)) return c.tol / size;
    // Much finer than it need be, with a lot on screen: what doesn't show is let go of.
    return c.tol < tol / (this.load > HEAVY ? 4 : 256) ? 1 : 0;
  }

  /**
   * The loose layers on screen the card doesn't have yet, before the frame shows: what's cut already (for the other
   * canvas, or before) is taken from there; what a press or a drop just changed is cut here. A frame without them had
   * holes in the drawing.
   */
  private readyLoose(view: View, seen: Board[]) {
    const lacks = seen.filter((b) => b.free && !this.cutOf(b).layer && !this.cutOf(b).next && !never.has(b.source));
    const anew = lacks.filter((b) => !this.fromPack(b));
    if (this.changed && anew.length <= NEW_LOOSE) {
      const end = performance.now() + SLICE_NEW;
      for (const b of anew) {
        if (performance.now() > end) break;
        // (What the worker is cutting goes on.)
        const held = this.work;
        this.work = null;
        this.begin(this.wanted(b, view), true);
        for (let w = this.work as Work | null; w?.steps; w = this.work as Work | null) {
          const r = w.steps.next();
          if (r.done) this.finish(w);
          else w.triangles += r.value;
        }
        this.work = held;
      }
    }
    this.changed = false;
  }
  /** Puts a loose layer cut before on this card, if it was. */
  private fromPack(b: Board, tol?: number): boolean {
    const p = packs.get(b.source);
    if (!p || p.ink !== this.ink || p.dpr !== devicePixelRatio || (tol !== undefined && (p.tol !== tol || p.near))) return false;
    this.put(this.cutOf(b), p, p.packed, p.triangles);
    return true;
  }

  private cutSome(view: View, seen: Board[], still: boolean) {
    const start = performance.now();
    const quick = seen.filter((b) => this.fresh.has(b.id) && !this.cutOf(b).layer);
    const end = start + (quick.length ? SLICE_NEW : still ? SLICE : SLICE_MOVING);
    for (const b of seen) this.cutOf(b).used = this.clock;
    while (performance.now() < end) {
      if (!this.work) {
        const next = this.pick(view, seen, quick, still);
        if (!next) break;
        this.begin(next, quick.includes(next.b));
        if (!this.work) continue;
      }
      const w: Work = this.work!;
      if (!w.steps) break;
      const r = w.steps.next();
      if (!r.done) {
        w.triangles += r.value;
        if (w.triangles > MOST) {
          // Too much this fine: what's there stays; not there at all yet: as fine as it goes.
          if (w.cut.layer) {
            w.cut.best = true;
            this.work = null;
          } else if (w.tol < w.size) this.begin({ b: { ...seen[0], source: w.cut.source }, tol: w.size, size: w.size, near: null });
          else this.giveUp(w.cut);
        }
        continue;
      }
      this.finish(w);
    }
    this.fresh.clear();
  }

  /** What to cut next: what's on screen and not there yet, then finer what's on screen, then the rest. */
  private pick(view: View, seen: Board[], quick: Board[], still: boolean): Want | null {
    const todo = (b: Board) => !never.has(b.source) && !this.cutOf(b).layer && !this.cutOf(b).next;
    const b = quick.find(todo) ?? seen.find(todo);
    if (b) return this.wanted(b, view);
    let worst: Board | null = null;
    let most = 0;
    for (const s of seen) {
      const lack = this.lack(s, view);
      if (lack > most && (still || lack > 1)) [worst, most] = [s, lack];
    }
    if (worst) return this.wanted(worst, view);
    if (!still || this.total() > KEEP / 2) return null;
    const rest = this.boards.find(todo);
    return rest ? this.wanted(rest, view) : null;
  }

  private begin({ b, tol, size, near }: Want, here = false) {
    const cut = this.cutOf(b);
    if (b.free && this.fromPack(b, cut.layer ? tol : undefined)) return;
    const doc = parseSvg(cut.source);
    cut.box = [...viewBoxOf(doc)] as Part;
    if (b.free) this.loose.add(cut.source);
    const { color: _c, ...plain } = {
      tol,
      color: cssColor,
      currentColor: this.ink,
      sharp: devicePixelRatio / (2 * size),
      flat: true,
      ...(near ? { near, farTol: tol * FAR } : {}),
    } satisfies SceneOptions;
    const opts: SceneOptions = { ...plain, color: cssColor };
    // Cut by the worker, off this thread, unless it must show this very frame (then it's stepped here), or it has text
    // (its outlines need the fonts, which only this thread has).
    const away = here || cut.source.includes('<text') || cut.source.length < SMALL ? null : cutAway(cut.source, plain);
    if (!away) {
      this.work = { cut, tol, size, near, opts, doc, steps: cutLayers(doc, opts, doc.root?.children ?? []), job: null, triangles: 0 };
      return;
    }
    const work: Work = { cut, tol, size, near, opts, doc, steps: null, job: away.id, triangles: 0 };
    this.work = work;
    away.done.then((r) => {
      // (Only the cut still wanted: a later one may have taken its place, or the painter may be gone.)
      if (this.work !== work || this.lost) return;
      this.work = null;
      if (!r) return this.begin({ b, tol, size, near }, true);
      if ('reason' in r) return this.giveUp(cut);
      if (r.triangles > MOST) {
        // Too much this fine: what's there stays; not there at all yet: as fine as it goes.
        if (cut.layer) cut.best = true;
        else if (tol < size) this.begin({ b: { ...b, source: cut.source }, tol: size, size, near: null });
        else this.giveUp(cut);
        return;
      }
      // (Timed for the Performance panel and the benchmark: what's left on this thread is the upload to the card.)
      const t0 = performance.now();
      this.finish({ ...work, triangles: r.triangles }, r.packed);
      performance.measure('studio cut upload', { start: t0, end: performance.now() });
    });
  }

  /** The sources that are loose layers' (what's cut of them is kept for the other canvas). */
  private loose = new Set<string>();

  private giveUp(cut: Cut) {
    if (never.size > 2000) never.clear();
    never.add(cut.source);
    this.work = null;
    this.touch();
    this.forget(cut);
    listeners.forEach((l) => l());
  }

  private finish({ cut, doc, opts, tol, size, near, triangles }: Work, packed?: Packed) {
    this.work = null;
    if (!packed) {
      const plan = planLayers(doc, opts, doc.root?.children ?? []);
      if ('reason' in plan || plan.layers.some((l) => 'svg' in l)) return this.giveUp(cut);
      packed = packScene(
        plan.layers.flatMap((l) => ('gpu' in l ? l.gpu.paints : [])),
        Infinity,
        true,
      );
    }
    if (this.loose.delete(cut.source)) keepPack(cut.source, { ink: this.ink, dpr: devicePixelRatio, tol, size, near, packed, triangles });
    this.put(cut, { tol, size, near }, packed, triangles);
  }

  /** What's cut of a drawing goes on the card. */
  private put(cut: Cut, { tol, size, near }: Pick<Cut, 'tol' | 'size' | 'near'>, packed: Packed, triangles: number) {
    // (Its pictures are read before it takes the old one's place, so nothing blinks.)
    const next = ArtLayer.beside(this.base);
    cut.next?.dispose();
    cut.next = next;
    Object.assign(cut, { tol, size, near });
    const take = () => {
      if (cut.next !== next || !next.picturesReady) return;
      this.came = performance.now();
      if (cut.layer) this.finer = true;
      else this.touch();
      if (cut.layer) next.takeFar(cut.layer);
      cut.layer?.dispose();
      Object.assign(cut, { layer: next, next: null, triangles });
    };
    next.onReady = take;
    next.setPacked(packed);
    take();
    this.letGo();
  }

  private total() {
    let n = 0;
    for (const c of this.cuts.values()) n += c.triangles;
    return n;
  }
  private forget(c: Cut) {
    c.layer?.dispose();
    c.next?.dispose();
    c.next = c.layer = null;
    if (this.cuts.get(c.source) === c) this.cuts.delete(c.source);
    for (const [id, x] of this.shown) if (x === c) this.shown.delete(id);
  }
  /** Lets go of what's been off screen longest, when there's a lot on the card. */
  private letGo() {
    let sum = this.total();
    if (sum <= KEEP) return;
    for (const c of [...this.cuts.values()].sort((a, b) => a.used - b.used)) {
      if (sum <= KEEP || c.used >= this.clock) return;
      sum -= c.triangles;
      this.forget(c);
    }
  }

  /** What's shown of each (its new cut, or the one before): all plain, or it takes more than one pass. */
  private plainNow() {
    return this.boards.every((b) => b.off || ((this.cuts.get(b.source)?.layer?.plain ?? true) && (this.shown.get(b.id)?.layer?.plain ?? true)));
  }

  private draw(v: View, moving: boolean) {
    this.base.begin(v.w, v.h, v.dpr, this.plainNow());
    const card = this.base.card;
    const page = (o: View) => ({ a: o.k, b: 0, c: 0, d: o.k, e: o.x, f: o.y });
    // (Zooming out, the small pictures do for whatever isn't kept, however much that is.)
    const far = moving && this.kept && v.k < this.kept.k && this.farThere(v);
    // Zoomed in past what's kept, where effects are what's heavy: their small pictures too, till the view stops.
    if (moving && !far && this.fxHeavy && (!this.kept || !reached(this.kept, v)) && this.farThere(v)) {
      this.paint(v, true);
      this.rough = true;
      this.base.end();
      return;
    }
    const hole = moving && this.kept && (far ? reached(this.kept, v, 0, 2, 0, 0) : reached(this.kept, v));
    if (far && !hole) {
      this.paint(v, true);
      this.rough = true;
      this.base.end();
      return;
    }
    if (hole) {
      // The kept picture where it lies now, and round it only what it doesn't reach.
      const [W, H] = [Math.round(v.w * v.dpr), Math.round(v.h * v.dpr)];
      card.limit(hole);
      this.base.showPage(page(v), v.w, v.h);
      for (const r of around(hole, W, H)) {
        card.limit(r);
        this.paint(v, true);
      }
      card.limit(null);
      this.rough = true;
      this.base.end();
      return;
    }
    const fills = this.paint(v);
    this.rough = this.soft;
    this.finer = false;
    this.kept = fills > FILL_PX ? { ...v } : null;
    if (this.kept) this.base.keepPage(page(v), v.w, v.h, v.dpr);
    this.base.end();
    this.canvas.dataset.kept = String(!!this.kept);
  }

  /** Paints the boards that show, on their papers; gives about how many pixels that fills. `far`: heavy ones as their small picture. */
  private paint(v: View, far = false): number {
    let fills = 0;
    let fxFills = 0;
    let rough = false;
    const now = new Set<string>();
    const papers: Paper[] = [];
    this.boards.forEach((b, i) => {
      if (b.off || never.has(b.source)) return;
      const at = onScreen(b, v);
      const cut = this.cutOf(b);
      if (cut.layer) this.shown.set(b.id, cut);
      const show = this.shown.get(b.id);
      if (show?.layer) for (const id of b.ids ?? [b.id]) now.add(id);
      if (!at) return;
      if (!b.free) {
        const box = at.map((n) => Math.round(n * v.dpr)) as Part;
        papers.push({ box, color: this.paperOf(b), step: b.grid * v.k * v.dpr });
        if (this.over.has(i)) this.base.wipe(at, v.w, v.h, v.dpr);
      }
      if (!show?.layer) return;
      const [x, y, w, h] = show.box;
      const a = (b.w * v.k) / w;
      const d = (b.h * v.k) / h;
      // (A group's units are the page's: the one before, shown till the new one is cut, stays where it was, not
      // stretched into the new one's box.)
      const m = b.ids ? { a: v.k, b: 0, c: 0, d: v.k, e: v.x, f: v.y } : { a, b: 0, c: 0, d, e: at[0] - x * a, f: at[1] - y * d };
      const fill = show.layer.fills(m, v.w, v.h, v.dpr);
      fills += fill;
      const crisp = !b.free && !b.ids && show.layer.wantsCrisp(m, v.dpr);
      if (crisp) fxFills += fill;
      if (crisp && show.layer.crispAt(m, v.dpr)) show.layer.overCrisp(m, v.w, v.h, v.dpr);
      else if (far && fill > FAR_FROM && show.layer.hasFar) show.layer.overFar(m, v.w, v.h);
      else if (crisp && show.layer.hasFar) {
        // (Changed with the boards, say another artboard opened: its small picture now, sharp again in a moment.)
        show.layer.overFar(m, v.w, v.h);
        rough = true;
      } else show.layer.over(m, v.w, v.h, v.dpr, b.free ? null : show.box);
    });
    const none: [number, number, number, number] = [0, 0, 0, 0];
    this.papers.draw(papers, cssColor(this.look.grid) ?? none, cssColor(this.look.strong) ?? none, v.dpr, this.canvas.width, this.canvas.height);
    // (Told in the same frame: the picture in the page goes as this one comes.)
    const drawn = this.shows;
    if (now.size !== drawn.size || [...now].some((id) => !drawn.has(id))) {
      drawn.clear();
      now.forEach((id) => drawn.add(id));
      const ids = new Set(this.boards.map((b) => b.id));
      for (const id of this.shown.keys()) if (!ids.has(id)) this.shown.delete(id);
      listeners.forEach((l) => l());
    }
    // Another ink's drawings go once nothing shows them.
    if (this.old.length) {
      const used = new Set(this.shown.values());
      this.old = this.old.filter((c) => used.has(c) || void this.forget(c));
    }
    this.canvas.dataset.boards = String(now.size);
    this.filled = fills;
    if (!far) this.fxHeavy = fxFills > FILL_PX;
    this.soft = rough;
    return fills;
  }

  private filled = 0;
  /** The last frame has small pictures in it where sharp ones are due. */
  private soft = false;
  /** Most of what the last frame cost was effects, and it was a lot. */
  private fxHeavy = false;
  /** What's on the card (for tests). */
  get stats() {
    return {
      cuts: [...this.cuts.values()].filter((c) => c.layer).length,
      triangles: this.total(),
      runs: [...this.cuts.values()].reduce((n, c) => n + (c.layer?.calls ?? 0), 0),
      busy: !!this.work,
      fills: Math.round(this.filled / 1e6),
    };
  }

  dispose(lost = false) {
    this.lost = true;
    this.offFonts();
    if (!lost) {
      for (const c of [...this.cuts.values(), ...this.old]) {
        c.layer?.dispose();
        c.next?.dispose();
      }
      this.papers.dispose();
      this.base.dispose();
    }
    this.cuts.clear();
    this.shown.clear();
    this.shows.clear();
    painters.delete(this);
    listeners.forEach((l) => l());
  }
}
