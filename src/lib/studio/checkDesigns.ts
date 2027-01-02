import { CONTRAST_NEEDS, contrastFix, contrastOf, hsvOf, rgbOf } from './colour';
import { selectionBounds, setAttrsOn, shapesWithin } from './edit';
import type { Library } from './libraries';
import { cornersOf } from './shapes';
import { applyColourStyle, STYLE_ATTR, TEXT_STYLE_ATTR, textStyleOf, type ColourStyle, type TextStyle } from './styles';
import { attr, FRAME_FILL, inherited, nameOf, parseSvg, viewBoxOf, type SvgDoc, type SvgNode } from './svgDoc';
import { DETACHED_ATTR, INSTANCE_ATTR } from './symbols';
import { LOGO_FONTS, ownFontName, textOf, type LogoText } from './text';
import {
  bindProp,
  bindVariable,
  CORNER_PROPS,
  joinColour,
  modesAt,
  NUMBER_SCOPE,
  pickable,
  resolveVariable,
  resolveNumber,
  rootCollection,
  splitColour,
  TEXT_PROPS,
  typeOf,
  varAttr,
  variableUses,
  type Variables,
  type VarScope,
} from './variables';

/**
 * Figma's Check designs: colours, sizes and type set by hand that a variable or style could give, things from
 * libraries that aren't this file's (or aren't checked against), components taken apart, and text, icons and shapes hard to see. Only
 * values close to one in the design system are listed. Nothing here changes a drawing but `applyFixes`.
 */
export type CheckTab = 'colours' | 'dimensions' | 'type' | 'components';
export const CHECK_TABS: { tab: CheckTab; label: string }[] = [
  { tab: 'colours', label: 'Colours' },
  { tab: 'dimensions', label: 'Dimensions' },
  { tab: 'type', label: 'Type' },
  { tab: 'components', label: 'Components' },
];
export type CheckTarget = { frame: string; id: number; prop: string };
/** What could stand there instead. `far` 0: the same value. */
export type CheckFix = { kind: 'var' | 'style' | 'text' | 'hex'; id: string; name: string; value: string; swatch?: string; far: number; lib?: string };
export type CheckFinding = {
  key: string;
  tab: CheckTab;
  /** Its heading: Fill, Stroke, Corner radius… */
  group: string;
  why: 'raw' | 'gone' | 'library' | 'contrast' | 'detached';
  value: string;
  swatch?: string;
  /** More about it: the library it's from, or its contrast. */
  note?: string;
  targets: CheckTarget[];
  /** Nearest first. */
  fixes: CheckFix[];
  /** The first one is near enough to suggest. */
  near: boolean;
};
export type CheckFrame = { id: string; source: string };
/** What's looked at in an artboard: these layers, by name (null: all of it). */
export type CheckScope = { frame: string; names: string[] | null };
export type CheckAgainst = {
  model: Variables;
  colours: ColourStyle[];
  texts: TextStyle[];
  libs: Library[];
  /** The file's own main components. */
  mains: Set<string>;
  /** Libraries left out ('' is this file). */
  off: Set<string>;
  contrast: 'AA' | 'AAA' | null;
  /** The solid colour behind a layer (null: it can't be told) and how big a text's letters are on the canvas, in px. */
  backOf: (frame: string, doc: SvgDoc, id: number) => string | null;
  /** A loose layer: as big as its drawing, so nothing in it is a background for being that big. */
  isFree?: (frame: string) => boolean;
  sizeOf: (frame: string, doc: SvgDoc, t: LogoText) => number;
};

const SOLID = /^#[0-9a-f]{6}([0-9a-f]{2})?$/i;
const GROUPS: Record<string, string> = { rx: 'Corner radius', 'stroke-width': 'Stroke width', opacity: 'Opacity' };
const ORDER = [
  'Contrast',
  'Shape contrast',
  'Text',
  'Fill',
  'Stroke',
  'Corner radius',
  'Stroke width',
  'Opacity',
  'Typography',
  'Missing',
  'Other library',
  'Detached',
];
const TYPE_VARS = Object.keys(TEXT_PROPS)
  .filter((k) => k !== 'text-content')
  .map(varAttr);
const round = (v: number) => String(Math.round(v * 100) / 100);

/** How different two colours look (OKLab; 0 the same, 1 black and white), how see-through they are as well. */
export function colourFar(a: string, b: string): number {
  const lab = (c: string) => {
    const { hex, alpha } = splitColour(c);
    const [r, g, bl] = rgbOf(hex).map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    const [l, m, s] = [
      Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl),
      Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl),
      Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl),
    ];
    return [
      0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
      1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
      0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
      alpha,
    ];
  };
  const [x, y] = [lab(a), lab(b)];
  const d = Math.hypot(...x.map((v, i) => v - y[i]));
  return d < 0.002 ? 0 : d;
}
const COLOUR_NEAR = 0.08;
const sizeNear = (prop: string, v: number) => (prop === 'opacity' ? 5 : Math.max(prop === 'stroke-width' ? 0.5 : 1, v * 0.15));

/** A font's name before its style: "Inter Bold" and "Inter" are one family. */
const familyOf = (id: string) => (ownFontName(id) ?? id).toLowerCase().split(/[\s-]/)[0];
/** How far a text is from a text style; null when it's nothing like it. */
export function typeFar(t: LogoText, s: TextStyle): number | null {
  const own = textStyleOf(t) as Record<string, unknown>;
  const like = s as unknown as Record<string, unknown>;
  const skip = new Set(['id', 'name', 'description', 'lib', 'vars', 'hidden', 'list']);
  const differ = [...new Set([...Object.keys(own), ...Object.keys(like)])].filter(
    (k) => !skip.has(k) && JSON.stringify(own[k] ?? 0) !== JSON.stringify(like[k] ?? 0),
  );
  if (!differ.length && !t.runs?.length) return 0;
  const font = t.font === s.font ? 0 : familyOf(t.font) === familyOf(s.font) ? 0.15 : null;
  const size = Math.abs(t.size - s.size) / Math.max(t.size, s.size);
  if (font === null || size > 0.2) return null;
  return 0.01 + font + size + 0.01 * differ.length;
}

/** The names of the layers picked (and of the groups wholly in them), to find them again after a change. */
export function scopeNames(doc: SvgDoc, ids: number[]): string[] {
  const on = new Set(ids);
  return doc.nodes.flatMap((n) => {
    const mine = on.has(n.id) || (n.tag === 'g' && shapesWithin(doc, n).length > 0 && shapesWithin(doc, n).every((id) => on.has(id)));
    return mine ? [nameOf(n) ?? `#${n.id}`] : [];
  });
}

export function checkDesigns(frames: CheckFrame[], scopes: CheckScope[], by: CheckAgainst): CheckFinding[] {
  const { model, off } = by;
  const found = new Map<string, CheckFinding>();
  const uses = variableUses(frames.map((f) => f.source));
  const libOfVar = (id: string) => {
    const v = model.vars.find((x) => x.id === id);
    return v && (model.collections.find((c) => c.id === v.collection)?.lib ?? rootCollection(model, v.collection)?.lib ?? { id: '', name: 'this file' });
  };
  const libOfStyle = (s: { lib?: { id: string; name: string } }) => s.lib ?? { id: '', name: 'this file' };
  const offered = new Map<string, ReturnType<typeof pickable>>();
  const varsFor = (scope: VarScope) => {
    let list = offered.get(scope);
    if (!list) {
      list = pickable(model, scope).filter((v) => !off.has(libOfVar(v.id)!.id));
      offered.set(scope, list);
    }
    return list;
  };
  const styles = by.colours.filter((s) => !off.has(libOfStyle(s).id) && !s.picture && !s.gradient && !s.fills && SOLID.test(s.color));
  const texts = by.texts.filter((s) => !off.has(libOfStyle(s).id));
  // (Of two just as near, the one that stands for another: a meaning, not a raw colour. Then the one used more.)
  const means = (id: string) => (Object.values(model.vars.find((v) => v.id === id)?.values ?? {}).some((v) => 'alias' in v) ? 0 : 1);
  const sorted = (list: CheckFix[]) =>
    list.sort(
      (a, b) =>
        a.far - b.far || (a.kind === 'var' ? 0 : 1) - (b.kind === 'var' ? 0 : 1) || means(a.id) - means(b.id) || (uses.get(b.id) ?? 0) - (uses.get(a.id) ?? 0),
    );

  const colourFixes = (colour: string, scope: VarScope, modes: Record<string, string>): CheckFix[] =>
    sorted([
      ...varsFor(scope).flatMap((v): CheckFix[] => {
        const is = typeOf(v) === 'color' ? resolveVariable(model, v.id, modes) : null;
        return is
          ? [
              {
                kind: 'var',
                id: v.id,
                name: v.name,
                value: is,
                swatch: is,
                far: colourFar(colour, is),
                lib: libOfVar(v.id)?.id ? libOfVar(v.id)!.name : undefined,
              },
            ]
          : [];
      }),
      ...styles.map((s): CheckFix => ({
        kind: 'style',
        id: s.id,
        name: s.name,
        value: s.color,
        swatch: s.color,
        far: colourFar(colour, s.color),
        lib: s.lib?.name,
      })),
    ]);
  const add = (f: Omit<CheckFinding, 'key' | 'targets'> & { key: string }, target: CheckTarget) => {
    const was = found.get(f.key);
    if (was) was.targets.push(target);
    else found.set(f.key, { ...f, targets: [target] });
  };
  const fromElsewhere = (lib: { id: string; name: string } | undefined) => (!lib ? 'gone' : off.has(lib.id) ? 'library' : null);

  for (const scope of scopes) {
    const frame = frames.find((f) => f.id === scope.frame);
    if (!frame) continue;
    const doc = parseSvg(frame.source);
    const names = scope.names && new Set(scope.names);
    const inScope = (n: SvgNode) => !names || names.has(nameOf(n) ?? `#${n.id}`);
    const at = (n: SvgNode, prop: string): CheckTarget => ({ frame: frame.id, id: n.id, prop });

    const colour = (n: SvgNode, prop: 'fill' | 'stroke') => {
      const root = n === doc.root;
      const v = attr(n, root && prop === 'fill' ? FRAME_FILL : prop);
      if (!v || !SOLID.test(v) || attr(n, `${prop}-opacity`) === '0') return;
      const op = Number(attr(n, `${prop}-opacity`) ?? '1');
      const is = joinColour(splitColour(v).hex, root ? splitColour(v).alpha : Number.isFinite(op) ? op : 1);
      const words = prop === 'fill' && !root && !!textOf(n);
      const target = prop === 'stroke' ? 'stroke' : root ? 'frame' : words ? 'text' : 'fill';
      const group = prop === 'stroke' ? 'Stroke' : words ? 'Text' : 'Fill';
      const link = attr(n, varAttr(prop));
      const style = attr(n, STYLE_ATTR[prop]);
      const lib = link ? libOfVar(link) : style ? by.colours.filter((s) => s.id === style).map(libOfStyle)[0] : undefined;
      const why = link || style ? fromElsewhere(lib) : 'raw';
      const modes = modesAt(doc, n);
      if (why) {
        const key = `${why}:${target}:${is}:${why === 'raw' ? '' : (link ?? style)}:${JSON.stringify(modes)}`;
        const had = found.get(key);
        if (had) had.targets.push(at(n, prop));
        else {
          const fixes = colourFixes(is, target, modes);
          const near = !!fixes.length && fixes[0].far <= COLOUR_NEAR;
          if (near || why !== 'raw') {
            const { hex, alpha } = splitColour(is);
            const value = hex.slice(1).toUpperCase() + (alpha < 1 ? ` · ${Math.round(alpha * 100)}%` : '');
            add({ key, tab: 'colours', group, why, value, swatch: is, note: why === 'library' ? lib?.name : undefined, fixes, near }, at(n, prop));
          }
        }
      }
      if (!by.contrast || !words) return;
      const back = by.backOf(frame.id, doc, n.id);
      if (back) reads(n, prop, is, back, CONTRAST_NEEDS[by.sizeOf(frame.id, doc, textOf(n)!) >= 24 ? 'large' : 'normal'][by.contrast]);
    };

    /** Lists a colour that has too little contrast with what's behind it, with ones that have enough. */
    const reads = (n: SvgNode, prop: 'fill' | 'stroke', is: string, back: string, need: number) => {
      const { hex, alpha } = splitColour(is);
      const has = contrastOf(hex, back, alpha);
      if (has >= need) return;
      const words = !!textOf(n);
      const target = prop === 'stroke' ? 'stroke' : words ? 'text' : 'fill';
      const modes = modesAt(doc, n);
      const key = `contrast:${target}:${is}:${back}:${need}:${JSON.stringify(modes)}`;
      if (found.has(key)) return void found.get(key)!.targets.push(at(n, prop));
      const enough = (f: CheckFix) => contrastOf(splitColour(f.value).hex, back, splitColour(f.value).alpha) >= need;
      const plain = contrastFix(hsvOf(hex), back, 1, need);
      const fixes = [
        ...colourFixes(is, target, modes).filter(enough),
        ...(plain ? [{ kind: 'hex' as const, id: plain, name: plain.slice(1).toUpperCase(), value: plain, swatch: plain, far: colourFar(hex, plain) }] : []),
      ];
      const note = `${(Math.floor(has * 100) / 100).toFixed(2)}:1, needs ${need}:1`;
      add(
        {
          key,
          tab: 'colours',
          group: words ? 'Contrast' : 'Shape contrast',
          why: 'contrast',
          value: hex.slice(1).toUpperCase(),
          swatch: is,
          note,
          fixes,
          near: fixes.length > 0,
        },
        at(n, prop),
      );
    };

    const boxes = new Map<number, ReturnType<typeof selectionBounds>>();
    const box = (id: number) => {
      if (!boxes.has(id)) boxes.set(id, selectionBounds(doc, [id]));
      return boxes.get(id)!;
    };
    /** A surface other things sit on (a card, a button, the whole artboard): it's seen by what's on it. */
    const surface = (n: SvgNode) => {
      const b = box(n.id);
      if (!b) return true;
      const [vx, vy, vw, vh] = viewBoxOf(doc);
      if (b[0] <= vx && b[1] <= vy && b[2] >= vx + vw && b[3] >= vy + vh && !by.isFree?.(frame.id)) return true;
      return doc.shapes.slice(doc.shapes.indexOf(n) + 1).some((o) => {
        const c = attr(o, 'visibility') === 'hidden' ? null : box(o.id);
        return !!c && c[0] >= b[0] && c[1] >= b[1] && c[2] <= b[2] && c[3] <= b[3] && (c[2] - c[0] < b[2] - b[0] || c[3] - c[1] < b[3] - b[1]);
      });
    };
    /** An icon or shape is seen by its fill or its outline, whichever stands out more (WCAG's 3:1 for graphics). */
    const graphic = (n: SvgNode) => {
      if (!by.contrast || textOf(n) || attr(n, 'visibility') === 'hidden' || attr(n, 'data-mvs-shape') === 'slice') return;
      const paints = (['fill', 'stroke'] as const).flatMap((prop) => {
        const v = inherited(doc, n, prop);
        const op = Number(inherited(doc, n, `${prop}-opacity`) ?? '1');
        const none = !v || v === 'none' || op === 0 || (prop === 'stroke' && parseFloat(inherited(doc, n, 'stroke-width') ?? '1') === 0);
        return none ? [] : [{ prop, is: SOLID.test(v) ? joinColour(splitColour(v).hex, Number.isFinite(op) ? op : 1) : null }];
      });
      // (A gradient, a picture or the theme's own ink has no one colour to measure.)
      if (!paints.length || paints.some((p) => !p.is)) return;
      const back = by.backOf(frame.id, doc, n.id);
      if (!back) return;
      const need = CONTRAST_NEEDS.graphics[by.contrast];
      const has = (p: (typeof paints)[number]) => contrastOf(splitColour(p.is!).hex, back, splitColour(p.is!).alpha);
      const best = paints.reduce((a, b) => (has(b) > has(a) ? b : a));
      if (has(best) < need && !(paints.some((p) => p.prop === 'fill') && surface(n))) reads(n, best.prop, best.is!, back, need);
    };

    const size = (n: SvgNode, prop: string, as: 'rx' | 'stroke-width' | 'opacity', v: number) => {
      if (!(v > 0)) return;
      const link = attr(n, varAttr(prop));
      const lib = link ? libOfVar(link) : undefined;
      const why = link ? fromElsewhere(lib) : 'raw';
      if (!why) return;
      const modes = modesAt(doc, n);
      const key = `${why}:${as}:${round(v)}:${link ?? ''}:${JSON.stringify(modes)}`;
      if (found.has(key)) return void found.get(key)!.targets.push(at(n, prop));
      const fixes = sorted(
        varsFor(NUMBER_SCOPE[as]).flatMap((x): CheckFix[] => {
          const is = resolveNumber(model, x.id, modes);
          return is === null
            ? []
            : [{ kind: 'var', id: x.id, name: x.name, value: round(is), far: Math.abs(is - v), lib: libOfVar(x.id)?.id ? libOfVar(x.id)!.name : undefined }];
        }),
      );
      const near = !!fixes.length && fixes[0].far <= sizeNear(as, v);
      if (near || why !== 'raw')
        add(
          {
            key,
            tab: 'dimensions',
            group: GROUPS[as],
            why,
            value: round(v) + (as === 'opacity' ? '%' : ''),
            note: why === 'library' ? lib?.name : undefined,
            fixes,
            near,
          },
          at(n, prop),
        );
    };

    const walk = (n: SvgNode) => {
      if (['defs', 'mask', 'clipPath', 'pattern', 'filter', 'symbol'].includes(n.tag)) return;
      if (attr(n, 'data-mvs-made') !== undefined) return;
      const mine = n === doc.root ? !names : inScope(n);
      const key = attr(n, INSTANCE_ATTR);
      const was = attr(n, DETACHED_ATTR);
      if (mine && key !== undefined) {
        const lib = by.mains.has(key) ? { id: '', name: 'this file' } : by.libs.find((l) => l.components.some((c) => c.key === key));
        const why = fromElsewhere(lib);
        if (why)
          add(
            {
              key: `${why}:${key}`,
              tab: 'components',
              group: why === 'gone' ? 'Missing' : 'Other library',
              why,
              value: nameOf(n) ?? 'Component',
              note: why === 'library' ? lib?.name : undefined,
              fixes: [],
              near: false,
            },
            at(n, 'instance'),
          );
      } else if (mine && was && (by.mains.has(was) || by.libs.some((l) => l.components.some((c) => c.key === was))))
        add(
          { key: `detached:${was}`, tab: 'components', group: 'Detached', why: 'detached', value: nameOf(n) ?? 'Component', fixes: [], near: false },
          at(n, 'instance'),
        );
      if (mine && n === doc.root) colour(n, 'fill');
      else if (mine && n.tag !== 'g') {
        colour(n, 'fill');
        colour(n, 'stroke');
        graphic(n);
        if (n.tag === 'rect') {
          const four = cornersOf(n);
          if (four) CORNER_PROPS.forEach((p, i) => size(n, p, 'rx', four[i]));
          else size(n, 'rx', 'rx', parseFloat(attr(n, 'rx') ?? attr(n, 'ry') ?? '0'));
        }
        if (attr(n, 'stroke') && attr(n, 'stroke') !== 'none') size(n, 'stroke-width', 'stroke-width', parseFloat(attr(n, 'stroke-width') ?? '0'));
        const t = textOf(n);
        const style = attr(n, TEXT_STYLE_ATTR);
        if (t && (style || !TYPE_VARS.some((k) => attr(n, k)))) {
          const lib = style ? by.texts.filter((s) => s.id === style).map(libOfStyle)[0] : undefined;
          const why = style ? fromElsewhere(lib) : 'raw';
          const fixes = why
            ? texts.flatMap((s): CheckFix[] => {
                const far = typeFar(t, s);
                return far === null ? [] : [{ kind: 'text', id: s.id, name: s.name, value: round(s.size), far, lib: s.lib?.name }];
              })
            : [];
          fixes.sort((a, b) => a.far - b.far);
          const near = fixes.length > 0;
          // (The rest can still be chosen.)
          const all = [
            ...fixes,
            ...texts
              .filter((s) => !fixes.some((f) => f.id === s.id))
              .map((s): CheckFix => ({ kind: 'text', id: s.id, name: s.name, value: round(s.size), far: 1, lib: s.lib?.name })),
          ];
          if (why && (near || why !== 'raw')) {
            const value = `${ownFontName(t.font) ?? LOGO_FONTS.find((f) => f.id === t.font)?.label ?? t.font} ${round(t.size)}`;
            add(
              {
                key: `${why}:text:${JSON.stringify(textStyleOf(t))}:${!!t.runs?.length}:${style ?? ''}`,
                tab: 'type',
                group: 'Typography',
                why,
                value,
                note: why === 'library' ? lib?.name : undefined,
                fixes: all,
                near,
              },
              at(n, 'text'),
            );
          }
        }
      }
      if (mine && n !== doc.root && attr(n, 'opacity') !== undefined && Number(attr(n, 'opacity')) < 1)
        size(n, 'opacity', 'opacity', Number(attr(n, 'opacity')) * 100);
      n.children.forEach((id) => walk(doc.nodes[id]));
    };
    if (doc.root) walk(doc.root);
  }
  const place = (f: CheckFinding) => ORDER.indexOf(f.group);
  return [...found.values()].sort((a, b) => place(a) - place(b) || b.targets.length - a.targets.length);
}

export type CheckPick = { targets: CheckTarget[]; fix: CheckFix };
/** An artboard with these put right. `putText` gives a text a text style (its font is loaded by then). */
export function applyFixes(
  frame: CheckFrame,
  picks: CheckPick[],
  by: Pick<CheckAgainst, 'model' | 'colours' | 'texts'>,
  putText: (source: string, id: number, style: TextStyle) => string,
): string {
  let source = frame.source;
  const texts: { id: number; style: TextStyle }[] = [];
  for (const { targets, fix } of picks)
    for (const prop of new Set(targets.map((t) => t.prop))) {
      const at = targets.filter((t) => t.frame === frame.id && t.prop === prop).map((t) => t.id);
      if (!at.length) continue;
      if (fix.kind === 'text') {
        const style = by.texts.find((s) => s.id === fix.id);
        if (style) texts.push(...at.map((id) => ({ id, style })));
      } else if (fix.kind === 'var')
        source = prop === 'fill' || prop === 'stroke' ? bindVariable(source, at, fix.id, prop, by.model) : bindProp(source, at, prop, fix.id, by.model);
      else if (fix.kind === 'style') {
        const style = by.colours.find((s) => s.id === fix.id);
        if (style && (prop === 'fill' || prop === 'stroke')) source = applyColourStyle(source, at, style, prop);
      } else source = setAttrsOn(source, at, { [prop]: fix.value, [`${prop}-opacity`]: null, [varAttr(prop)]: null, [`data-mvs-${prop}-style`]: null });
    }
  // Back to front: a text laid out again can add or drop nodes after it.
  for (const { id, style } of texts.sort((a, b) => b.id - a.id)) source = putText(source, id, style);
  return source;
}
