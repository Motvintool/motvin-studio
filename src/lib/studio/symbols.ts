import { duplicateNodes, pickedLayers, rotateNodes, selectionBounds, shapesWithin, translateNodes, type EditResult } from './edit';
import { fmt } from './pathData';
import { shapeBounds } from './shapes';
import { loadedFont } from './fontNames';
import { plainPaint, plainPaints } from './modePaints';
import { relayTexts, textFrame, textLayerName } from './text';
import {
  DESC_ATTR,
  LINK_ATTR,
  ORDER_ATTR,
  PROP_VARS,
  RELAY_ATTR,
  SET_ATTR,
  SET_NAME,
  SET_NOTES,
  SLOT_ATTR,
  SLOT_OWN,
  SWAPS_ATTR,
  TURN_ATTR,
} from './variantNotes';
import {
  HOLDER_ATTR,
  topLayerOf,
  applyEdits,
  attr,
  inherited,
  nameOf,
  parseSvg,
  removeAttrEdit,
  setAttrEdit,
  SHAPE_TAGS,
  type SvgDoc,
  type SvgNode,
  type TextEdit,
  insertEdit,
  replaceNodeEdit,
} from './svgDoc';
import { multiply, parseTransform, type Matrix } from './transform';
import { FX_ATTR, isLayerFx, LIVE_ATTR, MADE_ATTR, refreshLive } from './warp';

/**
 * Symbols, like Illustrator's: a master group and placed copies (instances) that redraw from it, so a change to the
 * master shows in every copy. A copy moves as a whole (its own transform); its shapes come from the master.
 *
 *   <g data-mvs-symbol="s1" data-name="Symbol 1">…the shapes…</g>
 *   <g data-mvs-instance="s1" transform="translate(40 0)" data-name="Symbol 1 copy"><g data-mvs-made="symbol">…</g></g>
 */
export const SYMBOL_ATTR = 'data-mvs-symbol';
export const INSTANCE_ATTR = 'data-mvs-instance';
/** On a group that was an instance once: its component's key. */
export const DETACHED_ATTR = 'data-mvs-was';

const topOf = topLayerOf;

/**
 * The symbol master or copy the picked shapes are in, if any. A copy inside a copy belongs to the outer one; a copy inside
 * a master is itself, unless the whole master is picked.
 */
export function symbolOf(doc: SvgDoc, ids: number[]): SvgNode | null {
  // (Asked at every change, with everything picked too: no component in the file, nothing to look for.)
  if (!doc.source.includes(SYMBOL_ATTR) && !doc.source.includes('data-mvs-instance')) return null;
  const picked = new Set(ids);
  for (const id of ids) {
    const inst = instanceOf(doc, id, picked);
    let main: SvgNode | null = null;
    for (let n: SvgNode | undefined = doc.nodes[id]; n; n = n.parent !== null ? doc.nodes[n.parent] : undefined)
      if (attr(n, SYMBOL_ATTR) !== undefined) main = n;
    if (!inst || !main) {
      if (inst || main) return inst ?? main;
      continue;
    }
    return shapesWithin(doc, main).every((s) => picked.has(s)) ? main : inst;
  }
  return null;
}

/**
 * The layers Create component takes: the picked ones, like Figma (a group in a group by itself, not all of what it is
 * in). From inside a component: that component, as its layers can't become mains there.
 */
function layersToMake(doc: SvgDoc, ids: number[]): SvgNode[] {
  const picked = pickedLayers(doc, ids);
  const held = picked.some((n) => {
    for (let p = n.parent; p !== null; p = doc.nodes[p].parent) if ([SYMBOL_ATTR, INSTANCE_ATTR].some((a) => attr(doc.nodes[p!], a) !== undefined)) return true;
    return false;
  });
  // (Layers of different groups: what each is in, when that group gives it a transform or a look it would lose.)
  const plain = (n: SvgNode) => {
    for (let p = n.parent; p !== null && doc.nodes[p].parent !== null; p = doc.nodes[p].parent)
      if (doc.nodes[p].attrs.some((a) => a.name !== 'data-name' && a.name !== HOLDER_ATTR && !(a.name === LIVE_ATTR && !a.value))) return false;
    return true;
  };
  if (!held && (new Set(picked.map((n) => n.parent)).size <= 1 || picked.every(plain))) return picked;
  return [...new Set(ids.map((id) => topOf(doc, id)?.id).filter((id): id is number => id !== undefined))].map((id) => doc.nodes[id]);
}

/** Makes the picked layers a symbol master. `taken`: names the file's other components have. */
export function makeSymbol(source: string, ids: number[], taken: Iterable<string> = []): EditResult {
  const doc = parseSvg(source);
  const nodes = layersToMake(doc, ids)
    .filter((n) => n && n.parent !== null)
    .sort((a, b) => a.start - b.start);
  if (!nodes.length) return { source, select: ids };
  for (let p = nodes[0].parent; p !== null; p = doc.nodes[p].parent) if (attr(doc.nodes[p], SYMBOL_ATTR) !== undefined) return { source, select: ids };
  // A main can hold instances, like Figma's, but not another main.
  if (nodes.some((g) => doc.nodes.some((n) => n.start >= g.start && n.end <= g.end && attr(n, SYMBOL_ATTR) !== undefined))) return { source, select: ids };
  const names = new Set([...taken, ...doc.nodes.map((n) => attr(n, 'data-name')).filter(Boolean)]);
  let k = 1;
  while (names.has(`Component ${k}`)) k++;
  const key = newComponentKey();
  // Like Figma's Create component on a group: the group itself becomes the main (keeping its name), no new wrapper.
  const layer = pickedLayers(doc, ids);
  const plain = (n: SvgNode) => n.tag === 'g' && ['data-mvs-bool', INSTANCE_ATTR, MADE_ATTR].every((a) => attr(n, a) === undefined);
  if (nodes.length === 1 && layer.length === 1 && layer[0].id === nodes[0].id && plain(nodes[0])) {
    const g0 = nodes[0];
    const edits: TextEdit[] = [setAttrEdit(g0, SYMBOL_ATTR, key)];
    if (attr(g0, 'data-name') === undefined) edits.push(setAttrEdit(g0, 'data-name', `Component ${k}`));
    const next = applyEdits(source, edits);
    const after = parseSvg(next);
    const g = after.nodes.find((n) => attr(n, SYMBOL_ATTR) === key);
    return { source: next, select: g ? shapesWithin(after, g) : ids };
  }
  const first = nodes[0];
  const indent = source.slice(source.lastIndexOf('\n', first.start - 1) + 1, first.start).match(/^\s*/)?.[0] ?? '  ';
  const inner = nodes.map((n) => indent + '  ' + source.slice(n.start, n.end)).join('\n');
  const group = `<g ${SYMBOL_ATTR}="${key}" data-name="Component ${k}">\n${inner}\n${indent}</g>`;
  const next = applyEdits(
    source,
    // (Where the top one was, like Figma's.)
    nodes.map((n, i) => replaceNodeEdit(n, i === nodes.length - 1 ? group : '')),
  ).replace(/\n\s*\n/g, '\n');
  const after = parseSvg(next);
  const g = after.nodes.find((n) => attr(n, SYMBOL_ATTR) === key);
  return { source: next, select: g ? shapesWithin(after, g) : ids };
}

/** Places a copy of the picked symbol, `dx`/`dy` from the one picked, and picks it. */
export function placeInstance(source: string, ids: number[], dx: number, dy: number): EditResult {
  const doc = parseSvg(source);
  const from = symbolOf(doc, ids);
  if (!from) return { source, select: ids };
  const key = attr(from, SYMBOL_ATTR) ?? attr(from, INSTANCE_ATTR)!;
  const master = doc.nodes.find((n) => attr(n, SYMBOL_ATTR) === key);
  if (!master) return { source, select: ids };
  const m = parseTransform(attr(from, 'transform'));
  const [x, y] = attr(from, INSTANCE_ATTR) !== undefined ? [m[4], m[5]] : [0, 0];
  // An instance takes its main component's name, like Figma's.
  const name = mastersOf(source).get(key)?.name ?? 'Component';
  const copy = `<g ${INSTANCE_ATTR}="${key}" transform="translate(${fmt(x + dx)} ${fmt(y + dy)})" data-name="${name}"><g ${MADE_ATTR}="symbol"></g></g>`;
  const next = refreshSymbols(applyEdits(source, [insertEdit(from, 'after', copy)]));
  const after = parseSvg(next);
  const g = after.nodes.find((n) => n.start >= from.end && attr(n, INSTANCE_ATTR) === key);
  return { source: next, select: g ? shapesWithin(after, g) : ids };
}

/**
 * ⌘D or an Option-drag, like Figma: a main component picked whole gives an instance of it, in place (a main is never
 * copied, so its key stays one); anything else is copied as it is.
 */
export function duplicateOrInstance(source: string, ids: number[]): EditResult {
  const doc = parseSvg(source);
  const main = symbolOf(doc, ids);
  if (main && attr(main, SYMBOL_ATTR) !== undefined) {
    const all = shapesWithin(doc, main);
    if (all.length === ids.length && all.every((id) => ids.includes(id))) return placeInstance(source, ids, 0, 0);
  }
  // A main inside what's copied (in a group) is an instance in the copy.
  return duplicateNodes(source, ids, copyAsInstances);
}

/** A copy of something that holds main components, like Figma's: instances of them (a set's variants are copied as mains). */
export function copyAsInstances(markup: string): string {
  if (!markup.includes(SYMBOL_ATTR)) return markup;
  const whole = markup.trimStart().startsWith('<svg');
  const text = whole ? markup : `<svg>${markup}</svg>`;
  const keys = parseSvg(text).nodes.flatMap((n) => (attr(n, SYMBOL_ATTR) !== undefined && attr(n, SET_ATTR) === undefined ? [attr(n, SYMBOL_ATTR)!] : []));
  const out = pasteAsInstances(text, new Set(keys));
  return whole ? out : out.slice(5, -6);
}

/**
 * The notes the layers of the components inside `g` have as instances of their own (against their own main, not `g`'s),
 * so what was changed on them still counts as theirs. Null: a layer whose main isn't known.
 */
function nestedNotes(source: string, doc: SvgDoc, g: SvgNode, external?: Masters): Map<number, string | null> {
  const local = mastersOf(source);
  const own = new Map<number, string | null>();
  for (const inst of doc.nodes.filter((n) => n.start > g.start && n.end <= g.end && attr(n, INSTANCE_ATTR) !== undefined)) {
    const key = attr(inst, INSTANCE_ATTR)!;
    const main = local.get(key) ?? external?.get(key);
    const has = shapesWithin(doc, inst).filter((id) => !own.has(id));
    const from = main ? leaves(parseSvg(`<svg>${drawInstance(main.inner, null)}</svg>`)) : [];
    for (const id of has) own.set(id, null);
    if (from.length === has.length) has.forEach((id, i) => own.set(id, attr(from[i], DRAWN_ATTR) ?? null));
  }
  return own;
}

/** Breaks a copy's link: it becomes a plain group of its own shapes. A master stops being one (copies keep its last look). */
export function detachSymbol(source: string, ids: number[], external?: Masters): string {
  const doc = parseSvg(source);
  const g = symbolOf(doc, ids);
  if (!g) return source;
  const edits: TextEdit[] = [];
  // A component inside it goes on as an instance of its own, keeping what was changed.
  const own = nestedNotes(source, doc, g, external);
  for (const name of [SYMBOL_ATTR, INSTANCE_ATTR, DRAWN_ATTR, DESC_ATTR, LINK_ATTR, TURN_ATTR, ...SET_NOTES]) {
    const a = g.attrs.find((x) => x.name === name);
    // (Detached from a component: Check designs can say which.)
    if (a) edits.push({ start: a.start, end: a.end, text: name === INSTANCE_ATTR ? `${DETACHED_ATTR}="${a.value}"` : '' });
  }
  for (const c of g.children) {
    const made = doc.nodes[c];
    if (attr(made, MADE_ATTR) !== 'symbol') continue;
    // Its drawing becomes the group's own layers, like Figma: no extra wrapper, plain layer names, no override notes.
    edits.push({ start: made.start, end: made.openEnd, text: '' }, { start: made.closeStart, end: made.end, text: '' });
    // (Its theme stays on.)
    const modes = [attr(g, 'data-mvs-modes'), attr(made, 'data-mvs-modes')].filter(Boolean).join(';');
    if (modes && attr(made, 'data-mvs-modes')) edits.push(setAttrEdit(g, 'data-mvs-modes', modes));
    for (const d of shapesWithin(doc, made).concat(doc.nodes.filter((n) => n.tag === 'g' && n.start > made.start && n.end <= made.end).map((n) => n.id)))
      for (const a of doc.nodes[d].attrs)
        if (a.name === DRAWN_ATTR && own.has(d)) {
          const note = own.get(d);
          if (note) edits.push({ start: a.start, end: a.end, text: `${DRAWN_ATTR}="${note}"` });
        } else if (a.name === DRAWN_ATTR || (a.name === 'data-name' && a.value === 'copy')) edits.push({ start: a.start, end: a.end, text: '' });
  }
  return applyEdits(source, edits);
}

/** An instance's transform, written as a plain translate when that's all it is. */
export const writeMatrix = (m: Matrix): string =>
  Math.abs(m[0] - 1) < 1e-9 && Math.abs(m[3] - 1) < 1e-9 && Math.abs(m[1]) < 1e-9 && Math.abs(m[2]) < 1e-9
    ? `translate(${fmt(m[4])} ${fmt(m[5])})`
    : `matrix(${m.map((v) => fmt(v, 5)).join(' ')})`;

/** A new component key, unique across the file's artboards. */
export const newComponentKey = () => `c${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

/**
 * The instance a shape sits in (the outermost), if any. What an instance put in its slot is its own: unless the whole
 * instance is picked too (`picked`), a layer there is a plain one, or part of the instance that's in the slot.
 */
export function instanceOf(doc: SvgDoc, id: number, picked?: Set<number>): SvgNode | null {
  let inst: SvgNode | null = null;
  let inSlot = false;
  for (let n: SvgNode | undefined = doc.nodes[id]; n; n = n.parent !== null ? doc.nodes[n.parent] : undefined) {
    if (attr(n, SLOT_OWN) !== undefined) inSlot = true;
    if (attr(n, INSTANCE_ATTR) === undefined) continue;
    if (!inSlot || (picked && shapesWithin(doc, n).every((s) => picked.has(s)))) inst = n;
  }
  return inst;
}

/**
 * Resizes picked instances as wholes, like Figma: their transform scales about `origin`, so they keep following
 * the main component. Gives the ids left to resize the usual way, and the edits.
 */
export function scaleInstances(doc: SvgDoc, ids: number[], sx: number, sy: number, origin: [number, number]): { rest: number[]; edits: TextEdit[] } {
  const all = new Set(ids);
  const rest: number[] = [];
  const insts = new Map<number, SvgNode>();
  for (const id of ids) {
    const inst = instanceOf(doc, id, all);
    if (inst) insts.set(inst.id, inst);
    else rest.push(id);
  }
  const s: Matrix = [sx, 0, 0, sy, origin[0] - sx * origin[0], origin[1] - sy * origin[1]];
  const edits = [...insts.values()].map((g) => setAttrEdit(g, 'transform', writeMatrix(multiply(s, parseTransform(attr(g, 'transform'))))));
  return { rest, edits };
}

/** Turns picked instances as wholes about `center` (their transform), like Figma; gives the ids left and the edits. */
export function rotateInstances(doc: SvgDoc, ids: number[], degrees: number, center: [number, number]): { rest: number[]; edits: TextEdit[] } {
  const all = new Set(ids);
  const rest: number[] = [];
  const insts = new Map<number, SvgNode>();
  for (const id of ids) {
    const inst = instanceOf(doc, id, all);
    if (inst) insts.set(inst.id, inst);
    else rest.push(id);
  }
  const a = (degrees * Math.PI) / 180;
  const [c, sn] = [Math.cos(a), Math.sin(a)];
  const [cx, cy] = center;
  const r: Matrix = [c, sn, -sn, c, cx - c * cx + sn * cy, cy - sn * cx - c * cy];
  const edits = [...insts.values()].map((g) => setAttrEdit(g, 'transform', writeMatrix(multiply(r, parseTransform(attr(g, 'transform'))))));
  return { rest, edits };
}

/**
 * Moves picked copies as wholes: their translate changes, so the shapes (drawn from the master) stay as they are.
 * Gives the ids left to move the usual way, and the edits.
 */
export function moveInstances(doc: SvgDoc, ids: number[], dx: number, dy: number): { rest: number[]; edits: TextEdit[] } {
  const all = new Set(ids);
  const rest: number[] = [];
  const moved = new Map<number, SvgNode>();
  for (const id of ids) {
    const inst = instanceOf(doc, id, all);
    if (inst) moved.set(inst.id, inst);
    else rest.push(id);
  }
  const shift = new Map<number, [number, number]>([...moved.keys()].map((id) => [id, [dx, dy]]));
  // (A whole main moved: its instances stay where they are, see wentTo.)
  const edits: TextEdit[] = [];
  for (const [id, [sx, sy]] of shift) {
    if (!sx && !sy) continue;
    const g = doc.nodes[id];
    const m = parseTransform(attr(g, 'transform'));
    edits.push(setAttrEdit(g, 'transform', writeMatrix([m[0], m[1], m[2], m[3], m[4] + sx, m[5] + sy])));
  }
  return { rest, edits };
}

/**
 * A copied main component (⌘D, paste) becomes a main component of its own, like Figma's: the second one with a key
 * gets a new key and the next "Component n" name (a name you gave is kept).
 */
/**
 * A copied artboard's main components become new components (fresh keys; an automatic "Component n" name takes the
 * next free number), like duplicating a main in Figma. `files` are the file's other artboards' sources.
 */
export function rekeyMains(source: string, files: string[]): string {
  if (!source.includes(SYMBOL_ATTR)) return source;
  const taken = new Set<string>();
  const names = new Set<string>();
  for (const f of files)
    for (const [k, v] of mastersOf(f)) {
      taken.add(k);
      names.add(v.name);
    }
  const doc = parseSvg(source);
  const edits: TextEdit[] = [];
  for (const n of doc.nodes.filter((x) => attr(x, SYMBOL_ATTR) !== undefined)) {
    const key = attr(n, SYMBOL_ATTR)!;
    if (!taken.has(key)) continue;
    let fresh = newComponentKey();
    while (taken.has(fresh)) fresh = newComponentKey();
    taken.add(fresh);
    edits.push(setAttrEdit(n, SYMBOL_ATTR, fresh));
    const name = attr(n, 'data-name') ?? '';
    if (/^Component \d+$/.test(name)) {
      let m = 1;
      while (names.has(`Component ${m}`)) m++;
      names.add(`Component ${m}`);
      edits.push(setAttrEdit(n, 'data-name', `Component ${m}`));
    }
  }
  return edits.length ? applyEdits(source, edits) : source;
}

function uniqueMains(source: string): string {
  if (!source.includes(SYMBOL_ATTR)) return source;
  const doc = parseSvg(source);
  const mains = doc.nodes.filter((n) => attr(n, SYMBOL_ATTR) !== undefined);
  const keys = new Set<string>();
  const used = new Set(mains.map((n) => attr(n, SYMBOL_ATTR)!));
  const names = new Set(mains.map((n) => attr(n, 'data-name') ?? ''));
  const edits: TextEdit[] = [];
  for (const n of mains) {
    const key = attr(n, SYMBOL_ATTR)!;
    if (!keys.has(key)) {
      keys.add(key);
      continue;
    }
    let fresh = newComponentKey();
    while (used.has(fresh)) fresh = newComponentKey();
    used.add(fresh);
    edits.push(setAttrEdit(n, SYMBOL_ATTR, fresh));
    const name = attr(n, 'data-name') ?? '';
    if (/^Component \d+$/.test(name)) {
      let m = 1;
      while (names.has(`Component ${m}`)) m++;
      names.add(`Component ${m}`);
      edits.push(setAttrEdit(n, 'data-name', `Component ${m}`));
    }
  }
  return edits.length ? applyEdits(source, edits) : source;
}

/** Main components by key: the markup of what's inside each (for instances in other artboards to draw from). */
/** `defs`: the gradients, pictures and filters its drawing points at, for an instance in an artboard without them. `look`: the paint
 * its shapes take from the artboard round it, which another artboard may not have (icons often share a stroke). */
export type Masters = Map<
  string,
  { inner: string; name: string; defs?: Map<string, string>; look?: Look; desc?: string; link?: string; order?: string; fx?: FxNotes }
>;
/** A layer's effects, the style they follow and the variables in them: changed on an instance, or followed, as one. */
// (Spelled out: a worker can load this file before the one that names it.)
const FX_NOTES = ['data-mvs-live', 'data-mvs-effect-style', 'data-mvs-fx-var'] as const;
/** What else of a component as a whole its instances follow, and what a group in one can have of its own, like Figma. */
const ROOT_LOOK = ['opacity', 'style'] as const;
const GROUP_LOOK = [...ROOT_LOOK, 'visibility', 'display'] as const;
type FxNotes = Partial<Record<(typeof FX_NOTES)[number] | (typeof GROUP_LOOK)[number], string>>;
/** What an effect draws with (its filter and that filter's id): made from the effect, never a change of its own. */
const isFxPart = (n: SvgNode, name: string) => name === FX_ATTR || (name === 'filter' && attr(n, FX_ATTR) !== undefined);
type Look = [name: string, value: string][];

const TAKEN: Look = [
  ['fill', 'black'],
  ['stroke', 'none'],
  ['stroke-width', '1'],
  ['stroke-linecap', 'butt'],
  ['stroke-linejoin', 'miter'],
];
/** The paint a main's shapes have from the main itself or from round it, not from their own notes. */
function lookOf(doc: SvgDoc, main: SvgNode): Look {
  const shapes = shapesWithin(doc, main).map((id) => doc.nodes[id]);
  return TAKEN.flatMap(([name, plain]): Look => {
    const takes = shapes.some((n) => {
      for (let p: SvgNode | null = n; p && p !== main; p = p.parent === null ? null : doc.nodes[p.parent]) if (attr(p, name) !== undefined) return false;
      return true;
    });
    return takes ? [[name, inherited(doc, main, name) ?? plain]] : [];
  });
}

/** The definitions (by id) markup points at with url(#…), and the ones those point at in turn. */
function referencedDefs(source: string, doc: SvgDoc, markup: string): Map<string, string> {
  const out = new Map<string, string>();
  const queue = [...markup.matchAll(/url\(#([\w-]+)\)/g)].map((m) => m[1]);
  while (queue.length) {
    const id = queue.shift()!;
    if (out.has(id)) continue;
    const n = doc.nodes.find((d) => attr(d, 'id') === id);
    if (!n) continue;
    const text = source.slice(n.start, n.end);
    out.set(id, text);
    queue.push(...[...text.matchAll(/url\(#([\w-]+)\)/g)].map((m) => m[1]));
  }
  return out;
}

/** A main component's description (Figma's), its line breaks kept. */
export const descriptionOf = (n: SvgNode): string => (nameOf(n, DESC_ATTR) ?? '').replace(/&#10;/g, '\n');
/** Describes these mains (a component, or every variant of a set). Empty: no description. */
export function describe(source: string, keys: string[], text: string): string {
  const doc = parseSvg(source);
  const words = text.trim().replace(/\r\n?/g, '\n');
  const edits = doc.nodes
    .filter((n) => keys.includes(attr(n, SYMBOL_ATTR) ?? ''))
    .flatMap((n) => (words ? [setAttrEdit(n, DESC_ATTR, words)] : [removeAttrEdit(source, n, DESC_ATTR)]))
    .filter((e): e is TextEdit => !!e);
  return edits.length
    ? applyEdits(source, edits).replace(new RegExp(`(\\s${DESC_ATTR}=")([^"]*)"`, 'g'), (_, a: string, v: string) => `${a}${v.replace(/\n/g, '&#10;')}"`)
    : source;
}

const straightCache = new Map<string, string>();
/** What's in a main, turned back when its set was turned: that's what its instances draw. */
function straightInner(source: string, doc: SvgDoc, n: SvgNode): string {
  const inner = n.children
    .filter((c) => attr(doc.nodes[c], MADE_ATTR) !== 'fx')
    .map((c) => source.slice(doc.nodes[c].start, doc.nodes[c].end))
    .join('');
  const turn = Number(attr(n, TURN_ATTR) ?? 0);
  if (!turn) return inner;
  const key = `${turn} ${inner}`;
  let out = straightCache.get(key);
  if (out === undefined) {
    const alone = `<svg><g>${inner}</g></svg>`;
    const d = parseSvg(alone);
    const back = rotateNodes(alone, shapesWithin(d, d.nodes[d.root!.children[0]]), -turn);
    const d2 = parseSvg(back);
    const g = d2.nodes[d2.root!.children[0]];
    out = back.slice(g.openEnd, g.closeStart);
    if (straightCache.size > 200) straightCache.clear();
    straightCache.set(key, out);
  }
  return out;
}

const mastersKept = new WeakMap<object, Masters>();
/** An artboard's main components, looked for once (a changed artboard is a new object): a big file isn't read through at every edit. */
export function mastersIn(frame: { source: string }): Masters {
  let m = mastersKept.get(frame);
  if (!m) mastersKept.set(frame, (m = mastersOf(frame.source)));
  return m;
}
export function mastersOf(raw: string): Masters {
  const source = plainPaints(raw);
  const out: Masters = new Map();
  if (!source.includes(SYMBOL_ATTR)) return out;
  const doc = parseSvg(source);
  for (const n of doc.nodes) {
    const key = attr(n, SYMBOL_ATTR);
    if (key && !out.has(key)) {
      const inner = straightInner(source, doc, n);
      // A variant's instances go by its set's name, like Figma's.
      const name = (attr(n, SET_ATTR) !== undefined ? attr(n, SET_NAME) : undefined) ?? attr(n, 'data-name') ?? 'Component';
      const look = lookOf(doc, n);
      const desc = descriptionOf(n);
      const live = attr(n, LIVE_ATTR);
      const whole = { ...(live && isLayerFx(live) ? fxOf(n) : {}), ...lookNotes(n, ROOT_LOOK) };
      const fx = Object.keys(whole).length ? whole : undefined;
      const drawn = inner.includes('url(#') ? instanceMarkup(inner) : '';
      out.set(key, {
        inner,
        name,
        defs: drawn.includes('url(#') ? referencedDefs(source, doc, drawn) : undefined,
        ...(fx ? { fx } : {}),
        ...(look.length ? { look } : {}),
        ...(desc ? { desc } : {}),
        ...(attr(n, LINK_ATTR) ? { link: nameOf(n, LINK_ATTR) } : {}),
        ...(attr(n, ORDER_ATTR) ? { order: attr(n, ORDER_ATTR) } : {}),
      });
    }
  }
  return out;
}

/** What an instance draws: the main's shapes, without the main's own notes. */
// Like Figma, an instance's layers keep the main's layer names; one without a name is marked "copy" so it isn't
// given a name of its own.
// Its layers' effects come along (as effects, not only their look), each with a filter of its own.
const instanceMarkup = (inner: string) =>
  withoutFilters(inner)
    .replace(/ data-mvs-(?:fx|symbol|m|slot-own)="[^"]*"/g, '')
    .replace(/<(path|line|polyline|polygon|circle|ellipse|rect|g|text)(?=[\s/>])([^>]*)>/g, (m, tag: string, rest: string) =>
      / data-name="/.test(rest) ? m : `<${tag} data-name="copy"${rest}>`,
    );

/** A drawing whose layers keep their effects without the filters made for them; effects made of copies stay drawn only. */
function withoutFilters(inner: string): string {
  if (!inner.includes(`${LIVE_ATTR}="`)) return inner;
  const gone: string[] = [];
  const out = inner.replace(/<[a-zA-Z][^>]*>/g, (tag) => {
    const live = / data-mvs-live="([^"]*)"/.exec(tag);
    if (!live) return tag;
    if (!isLayerFx(live[1])) return tag.replace(live[0], '');
    const fx = / data-mvs-fx="([^"]*)"/.exec(tag)?.[1];
    if (fx === undefined) return tag;
    gone.push(fx);
    return tag.replace(` filter="url(#fx-${fx})"`, '');
  });
  return gone.reduce((s, fx) => {
    const at = s.indexOf(`<filter id="fx-${fx}" ${MADE_ATTR}="fx"`);
    const end = at < 0 ? -1 : s.indexOf('</filter>', at);
    return end < 0 ? s : s.slice(0, at) + s.slice(end + 9);
  }, out);
}

const fxOf = (n: SvgNode): FxNotes => Object.fromEntries(FX_NOTES.flatMap((k) => (attr(n, k) === undefined ? [] : [[k, attr(n, k)!]])));
const lookNotes = (n: SvgNode, keys: readonly (keyof FxNotes)[]): FxNotes =>
  Object.fromEntries(keys.flatMap((k) => (attr(n, k) === undefined ? [] : [[k, attr(n, k)!]])));
/** Whether a value a layer or group of an instance has is its own: not its main's now, nor the one it was drawn with. */
const isOwn = (n: SvgNode, k: string, main: string | undefined, notes: Map<string, string>) =>
  (attr(n, k) ?? '') !== (main ?? '') && hash(attr(n, k) ?? '') !== (notes.get(k) ?? hash(''));
/** Whether a layer of an instance has effects of its own: not its main's now (`main`), nor those it was drawn with. */
const ownFx = (n: SvgNode, main: FxNotes, notes: Map<string, string>) =>
  FX_NOTES.some((k) => (attr(n, k) ?? '') !== (main[k] ?? '')) && FX_NOTES.some((k) => hash(attr(n, k) ?? '') !== (notes.get(k) ?? hash('')));
const fxNote = (main: FxNotes) => [...FX_NOTES, ...GROUP_LOOK].flatMap((k) => (main[k] === undefined ? [] : [`${k}:${hash(main[k])}`])).join(';');

/** An instance's own effects, against those its main has as a whole: what it takes over, and the note of it. */
function followFx(source: string, g: SvgNode, main: FxNotes): TextEdit[] {
  const edits: (TextEdit | null)[] = [];
  if (!ownFx(g, main, readNotes(g)))
    for (const k of FX_NOTES) {
      if ((attr(g, k) ?? '') === (main[k] ?? '')) continue;
      // (An empty list, not none: its filter is then taken off too.)
      edits.push(main[k] !== undefined || k === LIVE_ATTR ? setAttrEdit(g, k, main[k] ?? '') : removeAttrEdit(source, g, k));
    }
  for (const k of ROOT_LOOK) {
    if ((attr(g, k) ?? '') === (main[k] ?? '') || isOwn(g, k, main[k], readNotes(g))) continue;
    edits.push(main[k] === undefined ? removeAttrEdit(source, g, k) : setAttrEdit(g, k, main[k]!));
  }
  const note = fxNote(main);
  if (note !== (attr(g, DRAWN_ATTR) ?? '')) edits.push(note ? setAttrEdit(g, DRAWN_ATTR, note) : removeAttrEdit(source, g, DRAWN_ATTR));
  return edits.filter((e): e is TextEdit => !!e);
}
/** What an instance as a whole, or a group in it, has that its main doesn't (attribute names). */
export function changedOnGroup(doc: SvgDoc, g: SvgNode): string[] {
  const notes = readNotes(g);
  const whole = attr(g, INSTANCE_ATTR) !== undefined && !drawnInside(doc, g);
  const differs = (k: string) => hash(attr(g, k) ?? '') !== (notes.get(k) ?? hash(''));
  return [...FX_NOTES, ...(whole ? ROOT_LOOK : GROUP_LOOK)].filter(differs).concat(!whole && renamed(g, notes) ? ['data-name' as never] : []);
}
/** A layer given a name of its own on the instance (not one its new words gave it: that stays the main's). */
function renamed(n: SvgNode, notes: Map<string, string>): boolean {
  const name = attr(n, 'data-name') ?? '';
  if (!notes.has('data-name') || hash(name) === notes.get('data-name')) return false;
  const words = nameOf(n, TEXT_ATTR);
  if (words === undefined || hash(attr(n, TEXT_ATTR)!) === notes.get(TEXT_ATTR)) return true;
  return nameOf(n) !== textLayerName(words.replace(/\\n/g, '\n'));
}
/** An instance's effects put back: the next refresh gives it its main's. */
const dropFx = (source: string, g: SvgNode, keep?: Set<string>): TextEdit[] =>
  [...FX_NOTES, ...ROOT_LOOK, DRAWN_ATTR].flatMap((k) => {
    if (attr(g, k) === undefined || keep?.has(k)) return [];
    const e = k === LIVE_ATTR ? setAttrEdit(g, k, '') : removeAttrEdit(source, g, k);
    return e ? [e] : [];
  });

/** The slots in a component's drawing (not those of the components inside it), with what's in them. */
export function slotsIn(inner: string): { name: string; own: boolean; inner: string }[] {
  if (!inner.includes(`${SLOT_ATTR}="`)) return [];
  const doc = parseSvg(`<svg>${inner}</svg>`);
  return doc.nodes
    .filter((n) => isSlot(doc, n))
    .map((n) => ({
      name: attr(n, SLOT_ATTR)!,
      own: attr(n, SLOT_OWN) !== undefined,
      inner: n.selfClosing ? '' : `<svg>${inner}</svg>`.slice(n.openEnd, n.closeStart),
    }));
}
/** A slot of the drawing itself: not in a component inside it, or in another slot. */
const isSlot = (doc: SvgDoc, n: SvgNode) => {
  if (attr(n, SLOT_ATTR) === undefined) return false;
  for (let p = n.parent; p !== null; p = doc.nodes[p].parent)
    if (attr(doc.nodes[p], INSTANCE_ATTR) !== undefined || attr(doc.nodes[p], SLOT_ATTR) !== undefined) return false;
  return true;
};
/** Puts other layers in a drawing's slots. `own`: marks (or unmarks) them as the instance's own. */
export function fillSlots(inner: string, by: Map<string, string>, own?: boolean): string {
  if (!by.size) return inner;
  const text = `<svg>${inner}</svg>`;
  const doc = parseSvg(text);
  const edits = doc.nodes.flatMap((n) => {
    const to = isSlot(doc, n) ? by.get(attr(n, SLOT_ATTR)!) : undefined;
    if (to === undefined) return [];
    let open = text.slice(n.start, n.selfClosing ? n.end : n.openEnd).replace(/\s*\/?>$/, '');
    if (own !== undefined) open = open.replace(new RegExp(` ${SLOT_OWN}="[^"]*"`), '') + (own ? ` ${SLOT_OWN}="1"` : '');
    return [replaceNodeEdit(n, `${open}>${to}</g>`)];
  });
  return edits.length ? applyEdits(text, edits).slice(5, -6) : inner;
}

/** On each drawn shape of an instance: a fingerprint of the main's values it was drawn from (attr:hash;…). */
export const DRAWN_ATTR = 'data-mvs-m';
const SKIP = new Set(['data-name', DRAWN_ATTR, RELAY_ATTR]);

const hash = (raw: string) => {
  // (A gradient drawn in the instance's own mode is still the main's, see modePaints.)
  const v = plainPaint(raw);
  let h = 0x811c9dc5;
  for (let i = 0; i < v.length; i++) h = Math.imul(h ^ v.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

const leaves = (doc: SvgDoc) => doc.nodes.filter((n) => n.parent !== null && SHAPE_TAGS.has(n.tag));
/** Its groups (not what an effect made). */
const groupsIn = (doc: SvgDoc) => {
  const copied = (n: SvgNode) => {
    for (let p: number | null = n.id; p !== null; p = doc.nodes[p].parent) if (![undefined, 'symbol'].includes(attr(doc.nodes[p], MADE_ATTR))) return true;
    return false;
  };
  return doc.nodes.filter((n) => n.tag === 'g' && !copied(n));
};

/** Of a layer that is another kind of shape now (a rectangle made a path), what still makes sense to keep. */
const PAINT =
  /^(?:fill|stroke|opacity|style$|visibility|display|marker|paint-order|data-mvs-(?:fill|grad|tile|adjust|shader|brush|ink|side|ends|stroke|live|fx|effect))/;

/**
 * Which of an instance's layers each of its main's is now, so its own changes stay on the right ones when the main
 * gets, loses or reorders layers, like Figma: by the name it was drawn with, then by what it was drawn as.
 */
function pairUp(next: SvgNode[], old: SvgNode[]): (SvgNode | null)[] {
  const named = next.map((n) => hash(attr(n, 'data-name') ?? ''));
  const notes = new Map(old.map((o) => [o, readNotes(o)]));
  const was = (o: SvgNode) => notes.get(o)!.get('data-name') ?? hash(attr(o, 'data-name') ?? '');
  if (next.length === old.length && next.every((n, i) => n.tag === old[i].tag && named[i] === was(old[i]))) return old;
  const out: (SvgNode | null)[] = next.map(() => null);
  const left = new Set(old);
  const alike = (n: SvgNode, o: SvgNode) => {
    const then = notes.get(o)!;
    const now = n.attrs.filter((a) => !SKIP.has(a.name));
    return then.size > 0 && now.length === then.size - (then.has('data-name') ? 1 : 0) && now.every((a) => then.get(a.name) === hash(a.value));
  };
  const pass = (fits: (n: SvgNode, o: SvgNode, i: number) => boolean) =>
    next.forEach((n, i) => {
      if (out[i]) return;
      for (const o of left)
        if (fits(n, o, i)) {
          out[i] = o;
          left.delete(o);
          return;
        }
    });
  const name = (o: SvgNode, i: number) => was(o) === named[i];
  pass((n, o, i) => n.tag === o.tag && name(o, i) && alike(n, o));
  pass((n, o, i) => n.tag === o.tag && name(o, i));
  pass((n, o, i) => name(o, i) && attr(n, 'data-name') !== 'copy');
  pass((n, o) => n.tag === o.tag && alike(n, o));
  if (next.length === old.length) pass((n, o, i) => n.tag === o.tag && o === old[i]);
  return out;
}

/**
 * Draws an instance from its main, like Figma: a value changed on the instance (fill, stroke, text, a moved or
 * resized shape inside it, hidden) is an override and stays; everything else follows the main. Each drawn shape
 * remembers what the main had, so a later change to the main isn't mistaken for an override.
 */
function drawInstance(mainInner: string, current: string | null): string {
  // What this instance put in its slots stays as it is; the rest is drawn round it.
  if (current?.includes(`${SLOT_OWN}="`)) {
    const own = slotsIn(current).filter((s) => s.own);
    const has = new Set(slotsIn(mainInner).map((s) => s.name));
    const kept = new Map(own.filter((s) => has.has(s.name)).map((s) => [s.name, s.inner]));
    const drawn = drawInstance(
      fillSlots(mainInner, new Map([...kept.keys()].map((k) => [k, '']))),
      fillSlots(current, new Map(own.map((s) => [s.name, ''])), false),
    );
    return fillSlots(drawn, kept, true);
  }
  const fresh = instanceMarkup(mainInner);
  const nextDoc = parseSvg(`<svg>${fresh}</svg>`);
  const next = leaves(nextDoc);
  const oldDoc = current ? parseSvg(`<svg>${current}</svg>`) : null;
  const old = oldDoc ? leaves(oldDoc) : [];
  const text = `<svg>${fresh}</svg>`;
  const edits: TextEdit[] = [];
  const pairs = pairUp(next, old);
  next.forEach((n, i) => {
    const mainVals = new Map(n.attrs.filter((a) => !SKIP.has(a.name)).map((a) => [a.name, a.value]));
    const was = pairs[i];
    const notes = new Map(
      (was ? (attr(was, DRAWN_ATTR) ?? '') : '')
        .split(';')
        .filter(Boolean)
        .map((p) => p.split(':') as [string, string]),
    );
    if (was && notes.size) {
      const names = new Set([...mainVals.keys(), ...was.attrs.map((a) => a.name)].filter((k) => !SKIP.has(k)));
      const fx = ownFx(was, fxOf(n), notes);
      for (const k of names) {
        const own = attr(was, k);
        if (isFxPart(was, k) || (was.tag !== n.tag && !PAINT.test(k))) continue;
        if ((FX_NOTES as readonly string[]).includes(k) ? !fx : hash(own ?? '') === (notes.get(k) ?? hash(''))) continue;
        // An override: the instance's own value wins.
        if (own === undefined) {
          const e = removeAttrEdit(text, n, k);
          if (e) edits.push(e);
        } else edits.push(setAttrEdit(n, k, own));
      }
    }
    const live = was && notes.size && ownFx(was, fxOf(n), notes) ? attr(was, LIVE_ATTR) : attr(n, LIVE_ATTR);
    // Text with something of its own (words, size) whose main's drawing changed: its letters are to be drawn again,
    // where the main's are.
    const own = was && notes.size > 0 && attr(n, TEXT_ATTR) !== undefined && hash(attr(was, 'd') ?? '') !== notes.get('d');
    if (own && (notes.get('d') !== hash(attr(n, 'd') ?? '') || attr(was, RELAY_ATTR) !== undefined)) edits.push(relayAt(n));
    const name = attr(n, 'data-name') ?? '';
    if (was && renamed(was, notes) && attr(was, 'data-name') !== undefined) edits.push(setAttrEdit(n, 'data-name', attr(was, 'data-name')!));
    edits.push(setAttrEdit(n, DRAWN_ATTR, [...mainVals, ['data-name', name]].map(([k, v]) => `${k}:${hash(v)}`).join(';')));
    if (live && was) edits.push(...keepFilter(was, n));
  });
  // Groups in it: their effects, opacity, blend, visibility and name can be the instance's own.
  const groups = groupsIn(nextDoc);
  const before = oldDoc ? groupsIn(oldDoc) : [];
  const same = pairUp(groups, before);
  groups.forEach((n, i) => {
    const was = same[i];
    const main = fxOf(n);
    const own = was && ownFx(was, main, readNotes(was));
    if (own)
      for (const k of FX_NOTES) {
        const v = attr(was, k);
        const e = v === undefined ? removeAttrEdit(text, n, k) : setAttrEdit(n, k, v);
        if (e) edits.push(e);
      }
    const notes = was ? readNotes(was) : null;
    for (const k of was ? GROUP_LOOK : []) {
      if (!isOwn(was!, k, attr(n, k), notes!)) continue;
      const v = attr(was!, k);
      const e = v === undefined ? removeAttrEdit(text, n, k) : setAttrEdit(n, k, v);
      if (e) edits.push(e);
    }
    const name = attr(n, 'data-name');
    if (was && name !== undefined && renamed(was, notes!)) edits.push(setAttrEdit(n, 'data-name', attr(was, 'data-name') ?? name));
    const note = [fxNote({ ...main, ...lookNotes(n, GROUP_LOOK) }), name === undefined ? '' : `data-name:${hash(name)}`].filter(Boolean).join(';');
    if (note) edits.push(setAttrEdit(n, DRAWN_ATTR, note));
    if (was && attr(own ? was : n, LIVE_ATTR)) edits.push(...keepFilter(was, n));
  });
  const out = applyEdits(text, edits);
  return out.slice(5, -6);
}

const relayAt = (main: SvgNode): TextEdit => {
  const f = textFrame(main);
  return setAttrEdit(main, RELAY_ATTR, [f.x, f.y, f.width, f.height].map((v) => fmt(v, 3)).join(' '));
};

/** A redrawn layer with effects keeps the filter it had (its id), so nothing changes where nothing did. */
const keepFilter = (was: SvgNode, n: SvgNode): TextEdit[] => {
  const fx = attr(was, FX_ATTR);
  const at = (name: string) => was.attrs.findIndex((a) => a.name === name);
  // (In the order it had them.)
  const edits = [setAttrEdit(n, FX_ATTR, fx ?? ''), setAttrEdit(n, 'filter', `url(#fx-${fx})`)];
  return fx === undefined ? [] : at('filter') < 0 || at(FX_ATTR) < at('filter') ? edits : edits.reverse();
};

/** True when an instance has overrides (something on it differs from its main). */
export function hasOverrides(source: string, inst: SvgNode, masters: Masters): boolean {
  const key = attr(inst, INSTANCE_ATTR);
  const main = key ? masters.get(key) : undefined;
  if (!main) return false;
  const doc = parseSvg(source);
  const made = inst.children.map((c) => doc.nodes[c]).find((c) => attr(c, MADE_ATTR) !== undefined);
  if (!made) return false;
  const open = source.indexOf('>', made.start) + 1;
  const close = source.lastIndexOf('</g>', made.end - 1);
  const current = close > open ? source.slice(open, close) : '';
  const whole = readNotes(inst);
  if (ownFx(inst, main.fx ?? {}, whole) || ROOT_LOOK.some((k) => isOwn(inst, k, main.fx?.[k], whole))) return true;
  const plain = (s: string) => s.replace(/ data-mvs-fx="[^"]*"| filter="url\(#fx-[^"]*"/g, '');
  return plain(drawInstance(main.inner, current)) !== plain(drawInstance(main.inner, null));
}

/**
 * Redraws every instance from its main component, keeping its overrides. `external` holds main components from the
 * file's other artboards, so an instance can live in a different artboard from its main, like Figma.
 */
export function refreshSymbols(source: string, external?: Masters): string {
  const raw = plainPaints(source);
  const next = relayTexts(redraw(raw, external), loadedFont);
  // (What it drew with effects gets its filters.)
  return next === raw ? next : refreshLive(next);
}
function redraw(raw: string, external?: Masters): string {
  // An instance inside a main redraws first, then the instances of that main: a few rounds, until nothing changes.
  let source = raw;
  for (let i = 0; i < 6; i++) {
    const next = refreshOnce(source, external);
    if (next === source || !(nests(next) || next.includes(`${SLOT_OWN}="`))) return next;
    source = next;
  }
  return source;
}
/** Whether a file has an instance inside a main (its own instances then redraw in a second round). */
const nests = (source: string) => {
  const doc = parseSvg(source);
  return doc.nodes.some((n) => {
    if (attr(n, INSTANCE_ATTR) !== undefined)
      for (let p = n.parent; p !== null; p = doc.nodes[p].parent) if (attr(doc.nodes[p], SYMBOL_ATTR) !== undefined) return true;
    return false;
  });
};

/** An instance drawn as part of another one: that one redraws it. (`slots`: not one put in its slot, which it only holds.) */
const drawnInside = (doc: SvgDoc, n: SvgNode, slots = false) => {
  for (let p = n.parent; p !== null; p = doc.nodes[p].parent)
    if (slots && attr(doc.nodes[p], SLOT_OWN) !== undefined) return false;
    else if (attr(doc.nodes[p], MADE_ATTR) === 'symbol') return true;
  return false;
};

/** The instances a main holds (not the ones inside those), in order: what its swap properties can change. */
export const nestedInstances = (doc: SvgDoc, slots = false) => doc.nodes.filter((n) => attr(n, INSTANCE_ATTR) !== undefined && !drawnInside(doc, n, slots));

/** An instance's drawing, new: the variable modes set on it stay (like Figma's, a reset or a swap keeps its theme). */
const madeGroup = (was: SvgNode, inner: string) => {
  const modes = attr(was, 'data-mvs-modes');
  return `<g ${MADE_ATTR}="symbol"${modes ? ` data-mvs-modes="${modes}"` : ''}>${inner}</g>`;
};

/** A main's drawing with some of its instances swapped for other components (`swaps`: "0:key;2:key"), each kept centred. */
function withSwaps(inner: string, swaps: string | undefined, find: (key: string) => Masters extends Map<string, infer V> ? V | undefined : never): string {
  if (!swaps) return inner;
  const text = `<svg>${inner}</svg>`;
  const doc = parseSvg(text);
  const list = nestedInstances(doc);
  const edits: TextEdit[] = [];
  for (const part of swaps.split(';')) {
    const [at, key] = part.split(':');
    const g = list[Number(at)];
    const main = key ? find(key) : undefined;
    const made = g?.children.map((c) => doc.nodes[c]).find((c) => attr(c, MADE_ATTR) !== undefined);
    if (!g || !main || !made || attr(g, INSTANCE_ATTR) === key) continue;
    const drawn = instanceMarkup(main.inner);
    const own = parseSvg(`<svg>${drawn}</svg>`);
    const was = selectionBounds(doc, shapesWithin(doc, g));
    const m = parseTransform(attr(g, 'transform'));
    const b = selectionBounds(
      own,
      own.shapes.map((n) => n.id),
    );
    let next = m;
    if (was && b) {
      const [cx, cy] = [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2];
      const now = [m[0] * cx + m[2] * cy + m[4], m[1] * cx + m[3] * cy + m[5]];
      next = multiply([1, 0, 0, 1, (was[0] + was[2]) / 2 - now[0], (was[1] + was[3]) / 2 - now[1]], m);
    }
    // (Its opacity, blend and effects come with it: a faded Disabled, a Hover with a shadow.)
    edits.push(...followFx(text, g, main.fx ?? {}));
    edits.push(setAttrEdit(g, INSTANCE_ATTR, key), setAttrEdit(g, 'data-name', main.name), setAttrEdit(g, 'transform', writeMatrix(next)), {
      start: made.start,
      end: made.end,
      text: madeGroup(made, drawn),
    });
  }
  return edits.length ? applyEdits(text, edits).slice(5, -6) : inner;
}

/**
 * How far a main went as a whole since an instance was drawn from it (null: only parts of it changed, or nothing
 * moved). Like Figma, an instance stays where it is when its main is moved, and grows from its own top left.
 */
function wentTo(before: string, after: string): [number, number] | null {
  const [a, b] = [before, after].map((inner) => {
    const d = parseSvg(`<svg>${inner}</svg>`);
    const ids = d.shapes.map((n) => n.id);
    return { each: ids.map((id) => selectionBounds(d, [id])), all: selectionBounds(d, ids) };
  });
  if (!a.all || !b.all || a.each.length !== b.each.length) return null;
  const still = a.each.some((p, i) => {
    const q = b.each[i];
    return !!p && !!q && p.every((v, k) => Math.abs(v - q[k]) < 1e-3);
  });
  const by: [number, number] = [b.all[0] - a.all[0], b.all[1] - a.all[1]];
  return still || Math.hypot(...by) < 1e-3 ? null : by;
}

function refreshOnce(raw: string, external?: Masters): string {
  const source = uniqueMains(raw);
  if (!source.includes(INSTANCE_ATTR)) return source;
  const doc = parseSvg(source);
  const local = mastersOf(source);
  const edits: TextEdit[] = [];
  // Definitions a main in another artboard brings along (a picture, a gradient), added once where missing.
  const have = new Set(doc.nodes.map((n) => attr(n, 'id')).filter(Boolean));
  const bring = new Map<string, string>();
  const update = new Map<string, { node: SvgNode; text: string }>();
  const find = (key: string) => local.get(key) ?? external?.get(key);
  // (One inside an instance that is redrawn now gets its turn in the next round.)
  let redrawn = -1;
  for (const g of nestedInstances(doc, true)) {
    if (g.start < redrawn) continue;
    const key = attr(g, INSTANCE_ATTR)!;
    const main = find(key);
    const swaps = attr(g, SWAPS_ATTR);
    const away = [key, ...(swaps ?? '').split(';').map((s) => s.split(':')[1])].filter((k) => k && !local.has(k)).map(find);
    for (const from of away)
      for (const [id, m] of from?.defs ?? []) {
        if (!have.has(id)) {
          if (!bring.has(id)) bring.set(id, m);
          continue;
        }
        // Already here from before: the main changed its picture, so it follows. (Only pictures: their ids are
        // random, while other ids can repeat between artboards.)
        if (!/^mvs-(?:img|adj)-/.test(id)) continue;
        const here = doc.nodes.find((n) => attr(n, 'id') === id);
        if (here && !update.has(id) && source.slice(here.start, here.end) !== m) update.set(id, { node: here, text: m });
      }
    const made = g.children.map((c) => doc.nodes[c]).find((c) => attr(c, MADE_ATTR) !== undefined);
    // An instance whose main is gone keeps its last look (Restore main component brings the main back).
    if (!main || !made) continue;
    // From another artboard: what it took from there comes along, where this one would give it something else.
    if (!local.has(key))
      for (const [name, value] of main.look ?? []) {
        const plain = TAKEN.find((t) => t[0] === name)![1];
        if ((inherited(doc, g, name) ?? plain) !== value) edits.push(setAttrEdit(g, name, value));
      }
    edits.push(...followFx(source, g, main.fx ?? {}));
    const open = source.indexOf('>', made.start) + 1;
    const close = source.lastIndexOf('</g>', made.end - 1);
    const current = close >= open ? source.slice(open, close) : null;
    const inner = drawInstance(withSwaps(main.inner, swaps, find), current);
    if (current === null) edits.push(replaceNodeEdit(made, madeGroup(made, inner)));
    else if (current !== inner) {
      edits.push({ start: open, end: close, text: inner });
      redrawn = g.end;
      const by = wentTo(current, inner);
      const m = by && multiply(parseTransform(attr(g, 'transform')), [1, 0, 0, 1, -by[0], -by[1]]);
      if (m) edits.push(setAttrEdit(g, 'transform', writeMatrix(m)));
    }
  }
  for (const { node, text } of update.values()) edits.push({ start: node.start, end: node.end, text });
  if (bring.size && doc.root) {
    const markup = [...bring.values()].join('');
    const root = doc.root;
    const last = root.children.length ? doc.nodes[root.children[root.children.length - 1]] : null;
    edits.push(
      last?.tag === 'defs' && !last.selfClosing && attr(last, 'data-mvs-made') === undefined
        ? insertEdit(last, 'inside', markup)
        : insertEdit(root, 'inside', `<defs>${markup}</defs>`),
    );
  }
  return edits.length ? applyEdits(source, edits) : source;
}

/** Empties the picked instances' drawing, so the next refresh draws them fresh from their main. */
function clearDrawn(source: string, insts: SvgNode[], doc: SvgDoc, extra: (g: SvgNode) => TextEdit[] = () => []): string {
  const edits: TextEdit[] = [];
  for (const g of insts) {
    const made = g.children.map((c) => doc.nodes[c]).find((c) => attr(c, MADE_ATTR) !== undefined);
    if (made) edits.push(replaceNodeEdit(made, madeGroup(made, '')));
    edits.push(...extra(g));
  }
  return edits.length ? applyEdits(source, edits) : source;
}

const pickedInstances = (doc: SvgDoc, ids: number[]) => {
  const picked = new Set(ids);
  return [
    ...new Map(
      ids
        .map((id) => instanceOf(doc, id, picked))
        .filter((g): g is SvgNode => !!g)
        .map((g) => [g.id, g]),
    ).values(),
  ];
};

/** An instance's variables for its own variant only (see variantVars' nestedProp: "@place/property", written safe). */
export function withoutInside(source: string, g: SvgNode): TextEdit | null {
  const was = attr(g, PROP_VARS);
  if (!was?.includes('%40')) return null;
  const own = was.split(';').filter((p) => !p.startsWith('%40')).join(';'); // prettier-ignore
  return own ? setAttrEdit(g, PROP_VARS, own) : removeAttrEdit(source, g, PROP_VARS);
}

/** Reset instance, like Figma's: drops every override, so it looks like its main again. */
export function resetInstance(source: string, ids: number[], external?: Masters): string {
  const doc = parseSvg(source);
  const picked = pickedInstances(doc, ids);
  const plain = applyEdits(
    source,
    // (With what its inside components followed, or that would put them straight back.)
    picked.flatMap((g) => [removeAttrEdit(source, g, SWAPS_ATTR), withoutInside(source, g)]).filter((e): e is TextEdit => !!e),
  );
  const now = parseSvg(plain);
  return refreshSymbols(
    clearDrawn(
      plain,
      picked.map((g) => now.nodes[g.id]),
      now,
      (g) => dropFx(plain, g),
    ),
    external,
  );
}

/** An instance's drawing as its main would have it (its own changes in, the notes about them out), and its key. */
export function drawnOf(source: string, ids: number[], external?: Masters): { key: string; inner: string; fx: FxNotes } | null {
  const doc = parseSvg(source);
  const inst = pickedInstances(doc, ids)[0];
  const made = inst?.children.map((c) => doc.nodes[c]).find((c) => attr(c, MADE_ATTR) !== undefined);
  if (!made) return null;
  const open = source.indexOf('>', made.start) + 1;
  const close = source.lastIndexOf('</g>', made.end - 1);
  if (close <= open) return null;
  const own = nestedNotes(source, doc, inst, external);
  const edits = shapesWithin(doc, inst).flatMap((id) => {
    const note = own.get(id);
    const e = note ? setAttrEdit(doc.nodes[id], DRAWN_ATTR, note) : removeAttrEdit(source, doc.nodes[id], DRAWN_ATTR);
    return e ? [{ ...e, start: e.start - open, end: e.end - open }] : [];
  });
  for (const n of doc.nodes) {
    if (n.tag !== 'g' || n.start <= made.start || n.end > made.end) continue;
    const e = removeAttrEdit(source, n, DRAWN_ATTR);
    if (e) edits.push({ ...e, start: e.start - open, end: e.end - open });
  }
  return { key: attr(inst, INSTANCE_ATTR)!, inner: applyEdits(source.slice(open, close), edits), fx: { ...fxOf(inst), ...lookNotes(inst, ROOT_LOOK) } };
}

/** Push changes to main component, like Figma's: the main draws as this instance does, and every instance follows. */
export function pushToMain(source: string, key: string, inner: string, fx: FxNotes = {}): string {
  const doc = parseSvg(source);
  const main = doc.nodes.find((n) => attr(n, SYMBOL_ATTR) === key);
  if (!main || main.selfClosing) return source;
  const open = source.indexOf('>', main.start) + 1;
  const take = [...FX_NOTES, ...ROOT_LOOK].flatMap((k) => {
    if ((attr(main, k) ?? '') === (fx[k] ?? '')) return [];
    const e = fx[k] !== undefined || k === LIVE_ATTR ? setAttrEdit(main, k, fx[k] ?? '') : removeAttrEdit(source, main, k);
    return e ? [e] : [];
  });
  const next = applyEdits(source, [
    ...take,
    { start: open, end: main.closeStart, text: inner.replace(new RegExp(` (?:${SLOT_OWN}|${RELAY_ATTR})="[^"]*"`, 'g'), '') },
  ]);
  // (A variant of a turned set stays turned, round where its middle was.)
  const turn = Number(attr(main, TURN_ATTR) ?? 0);
  const was = turn ? selectionBounds(doc, shapesWithin(doc, main)) : null;
  if (!was) return next;
  const d = parseSvg(next);
  return rotateNodes(next, shapesWithin(d, d.nodes[main.id]), turn, [(was[0] + was[2]) / 2, (was[1] + was[3]) / 2]);
}

const SHAPE_ATTRS = new Set(['d', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'points', 'transform']);
const TEXT_ATTR = 'data-mvs-text';
type Kept = {
  name: string | null;
  at: number;
  tag: string;
  attrs: [string, string | null, string | null][];
  text: boolean;
  box: [number, number, number, number] | null;
};

/** What an instance changed of its own (colours, words, hidden layers; not sizes or places), to carry to another main. */
function overridesOf(current: string, mainInner: string | undefined): Kept[] {
  const doc = parseSvg(`<svg>${current}</svg>`);
  const main = mainInner === undefined ? null : parseSvg(`<svg>${mainInner}</svg>`);
  const mains = main ? leaves(main) : [];
  return leaves(doc).flatMap((n, at) => {
    const notes = new Map(
      (attr(n, DRAWN_ATTR) ?? '')
        .split(';')
        .filter(Boolean)
        .map((p) => p.split(':') as [string, string]),
    );
    if (!notes.size) return [];
    const changed = [...new Set([...notes.keys(), ...n.attrs.map((a) => a.name)])].filter(
      (k) => !SKIP.has(k) && !isFxPart(n, k) && hash(attr(n, k) ?? '') !== (notes.get(k) ?? hash('')),
    );
    const text = changed.includes(TEXT_ATTR);
    const attrs = changed
      .filter((k) => text || !SHAPE_ATTRS.has(k))
      .map((k): [string, string | null, string | null] => [k, attr(n, k) ?? null, (mains[at] && attr(mains[at], k)) ?? null]);
    if (!attrs.length) return [];
    const name = attr(n, 'data-name') ?? null;
    return [{ name: name === 'copy' ? null : name, at, tag: n.tag, attrs, text, box: mains[at] ? shapeBounds(mains[at]) : null }];
  });
}

/** Puts those changes on another main's drawing: on the layer with the same name, or the same place when it has none. */
function keepOverrides(inner: string, kept: Kept[], same: boolean): string {
  let text = `<svg>${inner}</svg>`;
  for (const k of kept) {
    const doc = parseSvg(text);
    const all = leaves(doc);
    const n = k.name !== null ? all.find((l) => attr(l, 'data-name') === k.name) : all[k.at];
    if (!n || (k.text ? attr(n, TEXT_ATTR) === undefined : n.tag !== k.tag && k.name === null)) continue;
    const at = shapeBounds(n);
    // Another variant of the set: only what the two variants had alike is carried over (words always are), like Figma's.
    const attrs = k.attrs.filter(([name, , was]) => !same || k.text || (attr(n, name) ?? null) === was);
    if (!attrs.length) continue;
    text = applyEdits(
      text,
      [
        ...attrs.map(([name, v]) => (v === null ? removeAttrEdit(text, n, name) : setAttrEdit(n, name, v))),
        // (In this main's own size and font, which may be others.)
        k.text ? relayAt(n) : null,
      ].filter((e): e is TextEdit => !!e),
    );
    // New words sit where this main's words are.
    if (k.text && at && k.box) text = translateNodes(text, [n.id], at[0] - k.box[0], at[1] - k.box[1]);
  }
  return text.slice(5, -6);
}

/**
 * Swap instance, like Figma's: the picked instances draw from another main component, keeping their place and their own
 * colours, words and hidden layers where the new one has a layer of the same name.
 */
export function swapInstance(source: string, ids: number[], key: string, name: string, external?: Masters, variant = false): string {
  const doc = parseSvg(source);
  const picked = pickedInstances(doc, ids);
  const all = (d: SvgDoc) => d.nodes.filter((n) => attr(n, INSTANCE_ATTR) !== undefined);
  const order = picked.map((g) => all(doc).indexOf(g));
  const corner = (d: SvgDoc, g: SvgNode) => selectionBounds(d, shapesWithin(d, g));
  const before = picked.map((g) => corner(doc, g));
  const local = mastersOf(source);
  const drawnBy = (d: SvgDoc, g: SvgNode, src: string) => {
    const made = g.children.map((c) => d.nodes[c]).find((c) => attr(c, MADE_ATTR) !== undefined);
    if (!made || made.selfClosing) return null;
    return { open: made.openEnd, close: made.closeStart, inner: src.slice(made.openEnd, made.closeStart) };
  };
  /** What it put in its slots goes along, where the new one has a slot of that name. */
  const slots: Map<string, string>[] = [];
  const kept = picked.map((g) => {
    const from = attr(g, INSTANCE_ATTR)!;
    const inner = drawnBy(doc, g, source)?.inner ?? '';
    slots.push(new Map(slotsIn(inner).flatMap((s) => (s.own ? [[s.name, s.inner] as const] : []))));
    return overridesOf(inner, (local.get(from) ?? external?.get(from))?.inner);
  });
  const swapped = refreshSymbols(
    clearDrawn(source, picked, doc, (g) => {
      const swaps = removeAttrEdit(source, g, SWAPS_ATTR);
      // (Effects it has of its own go along; its old main's don't.)
      const notes = readNotes(g);
      const own = ownFx(g, {}, notes);
      const keep = new Set<string>([...(own ? FX_NOTES : []), ...ROOT_LOOK.filter((k) => isOwn(g, k, undefined, notes))]);
      const fx = notes.size ? dropFx(source, g, keep) : [];
      return [setAttrEdit(g, INSTANCE_ATTR, key), setAttrEdit(g, 'data-name', name), ...(swaps ? [swaps] : []), ...fx];
    }),
    external,
  );
  // Like Figma, the swapped instance keeps its top-left corner where it was.
  const after = parseSvg(swapped);
  const edits: TextEdit[] = [];
  order.forEach((i, k) => {
    const g = all(after)[i];
    const was = before[k];
    const now = g ? corner(after, g) : null;
    const own = g && (kept[k].length || slots[k].size) ? drawnBy(after, g, swapped) : null;
    if (own) edits.push({ start: own.open, end: own.close, text: fillSlots(keepOverrides(own.inner, kept[k], variant), slots[k], true) });
    if (!g || !was || !now) return;
    const [dx, dy] = [was[0] - now[0], was[1] - now[1]];
    if (Math.abs(dx) < 1e-9 && Math.abs(dy) < 1e-9) return;
    edits.push(setAttrEdit(g, 'transform', writeMatrix(multiply([1, 0, 0, 1, dx, dy], parseTransform(attr(g, 'transform'))))));
  });
  return edits.length ? refreshLive(applyEdits(swapped, edits)) : swapped;
}

/**
 * Restore main component, like Figma's: an instance whose main was deleted brings it back, right where the
 * instance is, drawn as the instance looks now.
 */
export function restoreMain(source: string, ids: number[]): EditResult {
  const doc = parseSvg(source);
  const inst = pickedInstances(doc, ids)[0];
  if (!inst) return { source, select: ids };
  const key = attr(inst, INSTANCE_ATTR)!;
  const made = inst.children.map((c) => doc.nodes[c]).find((c) => attr(c, MADE_ATTR) !== undefined);
  const open = made ? source.indexOf('>', made.start) + 1 : 0;
  const close = made ? source.lastIndexOf('</g>', made.end - 1) : -1;
  const inner =
    close > open
      ? source
          .slice(open, close)
          .replace(/ data-mvs-m="[^"]*"/g, '')
          .replace(/ data-name="copy"/g, '')
      : '';
  const t = attr(inst, 'transform');
  const fx = [...FX_NOTES, ...ROOT_LOOK].map((k) => (attr(inst, k) ? ` ${k}="${attr(inst, k)}"` : '')).join('');
  const main = `<g ${SYMBOL_ATTR}="${key}"${fx} data-name="${attr(inst, 'data-name') ?? 'Component'}"${t ? ` transform="${t}"` : ''}>${inner}</g>`;
  const next = applyEdits(source, [insertEdit(inst, 'after', main)]);
  const after = parseSvg(next);
  const g = after.nodes.find((n) => attr(n, SYMBOL_ATTR) === key);
  return { source: next, select: g ? shapesWithin(after, g) : ids };
}

/**
 * Turns pasted main components into instances when the file already has that main, like Figma's paste of a copied
 * main component.
 */
export function pasteAsInstances(clip: string, fileKeys: Set<string>): string {
  if (!clip.includes(SYMBOL_ATTR)) return clip;
  const doc = parseSvg(clip);
  const edits: TextEdit[] = [];
  for (const n of doc.nodes) {
    const key = attr(n, SYMBOL_ATTR);
    if (!key || !fileKeys.has(key)) continue;
    const inner = n.children.map((c) => clip.slice(doc.nodes[c].start, doc.nodes[c].end)).join('');
    const t = attr(n, 'transform');
    edits.push({
      start: n.start,
      end: n.end,
      text: `<g ${INSTANCE_ATTR}="${key}"${t ? ` transform="${t}"` : ''} data-name="${attr(n, 'data-name') ?? 'Component'}"><g ${MADE_ATTR}="symbol">${instanceMarkup(inner)}</g></g>`,
    });
  }
  return edits.length ? applyEdits(clip, edits) : clip;
}

/** The main component of the picked instance (or the main itself): what Figma's "Go to main component" selects. */
export function mainOf(doc: SvgDoc, ids: number[]): SvgNode | null {
  const g = symbolOf(doc, ids);
  if (!g) return null;
  const key = attr(g, SYMBOL_ATTR) ?? attr(g, INSTANCE_ATTR);
  return doc.nodes.find((n) => attr(n, SYMBOL_ATTR) === key) ?? null;
}

/** Whether a layer is a main component or an instance, for the Layers panel's icons. */
export function componentKind(node: SvgNode): 'component' | 'instance' | null {
  if (node.tag !== 'g') return null;
  if (attr(node, SYMBOL_ATTR) !== undefined) return 'component';
  if (attr(node, INSTANCE_ATTR) !== undefined) return 'instance';
  return null;
}

/**
 * Delete, like Figma's: a layer inside an instance can't be removed (the main decides what's there), so it is
 * hidden instead, an override that stays. A whole instance picked, and anything outside instances, is deleted.
 * Gives the ids to delete and the ids to hide.
 */
export function deleteOrHide(doc: SvgDoc, ids: number[], layer?: number): { remove: number[]; hide: number[] } {
  const picked = new Set(ids);
  const remove: number[] = [];
  const hide: number[] = [];
  for (const id of ids) {
    const inst = instanceOf(doc, id, picked);
    // A layer picked inside the instance (`layer` is not the instance itself) is hidden, even when it's the instance's
    // only layer, like Figma: only the instance picked whole is removed.
    const inside =
      layer !== undefined &&
      inst !== null &&
      layer !== inst.id &&
      doc.nodes[layer] !== undefined &&
      doc.nodes[layer].start > inst.start &&
      doc.nodes[layer].end <= inst.end;
    if (!inst || (!inside && shapesWithin(doc, inst).every((s) => picked.has(s)))) remove.push(id);
    else hide.push(id);
  }
  return { remove, hide };
}

/** What a drawn shape of an instance has that its main doesn't (attribute names). */
export function changedOn(n: SvgNode): string[] {
  const notes = readNotes(n);
  if (!notes.size) return [];
  const own = [...new Set([...notes.keys(), ...n.attrs.map((a) => a.name)])].filter(
    (k) => !SKIP.has(k) && !isFxPart(n, k) && hash(attr(n, k) ?? '') !== (notes.get(k) ?? hash('')),
  );
  return renamed(n, notes) ? [...own, 'data-name'] : own;
}
const readNotes = (n: SvgNode) =>
  new Map(
    (attr(n, DRAWN_ATTR) ?? '')
      .split(';')
      .filter(Boolean)
      .map((p) => p.split(':') as [string, string]),
  );
/** Takes those changes as the main's own, so the next refresh draws the main's again. */
changedOn.settle = (n: SvgNode, names: string[]): TextEdit => {
  const notes = readNotes(n);
  for (const k of names) notes.set(k, hash(attr(n, k) ?? ''));
  return setAttrEdit(n, DRAWN_ATTR, [...notes].map(([k, v]) => `${k}:${v}`).join(';'));
};

/** A component's drawing, as an instance with no changes has it. */
export function drawnFresh(source: string, key: string, external?: Masters): string | null {
  const main = mastersOf(source).get(key) ?? external?.get(key);
  return main ? drawInstance(main.inner, null) : null;
}
