/**
 * One way to talk to the graphics card, with two backends behind it: WebGPU, tried first, and WebGL 2, the fallback
 * (also taken over mid-session if the WebGPU device is lost). The drawing logic (ArtLayer, FxPass, Papers,
 * HandleLayer) is written once against this; each backend only turns these calls into its own.
 *
 * Conventions are WebGL's, whichever backend runs: device pixels count from the canvas's bottom left, and a picture
 * on the card has its first row at the bottom. (The WebGPU backend turns its pictures over as it draws into them, so
 * the same numbers mean the same thing on both.)
 *
 * The numbers the shaders share live here too (paint kinds, effect modes, dot styles), so the GLSL and the WGSL are
 * written from one source for them.
 */
import type { Rect } from './fxPass';

export type Backend = 'webgpu' | 'webgl2';

/** How what's drawn lands over what's there: not at all (written), over it (premultiplied), or under it. */
export type Blend = 'off' | 'over' | 'under';

/**
 * The stencil's part in a draw: off; counting windings (front faces up, back faces down, wrapping); inverting
 * (even-odd); drawing where it's 0 and marking (a see-through stroke, a stroke outside its shape); drawing where it
 * isn't 0 and wiping (a fill by its rule, a stroke inside its shape); wiping wherever drawn.
 */
export type Stencil = 'off' | 'count' | 'invert' | 'eq0incr' | 'ne0zero' | 'zero';

/** A picture on the card (RGBA, 8 bits a channel), `w` × `h` texels. The backend keeps its own handle on it. */
export interface Texture {
  readonly w: number;
  readonly h: number;
}

/**
 * A picture that can be drawn into: `ox`, `oy` the device pixel (from the canvas's bottom left) of its first texel,
 * `s` its scale, `vw` × `vh` the device pixels it covers (it may lie past the canvas: the tiles round the screen do).
 * A smooth-edged one (`msaa`) has no texture to read till it's resolved.
 */
export interface Target {
  readonly tex: Texture | null;
  readonly tw: number;
  readonly th: number;
  readonly msaa: boolean;
  readonly stencil: boolean;
  ox: number;
  oy: number;
  s: number;
  vw: number;
  vh: number;
  busy: boolean;
}

/** A drawing's vertices on the card (see ArtProgram.mesh); the backend keeps its own handle. */
export interface Mesh {
  readonly n: number;
}

/** Paint kinds per point (a_paint.x; a gradient's spread adds 10 × 0/1/2). */
export const KIND = { color: 0, linear: 1, radial: 2, image: 3 } as const;

/**
 * The effects passes' modes: 0 copy (× alpha), 1 blur along dir, 2 grow (alpha > 0) or shrink the alpha, 3 glow,
 * 4 drop shadow, 5 inner shadow, 6 noise, 7 texture, 8 mask, 9 blend, 10 colour matrix, 11 flat colour, 12 mix two
 * pictures along a line, 13 a glass's rim.
 */
export const FX = {
  copy: 0,
  blur: 1,
  morph: 2,
  glow: 3,
  shadow: 4,
  inner: 5,
  noise: 6,
  texture: 7,
  mask: 8,
  blend: 9,
  matrix: 10,
  flat: 11,
  mix: 12,
  rim: 13,
} as const;

/** CSS blend modes as the shaders number them (normal is 0). */
export const BLEND_MODES: Record<string, number> = {
  multiply: 1,
  screen: 2,
  overlay: 3,
  darken: 4,
  lighten: 5,
  'color-dodge': 6,
  'color-burn': 7,
  'hard-light': 8,
  'soft-light': 9,
  difference: 10,
  exclusion: 11,
  hue: 12,
  saturation: 13,
  color: 14,
  luminosity: 15,
};

/** The turbulence table's width (see fxPass's turbulenceTable): 2 × 256 + 2 entries a row, three rows. */
export const NOISE_W = 514;

/** What the shapes' program is told. `view` and `glide` are 3 × 3 matrices by columns. */
export type ArtUniforms = {
  view?: number[];
  glide?: number[];
  tile?: [number, number, number, number];
  rows?: number;
  fit?: Float32Array | number[];
};

/** The shapes' program: every shape's triangles, drawn in runs with a paint per point. */
export interface ArtProgram {
  /**
   * A drawing's vertices on the card, in fresh buffers (filling ones the card is still drawing from made it wait):
   * places, colours, paints (empty when every point is a flat colour) and anchors (empty when they're the points
   * themselves). A `guest` (a drawing beside another, see ArtLayer.beside) never slides, so it keeps neither.
   */
  mesh(data: { n: number; pos: Float32Array; col: Uint8Array; pnt: Float32Array; anc: Float32Array }, guest: boolean): Mesh;
  /** Which points slide (1) or stay (0), one word each; null: none. */
  glide(mesh: Mesh, flags: Uint32Array | null): void;
  /** The mesh's gradients: `rows` strips of 256 colours, and each strip's focal point (x, y, radius, 1) or (0, 0, 0, 0). */
  gradients(mesh: Mesh, strips: Uint8Array, rows: number, focals: Float32Array): void;
  deleteMesh(mesh: Mesh): void;
  /** Makes it the program drawing, with `mesh` and its gradients. */
  use(mesh: Mesh): void;
  set(u: ArtUniforms): void;
  /** The picture the next runs paint with (`sharp`: pixel for pixel, else smoothed with mipmaps). */
  image(tex: Texture | null, sharp: boolean): void;
  draw(first: number, count: number): void;
}

/** A kept picture (a texture) drawn as a quad: six points of x, y, u, v. */
export interface KeptProgram {
  use(): void;
  set(view: number[]): void;
  texture(tex: Texture): void;
  quad(points: Float32Array): void;
}

export type FxUniforms = {
  mode?: number;
  dir?: [number, number];
  taps?: number;
  sigma?: number;
  color?: [number, number, number, number];
  off?: [number, number];
  alpha?: number;
  ux?: [number, number, number];
  uy?: [number, number, number];
  fwd?: [number, number, number, number];
  freq?: number;
  oct?: number;
  clip?: number;
  blend?: number;
  /** 4 × 4 by columns, and the constant column. */
  m4?: number[];
  k4?: [number, number, number, number];
};

/** The effects program: one pass over a box of device pixels, reading up to three pictures. */
export interface FxProgram {
  /** Makes it the program drawing into a picture covering `rect` (ox, oy, vw, vh), with no pictures bound. */
  use(rect: [number, number, number, number]): void;
  set(u: FxUniforms): void;
  /** `a` is the picture so far, `b` a blurred alpha or a mask, `s` the layer as drawn. */
  source(name: 'a' | 'b' | 's', t: Target): void;
  /** The turbulence table to read (uploaded once per seed). */
  noise(seed: number, table: () => Float32Array): void;
  /** Draws the box `r` (device pixels) with the uniforms set. */
  quad(r: Rect): void;
  /**
   * A one-way blur, `src` → `out` (both at the same place and scale), `taps` texels each way with deviation `sigma`
   * texels, over `w` × `h` texels — on a compute shader, where the card has one (WebGPU). Null where it hasn't: the
   * blur then goes through `quad` with mode 1.
   */
  readonly blur: ((src: Target, out: Target, dir: [number, number], taps: number, sigma: number, w: number, h: number) => void) | null;
}

/** The artboards' backgrounds and grids, all at once (see Papers). */
export interface PapersProgram {
  /** `count` boxes of 8 floats (left, top, right, bottom, r, g, b, grid step), with the canvas's size and the grid's look. */
  draw(data: Float32Array, count: number, u: { size: [number, number]; line: number; grid: number[]; strong: number[] }): void;
}

/** Point-editing dots and handle lines, all at once (see HandleLayer). */
export interface HandlesProgram {
  /** The dots (DOT_FLOATS each) and lines (LINE_FLOATS each) to draw, uploaded once till they change. */
  data(dots: Float32Array, lines: Float32Array): void;
  lines(count: number, u: { m: Float32Array; view: [number, number]; color: number[]; dpr: number }): void;
  dots(count: number, u: { m: Float32Array; view: [number, number]; scale: number; fill: number[]; stroke: number[]; sw: number[] }): void;
}

export interface Card {
  readonly backend: Backend;
  readonly canvas: HTMLCanvasElement;
  /** The biggest picture side the card takes. */
  readonly max: number;
  /** Samples a pixel in smooth-edged pictures. */
  readonly samples: number;
  readonly art: ArtProgram;
  readonly kept: KeptProgram;
  readonly fx: FxProgram;
  readonly papers: PapersProgram;
  readonly handles: HandlesProgram;

  /**
   * Starts on the canvas, `pw` × `ph` device pixels (sized to that), bound and viewed whole. `once`: all of it is drawn
   * in one go, with nothing drawn into another picture between, so its samples needn't be saved (90 MB a frame on a big screen).
   */
  begin(pw: number, ph: number, once?: boolean): void;
  /** Ends a frame: what's drawn goes to the card (WebGPU submits here; WebGL has sent it already). */
  end(): void;

  /** A picture to draw into, `tw` × `th` texels: smooth-edged (`msaa`, with a stencil) or plain (with one if `stencil`). */
  target(tw: number, th: number, msaa: boolean, stencil: boolean): Target;
  deleteTarget(t: Target): void;
  /** Draws into `t` (null: the canvas), viewed over what it covers (`vw` × `vh` at scale `s`; the canvas whole). */
  bind(t: Target | null): void;
  /** Empties what's bound (within the scissor box when one is set): colour, stencil or both. */
  clear(color: boolean, stencil: boolean): void;
  /** Keeps drawing inside a box of what's bound (its device pixels from its bottom left); null: everywhere. */
  scissor(r: Rect | null): void;
  /** Keeps everything drawn on the canvas itself inside a box, on top of any scissor; null: no limit. */
  limit(r: Rect | null): void;
  blend(b: Blend): void;
  stencil(s: Stencil): void;
  /** Whether draws change the colours (off: only the stencil). */
  colorWrite(on: boolean): void;

  /** The smooth-edged `src` as plain texels into `dst`: `w` × `h` from both pictures' first texel. */
  resolve(src: Target, dst: Target, w: number, h: number): void;
  /** Texels `sx`, `sy` (`w` × `h`) of `from` (plain, or smooth-edged and resolved) into `into` at `dx`, `dy`. */
  copy(from: Target, sx: number, sy: number, w: number, h: number, into: Target, dx: number, dy: number): void;
  /** The canvas's pixels from `sx`, `sy` (bottom left, `w` × `h`) into `into`'s texels at `dx`, `dy`. */
  copyCanvas(into: Texture, dx: number, dy: number, sx: number, sy: number, w: number, h: number): void;

  /** An empty (or filled, with `data` rows from the bottom) picture, read smoothed or by the texel. */
  texture(w: number, h: number, filter: 'linear' | 'nearest', data?: Uint8Array): Texture;
  /** A picture from an image, premultiplied, with mipmaps. */
  image(src: TexImageSource, w: number, h: number): Texture;
  deleteTexture(t: Texture): void;

  dispose(): void;
}

export type CardOptions = {
  /** Smooth edges (several samples a pixel) and a stencil on the canvas. */
  msaa: boolean;
  stencil: boolean;
};
