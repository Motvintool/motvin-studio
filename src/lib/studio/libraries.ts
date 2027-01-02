import { selectionBounds, shapesWithin } from './edit';
import type { ColourStyle, EffectStyle, TextStyle } from './styles';
import { attr, parseSvg } from './svgDoc';
import { mastersOf, type Masters } from './symbols';
import { resolveValue, rootCollection, type Variables, type VarValue } from './variables';
import { setsOf } from './variants';

/**
 * Libraries, like Figma's: a file publishes its styles, variables, components and brushes; other files of the same
 * account add it and use them. A file keeps its own copy of what was published, so nothing changes in it until its
 * owner takes the update. What came from a library is marked with it (`lib`) and changes only through it.
 */
export type LibRef = { id: string; name: string };
/** A brush made from a layer. `art`: see strokeStyle's own brushes. */
export type OwnBrush = { id: string; name: string; kind: 'stretch' | 'scatter'; art: string; lib?: LibRef };
export type LibComponent = {
  key: string;
  name: string;
  inner: string;
  defs?: [string, string][];
  look?: [string, string][];
  box?: [number, number, number, number];
  /** What it's for, in words. */
  desc?: string;
};
export type FileStyles = { colour: ColourStyle[]; text: TextStyle[]; effect: EffectStyle[] };
export type Library = {
  id: string;
  name: string;
  /** When it was published. */
  at: number;
  styles: FileStyles;
  variables: Variables;
  components: LibComponent[];
  brushes: OwnBrush[];
  /** What the file has but keeps to itself (the things unticked), so they stay unticked next time. */
  skip?: string[];
  /** What changed this time, in the publisher's words. */
  note?: string;
};
/** A published file in the list: what it holds, without the things themselves. */
export type LibraryInfo = LibRef & { at: number; styles: number; variables: number; components: number; brushes: number };

export const localOnly = <T extends { lib?: LibRef }>(list: T[]): T[] => list.filter((x) => !x.lib);
export const libraryInfo = (l: Library): LibraryInfo => ({
  id: l.id,
  name: l.name,
  at: l.at,
  styles: l.styles.colour.length + l.styles.text.length + l.styles.effect.length,
  variables: l.variables.vars.length,
  components: l.components.length,
  brushes: l.brushes.length,
});

/** The file's own variables: not the ones its libraries brought. */
export function localVariables(model: Variables): Variables {
  if (!model.collections.some((c) => c.lib)) return model;
  const collections = localOnly(model.collections);
  const own = new Set(collections.map((c) => c.id));
  return { ...model, collections, vars: model.vars.filter((v) => own.has(v.collection)) };
}

const asValue = (v: string | number | boolean | null): VarValue | null =>
  v === null ? null : typeof v === 'number' ? { number: v } : typeof v === 'boolean' ? { boolean: v } : { color: v };

/** A name starting with _ or . (or in a folder that does) stays in its own file, like Figma's. */
export const privateName = (name: string) => /(?:^|\/)\s*[._]/.test(name);

/** What a file publishes: its own things only, whole on their own (a variable that follows one left out keeps its value). */
export function makeLibrary(ref: LibRef, from: { styles: FileStyles; variables: Variables; brushes: OwnBrush[]; sources: string[] }): Library {
  const own = localVariables(from.variables);
  const kept = new Set(own.collections.filter((c) => privateName(c.name)).map((c) => c.id));
  const vars = own.vars.filter((v) => !v.hidden && !kept.has(v.collection) && !privateName(v.name));
  const shared = <T extends { name: string; hidden?: boolean; lib?: LibRef }>(list: T[]) => localOnly(list).filter((s) => !s.hidden && !privateName(s.name));
  const out = new Set(vars.map((v) => v.id));
  const used = new Set(vars.map((v) => v.collection));
  const components: LibComponent[] = [];
  const seen = new Set<string>();
  const values = new Map([...setsOf(from.sources).values()].flatMap((s) => s.variants.map((v) => [v.key, Object.values(v.values).join(', ')] as const)));
  for (const source of from.sources) {
    const masters = mastersOf(source);
    if (!masters.size) continue;
    const doc = parseSvg(source);
    for (const [key, m] of masters) {
      if (seen.has(key)) continue;
      seen.add(key);
      if (privateName(m.name)) continue;
      const n = doc.nodes.find((x) => attr(x, 'data-mvs-symbol') === key);
      const box = n ? selectionBounds(doc, shapesWithin(doc, n)) : null;
      const variant = values.get(key);
      components.push({
        key,
        name: variant ? `${m.name} (${variant})` : m.name,
        inner: m.inner,
        ...(m.defs?.size ? { defs: [...m.defs] } : {}),
        ...(m.look ? { look: m.look } : {}),
        ...(m.desc ? { desc: m.desc } : {}),
        ...(box ? { box: [box[0], box[1], box[2], box[3]] as LibComponent['box'] } : {}),
      });
    }
  }
  return {
    ...ref,
    at: Date.now(),
    styles: { colour: shared(from.styles.colour), text: shared(from.styles.text), effect: shared(from.styles.effect) },
    variables: {
      collections: own.collections.filter((c) => used.has(c.id) || (c.parent && used.has(rootCollection(own, c.id)?.id ?? ''))),
      vars: vars.map((v) => ({
        ...v,
        values: Object.fromEntries(
          Object.entries(v.values).map(([mode, value]) => {
            const lost = ('alias' in value && !out.has(value.alias)) || ('fade' in value && !!value.fade && !out.has(value.fade));
            if (!lost) return [mode, value];
            const plain = resolveValue(from.variables, v.id, { [v.collection]: mode });
            // (A text's plain value is a string, not a colour.)
            return [mode, v.type === 'string' ? { string: String(plain ?? '') } : (asValue(plain) ?? value)];
          }),
        ),
      })),
    },
    components,
    brushes: localOnly(from.brushes),
  };
}

/** Whether two publishings hold the same things (whenever they were made, whatever the file is called now). */
export const sameLibrary = (a: Library | null | undefined, b: Library | null | undefined) => {
  const text = (l: Library | null | undefined) => (l ? JSON.stringify([l.styles, l.variables, l.components, l.brushes]) : '');
  return text(a) === text(b);
};
export const emptyLibrary = (l: Library) => {
  const i = libraryInfo(l);
  return !(i.styles + i.variables + i.components + i.brushes);
};

/* ---- what's in one, thing by thing */

export const LIB_KINDS = ['Components', 'Styles', 'Variables', 'Brushes'] as const;
export type LibItem = {
  id: string;
  kind: (typeof LIB_KINDS)[number];
  name: string;
  thing: LibComponent | ColourStyle | TextStyle | EffectStyle | Variables['vars'][number] | OwnBrush;
};
export const libraryItems = (l: Library): LibItem[] => [
  ...l.components.map((c) => ({ id: c.key, kind: 'Components' as const, name: c.name, thing: c })),
  ...[...l.styles.colour, ...l.styles.text, ...l.styles.effect].map((s) => ({ id: s.id, kind: 'Styles' as const, name: s.name, thing: s })),
  ...l.variables.vars.map((v) => ({ id: v.id, kind: 'Variables' as const, name: v.name, thing: v })),
  ...l.brushes.map((b) => ({ id: b.id, kind: 'Brushes' as const, name: b.name, thing: b })),
];

/** The library without these. A variable that follows one left out keeps the value it has now. */
export function libraryWithout(l: Library, skip: string[]): Library {
  const here = new Set(libraryItems(l).map((i) => i.id));
  const out = new Set(skip.filter((id) => here.has(id)));
  const { skip: _skip, ...rest } = l;
  void _skip;
  if (!out.size) return rest;
  const stays = (x: { id: string }) => !out.has(x.id);
  const vars = l.variables.vars.filter(stays).map((v) => ({
    ...v,
    values: Object.fromEntries(
      Object.entries(v.values).map(([mode, value]) => {
        if (!('alias' in value) || !out.has(value.alias)) return [mode, value];
        const plain = resolveValue(l.variables, value.alias);
        return [mode, v.type === 'string' ? { string: String(plain ?? '') } : (asValue(plain) ?? value)];
      }),
    ),
  }));
  const used = new Set(vars.map((v) => v.collection));
  return {
    ...rest,
    components: l.components.filter((c) => !out.has(c.key)),
    styles: { colour: l.styles.colour.filter(stays), text: l.styles.text.filter(stays), effect: l.styles.effect.filter(stays) },
    variables: { collections: l.variables.collections.filter((c) => used.has(c.id)), vars },
    brushes: l.brushes.filter(stays),
    skip: [...out],
  };
}

/** What's new, changed and gone in `now` against `was`. */
export function libraryChanges(was: Library, now: Library): { added: LibItem[]; changed: LibItem[]; removed: LibItem[] } {
  const before = new Map(libraryItems(was).map((i) => [i.id, i]));
  const items = libraryItems(now);
  const still = new Set(items.map((i) => i.id));
  return {
    added: items.filter((i) => !before.has(i.id)),
    changed: items.filter((i) => before.has(i.id) && JSON.stringify(before.get(i.id)!.thing) !== JSON.stringify(i.thing)),
    removed: [...before.values()].filter((i) => !still.has(i.id)),
  };
}

/** The file's own list with what its libraries hold after it. (Its own wins where both have one: a copy of a file.) */
function join<T extends { id: string; lib?: LibRef }>(list: T[], libs: Library[], of: (l: Library) => T[]): T[] {
  const own = localOnly(list);
  const taken = new Set(own.map((x) => x.id));
  const more = libs.flatMap((l) =>
    of(l).flatMap((x) => {
      if (taken.has(x.id)) return [];
      taken.add(x.id);
      return [{ ...x, lib: { id: l.id, name: l.name } }];
    }),
  );
  return more.length || own.length !== list.length ? [...own, ...more] : list;
}
export const joinStyles = (s: FileStyles, libs: Library[]): FileStyles => ({
  colour: join(s.colour, libs, (l) => l.styles.colour),
  text: join(s.text, libs, (l) => l.styles.text),
  effect: join(s.effect, libs, (l) => l.styles.effect),
});
export const joinBrushes = (list: OwnBrush[], libs: Library[]) => join(list, libs, (l) => l.brushes);
export function joinVariables(model: Variables, libs: Library[]): Variables {
  const own = localVariables(model);
  const collections = join(own.collections, libs, (l) => l.variables.collections);
  if (collections.length === own.collections.length) return own;
  const from = new Map(collections.filter((c) => c.lib).map((c) => [c.id, c.lib!.id]));
  const taken = new Set(own.vars.map((v) => v.id));
  return {
    ...own,
    collections,
    vars: [...own.vars, ...libs.flatMap((l) => l.variables.vars.filter((v) => from.get(v.collection) === l.id && !taken.has(v.id)))],
  };
}

/** The libraries' components, for instances to draw from. */
export function libraryMasters(libs: Library[], into: Masters = new Map()): Masters {
  for (const l of libs)
    for (const c of l.components)
      if (!into.has(c.key)) into.set(c.key, { inner: c.inner, name: c.name, defs: c.defs && new Map(c.defs), look: c.look, desc: c.desc });
  return into;
}

/* ---- Swap library, like Figma's: the same things by name, from another library */

/** What in `to` stands for each thing in `from` (the same kind and name): old id → new id. */
export function swapMap(from: Library, to: Library): Map<string, string> {
  const out = new Map<string, string>();
  const pair = <T>(a: T[], b: T[], id: (x: T) => string, name: (x: T) => string) => {
    for (const x of a) {
      const y = b.find((z) => name(z).toLowerCase() === name(x).toLowerCase());
      if (y) out.set(id(x), id(y));
    }
  };
  pair(from.components, to.components, (c) => c.key, (c) => c.name); // prettier-ignore
  for (const k of ['colour', 'text', 'effect'] as const) pair<{ id: string; name: string }>(from.styles[k], to.styles[k], (s) => s.id, (s) => s.name); // prettier-ignore
  const label = (l: Library) => (v: Variables['vars'][number]) =>
    `${l.variables.collections.find((c) => c.id === v.collection)?.name}/${v.name}:${v.type ?? 'color'}`;
  for (const v of from.variables.vars) {
    const y = to.variables.vars.find((z) => label(to)(z).toLowerCase() === label(from)(v).toLowerCase());
    if (y) out.set(v.id, y.id);
  }
  for (const c of from.variables.collections) {
    const y = to.variables.collections.find((z) => z.name.toLowerCase() === c.name.toLowerCase());
    if (!y) continue;
    out.set(c.id, y.id);
    pair(c.modes, y.modes, (m) => m.id, (m) => m.name); // prettier-ignore
  }
  return out;
}
/** A drawing (or anything kept as text) with those ids in place of the old ones. */
export const swapIds = (text: string, map: Map<string, string>): string =>
  map.size
    ? text.replace(new RegExp(`(?<![\\w-])(?:${[...map.keys()].map((k) => k.replace(/[^\w-]/g, '\\$&')).join('|')})(?![\\w-])`, 'g'), (id) => map.get(id)!)
    : text;
/** Whether a text still uses something of this library that the map has no stand-in for. */
export const stillUses = (text: string, lib: Library, map: Map<string, string>): boolean =>
  [...lib.components.map((c) => c.key), ...Object.values(lib.styles).flatMap((l) => l.map((s) => s.id)), ...lib.variables.vars.map((v) => v.id)].some(
    (id) => !map.has(id) && text.includes(id),
  );
