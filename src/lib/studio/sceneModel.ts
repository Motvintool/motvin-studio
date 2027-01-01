/**
 * The drawing as objects, like Figma's scene graph: a tree of nodes, each with its tag, attributes and children. The
 * SVG text is a form of it, made on demand (`svgOf`) and read back (`sceneOf`); neither is re-made unless something
 * changed. Node ids stay the preorder index, as `parseSvg` gives them, so the selection, undo and every function that
 * works on the text keep working while tools move over one at a time. Each node also has a `key` that is stable for
 * the session (Figma's node id), for what comes later: per-shape history and live edits.
 *
 * Whitespace, words between elements, quotes and the like are kept on each node (`lay`) only where they differ from
 * Studio's plain form, so any text comes back letter for letter, and a file holds the tree, not the text.
 */
import { parseSvg, primeParse, SHAPE_TAGS, CONTAINER_TAGS, type SvgAttr, type SvgDoc, type SvgNode } from './svgDoc';

export type SceneAttr = {
  name: string;
  value: string;
  /** Text between the name and the value, and after it, where not `="` and `"`. */
  lay?: [string, string];
};
/** How a node sits in the text, where not the plain form (no layout: inline, one space between attributes, `/>`). */
export type SceneLayout = {
  /** Text before `<tag` (spaces, a line break, words in a `<text>`, a comment). */
  g?: string;
  /** Pieces of the opening tag around the attributes: before the first, between each, then the end (`/>` or `>`). */
  b?: string[];
  /** Text after the last child (or after the opening tag), before the closing tag: inner words too. */
  t?: string;
  /** The closing tag where not `</tag>`. */
  c?: string;
};
export type SceneNode = {
  /** Stable for the session; not written to the file. */
  key: number;
  tag: string;
  attrs: SceneAttr[];
  children: SceneNode[];
  /** `<tag … />` in the text. */
  selfClosing: boolean;
  lay?: SceneLayout;
};
export type Scene = {
  root: SceneNode | null;
  /** The text as read, for what the tree can't hold (a drawing that doesn't parse): given back as it was. */
  raw?: string;
  /** Text after the root's closing tag. */
  after?: string;
};

let keys = 1;
export const freshKey = () => keys++;

const lately: { source: string; scene: Scene }[] = [];
const textOf = new WeakMap<SceneNode, string>();

/** The scene of an SVG text. The same text gives the same scene (cached, shared: nothing may change it). */
export function sceneOf(source: string): Scene {
  const at = lately.findIndex((e) => e.source === source);
  if (at >= 0) {
    const [hit] = lately.splice(at, 1);
    lately.unshift(hit);
    return hit.scene;
  }
  const scene = readScene(source);
  lately.unshift({ source, scene });
  if (lately.length > 8) lately.pop();
  if (scene.root) textOf.set(scene.root, source);
  return scene;
}

const endOf = (selfClosing: boolean) => (selfClosing ? '/>' : '>');

function readScene(source: string): Scene {
  const doc = parseSvg(source);
  if (!doc.root || doc.error) return { root: null, raw: source };
  const build = (n: SvgNode, from: number): SceneNode => {
    const attrs: SceneAttr[] = n.attrs.map((a) => {
      const pre = source.slice(a.start + a.name.length, a.valueStart);
      const post = source.slice(a.valueEnd, a.end);
      const attr: SceneAttr = { name: a.name, value: a.value };
      if (pre !== '="' || post !== '"') attr.lay = [pre, post];
      return attr;
    });
    const lay: SceneLayout = {};
    const g = source.slice(from, n.start);
    if (g) lay.g = g;
    const b: string[] = [];
    let at = n.nameEnd;
    for (const a of n.attrs) {
      b.push(source.slice(at, a.start));
      at = a.end;
    }
    b.push(source.slice(at, n.openEnd));
    if (b.some((p, i) => p !== (i === b.length - 1 ? endOf(n.selfClosing) : ' '))) lay.b = b;
    let kids: SceneNode[] = [];
    if (!n.selfClosing) {
      let pos = n.openEnd;
      kids = n.children.map((c) => {
        const child = doc.nodes[c];
        const made = build(child, pos);
        pos = child.end;
        return made;
      });
      const t = source.slice(pos, n.closeStart);
      if (t) lay.t = t;
      const c = source.slice(n.closeStart, n.end);
      if (c !== `</${n.tag}>`) lay.c = c;
    }
    const node: SceneNode = { key: freshKey(), tag: n.tag, attrs, children: kids, selfClosing: n.selfClosing };
    if (Object.keys(lay).length) node.lay = lay;
    return node;
  };
  const root = build(doc.root, 0);
  const after = source.slice(doc.root.end);
  return after ? { root, after } : { root };
}

const quote = (v: string) => (v.includes('"') ? v.replace(/"/g, '&quot;') : v);

/**
 * The SVG text of a scene. Text the scene was read from comes back letter for letter; after a change, everything but
 * the changed attributes is as it was.
 */
export function svgOf(scene: Scene): string {
  const root = scene.root;
  if (!root) return scene.raw ?? '';
  const known = textOf.get(root);
  if (known !== undefined) return known;
  const { text, doc } = writeDoc(scene);
  if (doc) primeParse(doc);
  textOf.set(root, text);
  if (!lately.some((e) => e.source === text)) {
    lately.unshift({ source: text, scene });
    if (lately.length > 8) lately.pop();
  }
  return text;
}

/** The text written afresh from the tree (what `svgOf` gives without its cache). */
export function writeSvg(scene: Scene): string {
  return writeDoc(scene).text;
}

/**
 * The text of a scene and, in the same pass, its `SvgDoc` (every node with its text positions): what `parseSvg` of
 * that text would give, without reading the text again.
 */
export function writeDoc(scene: Scene): { text: string; doc: SvgDoc | null } {
  const root = scene.root;
  if (!root) {
    const text = scene.raw ?? '';
    return { text, doc: null };
  }
  const out: string[] = [];
  let at = 0;
  const push = (t: string) => {
    out.push(t);
    at += t.length;
  };
  const nodes: SvgNode[] = [];
  const write = (n: SceneNode, parent: number | null) => {
    const lay = n.lay;
    if (lay?.g) push(lay.g);
    const start = at;
    push(`<${n.tag}`);
    const nameEnd = at;
    const b = lay?.b;
    const attrs: SvgAttr[] = [];
    n.attrs.forEach((a, i) => {
      push(b?.[i] ?? ' ');
      const aStart = at;
      push(a.name);
      push(a.lay?.[0] ?? '="');
      const valueStart = at;
      push(a.lay ? a.value : quote(a.value));
      const valueEnd = at;
      push(a.lay?.[1] ?? '"');
      attrs.push({ name: a.name, value: a.value, start: aStart, end: at, valueStart, valueEnd });
    });
    push(b?.[n.attrs.length] ?? endOf(n.selfClosing));
    const openEnd = at;
    const node: SvgNode = {
      id: nodes.length,
      tag: n.tag,
      attrs,
      start,
      openEnd,
      end: openEnd,
      closeStart: openEnd,
      nameEnd,
      selfClosing: n.selfClosing,
      parent,
      children: [],
    };
    if (parent !== null) nodes[parent].children.push(node.id);
    nodes.push(node);
    if (n.selfClosing) return;
    for (const c of n.children) write(c, node.id);
    if (lay?.t) push(lay.t);
    node.closeStart = at;
    push(lay?.c ?? `</${n.tag}>`);
    node.end = at;
  };
  write(root, null);
  if (scene.after) push(scene.after);
  const text = out.join('');
  const collect = (node: SvgNode, into: SvgNode[]) => {
    for (const id of node.children) {
      const child = nodes[id];
      if (SHAPE_TAGS.has(child.tag)) into.push(child);
      else if (CONTAINER_TAGS.has(child.tag)) collect(child, into);
    }
    return into;
  };
  return { text, doc: { source: text, nodes, root: nodes[0], shapes: collect(nodes[0], []), error: null } };
}

/** Every node in document order: the index is the node's id, as `parseSvg` numbers them. */
export function nodesOf(scene: Scene): SceneNode[] {
  const out: SceneNode[] = [];
  const walk = (n: SceneNode) => {
    out.push(n);
    for (const c of n.children) walk(c);
  };
  if (scene.root) walk(scene.root);
  return out;
}

export const sceneAttr = (n: SceneNode, name: string) => n.attrs.find((a) => a.name === name)?.value;

/** The node with these attributes set (null removes); new ones go after the others, so geometry stays first. */
export function withAttrs(n: SceneNode, updates: Record<string, string | null>): SceneNode {
  let attrs = n.attrs;
  let b = n.lay?.b;
  let changed = false;
  for (const [name, value] of Object.entries(updates)) {
    const at = attrs.findIndex((a) => a.name === name);
    if (value === null) {
      if (at < 0) continue;
      attrs = attrs.filter((_, i) => i !== at);
      if (b) b = b.filter((_, i) => i !== at);
    } else if (at < 0) {
      attrs = [...attrs, { name, value }];
      if (b) b = [...b.slice(0, -1), ' ', b[b.length - 1]];
    } else if (attrs[at].value === value) continue;
    // A changed value is written plainly (double quotes), as the text path does.
    else attrs = attrs.map((a, i) => (i === at ? { name, value } : a));
    changed = true;
  }
  if (!changed) return n;
  const next: SceneNode = { ...n, attrs };
  if (b !== n.lay?.b) next.lay = { ...n.lay, b };
  return next;
}

/**
 * The scene with `change` applied to the nodes with these ids; only the path to each changed node is copied, the rest
 * is shared, so an undo step holding the old scene costs little.
 */
export function updateNodes(scene: Scene, ids: Iterable<number>, change: (n: SceneNode, id: number) => SceneNode): Scene {
  const want = new Set(ids);
  if (!scene.root || !want.size) return scene;
  let i = -1;
  const walk = (n: SceneNode): SceneNode => {
    const id = ++i;
    let node = want.has(id) ? change(n, id) : n;
    let kids: SceneNode[] | null = null;
    n.children.forEach((c, k) => {
      const next = walk(c);
      if (next !== c) (kids ??= [...n.children])[k] = next;
    });
    if (kids) node = { ...node, children: kids };
    return node;
  };
  const root = walk(scene.root);
  return root === scene.root ? scene : { ...scene, root };
}

/*
 * Edits as objects (Figma's way): what the text-edit helpers of svgDoc.ts describe, applied to the tree instead of
 * the text. Each gives the very text the text edit would, so either way of applying an edit reads the same.
 */
export type Op =
  | { kind: 'attr'; id: number; name: string; value: string }
  | { kind: 'unattr'; id: number; name: string }
  | { kind: 'remove'; id: number }
  | { kind: 'after'; id: number; markup: string }
  | { kind: 'append'; markup: string }
  | { kind: 'replace'; id: number; markup: string }
  | { kind: 'insert'; id: number; where: 'before' | 'after' | 'open' | 'inside'; markup: string }
  | { kind: 'inner'; id: number; markup: string };

type Mut = SceneNode & { up: Mut | null };

type Frag = { kids: SceneNode[]; lead: string; trail: string };
/**
 * The markup's elements as nodes, with the text before the first and after the last (all of it as `lead` when there
 * is no element); null where it won't read as markup.
 */
function fragment(markup: string): Frag | null {
  if (!markup.includes('<')) return { kids: [], lead: markup, trail: '' };
  const scene = readScene(`<svg>${markup}</svg>`);
  const root = scene.root;
  if (!root || scene.after || root.children.length + 1 !== countTags(markup)) return null;
  if (!root.children.length) return { kids: [], lead: root.lay?.t ?? markup, trail: '' };
  const first = root.children[0];
  const lead = first.lay?.g ?? '';
  const kids = root.children.map((k, i) => (i === 0 && lead ? { ...k, lay: withoutG(k.lay) } : k));
  return { kids, lead, trail: root.lay?.t ?? '' };
}
/** How many elements the markup opens at its top level plus one: a cheap check that nothing was swallowed. */
function countTags(markup: string): number {
  const doc = parseSvg(`<svg>${markup}</svg>`);
  return doc.error || !doc.root ? -1 : doc.root.children.length + 1;
}
const withoutG = (lay?: SceneLayout): SceneLayout | undefined => {
  if (!lay) return undefined;
  const { g: _g, ...rest } = lay;
  void _g;
  return Object.keys(rest).length ? rest : undefined;
};
const withG = (n: SceneNode, g: string): SceneNode => {
  const lay = { ...n.lay };
  if (g) lay.g = g;
  else delete lay.g;
  return Object.keys(lay).length ? { ...n, lay } : { ...n, lay: undefined };
};
/** The text that follows a child: the next child's gap, or its parent's tail. */
function gapAfter(parent: Mut, index: number): string {
  const next = parent.children[index + 1];
  return next ? (next.lay?.g ?? '') : (parent.lay?.t ?? '');
}
function setGapAfter(parent: Mut, index: number, text: string) {
  const next = parent.children[index + 1];
  if (next) {
    // Changed in place: every node here is this edit's own copy, and later edits still find it by identity.
    const lay = { ...next.lay };
    if (text) lay.g = text;
    else delete lay.g;
    next.lay = Object.keys(lay).length ? lay : undefined;
  } else {
    const lay = { ...parent.lay };
    if (text) lay.t = text;
    else delete lay.t;
    parent.lay = Object.keys(lay).length ? lay : undefined;
  }
}
/** `indentOf`: the whitespace the node's line starts with, or two spaces. */
function indentOf(n: SceneNode): string {
  const g = n.lay?.g ?? '';
  const nl = g.lastIndexOf('\n');
  if (nl < 0) return '  ';
  const tail = g.slice(nl + 1);
  return /^\s*$/.test(tail) ? tail : '  ';
}

/**
 * The edits applied to the drawing's tree; the new text. Null where an edit can't be done on the tree (markup that
 * doesn't read, a node that isn't there): the caller then edits the text.
 */
export function applyOps(source: string, edits: { start: number; end: number; op: Op }[]): string | null {
  const scene = sceneOf(source);
  if (!scene.root) return null;
  // A copy of every node, with parents, so edits can change it freely; attribute lists are shared till changed.
  const nodes: Mut[] = [];
  const copy = (n: SceneNode, up: Mut | null): Mut => {
    const m: Mut = { ...n, children: [], up };
    nodes.push(m);
    m.children = n.children.map((c) => copy(c, m));
    return m;
  };
  const root = copy(scene.root, null);
  const gone = new Set<Mut>();
  const indexIn = (n: Mut) => n.up!.children.indexOf(n);
  // Attributes first (they move nothing), then the structure.
  for (const { op } of edits) {
    if (op.kind === 'attr' || op.kind === 'unattr') {
      const n = nodes[op.id];
      if (!n) return null;
      const attrs = n.attrs;
      const at = attrs.findIndex((a) => a.name === op.name);
      let b = n.lay?.b;
      if (op.kind === 'attr') {
        const value = escapeAttr(op.value);
        if (at >= 0) n.attrs = attrs.map((a, i) => (i === at ? { name: a.name, value } : a));
        else {
          n.attrs = [...attrs, { name: op.name, value }];
          if (b) b = [...b.slice(0, -1), ' ', b[b.length - 1]];
        }
      } else {
        if (at < 0) continue;
        n.attrs = attrs.filter((_, i) => i !== at);
        if (b) b = b.filter((_, i) => i !== at);
      }
      if (b !== n.lay?.b) n.lay = { ...n.lay, b };
    }
  }
  // The structure, in the order the text path takes: by place in the text, and at one place, edits given later
  // first; several put at one spot follow each other in that order.
  const order = edits.map((e, i) => ({ e, i })).filter(({ e }) => e.op.kind !== 'attr' && e.op.kind !== 'unattr');
  order.sort((a, b) => a.e.start - b.e.start || a.e.end - b.e.end || b.i - a.i);
  const placed = new Map<string, number>();
  const put = (parent: Mut, k: number, f: Frag, lead: string, anchor: string) => {
    // New siblings after child k (k = -1: first), after any put at this anchor already.
    const n = placed.get(anchor) ?? 0;
    placed.set(anchor, n + f.kids.length);
    const at = k + n;
    const after = gapAfter(parent, at);
    if (!f.kids.length) return setGapAfter(parent, at, lead + f.lead + after);
    const kids = [withG(f.kids[0], lead + f.lead), ...f.kids.slice(1)];
    parent.children.splice(at + 1, 0, ...kids);
    setGapAfter(parent, at + kids.length, f.trail + after);
  };
  for (const { e } of order) {
    const op = e.op;
    if (op.kind === 'append') {
      const f = fragment(op.markup);
      if (!f || !f.kids.length) return null;
      if (root.selfClosing) {
        // `<svg ... />` → `<svg ...>` + child + `</svg>`
        const b = root.lay?.b ? [...root.lay.b] : [...root.attrs.map(() => ' '), '/>'];
        const last = b[b.length - 1];
        const slash = last.lastIndexOf('/');
        b[b.length - 1] = `${last.slice(0, slash)}>`;
        root.selfClosing = false;
        root.lay = { ...root.lay, b };
        root.children = [withG(f.kids[0], `\n  ${f.lead}`), ...f.kids.slice(1)];
        setGapAfter(root, root.children.length - 1, `${f.trail}\n`);
        continue;
      }
      const lastChild = root.children.length ? root.children[root.children.length - 1] : null;
      if (lastChild) put(root, root.children.length - 1, f, `\n${indentOf(lastChild)}`, `after ${root.children.length - 1}`);
      else {
        const t = root.lay?.t ?? '';
        root.children = [withG(f.kids[0], `${t}  ${f.lead}`), ...f.kids.slice(1)];
        setGapAfter(root, root.children.length - 1, `${f.trail}\n`);
      }
      continue;
    }
    const n = nodes[op.id];
    if (!n || gone.has(n)) return null;
    const parent = n.up;
    if (op.kind === 'inner') {
      const f = fragment(op.markup);
      if (!f) return null;
      if (n.selfClosing) {
        if (!parent) return null;
        put(parent, indexIn(n), f, '', `after ${op.id}`);
        continue;
      }
      for (const c of n.children) gone.add(c as Mut);
      n.children = f.kids.length ? [withG(f.kids[0], f.lead), ...f.kids.slice(1)] : [];
      const lay = { ...n.lay };
      const t = f.kids.length ? f.trail : f.lead;
      if (t) lay.t = t;
      else delete lay.t;
      n.lay = Object.keys(lay).length ? lay : undefined;
      continue;
    }
    if (op.kind === 'insert') {
      const f = fragment(op.markup);
      if (!f) return null;
      const where = n.selfClosing && (op.where === 'open' || op.where === 'inside') ? 'after' : op.where;
      if (where === 'open') {
        put(n, -1, f, '', `open ${op.id}`);
      } else if (where === 'inside') {
        put(n, n.children.length - 1, f, '', `inside ${op.id}`);
      } else {
        if (!parent) return null;
        const k = indexIn(n);
        if (where === 'after') put(parent, k, f, '', `after ${op.id}`);
        else {
          // Before: the markup lands after the node's own gap; the node keeps what trails the markup.
          const g = n.lay?.g ?? '';
          const m = placed.get(`before ${op.id}`) ?? 0;
          if (!f.kids.length) {
            n.lay = { ...n.lay, g: g + f.lead };
            if (!n.lay.g) delete n.lay.g;
            continue;
          }
          const kids = [withG(f.kids[0], m ? f.lead : g + f.lead), ...f.kids.slice(1)];
          parent.children.splice(k, 0, ...kids);
          placed.set(`before ${op.id}`, m + kids.length);
          const lay = { ...n.lay };
          if (f.trail) lay.g = f.trail;
          else delete lay.g;
          n.lay = Object.keys(lay).length ? lay : undefined;
        }
      }
      continue;
    }
    if (!parent) return null;
    if (op.kind === 'after') {
      const f = fragment(op.markup);
      if (!f) return null;
      put(parent, indexIn(n), f, `\n${indentOf(n)}`, `after ${op.id}`);
      continue;
    }
    if (op.kind === 'replace') {
      const f = fragment(op.markup);
      if (!f) return null;
      const k = indexIn(n);
      const g = n.lay?.g ?? '';
      const after = gapAfter(parent, k);
      parent.children.splice(k, 1);
      gone.add(n);
      for (const c of n.children) gone.add(c as Mut);
      if (!f.kids.length) setGapAfter(parent, k - 1, g + f.lead + after);
      else {
        const kids = [withG(f.kids[0], g + f.lead), ...f.kids.slice(1)];
        parent.children.splice(k, 0, ...kids);
        setGapAfter(parent, k + kids.length - 1, f.trail + after);
      }
      continue;
    }
    // remove: the element, and its line when it sits alone on one (removeNodeEdit).
    const k = indexIn(n);
    const g = n.lay?.g ?? '';
    const ws = /[ \t]*$/.exec(g)![0];
    const before = g.slice(0, g.length - ws.length);
    let next = gapAfter(parent, k);
    let lead: string;
    if (before.endsWith('\n')) {
      lead = before;
      if (next.startsWith('\r')) next = next.slice(1);
      if (next.startsWith('\n')) next = next.slice(1);
      else lead = before.slice(0, -1);
    } else lead = g;
    parent.children.splice(k, 1);
    gone.add(n);
    for (const c of n.children) gone.add(c as Mut);
    setGapAfter(parent, k - 1, lead + next);
  }
  const fresh = (m: Mut): SceneNode => {
    const { up: _up, ...n } = m;
    void _up;
    return { ...n, key: freshKey(), children: m.children.map((c) => fresh(c as Mut)) };
  };
  return svgOf({ ...scene, root: fresh(root) });
}

function escapeAttr(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}
