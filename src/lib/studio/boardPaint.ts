import { deleteNodes, groupNodes, setAttrsOn, shapesWithin } from './edit';
import { defsOf } from './letterPaint';
import { exportSvg } from './share';
import { HOLDER_ATTR, appendToRootEdit, applyEdits, attr, escapeAttr, inherited, NAME_ATTR, parseSvg, viewBoxOf, type SvgDoc } from './svgDoc';
import { SIDE_ATTR } from './strokeSide';
import { fmt } from './pathData';
import { BORDER_ATTR, LIVE_ATTR, MADE_ATTR, refreshLive } from './warp';

/**
 * What the artboard's own Stroke and Effects (nothing picked) act on, like a Figma frame's panel: its Stroke is every
 * stroke in it, its effects are on everything together.
 */

/** The shapes with a stroke; with none, all of them (a style or variable gives them one). */
export function strokedShapes(doc: SvgDoc): number[] {
  const drawn = doc.shapes.filter((n) => n.tag !== 'image');
  const on = drawn.filter((n) => !['', 'none'].includes(inherited(doc, n, 'stroke') ?? ''));
  return (on.length ? on : drawn).map((n) => n.id);
}

/** The artboard's top-level layers. */
export const boardArt = (doc: SvgDoc): number[] => (doc.root?.children ?? []).filter((id) => doc.nodes[id]?.tag === 'g' || doc.shapes.some((n) => n.id === id));

/** Several top layers in one group named Effects, which takes the artboard's effects (one shadow, not one a layer). */
export function groupBoard(source: string): { source: string; ids: number[] } {
  const doc = parseSvg(source);
  const ids = boardArt(doc);
  const holder = doc.nodes.find((n) => n.parent === doc.root?.id && attr(n, HOLDER_ATTR) !== undefined);
  if (holder) return { source: attr(holder, LIVE_ATTR) === undefined ? setAttrsOn(source, [holder.id], { [LIVE_ATTR]: '' }) : source, ids: [holder.id] };
  // Nothing drawn yet: the effects wait on an empty group, and what's drawn next goes under them.
  if (ids.every((id) => attr(doc.nodes[id], BORDER_ATTR) !== undefined)) {
    const next = applyEdits(source, [appendToRootEdit(doc, `<g ${HOLDER_ATTR}="1" ${LIVE_ATTR}="" ${NAME_ATTR}="Effects"></g>`)!]);
    return { source: next, ids: [parseSvg(next).nodes.find((n) => attr(n, HOLDER_ATTR) !== undefined)!.id] };
  }
  if (ids.length < 2) {
    // One plain group takes them itself (also one whose effects were all taken off), so groups don't pile up.
    const g = doc.nodes[ids[0]];
    const plain = g?.tag === 'g' && [LIVE_ATTR, MADE_ATTR, 'data-mvs-bool', 'data-mvs-symbol', 'data-mvs-instance'].every((k) => attr(g, k) === undefined);
    return { source: plain ? setAttrsOn(source, ids, { [LIVE_ATTR]: '' }) : source, ids };
  }
  const grouped = groupNodes(source, ids);
  const d = parseSvg(grouped.source);
  const g = d.root?.children.map((id) => d.nodes[id]).find((n) => n?.tag === 'g' && grouped.select?.every((id) => shapesWithin(d, n).includes(id)));
  return g ? { source: setAttrsOn(grouped.source, [g.id], { [NAME_ATTR]: 'Effects', [LIVE_ATTR]: '', [HOLDER_ATTR]: '1' }), ids: [g.id] } : { source, ids };
}

/** A stroke for an artboard with nothing drawn in it, like a Figma frame's: a line just inside its edge. */
export function withBorder(source: string): string {
  const doc = parseSvg(source);
  if (strokedShapes(doc).length) return source;
  const [x, y, w, h] = viewBoxOf(doc);
  const wide = Math.max(w / 24 / 2, 0);
  const rect = `<rect x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" fill="none" stroke="currentColor" stroke-width="${fmt(wide)}" ${SIDE_ATTR}="inside" ${BORDER_ATTR}="1" ${NAME_ATTR}="Border"/>`;
  return refreshLive(applyEdits(source, [appendToRootEdit(doc, rect)!]));
}
/** Its stroke taken off: the line goes. */
export function withoutBorder(source: string): string {
  const doc = parseSvg(source);
  const gone = doc.nodes.filter((n) => attr(n, BORDER_ATTR) !== undefined && ['', 'none'].includes(inherited(doc, n, 'stroke') ?? ''));
  return gone.length
    ? deleteNodes(
        source,
        gone.map((n) => n.id),
      )
    : source;
}

/**
 * An artboard's gradient, pattern or picture as markup for the page: cleaned like an export (allowed elements only),
 * under ids of its own so nothing else on the page answers to them.
 */
export function boardPicture(doc: SvgDoc, paint: string): string {
  const [x, y, w, h] = viewBoxOf(doc);
  const bare = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="${x} ${y} ${w} ${h}"><defs>${defsOf(doc, paint)}</defs><rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${escapeAttr(paint)}" stroke="none"/></svg>`;
  return exportSvg(parseSvg(bare))
    .replace(/^<svg[^>]*>|<\/svg>\s*$/g, '')
    .replace(/(\sid="|url\(#|href="#)([\w-]+)/g, '$1mvs-board-$2');
}
