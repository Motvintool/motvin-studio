import { fmt } from './pathData';
import { applyEdits, attr, gradientRef, parseSvg, SHAPE_TAGS, viewBoxOf, type SvgDoc, type SvgNode, type TextEdit } from './svgDoc';
import { LIVE_ATTR, liveValue, MADE_ATTR, refreshLive, type LiveEffect } from './warp';

/**
 * An exported SVG made ready for design apps. Figma reads a shadow back as a shadow only when its filter is written the
 * way Figma itself writes one; any other filter it takes for a blur of the whole layer (the layer itself was lost). The
 * drawing looks the same in browsers either way.
 */

type Shadow = { kind: 'drop' | 'inner'; dx: number; dy: number; r: number; spread: number; color: string; opacity: number; cut: boolean };
type Fx = Shadow | { kind: 'blur'; r: number };

const n = (x: SvgNode, k: string, or = 0) => parseFloat(attr(x, k) ?? '') || or;

/** What one of our effect filters draws, in order; null when there's something in it Figma has no filter for. */
function effectsOf(doc: SvgDoc, filter: SvgNode): Fx[] | null {
  const steps = filter.children.map((c) => doc.nodes[c]);
  const out: Fx[] = [];
  let i = 0;
  let cur = 'SourceGraphic';
  const take = (tag: string) => (steps[i]?.tag === tag ? steps[i++] : null);
  while (i < steps.length) {
    const first = steps[i];
    const from = attr(first, 'in');
    if (first.tag === 'feGaussianBlur' && from === cur) {
      i++;
      const r = attr(first, 'stdDeviation') ?? '';
      // (It blurs what's drawn so far, like Figma's layer blur: nothing can come after it.)
      if (!/^[\d.]+$/.test(r) || i < steps.length) return null;
      out.push({ kind: 'blur', r: parseFloat(r) });
      return out;
    }
    if (from !== 'SourceAlpha') return null;
    const inner = first.tag === 'feOffset';
    let offset = inner ? take('feOffset') : null;
    const grow = take('feMorphology');
    const blur = take('feGaussianBlur');
    if (!inner) offset = take('feOffset');
    const rim = inner ? take('feComposite') : null;
    const flood = take('feFlood');
    const tint = take('feComposite');
    const cut = inner ? null : take('feComposite');
    const merge = take('feMerge');
    if (!offset || !blur || !flood || !tint || !merge || (inner && !rim)) return null;
    const color = attr(flood, 'flood-color') ?? '#000000';
    if (!/^#[0-9a-f]{6}$/i.test(color)) return null;
    const by = grow ? n(grow, 'radius') * ((attr(grow, 'operator') === 'dilate') !== inner ? 1 : -1) : 0;
    out.push({
      kind: inner ? 'inner' : 'drop',
      dx: n(offset, 'dx'),
      dy: n(offset, 'dy'),
      r: n(blur, 'stdDeviation'),
      spread: by,
      color,
      opacity: n(flood, 'flood-opacity', attr(flood, 'flood-opacity') === undefined ? 1 : 0),
      cut: !!cut,
    });
    cur = attr(merge, 'result') ?? '';
  }
  return out.length ? out : null;
}

const SOLID = '<feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha" />';

/** The same effects as Figma writes them. */
function figmaSteps(list: Fx[]): string {
  const parts = ['<feFlood flood-opacity="0" result="BackgroundImageFix" />'];
  let under = 'BackgroundImageFix';
  let k = 0;
  const shadow = (e: Shadow) => {
    const name = `effect${++k}_${e.kind === 'drop' ? 'dropShadow' : 'innerShadow'}`;
    const [r, g, b] = [1, 3, 5].map((at) => fmt(parseInt(e.color.slice(at, at + 2), 16) / 255, 4));
    const op = e.spread > 0 === (e.kind === 'drop') ? 'dilate' : 'erode';
    parts.push(
      SOLID,
      e.spread ? `<feMorphology radius="${fmt(Math.abs(e.spread))}" operator="${op}" in="SourceAlpha" result="${name}" />` : '',
      `<feOffset${e.dx ? ` dx="${fmt(e.dx)}"` : ''}${e.dy ? ` dy="${fmt(e.dy)}"` : ''} />`,
      `<feGaussianBlur stdDeviation="${fmt(e.r)}" />`,
      e.kind === 'inner'
        ? '<feComposite in2="hardAlpha" operator="arithmetic" k2="-1" k3="1" />'
        : e.cut
          ? '<feComposite in2="hardAlpha" operator="out" />'
          : '',
      `<feColorMatrix type="matrix" values="0 0 0 0 ${r} 0 0 0 0 ${g} 0 0 0 0 ${b} 0 0 0 ${fmt(e.opacity, 3)} 0" />`,
      `<feBlend mode="normal" in2="${under}" result="${name}" />`,
    );
    under = name;
  };
  // Shadows first, the last one lowest; then the layer itself; then what's inside it, and its blur.
  const drops = list.filter((e): e is Shadow => e.kind === 'drop');
  for (const e of [...drops].reverse()) shadow(e);
  parts.push(`<feBlend mode="normal" in="SourceGraphic" in2="${under}" result="shape" />`);
  under = 'shape';
  for (const e of list) if (e.kind === 'inner') shadow(e);
  for (const e of list) if (e.kind === 'blur') parts.push(`<feGaussianBlur stdDeviation="${fmt(e.r)}" result="effect${++k}_foregroundBlur" />`);
  return parts.filter(Boolean).join('');
}

/** `ink`: the colour Auto (currentColor) shows as; left out, it stays Auto (code wants that, design apps draw it black). */
export function forDesignApps(svg: string, ink?: string): string {
  let out = svg;
  if (svg.includes('<filter')) {
    const doc = parseSvg(svg);
    const [x, y, w, h] = viewBoxOf(doc);
    const edits: TextEdit[] = [];
    const turned = (node: SvgNode) => {
      for (let p: SvgNode | undefined = node; p; p = p.parent === null ? undefined : doc.nodes[p.parent]) if (attr(p, 'transform') !== undefined) return true;
      return false;
    };
    let count = 0;
    for (const f of doc.nodes) {
      const id = f.tag === 'filter' ? attr(f, 'id') : undefined;
      const list = id ? effectsOf(doc, f) : null;
      if (!id || !list) continue;
      const users = doc.nodes.filter((u) => gradientRef(attr(u, 'filter')) === id);
      if (!users.length) continue;
      const kinds = list.map((e) => (e.kind === 'drop' ? 'd' : e.kind === 'inner' ? 'i' : 'f')).join('');
      const name = `filter${count++}_${kinds}`;
      const plain = !users.some(turned);
      // The whole picture is room enough, in plain numbers like Figma's (a moved or turned layer keeps its own).
      const area = plain
        ? ` x="${fmt(x)}" y="${fmt(y)}" width="${fmt(w)}" height="${fmt(h)}" filterUnits="userSpaceOnUse"`
        : ['filterUnits', 'x', 'y', 'width', 'height'].map((k) => (attr(f, k) === undefined ? '' : ` ${k}="${attr(f, k)}"`)).join('');
      edits.push({ start: f.start, end: f.end, text: `<filter id="${name}"${area} color-interpolation-filters="sRGB">${figmaSteps(list)}</filter>` });
      for (const u of users) {
        const a = u.attrs.find((z) => z.name === 'filter')!;
        // On a group round the layer, as Figma has it.
        if (plain && SHAPE_TAGS.has(u.tag)) {
          edits.push({ start: u.start, end: u.start, text: `<g filter="url(#${name})">` });
          edits.push({ start: a.start, end: a.end, text: '' });
          edits.push({ start: u.end, end: u.end, text: '</g>' });
        } else edits.push({ start: a.start, end: a.end, text: `filter="url(#${name})"` });
      }
    }
    if (edits.length) out = applyEdits(svg, edits);
  }
  return ink ? out.replace(/currentColor/g, ink) : out;
}

/** The effects in a filter as Figma writes it (or a plain CSS drop shadow), in the editor's order; null when it's another kind. */
function figmaEffects(doc: SvgDoc, filter: SvgNode): LiveEffect[] | null {
  const steps = filter.children.map((c) => doc.nodes[c]);
  const drops: LiveEffect[] = [];
  const rest: LiveEffect[] = [];
  let layer = false;
  let now: { inner: boolean; hard: boolean; dx: number; dy: number; r: number; spread: number; cut: boolean; color: string; opacity: number } | null = null;
  for (const s of steps) {
    const from = attr(s, 'in');
    if (s.tag === 'feFlood') {
      if (attr(s, 'flood-opacity') !== '0') return null;
    } else if (s.tag === 'feDropShadow') {
      const color = attr(s, 'flood-color') ?? '#000000';
      if (!/^#[0-9a-f]{6}$/i.test(color) || (from && from !== 'SourceGraphic' && !drops.length)) return null;
      const opacity = attr(s, 'flood-opacity') === undefined ? 1 : n(s, 'flood-opacity');
      // (Each goes under all before it, so they're in the editor's order already: turned over with the rest below.)
      drops.unshift({
        kind: 'soft',
        dx: n(s, 'dx', attr(s, 'dx') ? 0 : 2),
        dy: n(s, 'dy', attr(s, 'dy') ? 0 : 2),
        r: n(s, 'stdDeviation', attr(s, 'stdDeviation') ? 0 : 2),
        color,
        opacity,
      });
    } else if (s.tag === 'feColorMatrix') {
      const v = (attr(s, 'values') ?? '')
        .trim()
        .split(/[\s,]+/)
        .map(Number);
      if (v.length !== 20 || v.some((x) => !Number.isFinite(x))) return null;
      if (from === 'SourceAlpha' && v[18] > 1) now = { inner: false, hard: true, dx: 0, dy: 0, r: 0, spread: 0, cut: false, color: '', opacity: 1 };
      else if (now) {
        now.color = `#${[4, 9, 14]
          .map((i) =>
            Math.round(Math.max(0, Math.min(1, v[i])) * 255)
              .toString(16)
              .padStart(2, '0'),
          )
          .join('')}`;
        now.opacity = Math.round(Math.max(0, Math.min(1, v[18])) * 1000) / 1000;
      } else return null;
    } else if (s.tag === 'feMorphology' && now) now.spread = n(s, 'radius') * (attr(s, 'operator') === 'dilate' ? 1 : -1);
    else if (s.tag === 'feOffset' && now) [now.dx, now.dy] = [n(s, 'dx'), n(s, 'dy')];
    else if (s.tag === 'feGaussianBlur') {
      const r = n(s, 'stdDeviation');
      if (from === 'BackgroundImageFix') rest.push({ kind: 'backdrop', r });
      else if (now && !now.color) now.r = r;
      else if (!from || from === 'SourceGraphic' || from === 'shape') {
        if (r) rest.push({ kind: 'blur', r });
      } else return null;
    } else if (s.tag === 'feComposite') {
      const op = attr(s, 'operator');
      if (!now) {
        // (A background blur kept to its shape.)
        if (op !== 'in' || !rest.some((e) => e.kind === 'backdrop')) return null;
      } else if (op === 'out') now.cut = true;
      else if (op === 'arithmetic') now.inner = true;
      else return null;
    } else if (s.tag === 'feBlend') {
      if (from === 'SourceGraphic') layer = true;
      else if (now?.color) {
        const { dx, dy, r, color, opacity } = now;
        const spread = now.inner ? -now.spread : now.spread;
        if (now.inner) rest.push({ kind: 'inner', dx, dy, r, color, opacity, ...(spread ? { spread } : {}) });
        else drops.push({ kind: 'soft', dx, dy, r, color, opacity, ...(spread ? { spread } : {}), ...(now.cut ? { under: false as const } : {}) });
        now = null;
      } else if (!/^(effect|Background)/.test(attr(s, 'result') ?? '')) return null;
    } else return null;
  }
  const list = [...drops.reverse(), ...rest];
  return list.length && (layer || rest.length || steps.every((s) => s.tag === 'feDropShadow')) ? list : null;
}

/** An SVG from another app (or one copied from here): its shadows and blurs become effects of the layers, to edit. */
export function readEffects(svg: string): string {
  if (!/<filter[\s>]/.test(svg)) return svg;
  const doc = parseSvg(svg);
  const edits: TextEdit[] = [];
  let found = false;
  for (const f of doc.nodes) {
    const id = f.tag === 'filter' ? attr(f, 'id') : undefined;
    if (!id) continue;
    const users = doc.nodes.filter((u) => gradientRef(attr(u, 'filter')) === id);
    // (The editor's own are made from notes on the layers, and made again from them.)
    const made = (x: SvgNode | undefined): boolean => !!x && (attr(x, MADE_ATTR) !== undefined || (x.parent !== null && made(doc.nodes[x.parent])));
    if (!users.length || made(f) || users.some((u) => attr(u, LIVE_ATTR) !== undefined || (!SHAPE_TAGS.has(u.tag) && u.tag !== 'g'))) continue;
    const list = figmaEffects(doc, f) ?? effectsOf(doc, f)?.map(toLive) ?? null;
    if (!list) {
      // Another filter: its area goes with the layer when it's moved, instead of staying where it was.
      if (attr(f, 'filterUnits') === 'userSpaceOnUse' && attr(f, 'primitiveUnits') !== 'objectBoundingBox') {
        const area: Record<string, string> = { x: '-100%', y: '-100%', width: '300%', height: '300%' };
        for (const a of f.attrs) {
          if (a.name === 'filterUnits') edits.push({ start: a.start, end: a.end, text: '' });
          else if (area[a.name]) edits.push({ start: a.start, end: a.end, text: `${a.name}="${area[a.name]}"` });
        }
      }
      continue;
    }
    found = true;
    edits.push({ start: f.start, end: f.end, text: '' });
    const note = `${LIVE_ATTR}="${liveValue(list)}"`;
    for (const u of users) {
      const a = u.attrs.find((z) => z.name === 'filter')!;
      const only = u.tag === 'g' && u.attrs.length === 1 && u.children.length === 1 ? doc.nodes[u.children[0]] : null;
      // A group there only for its shadow: the layer itself takes it.
      if (only && SHAPE_TAGS.has(only.tag) && attr(only, 'filter') === undefined && attr(only, LIVE_ATTR) === undefined) {
        edits.push({ start: u.start, end: only.start, text: '' });
        edits.push({ start: only.nameEnd, end: only.nameEnd, text: ` ${note}` });
        edits.push({ start: only.end, end: u.end, text: '' });
      } else edits.push({ start: a.start, end: a.end, text: note });
    }
  }
  if (!edits.length) return svg;
  const out = applyEdits(svg, edits);
  return found ? refreshLive(out) : out;
}

const toLive = (e: Fx): LiveEffect => {
  if (e.kind === 'blur') return { kind: 'blur', r: e.r };
  const { dx, dy, r, color, opacity, spread, cut } = e;
  const own = { dx, dy, r, color, opacity, ...(spread ? { spread } : {}) };
  return e.kind === 'inner' ? { kind: 'inner', ...own } : { kind: 'soft', ...own, ...(cut ? { under: false as const } : {}) };
};
