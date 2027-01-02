import {
  addCollection,
  addMode,
  addVariable,
  blankValue,
  freeName,
  groupOf,
  joinColour,
  leafOf,
  modesIn,
  newVarId,
  normColour,
  resolveValue,
  rootCollection,
  setValueIn,
  splitColour,
  typeOf,
  valueIn,
  type ColourVariable,
  type VarCollection,
  type Variables,
  type VarType,
  type VarValue,
} from './variables';

/** What the Variables window does to whole tables: order, groups, copies between files, and modes as design tokens. */

/* ------------------------------------------------------------------ order */

/** Figma's Reorder collections: one put before another (null: last). An extended one stays under its parent. */
export function moveCollection(model: Variables, id: string, before: string | null): Variables {
  const one = model.collections.find((c) => c.id === id);
  if (!one || id === before) return model;
  const rest = model.collections.filter((c) => c.id !== id);
  const at = before ? rest.findIndex((c) => c.id === before) : -1;
  return { ...model, collections: underParents(at < 0 ? [...rest, one] : [...rest.slice(0, at), one, ...rest.slice(at)]) };
}
/** Sort A to Z. */
export const sortCollections = (model: Variables): Variables => ({
  ...model,
  collections: underParents([...model.collections].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }))),
});
function underParents(list: VarCollection[]): VarCollection[] {
  const ids = new Set(list.map((c) => c.id));
  const put = (c: VarCollection): VarCollection[] => [c, ...list.filter((x) => x.parent === c.id).flatMap(put)];
  return list.filter((c) => !c.parent || !ids.has(c.parent)).flatMap(put);
}

/** A mode moved to another column; the first one is the default, like Figma's. */
export function moveMode(model: Variables, collection: string, mode: string, to: number): Variables {
  return {
    ...model,
    collections: model.collections.map((c) => {
      const from = c.modes.findIndex((m) => m.id === mode);
      if (c.id !== collection || from < 0) return c;
      const modes = c.modes.filter((m) => m.id !== mode);
      modes.splice(Math.max(0, Math.min(modes.length, to)), 0, c.modes[from]);
      return { ...c, modes };
    }),
  };
}

/* ----------------------------------------------------------------- groups */

const inGroup = (v: ColourVariable, g: string) => groupOf(v.name) === g || groupOf(v.name).startsWith(`${g}/`);
const freeGroup = (vars: ColourVariable[], base: string) => {
  let name = base;
  for (let k = 2; vars.some((v) => inGroup(v, name)); k++) name = `${base} ${k}`;
  return name;
};
/** A copy of a group with its variables, after it. Aliases inside it point at the copies. */
export function duplicateGroup(model: Variables, collection: string, group: string): { model: Variables; group: string } {
  const mine = model.vars.filter((v) => v.collection === collection);
  const from = mine.filter((v) => inGroup(v, group));
  if (!from.length) return { model, group };
  const name = freeGroup(mine, `${group} copy`);
  const ids = new Map(from.map((v) => [v.id, newVarId()]));
  const copies = from.map((v) => ({
    ...v,
    id: ids.get(v.id)!,
    name: name + v.name.slice(group.length),
    values: Object.fromEntries(Object.entries(v.values).map(([m, x]) => [m, 'alias' in x && ids.has(x.alias) ? { ...x, alias: ids.get(x.alias)! } : x])),
  }));
  const at = model.vars.indexOf(from[from.length - 1]) + 1;
  return { model: { ...model, vars: [...model.vars.slice(0, at), ...copies, ...model.vars.slice(at)] }, group: name };
}
/** A group dropped into another one ("" for the top level), like Figma's. */
export function nestGroup(model: Variables, collection: string, group: string, into: string): { model: Variables; group: string } {
  const mine = model.vars.filter((v) => v.collection === collection);
  const want = (into ? `${into}/` : '') + leafOf(group);
  if (into === group || into.startsWith(`${group}/`) || want === group) return { model, group };
  const name = freeGroup(mine, want);
  return {
    model: {
      ...model,
      vars: model.vars.map((v) => (v.collection === collection && inGroup(v, group) ? { ...v, name: name + v.name.slice(group.length) } : v)),
    },
    group: name,
  };
}

/* ------------------------------------------------------------------- find */

/** Whether a search finds this variable: by its name, its group, or a value (also one it follows). */
export function matches(model: Variables, v: ColourVariable, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q || v.name.toLowerCase().includes(q)) return true;
  const col = model.collections.find((c) => c.id === v.collection);
  return (col?.modes ?? []).some((m) => {
    const val = valueIn(model, v, m.id);
    const is = resolveValue(model, v.id, { [v.collection]: m.id });
    const to = 'alias' in val ? model.vars.find((x) => x.id === val.alias)?.name : '';
    return String(is ?? '').toLowerCase().includes(q) || !!to?.toLowerCase().includes(q); // prettier-ignore
  });
}

/* ---------------------------------------------------- copies between files */

/** What the clipboard (or a paste into another file) holds: whole variables, with what they follow spelled out. */
export type VarClip = { collection: string; modes: string[]; vars: (Omit<ColourVariable, 'values' | 'collection'> & { values: VarValue[] })[] };

export function copyVariables(model: Variables, ids: string[]): VarClip | null {
  const vars = model.vars.filter((v) => ids.includes(v.id));
  const col = vars.length ? model.collections.find((c) => c.id === vars[0].collection) : undefined;
  if (!col) return null;
  return {
    collection: col.name,
    modes: col.modes.map((m) => m.name),
    vars: vars.map(({ collection: _c, values: _v, ...v }) => ({
      ...v,
      values: col.modes.map((m) => {
        const val = valueIn(model, { ...v, collection: _c, values: _v }, m.id);
        const out = (id?: string) => !!id && !ids.includes(id);
        if (!(('alias' in val && out(val.alias)) || ('fade' in val && out(val.fade)))) return val;
        return asValue(v.type ?? 'color', resolveValue(model, v.id, { [_c]: m.id }));
      }),
    })),
  };
}

const asValue = (type: VarType, raw: string | number | boolean | null): VarValue =>
  type === 'number'
    ? { number: Number(raw) || 0 }
    : type === 'string'
      ? { string: String(raw ?? '') }
      : type === 'boolean'
        ? { boolean: raw === true }
        : { color: normColour(String(raw ?? '#000000')) };

/**
 * Pastes variables into a collection (a mode with the same name gets that mode's value, the others the first one's).
 * `ids`: each copied variable's new id. An alias still points at the variable it did when that's in this file.
 */
export function pasteVariables(model: Variables, clip: VarClip, collection?: string): { model: Variables; ids: Map<string, string> } {
  let m = model;
  let col = m.collections.find((c) => c.id === collection && !c.parent);
  if (!col) {
    const made = addCollection(m, clip.collection);
    m = {
      ...made.model,
      collections: made.model.collections.map((c) => (c.id === made.id ? { ...c, modes: clip.modes.map((name) => ({ id: newVarId(), name })) } : c)),
    };
    col = m.collections.find((c) => c.id === made.id)!;
  }
  const ids = new Map(clip.vars.map((v) => [v.id, newVarId()]));
  const names = clip.modes;
  for (const v of clip.vars) {
    const name = m.vars.some((x) => x.collection === col!.id && x.name === v.name) ? freeName(m, col.id, `${v.name} copy`) : v.name;
    const moved = (x: VarValue): VarValue => {
      const to = (id: string) => ids.get(id) ?? id;
      return 'alias' in x ? { ...x, alias: to(x.alias), ...(x.fade ? { fade: to(x.fade) } : {}) } : 'fade' in x && x.fade ? { ...x, fade: to(x.fade) } : x;
    };
    const values = Object.fromEntries(
      col.modes.map((md, i) => [md.id, moved(v.values[names.indexOf(md.name)] ?? v.values[names.length === col!.modes.length ? i : 0])]),
    );
    m = { ...m, vars: [...m.vars, { ...v, id: ids.get(v.id)!, name, collection: col.id, values }] };
  }
  return { model: m, ids };
}

/**
 * Layers pasted from another file, like Figma's "copy variables": the ones they use are found by the same collection and
 * name here, else made in a collection of their own. Gives each old id's new one.
 */
export function adoptVariables(model: Variables, clips: VarClip[]): { model: Variables; ids: Map<string, string>; made: number } {
  let m = model;
  const ids = new Map<string, string>();
  let made = 0;
  for (const clip of clips) {
    const col = m.collections.find((c) => !c.parent && !c.lib && c.name === clip.collection);
    const fresh: VarClip['vars'] = [];
    for (const v of clip.vars) {
      const here = col && m.vars.find((x) => x.collection === col.id && x.name === v.name && typeOf(x) === (v.type ?? 'color'));
      if (here) ids.set(v.id, here.id);
      else fresh.push(v);
    }
    if (!fresh.length) continue;
    const next = pasteVariables(m, { ...clip, vars: fresh }, col?.id);
    m = next.model;
    made += fresh.length;
    for (const [from, to] of next.ids) ids.set(from, to);
  }
  return { model: m, ids, made };
}

/* --------------------------------------------------------- design tokens */

type Json = { [k: string]: unknown };
const isObj = (x: unknown): x is Json => !!x && typeof x === 'object' && !Array.isArray(x);
const round = (n: number) => Math.round(n * 1e6) / 1e6;

/** One mode as a design tokens file (the W3C format Figma reads and writes). */
export function exportMode(model: Variables, collection: string, mode: string): string {
  const root = rootCollection(model, collection);
  const tree: Json = {};
  for (const v of model.vars.filter((x) => x.collection === root?.id)) {
    const val = valueIn(model, v, mode);
    const is = resolveValue(model, v.id, { [v.collection]: mode });
    const to = 'alias' in val && val.alpha === undefined && !val.fade ? model.vars.find((x) => x.id === val.alias) : undefined;
    const ext: Json = {};
    if (typeOf(v) === 'boolean') ext['com.figma.type'] = 'boolean';
    if (to && to.collection !== v.collection)
      ext['com.figma.aliasData'] = {
        targetVariableID: to.id,
        targetVariableName: to.name,
        targetVariableSetID: to.collection,
        targetVariableSetName: model.collections.find((c) => c.id === to.collection)?.name,
      };
    const type = typeOf(v);
    const { hex, alpha } = splitColour(type === 'color' ? String(is ?? '#000000') : '#000000');
    const token: Json = {
      $type: type === 'boolean' ? 'number' : type,
      $value:
        to && to.collection === v.collection
          ? `{${path(to.name).join('.')}}`
          : type === 'color'
            ? { colorSpace: 'srgb', components: [1, 3, 5].map((i) => round(parseInt(hex.slice(i, i + 2), 16) / 255)), alpha, hex: hex.toUpperCase() }
            : type === 'boolean'
              ? Number(is === true)
              : is,
      ...(v.description ? { $description: v.description } : {}),
      ...(Object.keys(ext).length ? { $extensions: ext } : {}),
    };
    const parts = path(v.name);
    let at = tree;
    for (const p of parts.slice(0, -1)) at = (isObj(at[p]) ? at[p] : (at[p] = {})) as Json;
    const leaf = parts[parts.length - 1];
    // (A variable with the name of a group: kept inside it.)
    at[leaf] = isObj(at[leaf]) ? { ...(at[leaf] as Json), ...token } : token;
  }
  return JSON.stringify(tree, null, 2);
}
const path = (name: string) =>
  name
    .split('/')
    .map((p) => p.trim())
    .filter(Boolean);
/** "Brand Light.tokens.json", like Figma's export. */
export const tokenFileName = (model: Variables, collection: string, mode: string) => {
  const c = model.collections.find((x) => x.id === collection);
  const clean = (s: string) => s.replace(/[\\/:*?"<>|]/g, ' ').trim();
  return `${clean(c?.name ?? 'Variables')}.${clean((c && modesIn(model, c).find((m) => m.id === mode)?.name) ?? 'Mode')}.tokens.json`;
};

type Token = { name: string; type: VarType; value?: string | number | boolean; ref?: string; far?: Json; description?: string };
/** The tokens of a file that make variables (the kinds Figma takes). Null when it isn't a tokens file. */
export function readTokens(text: string): Token[] | null {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isObj(json)) return null;
  const out = new Map<string, Token>();
  const refs = new Map<string, string>();
  const walk = (at: Json, names: string[], kind?: string) => {
    const type = typeof at.$type === 'string' ? at.$type : kind;
    if ('$value' in at && names.length) {
      const name = names.join('/');
      const ext = isObj(at.$extensions) ? at.$extensions : {};
      const told = (ext['com.figma.type'] as string | undefined) ?? type;
      const t = tokenOf(told, at.$value);
      const ref = typeof at.$value === 'string' ? /^\{([^{}]+)\}$/.exec(at.$value.trim())?.[1] : undefined;
      if (ref) refs.set(name, ref.split('.').join('/'));
      if ((t || ref) && !out.has(name))
        out.set(name, {
          name,
          type: t?.type ?? typeNamed(told) ?? 'string',
          value: ref ? undefined : t?.value,
          ...(ref ? { ref: ref.split('.').join('/') } : {}),
          ...(isObj(ext['com.figma.aliasData']) ? { far: ext['com.figma.aliasData'] as Json } : {}),
          ...(typeof at.$description === 'string' ? { description: at.$description } : {}),
        });
    }
    for (const [k, v] of Object.entries(at)) if (!k.startsWith('$') && isObj(v)) walk(v, [...names, ...path(k)], type);
  };
  walk(json, []);
  // A reference takes the kind of what it points at; one to nothing is left out.
  for (const t of out.values()) {
    let to = t.ref ? out.get(t.ref) : undefined;
    for (let k = 0; to?.ref && k < 50; k++) to = out.get(to.ref);
    if (t.ref && (!to || to.ref)) out.delete(t.name);
    else if (to) t.type = to.type;
  }
  return out.size ? [...out.values()] : null;
}
const typeNamed = (t?: string): VarType | null =>
  t === 'color' || t === 'number' || t === 'string' || t === 'boolean'
    ? t
    : t === 'dimension' || t === 'duration'
      ? 'number'
      : t === 'fontFamily'
        ? 'string'
        : null;
function tokenOf(type: string | undefined, raw: unknown): { type: VarType; value: string | number | boolean } | null {
  const unit = isObj(raw) ? raw.unit : typeof raw === 'string' ? /[a-z%]+$/i.exec(raw.trim())?.[0] : undefined;
  const num = Number(isObj(raw) ? raw.value : typeof raw === 'string' ? raw.trim().replace(/[a-z%]+$/i, '') : raw);
  if (type === 'boolean') return typeof raw === 'boolean' || typeof raw === 'number' ? { type, value: !!raw } : null;
  if (type === 'number') return typeof raw === 'number' ? { type, value: raw } : null;
  if (type === 'dimension') return Number.isFinite(num) && (!unit || unit === 'px') ? { type: 'number', value: num } : null;
  if (type === 'duration') return Number.isFinite(num) && unit === 's' ? { type: 'number', value: num } : null;
  if (type === 'string' || type === 'fontFamily') return typeof raw === 'string' ? { type: 'string', value: raw } : null;
  if (type !== 'color') return null;
  if (typeof raw === 'string') return /^#([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(raw.trim()) ? { type, value: normColour(raw) } : null;
  if (!isObj(raw) || !Array.isArray(raw.components) || raw.components.length !== 3) return null;
  const c = raw.components.map(Number);
  if (!c.every(Number.isFinite)) return null;
  const rgb = raw.colorSpace === 'hsl' ? fromHsl(c[0], c[1] / 100, c[2] / 100) : raw.colorSpace === 'srgb' ? c : null;
  if (!rgb) return null;
  const hex = `#${rgb.map((x) => Math.round(Math.max(0, Math.min(1, x)) * 255).toString(16).padStart(2, '0')).join('')}`; // prettier-ignore
  return { type, value: joinColour(hex, typeof raw.alpha === 'number' ? Math.max(0, Math.min(1, raw.alpha)) : 1) };
}
function fromHsl(h: number, s: number, l: number): number[] {
  const f = (n: number) => {
    const k = (n + h / 30) % 12;
    return l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

const known = (model: Variables, t: Token, collection: string): ColourVariable | undefined => {
  const fits = (v: ColourVariable) => typeOf(v) === t.type;
  if (t.far) {
    const f = t.far;
    return (
      model.vars.find((v) => v.id === f.targetVariableID && fits(v)) ??
      model.vars.find((v) => v.collection === f.targetVariableSetID && v.name === f.targetVariableName && fits(v)) ??
      model.vars.find(
        (v) => v.name === f.targetVariableName && fits(v) && model.collections.find((c) => c.id === v.collection)?.name === f.targetVariableSetName,
      )
    );
  }
  return t.ref ? model.vars.find((v) => v.collection === collection && v.name === t.ref && fits(v)) : undefined;
};
const tokenValue = (model: Variables, t: Token, collection: string): VarValue | null => {
  const to = known(model, t, collection);
  return to ? { alias: to.id } : t.value !== undefined ? asValue(t.type, t.value) : null;
};

/** Import mode: the variables with a token's name and type take its value in this mode. Gives how many changed. */
export function importMode(model: Variables, mode: string, collection: string, tokens: Token[]): { model: Variables; changed: number } {
  const root = rootCollection(model, collection);
  let m = model;
  let changed = 0;
  for (const t of tokens) {
    const v = root && m.vars.find((x) => x.collection === root.id && x.name === t.name && typeOf(x) === t.type);
    const val = v && tokenValue(m, t, root.id);
    if (!v || !val || ('alias' in val && val.alias === v.id) || JSON.stringify(valueIn(m, v, mode)) === JSON.stringify(val)) continue;
    m = setValueIn(m, v.id, mode, val);
    changed++;
  }
  return { model: m, changed };
}

/** Token files dropped on an empty collection: a mode for each, with the tokens all of them have. */
export function importModes(model: Variables, collection: string, files: { name: string; tokens: Token[] }[]): { model: Variables; made: number } {
  const col = model.collections.find((c) => c.id === collection && !c.parent);
  if (!col || !files.length) return { model, made: 0 };
  const shared = files[0].tokens.filter((t) => files.every((f) => f.tokens.some((x) => x.name === t.name && x.type === t.type)));
  if (!shared.length) return { model, made: 0 };
  let m = model;
  const modes = files.map((f, i) => {
    if (i > 0) m = addMode(m, collection).model;
    const c = m.collections.find((x) => x.id === collection)!;
    const id = c.modes[i].id;
    m = {
      ...m,
      collections: m.collections.map((x) => (x.id === collection ? { ...x, modes: x.modes.map((md) => (md.id === id ? { ...md, name: f.name } : md)) } : x)),
    };
    return id;
  });
  for (const t of shared) {
    const blank = blankValue({ id: '', name: '', collection, values: {}, type: t.type });
    const made = addVariable(m, t.value ?? Object.values(blank)[0], { collection, name: t.name, type: t.type });
    m = { ...made.model, vars: made.model.vars.map((v) => (v.id === made.id && t.description ? { ...v, description: t.description } : v)) };
  }
  files.forEach((f, i) => {
    m = importMode(m, modes[i], collection, f.tokens).model;
  });
  return { model: m, made: shared.length };
}
/** A token file's mode name: "Brand.Dark.tokens.json" → "Dark". */
export const modeNameOf = (file: string) =>
  file
    .replace(/\.json$/i, '')
    .replace(/\.tokens$/i, '')
    .split('.')
    .pop()!
    .trim() || 'Mode 1';
