import {
  appendToRootEdit,
  applyEdits,
  attr,
  escapeAttr,
  gradientRef,
  inherited,
  num,
  paintAttrOf,
  parseSvg,
  removeAttrEdit,
  removeNodeEdit,
  setAttrEdit,
  SHAPE_TAGS,
  type SvgDoc,
  type SvgNode,
  type TextEdit,
  viewBoxOf,
  innerEdit,
  insertEdit,
  replaceNodeEdit,
} from './svgDoc';

/**
 * Several fills (or strokes) on one shape, like Figma's lists: the shape's fill points at a one-tile pattern
 * (`mvs-fills-N`) holding stacked 1×1 rects, bottom first, each with its own colour (or gradient) and opacity.
 * Strokes work the same (`mvs-strokes-N`), all at the shape's one stroke width like Figma's, but the pattern is in
 * the icon's own units around the artwork: a straight line has no area for a bounding-box pattern.
 * One left turns back into a plain fill (or stroke).
 */

export type Paint = 'fill' | 'stroke';

/** `blend`: its blend mode with what's under it ('' for normal). */
export type FillLayer = { id: number; fill: string; opacity: number; hidden: boolean; blend: string };

/** Where a shape's single fill (or stroke) keeps its own blend mode; a fill in a stack has it as its style. */
export const BLEND_ATTR: Record<Paint, string> = { fill: 'data-mvs-fill-blend', stroke: 'data-mvs-stroke-blend' };
const blendStyle = (n: SvgNode) => /mix-blend-mode:\s*([a-z-]+)/.exec(attr(n, 'style') ?? '')?.[1] ?? '';

const PREFIX: Record<Paint, string> = { fill: 'mvs-fills-', stroke: 'mvs-strokes-' };
// Like Figma's: a new fill is black at 20%, a new stroke solid black.
const NEW_LAYER: Record<Paint, { fill: string; opacity: number }> = { fill: { fill: '#000000', opacity: 0.2 }, stroke: { fill: '#000000', opacity: 1 } };

/** Whether an id is a fill-layer pattern's (Colours lists those colours as fills). */
export const isFillLayers = (id: string | undefined) => !!id?.startsWith(PREFIX.fill);

/** Where a node keeps this paint: the artboard's Fill is its note, every shape's its own attribute. */
const keyOf = (node: SvgNode, prop: Paint) => (prop === 'fill' ? paintAttrOf(node) : prop);

function patternOf(doc: SvgDoc, node: SvgNode | undefined, prop: Paint): SvgNode | undefined {
  const ref = gradientRef(node ? attr(node, keyOf(node, prop)) : undefined);
  if (!ref?.startsWith(PREFIX[prop])) return undefined;
  // (The one behind its copies per variable mode: that's the one to change.)
  const at = (id: string) => doc.nodes.find((n) => n.tag === 'pattern' && attr(n, 'id') === id);
  return at(ref.replace(/-vm-[0-9a-z]+$/, '')) ?? at(ref);
}

/** The shape's fill layers, bottom first; null when it has a single plain fill. */
export function fillLayers(doc: SvgDoc, node: SvgNode | undefined, prop: Paint = 'fill'): FillLayer[] | null {
  const p = patternOf(doc, node, prop);
  if (!p) return null;
  return p.children
    .map((c) => doc.nodes[c])
    .filter((c) => c.tag === 'rect')
    .map((c) => {
      const o = parseFloat(attr(c, 'fill-opacity') ?? '1');
      return { id: c.id, fill: attr(c, 'fill') ?? '#000000', opacity: Number.isFinite(o) ? o : 1, hidden: attr(c, 'opacity') === '0', blend: blendStyle(c) };
    });
}

type Box = [number, number, number, number];
const layerMarkup = (l: { fill: string; opacity: number; blend?: string; var?: string }, box: Box = [0, 0, 1, 1]) =>
  `<rect${box[0] || box[1] ? ` x="${box[0]}" y="${box[1]}"` : ''} width="${box[2]}" height="${box[3]}" stroke="none" fill="${escapeAttr(l.fill)}"${l.opacity < 1 ? ` fill-opacity="${+l.opacity.toFixed(3)}"` : ''}${l.blend ? ` style="mix-blend-mode:${l.blend}"` : ''}${l.var ? ` data-mvs-fill-var="${escapeAttr(l.var)}"` : ''} />`;

/** Puts markup in a <defs> at the very end of the file (made if needed), so no shape's id moves. */
function defsAtEnd(doc: SvgDoc, markup: string): TextEdit | null {
  const root = doc.root;
  if (!root) return null;
  const last = root.children.length ? doc.nodes[root.children[root.children.length - 1]] : null;
  if (last?.tag === 'defs' && !last.selfClosing && attr(last, 'data-mvs-made') === undefined) return insertEdit(last, 'inside', markup);
  return appendToRootEdit(doc, `<defs>${markup}</defs>`);
}

/** Adds a fill on top (black at 20%, like Figma's). A plain fill becomes the bottom layer. */
export function addFillLayer(source: string, id: number, prop: Paint = 'fill'): string {
  const doc = parseSvg(source);
  const node = doc.nodes[id];
  const isRoot = node === doc.root && prop === 'fill';
  if (!node || !(SHAPE_TAGS.has(node.tag) || isRoot)) return source;
  const key = keyOf(node, prop);
  const p = patternOf(doc, node, prop);
  if (p) {
    const first = doc.nodes[p.children[0]];
    const box: Box | undefined = first ? [num(first, 'x'), num(first, 'y'), num(first, 'width', 1), num(first, 'height', 1)] : undefined;
    const close = source.lastIndexOf('</pattern>', p.end - 1);
    return applyEdits(source, [{ start: close, end: close, text: layerMarkup(NEW_LAYER[prop], box) }]);
  }
  const paint = isRoot ? (attr(node, key) ?? 'none') : (inherited(doc, node, prop) ?? (prop === 'fill' ? 'currentColor' : 'none'));
  // (The artboard's fill-opacity would be every shape's: its Fill has none of its own.)
  const op = isRoot ? 1 : parseFloat(attr(node, `${prop}-opacity`) ?? '1');
  const base = paint === 'none' ? [] : [{ fill: paint, opacity: Number.isFinite(op) ? op : 1, blend: attr(node, BLEND_ATTR[prop]) }];
  const used = new Set(doc.nodes.map((n) => attr(n, 'id')));
  let k = 1;
  while (used.has(`${PREFIX[prop]}${k}`)) k++;
  const pid = `${PREFIX[prop]}${k}`;
  let open = `<pattern id="${pid}" patternContentUnits="objectBoundingBox" width="1" height="1">`;
  let box: Box | undefined;
  if (prop === 'stroke') {
    // Well past the artwork on every side, so a stroke anywhere in it (even moved or grown a lot) stays covered.
    const [vx, vy, vw, vh] = viewBoxOf(doc);
    const m = Math.max(vw, vh) * 4;
    box = [vx - m, vy - m, vw + 2 * m, vh + 2 * m].map((v) => +v.toFixed(2)) as Box;
    open = `<pattern id="${pid}" patternUnits="userSpaceOnUse" x="${box[0]}" y="${box[1]}" width="${box[2]}" height="${box[3]}">`;
  }
  const markup = `${open}${[...base, NEW_LAYER[prop]].map((l) => layerMarkup(l, box)).join('')}</pattern>`;
  const defs = defsAtEnd(doc, markup);
  if (!defs) return source;
  const edits: TextEdit[] = [defs, setAttrEdit(node, key, `url(#${pid})`)];
  for (const k of [isRoot ? '' : `${prop}-opacity`, BLEND_ATTR[prop]]) {
    const drop = k ? removeAttrEdit(source, node, k) : null;
    if (drop) edits.push(drop);
  }
  return applyEdits(source, edits);
}

/**
 * A shape's one stroke as a stack of one, so it can hold a picture: a picture needs a box to sit in, which a line has
 * none of (see syncFillBoxes).
 */
export function stackStroke(source: string, id: number): string {
  const doc = parseSvg(source);
  const node = doc.nodes[id];
  if (!node || patternOf(doc, node, 'stroke')) return source;
  const none = (inherited(doc, node, 'stroke') ?? 'none') === 'none';
  const two = addFillLayer(none ? applyEdits(source, [setAttrEdit(node, 'stroke', '#000000')]) : source, id, 'stroke');
  const after = parseSvg(two);
  const top = fillLayers(after, after.nodes[id], 'stroke')?.at(-1);
  if (!top) return source;
  const n = after.nodes[top.id];
  return applyEdits(two, [replaceNodeEdit(n, '')]);
}

/**
 * Gives a shape exactly these fill layers, bottom first (a colour style with several fills, like Figma's): its own
 * stack is replaced, or one is made. A single layer becomes a plain fill.
 */
export function setFillLayers(source: string, id: number, layers: { fill: string; opacity: number; hidden?: boolean; var?: string }[]): string {
  const doc = parseSvg(source);
  const node = doc.nodes[id];
  const isRoot = !!node && node === doc.root;
  if (!node || !(SHAPE_TAGS.has(node.tag) || isRoot) || !layers.length) return source;
  // The artboard's one plain colour is its note, see-through or not; anything else of it is a stack.
  if (isRoot && layers.length === 1 && flatColour(layers[0])) return applyEdits(source, [setAttrEdit(node, paintAttrOf(node), flatColour(layers[0])!)]);
  const one = (l: { fill: string; opacity: number; hidden?: boolean; var?: string }, box?: Box) => {
    const m = layerMarkup(l, box);
    return l.hidden ? m.replace(' />', ' opacity="0" />') : m;
  };
  const p = patternOf(doc, node, 'fill');
  if (layers.length === 1 && !p && !isRoot) {
    const [l] = layers;
    const edits: TextEdit[] = [setAttrEdit(node, 'fill', l.fill)];
    if (l.var) edits.push(setAttrEdit(node, 'data-mvs-fill-var', l.var));
    if (l.hidden || l.opacity < 1) edits.push(setAttrEdit(node, 'fill-opacity', l.hidden ? '0' : String(+l.opacity.toFixed(3))));
    else {
      const e = removeAttrEdit(source, node, 'fill-opacity');
      if (e) edits.push(e);
    }
    return applyEdits(source, edits);
  }
  if (p) {
    const first = doc.nodes[p.children[0]];
    const box: Box | undefined = first ? [num(first, 'x'), num(first, 'y'), num(first, 'width', 1), num(first, 'height', 1)] : undefined;
    return applyEdits(source, [innerEdit(p, layers.map((l) => one(l, box)).join(''))]);
  }
  const used = new Set(doc.nodes.map((n) => attr(n, 'id')));
  let k = 1;
  while (used.has(`${PREFIX.fill}${k}`)) k++;
  const pid = `${PREFIX.fill}${k}`;
  const defs = defsAtEnd(
    doc,
    `<pattern id="${pid}" patternContentUnits="objectBoundingBox" width="1" height="1">${layers.map((l) => one(l)).join('')}</pattern>`,
  );
  if (!defs) return source;
  const edits: TextEdit[] = [defs, setAttrEdit(node, paintAttrOf(node), `url(#${pid})`)];
  const drop = isRoot ? null : removeAttrEdit(source, node, 'fill-opacity');
  if (drop) edits.push(drop);
  return applyEdits(source, edits);
}

/** Changes one layer's colour or opacity (layer = the rect's node id). */
export function setFillLayer(source: string, layerId: number, change: { fill?: string; opacity?: number; hidden?: boolean; blend?: string }): string {
  const doc = parseSvg(source);
  const n = doc.nodes[layerId];
  if (!n || n.tag !== 'rect') return source;
  const edits: TextEdit[] = [];
  if (change.fill !== undefined) edits.push(setAttrEdit(n, 'fill', change.fill));
  if (change.opacity !== undefined) {
    if (change.opacity >= 1) {
      const e = removeAttrEdit(source, n, 'fill-opacity');
      if (e) edits.push(e);
    } else edits.push(setAttrEdit(n, 'fill-opacity', String(+Math.max(0, change.opacity).toFixed(3))));
  }
  if (change.blend !== undefined) {
    const e = change.blend && change.blend !== 'normal' ? setAttrEdit(n, 'style', `mix-blend-mode:${change.blend}`) : removeAttrEdit(source, n, 'style');
    if (e) edits.push(e);
  }
  if (change.hidden !== undefined) {
    // The eye hides a layer without losing its opacity.
    const e = change.hidden ? setAttrEdit(n, 'opacity', '0') : removeAttrEdit(source, n, 'opacity');
    if (e) edits.push(e);
  }
  return applyEdits(source, edits);
}

/** Removes one layer; with one left, the shape gets it back as a plain fill and the pattern goes. */
export function removeFillLayer(source: string, shapeId: number, layerId: number, prop: Paint = 'fill'): string {
  const doc = parseSvg(source);
  const node = doc.nodes[shapeId];
  const layers = fillLayers(doc, node, prop);
  const p = patternOf(doc, node, prop);
  if (!node || !layers || !p) return source;
  const rest = layers.filter((l) => l.id !== layerId);
  // (A stroke's picture stays in its stack: on the line itself it would have no box.)
  if (rest.length > 1 || (prop === 'stroke' && rest[0]?.fill.includes('#mvs-img-'))) {
    const n = doc.nodes[layerId];
    return applyEdits(source, [replaceNodeEdit(n, '')]);
  }
  const keep = rest[0];
  const key = keyOf(node, prop);
  // The artboard's last fill goes back to its note only when that can hold it (a gradient, a hidden one… stays a stack).
  if (key !== prop && keep) return flatBoard(applyEdits(source, [replaceNodeEdit(doc.nodes[layerId], '')]));
  // (The artboard has no Fill left: its note goes.)
  const edits: TextEdit[] = [
    key !== prop ? (removeAttrEdit(source, node, key) ?? setAttrEdit(node, key, 'none')) : setAttrEdit(node, key, keep ? keep.fill : 'none'),
  ];
  if (keep?.hidden) edits.push(setAttrEdit(node, `${prop}-opacity`, '0'));
  else if (keep && keep.opacity < 1) edits.push(setAttrEdit(node, `${prop}-opacity`, String(keep.opacity)));
  if (keep?.blend) edits.push(setAttrEdit(node, BLEND_ATTR[prop], keep.blend));
  // Only this pattern goes (and its <defs> if that empties), so no other node's id moves.
  const defs = p.parent !== null ? doc.nodes[p.parent] : undefined;
  const alone = defs?.tag === 'defs' && defs.children.length === 1;
  edits.push(alone && defs ? removeNodeEdit(source, defs) : replaceNodeEdit(p, ''));
  return applyEdits(source, edits);
}

/** Moves a layer up (+1) or down (-1) the stack. */
export function moveFillLayer(source: string, layerId: number, by: 1 | -1): string {
  const doc = parseSvg(source);
  const n = doc.nodes[layerId];
  const p = n?.parent !== null && n ? doc.nodes[n.parent] : undefined;
  if (!n || !p) return source;
  const sibs = p.children.map((c) => doc.nodes[c]).filter((c) => c.tag === 'rect');
  const i = sibs.indexOf(n);
  const other = sibs[i + by];
  if (!other) return source;
  const [a, b] = by > 0 ? [n, other] : [other, n];
  const ta = source.slice(a.start, a.end);
  const tb = source.slice(b.start, b.end);
  return applyEdits(source, [replaceNodeEdit(a, tb), replaceNodeEdit(b, ta)]);
}

/** Moves a fill to a place in its stack (0: the bottom one). */
export function moveFillTo(source: string, layerId: number, to: number): string {
  const doc = parseSvg(source);
  const n = doc.nodes[layerId];
  const p = n && n.parent !== null ? doc.nodes[n.parent] : undefined;
  if (!n || p?.tag !== 'pattern') return source;
  const from = p.children.indexOf(layerId);
  const order = p.children.filter((c) => c !== layerId);
  order.splice(Math.max(0, Math.min(to, order.length)), 0, layerId);
  if (from < 0 || order[from] === layerId) return source;
  const text = order.map((c) => source.slice(doc.nodes[c].start, doc.nodes[c].end)).join('');
  return applyEdits(source, [{ start: p.openEnd, end: p.closeStart, text }]);
}

/* ------------------------------------------------------ the artboard's Fill */

const FILL_VAR = 'data-mvs-fill-var';
const FILL_STYLE = 'data-mvs-fill-style';

/** The artboard itself: its Fill is a note (every shape would inherit a `fill` on the <svg>). */
export const isBoard = (n: SvgNode | undefined) => !!n && n.parent === null && n.tag === 'svg';

/** A colour and its opacity as the one colour the artboard's note holds ("#rrggbbaa" when see-through), or null. */
function flatColour(l: { fill: string; opacity: number; hidden?: boolean; blend?: string }): string | null {
  if (l.hidden || l.blend || !/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(l.fill)) return null;
  const hex = l.fill.length === 4 ? `#${[...l.fill.slice(1)].map((c) => c + c).join('')}` : l.fill;
  const a = Math.round(Math.max(0, Math.min(1, l.opacity)) * 255);
  return a === 255 ? hex : hex + a.toString(16).padStart(2, '0');
}

/** The artboard's fills, bottom first, its one plain colour (or picture) too, which has no node of its own (id -1). */
export function boardLayers(doc: SvgDoc): FillLayer[] {
  const stack = fillLayers(doc, doc.root ?? undefined);
  if (stack) return stack;
  const v = doc.root ? attr(doc.root, paintAttrOf(doc.root))?.trim() : undefined;
  if (!v || v === 'none') return [];
  const see = /^(#[0-9a-f]{6})([0-9a-f]{2})$/i.exec(v);
  return [{ id: -1, fill: see ? see[1] : v, opacity: see ? Math.round((parseInt(see[2], 16) / 255) * 100) / 100 : 1, hidden: false, blend: '' }];
}

/** The artboard's one colour (or picture) as a stack of one, so it can be a gradient, hidden, blended… */
export function stackBoard(source: string): string {
  const doc = parseSvg(source);
  const root = doc.root;
  const [l] = boardLayers(doc);
  if (!root || !l || l.id >= 0) return source;
  // (Always made as a stack: the note could hold this one.)
  const made = addFillLayer(applyEdits(source, [setAttrEdit(root, paintAttrOf(root), l.fill)]), root.id);
  const after = parseSvg(made);
  const [own, added] = boardLayers(after);
  if (!added) return source;
  // Its variable goes with it: it's the colour's, not the whole stack's.
  const bound = attr(root, FILL_VAR);
  const out = applyEdits(made, [
    replaceNodeEdit(after.nodes[added.id], ''),
    ...(bound ? [setAttrEdit(after.nodes[own.id], FILL_VAR, bound)] : []),
    ...(l.opacity < 1 ? [setAttrEdit(after.nodes[own.id], 'fill-opacity', String(l.opacity))] : []),
  ]);
  return bound ? applyEdits(out, [removeAttrEdit(out, parseSvg(out).root!, FILL_VAR)!]) : out;
}

/** The pattern (and its <defs> if that empties) an artboard's stack is in. */
function dropStack(source: string, doc: SvgDoc): TextEdit[] {
  const p = patternOf(doc, doc.root ?? undefined, 'fill');
  if (!p) return [];
  const defs = p.parent !== null ? doc.nodes[p.parent] : undefined;
  return [defs?.tag === 'defs' && defs.children.length === 1 ? removeNodeEdit(source, defs) : replaceNodeEdit(p, '')];
}

/** A stack of one the note can hold (a plain colour, a whole picture) back in the note. */
export function flatBoard(source: string): string {
  const doc = parseSvg(source);
  const root = doc.root;
  const layers = fillLayers(doc, root ?? undefined);
  if (!root || layers?.length !== 1) return source;
  const [l] = layers;
  const picture = l.fill.startsWith('url(#mvs-img-') && l.opacity >= 1 && !l.hidden && !l.blend;
  const flat = picture ? l.fill : flatColour(l);
  if (!flat) return source;
  const bound = attr(doc.nodes[l.id], FILL_VAR);
  return applyEdits(source, [setAttrEdit(root, paintAttrOf(root), flat), ...(bound ? [setAttrEdit(root, FILL_VAR, bound)] : []), ...dropStack(source, doc)]);
}

/** The artboard with no Fill (and none of its links). */
export function emptyBoard(source: string): string {
  const doc = parseSvg(source);
  const root = doc.root;
  if (!root) return source;
  const notes = [paintAttrOf(root), FILL_VAR, FILL_STYLE].map((k) => removeAttrEdit(source, root, k)).filter((e): e is TextEdit => !!e);
  return applyEdits(source, [...notes, ...dropStack(source, doc)]);
}

/** Changes one of the artboard's fills (by its place, bottom first) as a shape's fill is changed. */
export function editBoardFill(source: string, at: number, fn: (source: string, layer: number) => string): string {
  const s = stackBoard(source);
  const l = boardLayers(parseSvg(s))[at];
  return l && l.id >= 0 ? flatBoard(fn(s, l.id)) : source;
}

/** The eye for everything in the artboard's Fill (a style's row stands for all of it). */
export function hideBoard(source: string, hidden: boolean): string {
  let out = stackBoard(source);
  for (const l of boardLayers(parseSvg(out))) out = setFillLayer(out, l.id, { hidden });
  return flatBoard(out);
}
