import { applyEdits, attr, parseSvg, removeNodeEdit, setAttrEdit, type SvgDoc, type SvgNode, type TextEdit } from './svgDoc';
import { MADE_ATTR } from './warp';

/**
 * A gradient (or a stack of fills) is one definition its shapes share, so colours in it bound to variables can only be
 * drawn in one mode. Like Figma, each shape shows them in its own: one drawn in another mode than the artboard's points
 * at a made copy in that mode. The copies are made last, at every refresh, and go back to the one they came from
 * (`plainPaints`) before anything is changed, so editing, styles and instances only ever see that one.
 */
const OF_ATTR = 'data-mvs-mode-of';
const MADE = 'mode-paints';
const TAIL = /-vm-[0-9a-z]+(?=\))/g;
/** A paint without the mode it's drawn in: what it points at is the same one. */
export const plainPaint = (v: string) => (v.includes('-vm-') ? v.replace(TAIL, '') : v);

const DEFS = new Set(['linearGradient', 'radialGradient', 'pattern']);
const LINKS: Record<string, string> = { fill: 'fill-opacity', stroke: 'stroke-opacity', 'stop-color': 'stop-opacity' };
const linkOf = (n: SvgNode, prop: string) => attr(n, `data-mvs-${prop}-var`);
const refOf = (v: string | undefined) => /^url\(#([^)]+)\)$/.exec(v?.replace(/\s/g, '') ?? '')?.[1];

function within(doc: SvgDoc, n: SvgNode): SvgNode[] {
  return [n, ...n.children.flatMap((c) => within(doc, doc.nodes[c]))];
}

/** A definition as text, without its id and the colours its variables give it: the same for it and its copies. */
const look = (doc: SvgDoc, n: SvgNode) => {
  // (An angular or diamond one is drawn from the stops kept in it: those, and how it lies, say what it is.)
  const stops = n.children.map((c) => doc.nodes[c]).find((c) => attr(c, 'data-mvs-grad-stops') !== undefined);
  return (stops ? [n, ...within(doc, stops)] : within(doc, n))
    .map((x) => {
      const given = new Set(Object.entries(LINKS).flatMap(([p, op]) => (linkOf(x, p) ? [p, op] : [])));
      const attrs = x.attrs.filter(
        (a) => !given.has(a.name) && a.name !== OF_ATTR && !((x === n || x === stops) && a.name === 'id') && !(stops && a.name === 'data-mvs-stops'),
      );
      return `${x.tag} ${attrs.map((a) => `${a.name}=${plainPaint(a.value)}`).sort().join(' ')}`; // prettier-ignore
    })
    .join('|');
};

/** The file without its copies per mode: every shape points at the definition they were made from. */
export function plainPaints(source: string): string {
  if (!source.includes(OF_ATTR)) return source;
  const doc = parseSvg(source);
  const byId = new Map(doc.nodes.flatMap((n) => (DEFS.has(n.tag) && attr(n, 'id') ? [[attr(n, 'id')!, n] as const] : [])));
  const to = new Map<string, string>();
  const bases = new Map<string, string>();
  for (const [id, n] of byId) if (attr(n, OF_ATTR) === undefined) bases.set(id, look(doc, n));
  const keep: string[] = [];
  const gone = new Set<number>();
  for (const [id, n] of byId) {
    const of = attr(n, OF_ATTR);
    if (of === undefined) continue;
    gone.add(n.id);
    const is = look(doc, n);
    if (bases.get(of) === is) {
      to.set(id, of);
      continue;
    }
    // Changed on its own, or pasted without the one it came from: a definition like any other from now on.
    let name = of;
    for (let k = 1; byId.has(name) || bases.has(name); k++) name = `${/^(mvs-[a-z]+-?)\d/.exec(of)?.[1] ?? `${of}-`}${k}`;
    bases.set(name, is);
    to.set(id, name);
    const text = source.slice(n.start, n.end);
    keep.push(text.replace(` id="${id}"`, ` id="${name}"`).replace(new RegExp(` ${OF_ATTR}="[^"]*"`), ''));
  }
  const edits: TextEdit[] = [];
  for (const d of doc.nodes) {
    if (d.tag !== 'defs') continue;
    const copies = d.children.filter((c) => gone.has(c));
    if (!copies.length) continue;
    if (copies.length === d.children.length) edits.push(removeNodeEdit(source, d));
    else edits.push(...copies.map((c) => removeNodeEdit(source, doc.nodes[c])));
  }
  let out = applyEdits(source, edits);
  if (keep.length) {
    const at = out.lastIndexOf('</svg>');
    out = `${out.slice(0, at)}<defs>${keep.join('')}</defs>${out.slice(at)}`;
  }
  return out.replace(/url\(#([^)]+)\)/g, (was, id: string) => (to.has(id) ? `url(#${to.get(id)})` : was));
}

const hash = (v: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < v.length; i++) h = Math.imul(h ^ v.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};

type Modes = Record<string, string>;

/**
 * Gives the shapes drawn in another mode than the artboard's their gradients and fills in it. `colour`: a variable's in
 * these modes. (`source` has no copies yet, see plainPaints.)
 */
export function modePaints(
  source: string,
  modesAt: (doc: SvgDoc, n: SvgNode) => Modes,
  colour: (id: string, modes: Modes) => { hex: string; alpha: number } | null,
): string {
  if (!source.includes('url(#') || !/data-mvs-(stop-color|fill|stroke)-var="/.test(source)) return source;
  const doc = parseSvg(source);
  if (!doc.root || !doc.nodes.some((n) => n !== doc.root && attr(n, 'data-mvs-modes'))) return source;
  const defs = new Map<string, SvgNode[]>();
  const inDefs = new Set<number>();
  for (const n of doc.nodes)
    if (DEFS.has(n.tag) && attr(n, 'id')) {
      const all = within(doc, n);
      defs.set(attr(n, 'id')!, all);
      for (const x of all) inDefs.add(x.id);
    }
  /** The colours a definition (and the ones in it) has in these modes, as one text. */
  const key = (id: string, modes: Modes, deep = 0): string =>
    (deep > 4 ? [] : (defs.get(id) ?? []))
      .flatMap((n) =>
        Object.keys(LINKS).flatMap((p) => {
          const link = linkOf(n, p);
          const is = link ? colour(link, modes) : null;
          const ref = refOf(attr(n, p));
          return is && !ref ? [`${is.hex} ${is.alpha}`] : ref && defs.has(ref) ? [key(ref, modes, deep + 1)] : [];
        }),
      )
      .join(';');
  const usual = modesAt(doc, doc.root);
  const usualKeys = new Map<string, string>();
  const copies = new Map<string, string>();
  /** The id of this definition in these modes, its copy made when it looks another way in them. */
  const inModes = (id: string, modes: Modes): string => {
    if (!usualKeys.has(id)) usualKeys.set(id, key(id, usual));
    const k = key(id, modes);
    if (k === usualKeys.get(id)) return id;
    const made = `${id}-vm-${hash(k)}`;
    if (copies.has(made)) return made;
    copies.set(made, '');
    const all = defs.get(id)!;
    const edits: TextEdit[] = [setAttrEdit(all[0], 'id', made)];
    for (const n of all)
      for (const [p, op] of Object.entries(LINKS)) {
        const ref = refOf(attr(n, p));
        if (ref) {
          if (defs.has(ref)) edits.push(setAttrEdit(n, p, `url(#${inModes(ref, modes)})`));
          continue;
        }
        const link = linkOf(n, p);
        const is = link ? colour(link, modes) : null;
        if (!is) continue;
        edits.push(setAttrEdit(n, p, is.hex));
        // (Hidden stays hidden.)
        if (attr(n, op) !== '0' && String(is.alpha) !== (attr(n, op) ?? '1')) edits.push(setAttrEdit(n, op, String(is.alpha)));
      }
    const { start, end } = all[0];
    const text = applyEdits(source.slice(start, end), edits.map((e) => ({ start: e.start - start, end: e.end - start, text: e.text }))); // prettier-ignore
    copies.set(made, text.replace(` id="${made}"`, ` id="${made}" ${OF_ATTR}="${id}"`));
    return made;
  };
  const edits: TextEdit[] = [];
  for (const n of doc.nodes) {
    if (n === doc.root || inDefs.has(n.id)) continue;
    for (const p of ['fill', 'stroke'] as const) {
      const ref = refOf(attr(n, p));
      if (!ref || !defs.has(ref)) continue;
      const is = inModes(ref, modesAt(doc, n));
      if (is !== ref) edits.push(setAttrEdit(n, p, `url(#${is})`));
    }
  }
  if (!edits.length) return source;
  const out = applyEdits(source, edits);
  const at = out.lastIndexOf('</svg>');
  return `${out.slice(0, at)}<defs ${MADE_ATTR}="${MADE}">${[...copies.values()].join('')}</defs>${out.slice(at)}`;
}
