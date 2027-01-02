import { groupNodes, selectionBounds, shapesWithin, translateNodes, type EditResult } from './edit';
import { applyEdits, attr, parseSvg, removeAttrEdit, setAttrEdit, type SvgDoc, type SvgNode, type TextEdit, innerEdit } from './svgDoc';
import {
  changedOn,
  drawnFresh,
  fillSlots,
  changedOnGroup,
  INSTANCE_ATTR,
  instanceOf,
  refreshSymbols,
  slotsIn,
  SYMBOL_ATTR,
  symbolOf,
  withoutInside,
  type Masters,
} from './symbols';
import { refreshVariables, type Variables } from './variables';
import { SLOT_ATTR, SLOT_OWN, SWAPS_ATTR, SLOT_RULES } from './variantNotes';
import { freeName } from './variants';

/** What can be put back on an instance one by one, like Figma's Reset menu. */
export type ResetKind = 'fill' | 'stroke' | 'effect' | 'text' | 'opacity' | 'blend' | 'visible' | 'radius' | 'size' | 'name' | 'swap' | 'other';
export const RESET_LABEL: Record<ResetKind, string> = {
  fill: 'Reset fill',
  stroke: 'Reset stroke',
  effect: 'Reset effects',
  text: 'Reset text',
  opacity: 'Reset opacity',
  blend: 'Reset blend mode',
  visible: 'Reset visibility',
  radius: 'Reset corner radius',
  size: 'Reset size and position',
  name: 'Reset layer name',
  swap: 'Reset swapped instances',
  other: 'Reset other changes',
};

const kindOf = (name: string, n: SvgNode): ResetKind => {
  const text = attr(n, 'data-mvs-text') !== undefined;
  if (name === 'data-name') return 'name';
  if (/^(fill|data-mvs-(fill|grad|tile|adjust|shader))/.test(name)) return 'fill';
  if (/^(stroke|marker|paint-order|data-mvs-(brush|ink|side|ends|stroke))/.test(name)) return 'stroke';
  if (/^(filter$|data-mvs-(live|fx|effect))/.test(name)) return 'effect';
  if (/^(opacity|data-mvs-opacity-var)$/.test(name)) return 'opacity';
  if (name === 'style') return 'blend';
  if (/^(visibility|display|data-mvs-visible-var)$/.test(name)) return 'visible';
  if (text) return 'text';
  if (n.tag === 'rect' && /^(r[xy]|data-mvs-(radius|corners|smooth|rx-var|corner-.*))$/.test(name)) return 'radius';
  if (/^(d|[xy][12]?|c[xy]|r[xy]?|width|height|points|transform|data-mvs-(radius|corners|smooth|shape|size|rot|sides|ratio|arc))$/.test(name)) return 'size';
  return 'other';
};

/** What the picked layers of an instance have of their own. `plain`: the same file without those changes, whose values don't count. */
export function changesOn(source: string, ids: number[], plain?: string): ResetKind[] {
  const doc = parseSvg(source);
  const main = plain === undefined ? null : parseSvg(plain);
  const own = (n: SvgNode, names: string[]) => {
    const as = main?.nodes[n.id];
    if (!as || as.tag !== n.tag) return names;
    const left = names.filter((k) => attr(n, k) !== attr(as, k));
    // (Words or a size a variable gives: where its letters end up comes with them.)
    const given = attr(n, 'data-mvs-text') !== undefined && names.some((k) => !left.includes(k) && kindOf(k, n) === 'text');
    return given ? left.filter((k) => !['d', 'data-mvs-frame', 'data-mvs-ink'].includes(k)) : left;
  };
  const out = new Set<ResetKind>();
  for (const id of ids) {
    const n = doc.nodes[id];
    if (!instanceOf(doc, id)) continue;
    for (const k of own(n, changedOn(n))) out.add(kindOf(k, n));
  }
  for (const n of changedGroups(doc, ids)) for (const k of own(n, changedOnGroup(doc, n))) out.add(kindOf(k, n));
  const g = wholeInstance(doc, ids);
  if (g && (attr(g, SWAPS_ATTR) || withoutInside(source, g))) out.add('swap');
  return (Object.keys(RESET_LABEL) as ResetKind[]).filter((k) => out.has(k));
}

/** The same, without what only comes from variables: a card in Dark has no fill of its own, like Figma's. */
export function ownChanges(source: string, ids: number[], model: Variables | null, external?: Masters): ResetKind[] {
  const all = changesOn(source, ids);
  if (!all.length || !source.includes('-var="')) return all;
  return changesOn(
    source,
    ids,
    refreshVariables(
      putBack(source, ids, () => true, false, external),
      model,
    ),
  );
}

/** The picked groups of an instance (itself too) with something its main doesn't have. */
function changedGroups(doc: SvgDoc, ids: number[]): SvgNode[] {
  const has = new Set(ids);
  const seen = new Set<number>();
  for (const id of ids) {
    const inst = instanceOf(doc, id);
    for (let p = inst ? doc.nodes[id].parent : null; p !== null; p = p === inst!.id ? null : doc.nodes[p].parent) {
      if (seen.has(p)) break;
      if (!shapesWithin(doc, doc.nodes[p]).every((s) => has.has(s))) break;
      seen.add(p);
    }
  }
  return [...seen].map((p) => doc.nodes[p]).filter((n) => attr(n, 'data-mvs-made') === undefined && changedOnGroup(doc, n).length > 0);
}

function wholeInstance(doc: SvgDoc, ids: number[]): SvgNode | null {
  const g = symbolOf(doc, ids);
  const has = new Set(ids);
  return g && attr(g, INSTANCE_ATTR) !== undefined && shapesWithin(doc, g).every((id) => has.has(id)) ? g : null;
}

/** Puts one kind of change (null: all of them) back to the main's, on the picked layers only. */
export const resetChanges = (source: string, ids: number[], kind: ResetKind | null, external?: Masters): string =>
  putBack(source, ids, (k) => kind === null || k === kind, kind === 'swap' || kind === null, external);

function putBack(source: string, ids: number[], is: (k: ResetKind) => boolean, swapped: boolean, external?: Masters): string {
  const doc = parseSvg(source);
  const edits: TextEdit[] = [];
  for (const id of ids) {
    const n = doc.nodes[id];
    if (!instanceOf(doc, id)) continue;
    const names = changedOn(n).filter((k) => is(kindOf(k, n)));
    const note = names.length ? changedOn.settle(n, names) : null;
    if (note) edits.push(note);
  }
  for (const n of changedGroups(doc, ids)) {
    const names = changedOnGroup(doc, n).filter((k) => is(kindOf(k, n)));
    if (names.length) edits.push(changedOn.settle(n, names));
  }
  const g = swapped ? wholeInstance(doc, ids) : null;
  for (const e of g ? [removeAttrEdit(source, g, SWAPS_ATTR), withoutInside(source, g)] : []) if (e) edits.push(e);
  return edits.length ? refreshSymbols(applyEdits(source, edits), external) : source;
}

/* ------------------------------------------------------------- slots */

/** A slot's settings, like Figma's. */
export type SlotRules = { min?: number; max?: number; only?: boolean; note?: string };
export type Slot = { id: number; name: string; own: boolean; empty: boolean; prefer: string[]; rules: SlotRules; count: number };
export function readRules(v: string | undefined): SlotRules {
  const at = new Map((v ?? '').split(';').map((p) => [p.slice(0, p.indexOf('=')), p.slice(p.indexOf('=') + 1)] as const));
  const n = (k: string) => (at.has(k) && Number(at.get(k)) > 0 ? { [k]: Number(at.get(k)) } : {});
  return { ...n('min'), ...n('max'), ...(at.get('only') ? { only: true } : {}), ...(at.get('note') ? { note: decodeURIComponent(at.get('note')!) } : {}) };
}
export const writeRules = (r: SlotRules): string | null =>
  [r.min && `min=${r.min}`, r.max && `max=${r.max}`, r.only && 'only=1', r.note && `note=${encodeURIComponent(r.note)}`].filter(Boolean).join(';') || null;

/** The slots of a main or an instance (not of the components inside it). */
export function slotsOf(doc: SvgDoc, g: SvgNode): Slot[] {
  return doc.nodes.flatMap((n) => {
    if (n.start <= g.start || n.end > g.end || attr(n, SLOT_ATTR) === undefined) return [];
    for (let p = n.parent; p !== null && p !== g.id; p = doc.nodes[p].parent)
      if (attr(doc.nodes[p], INSTANCE_ATTR) !== undefined || attr(doc.nodes[p], SLOT_ATTR) !== undefined) return [];
    return [
      {
        id: n.id,
        name: attr(n, SLOT_ATTR)!,
        own: attr(n, SLOT_OWN) !== undefined,
        empty: !shapesWithin(doc, n).length,
        prefer: (attr(n, 'data-mvs-prefer') ?? '').split(',').filter(Boolean),
        rules: readRules(attr(n, SLOT_RULES)),
        count: n.children.filter((c) => !['defs', 'title', 'desc'].includes(doc.nodes[c].tag)).length,
      },
    ];
  });
}

/** The main all of the picked layers are in, when they can become a slot (not all of it, or part of a component in it). */
function slotHome(doc: SvgDoc, ids: number[]): SvgNode | null {
  const main = ids.length ? doc.nodes.find((n) => attr(n, SYMBOL_ATTR) !== undefined && shapesWithin(doc, n).includes(ids[0])) : undefined;
  if (!main) return null;
  const all = shapesWithin(doc, main);
  if (!ids.every((id) => all.includes(id)) || all.every((id) => ids.includes(id))) return null;
  for (const id of ids)
    for (let p: number | null = id; p !== null && p !== main.id; p = doc.nodes[p].parent) {
      if (attr(doc.nodes[p], SLOT_ATTR) !== undefined) return null;
      if (attr(doc.nodes[p], INSTANCE_ATTR) !== undefined && !shapesWithin(doc, doc.nodes[p]).every((s) => ids.includes(s))) return null;
    }
  return main;
}
export const canSlot = (doc: SvgDoc, ids: number[]) => !!slotHome(doc, ids);

/** Convert to slot, like Figma's: a picked group becomes one; other layers are wrapped in a new one. */
export function makeSlot(source: string, ids: number[]): EditResult {
  const doc = parseSvg(source);
  const main = slotHome(doc, ids);
  if (!main) return { source, select: ids };
  const used = slotsOf(doc, main).map((s) => s.name);
  const name = used.includes('Slot') ? freeName('Slot', used, 2) : 'Slot';
  const has = new Set(ids);
  const same = (n: SvgNode, d: SvgDoc, all: Set<number>) => {
    const own = shapesWithin(d, n);
    return own.length === all.size && own.every((id) => all.has(id));
  };
  const plain = (n: SvgNode) =>
    n.tag === 'g' &&
    attr(n, SYMBOL_ATTR) === undefined &&
    attr(n, INSTANCE_ATTR) === undefined &&
    attr(n, 'data-mvs-made') === undefined &&
    attr(n, 'data-mvs-bool') === undefined;
  const group = doc.nodes.find((n) => plain(n) && n.start > main.start && n.end <= main.end && same(n, doc, has));
  if (group) return { source: applyEdits(source, [setAttrEdit(group, SLOT_ATTR, name)]), select: ids };
  const made = groupNodes(source, ids);
  const d = parseSvg(made.source);
  const all = new Set(made.select ?? ids);
  const g = d.nodes.find((n) => plain(n) && same(n, d, all));
  return g
    ? { source: applyEdits(made.source, [setAttrEdit(g, SLOT_ATTR, name), setAttrEdit(g, 'data-name', name)]), select: made.select }
    : { source, select: ids };
}

/** An instance's drawing with its slots changed by `change` (what's in the slot, null when it isn't its own; null back: the main's). */
function editSlot(source: string, inst: number, name: string, change: (inner: string) => string | null, external?: Masters): string {
  const doc = parseSvg(source);
  const g = doc.nodes[inst];
  const made = g?.children.map((c) => doc.nodes[c]).find((c) => attr(c, 'data-mvs-made') !== undefined);
  if (!made || made.selfClosing) return source;
  const inner = source.slice(made.openEnd, made.closeStart);
  const slot = slotsIn(inner).find((s) => s.name === name);
  if (!slot) return source;
  const to = change(slot.inner);
  const main = to === null ? slotsIn(drawnFresh(source, attr(g, INSTANCE_ATTR)!, external) ?? '').find((s) => s.name === name)?.inner : null;
  const next = fillSlots(inner, new Map([[name, to ?? main ?? '']]), to !== null);
  return refreshSymbols(applyEdits(source, [innerEdit(made, next)]), external);
}
/** (Its layers are the instance's own from now on: nothing compares them with the main's.) */
const plainLayers = (inner: string) => inner.replace(/ data-mvs-m="[^"]*"/g, '');

/** Adds layers to a slot of an instance, in its middle (`at` null: right where they are). They're picked. */
export function addToSlot(source: string, inst: number, name: string, markup: string, external?: Masters, centre = true): EditResult {
  const doc = parseSvg(source);
  const slot = slotsOf(doc, doc.nodes[inst]).find((s) => s.name === name);
  if (!slot) return { source };
  // (An empty slot: the middle of what its main has there, or of the instance.)
  const main = parseSvg(source).nodes.find((n) => attr(n, SYMBOL_ATTR) === attr(doc.nodes[inst], INSTANCE_ATTR));
  const box =
    selectionBounds(doc, shapesWithin(doc, doc.nodes[slot.id])) ??
    selectionBounds(doc, shapesWithin(doc, doc.nodes[inst])) ??
    (main && selectionBounds(doc, shapesWithin(doc, main)));
  const had = shapesWithin(doc, doc.nodes[slot.id]).length;
  const next = editSlot(source, inst, name, (inner) => plainLayers(inner) + markup, external);
  const d = parseSvg(next);
  const g = slotsOf(d, d.nodes[inst]).find((s) => s.name === name);
  const fresh = g ? shapesWithin(d, d.nodes[g.id]).slice(had) : [];
  const now = fresh.length ? selectionBounds(d, fresh) : null;
  if (!box || !now || !centre) return { source: next, select: fresh };
  return { source: translateNodes(next, fresh, (box[0] + box[2] - now[0] - now[2]) / 2, (box[1] + box[3] - now[1] - now[3]) / 2), select: fresh };
}
/** Delete contents, and Reset slot (the main's layers are back), like Figma's. */
export const emptySlot = (source: string, inst: number, name: string, external?: Masters) => editSlot(source, inst, name, () => '', external);
export const resetSlot = (source: string, inst: number, name: string, external?: Masters) => editSlot(source, inst, name, () => null, external);

/** Before a layer in a slot is deleted: that slot becomes the instance's own (its layers can really go). */
export function ownSlots(source: string, ids: number[]): string {
  if (!source.includes(`${SLOT_ATTR}="`)) return source;
  const doc = parseSvg(source);
  const has = new Set(ids);
  const slots = new Set<number>();
  for (const id of ids) {
    let slot: number | null = null;
    for (let p = doc.nodes[id]?.parent ?? null; p !== null; p = doc.nodes[p].parent) {
      const n = doc.nodes[p];
      if (attr(n, SLOT_ATTR) !== undefined) slot = p;
      if (attr(n, INSTANCE_ATTR) !== undefined && shapesWithin(doc, n).every((s) => has.has(s))) slot = null;
      else if (attr(n, INSTANCE_ATTR) !== undefined && slot !== null && attr(doc.nodes[slot], SLOT_OWN) === undefined) slots.add(slot);
    }
  }
  const edits = [...slots].flatMap((s) => [
    setAttrEdit(doc.nodes[s], SLOT_OWN, '1'),
    ...shapesWithin(doc, doc.nodes[s]).flatMap((id) => removeAttrEdit(source, doc.nodes[id], 'data-mvs-m') ?? []),
  ]);
  return edits.length ? applyEdits(source, edits) : source;
}

/** Renames a slot in a main and its set's other variants (null: it's a plain group again). Run on every artboard. */
export function renameSlot(source: string, mains: string[], from: string, to: string | null): string {
  const name = to?.replace(/["<>&;]/g, '').trim();
  if (name === '' || !source.includes(`${SLOT_ATTR}="`)) return source;
  const doc = parseSvg(source);
  const edits = doc.nodes.flatMap((g) =>
    mains.includes(attr(g, SYMBOL_ATTR) ?? '')
      ? slotsOf(doc, g).flatMap((s) =>
          s.name !== from ? [] : ((name ? setAttrEdit(doc.nodes[s.id], SLOT_ATTR, name) : removeAttrEdit(source, doc.nodes[s.id], SLOT_ATTR)) ?? []),
        )
      : // (Instances keep what's in theirs: they go by the new name too.)
        name && mains.includes(attr(g, INSTANCE_ATTR) ?? '')
        ? slotsOf(doc, g).flatMap((s) => (s.name === from ? [setAttrEdit(doc.nodes[s.id], SLOT_ATTR, name)] : []))
        : [],
  );
  return edits.length ? applyEdits(source, edits) : source;
}
