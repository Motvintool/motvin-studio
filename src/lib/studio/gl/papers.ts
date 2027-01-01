import type { Part } from './boards';
import type { Card } from './card';

/**
 * The artboards' backgrounds and pixel grids, drawn under what's on the canvas already (so a drawing's blends never see
 * them, as in a picture of it), all in one call (through the card, see card.ts).
 */
export type Paper = {
  /** Device pixels from the top left: left, top, right, bottom. */
  box: Part;
  /** Background colour, see-through ones already put over the board's own. */
  color: [number, number, number];
  /** Device pixels between grid lines; 0 for no grid. */
  step: number;
};
type Rgba = [number, number, number, number];

export class Papers {
  private data = new Float32Array(0);
  constructor(private card: Card) {}

  /** `papers` from the bottom one to the top one; the grids' colours straight, `line` device pixels wide. */
  draw(papers: Paper[], grid: Rgba, strong: Rgba, line: number, w: number, h: number) {
    if (!papers.length) return;
    if (this.data.length < papers.length * 8) this.data = new Float32Array(papers.length * 16);
    // (Each goes under what's there, so the top one goes first.)
    for (let i = 0, o = 0; i < papers.length; i++, o += 8) {
      const p = papers[papers.length - 1 - i];
      this.data.set(p.box, o);
      this.data.set(p.color, o + 4);
      this.data[o + 7] = p.step;
    }
    const pre = (c: Rgba) => [c[0] * c[3], c[1] * c[3], c[2] * c[3], c[3]];
    const card = this.card;
    card.stencil('off');
    card.scissor(null);
    card.blend('under');
    card.papers.draw(this.data, papers.length, { size: [w, h], line, grid: pre(grid), strong: pre(strong) });
  }

  dispose() {
    // (The card owns the program; it goes with the card.)
  }
}
