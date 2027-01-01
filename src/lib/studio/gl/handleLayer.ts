/**
 * Point editing on the graphics card, like Figma: every point's dot and every curve handle's line drawn by the card in
 * one go, instead of one page element each (a traced logo's 12,000 dots made the browser restyle and repaint them all
 * on every change). The look matches the SVG handles: white dots ringed in the accent, small grey dots on shapes that
 * aren't picked, the held point filled, dashed handle lines.
 */
import type { Card } from './card';
import { createCard } from './createCard';

/** How a dot is drawn. */
export const DOT = { dim: 0, point: 1, control: 2, active: 3, hover: 4, ring: 5, dimHover: 6 } as const;
/** How a handle line is drawn. */
export const LINE = { dashed: 0, active: 1, thin: 2 } as const;

/** Floats per dot: x, y, radius (drawing units), style. */
export const DOT_FLOATS = 4;
/** Floats per line: x1, y1, x2, y2, style. */
export const LINE_FLOATS = 5;

type RGBA = [number, number, number, number];
export type HandleColors = { line: RGBA; accent: RGBA; white: RGBA; tint: RGBA; surface: RGBA };

/** Drawing units to CSS pixels on the canvas: x' = a·x + c·y + e, y' = b·x + d·y + f (a DOMMatrix's 2D part). */
export type Matrix = { a: number; b: number; c: number; d: number; e: number; f: number };

export class HandleLayer {
  private dots = 0;
  private lines = 0;
  private colors: HandleColors = {
    line: [0.55, 0.57, 0.62, 1],
    accent: [0.49, 0.36, 1, 1],
    white: [1, 1, 1, 1],
    tint: [0.88, 0.85, 1, 1],
    surface: [0.12, 0.12, 0.13, 1],
  };

  /** A layer on this canvas, or null where the browser has no card (the SVG handles are used then). */
  static create(canvas: HTMLCanvasElement): HandleLayer | null {
    const card = createCard(canvas, { msaa: false, stencil: false });
    if (!card) return null;
    try {
      return new HandleLayer(card);
    } catch {
      return null;
    }
  }

  private constructor(readonly card: Card) {
    // (The programs are made now, so a card that can't run them is known at once.)
    void card.handles;
  }

  setColors(colors: HandleColors) {
    this.colors = colors;
  }

  /** How many handle lines there are (for tests). */
  get lineCount() {
    return this.lines;
  }

  /** The dots (DOT_FLOATS each, drawn in order, so later ones are on top) and handle lines (LINE_FLOATS each). */
  setData(dots: Float32Array, lines: Float32Array) {
    this.card.handles.data(dots, lines);
    this.dots = dots.length / DOT_FLOATS;
    this.lines = lines.length / LINE_FLOATS;
  }

  /**
   * Draws everything: `m` maps drawing units to CSS pixels of a canvas `w` × `h` CSS pixels at `dpr`. `sizeScale` is
   * how many CSS pixels a drawing unit of dot size is (the dots keep their size on screen while a zoom settles).
   */
  draw(m: Matrix, w: number, h: number, dpr: number, visible = true, sizeScale = Math.hypot(m.a, m.b)) {
    const card = this.card;
    const pw = Math.max(1, Math.round(w * dpr));
    const ph = Math.max(1, Math.round(h * dpr));
    card.begin(pw, ph);
    card.scissor(null);
    card.clear(true, false);
    if (visible && (this.dots || this.lines)) {
      card.blend('over');
      card.stencil('off');
      // Drawn in device pixels: the matrix and the view are scaled by dpr, so sizes stay in CSS pixels on screen.
      const mat = new Float32Array([m.a * dpr, m.b * dpr, 0, m.c * dpr, m.d * dpr, 0, m.e * dpr, m.f * dpr, 1]);
      const scale = sizeScale * dpr;
      const { line, accent, white, tint, surface } = this.colors;
      const clear: RGBA = [0, 0, 0, 0];
      const ring: RGBA = [accent[0], accent[1], accent[2], 0.18];
      if (this.lines) card.handles.lines(this.lines, { m: mat, view: [pw, ph], color: accent, dpr });
      if (this.dots) {
        // dim, point, control, active, hover, ring, dimHover — as the CSS for .mvs-handle.
        const fills: RGBA[] = [line, white, white, accent, tint, ring, accent];
        const strokes: RGBA[] = [clear, accent, accent, surface, accent, clear, clear];
        const widths = [0, 1.5, 1.5, 1.5, 2.5, 0, 0].map((x) => x * dpr);
        card.handles.dots(this.dots, { m: mat, view: [pw, ph], scale, fill: fills.flat(), stroke: strokes.flat(), sw: widths });
      }
    }
    card.end();
  }

  dispose() {
    this.card.dispose();
    // The context isn't thrown away: the same canvas may start a layer again (React runs effects twice in dev), and a
    // thrown-away context can't draw again. The browser frees it with its canvas.
  }
}
