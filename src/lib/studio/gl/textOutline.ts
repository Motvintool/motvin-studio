/**
 * An SVG `<text>` as outlines for the card, so it zooms sharp and costs the card nothing more than a shape (Figma draws
 * its text from glyph outlines the same way). The font is one of Studio's own, one added in this browser, or one on
 * this computer (with leave): till it's loaded (or when it can't be), the text stays the browser's picture, and the
 * painters hear when a font comes so they cut it again.
 */
import type { Font } from 'opentype.js';
import { fontNow, loadFont, LOGO_FONTS, ownFontId } from '../text';
import type { SvgDoc, SvgNode } from '../svgDoc';

type Style = Record<string, string>;

/** Outlines by everything that shapes them; null: this text can't be outlined here. */
const made = new Map<string, string | null>();
const asked = new Set<string>();
const failed = new Set<string>();
const listeners = new Set<() => void>();

/** Hears when a font came, so what waited for it can be cut again. */
export function onTextFonts(tell: () => void): () => void {
  listeners.add(tell);
  return () => {
    listeners.delete(tell);
  };
}

/** The first family named, unquoted; null for a generic one only (serif, sans-serif…), whose face no one can know. */
function firstFamily(v: string | undefined): string | null {
  for (const raw of (v ?? '').split(',')) {
    const name = raw
      .trim()
      .replace(/^['"]|['"]$/g, '')
      .trim();
    if (!name) continue;
    if (/^(serif|sans-serif|monospace|cursive|fantasy|system-ui|ui-[a-z-]+|inherit|initial)$/i.test(name)) return null;
    return name;
  }
  return null;
}

/** Studio's own font of that name and weight, else the computer's (an own font, by its name). */
function fontIdFor(family: string, bold: boolean, italic: boolean): string {
  const name = `${family}${bold ? ' Bold' : ''}${italic ? ' Italic' : ''}`;
  const ours = LOGO_FONTS.find((f) => f.label.toLowerCase() === name.toLowerCase());
  return ours?.id ?? ownFontId(name);
}

function ask(id: string) {
  if (asked.has(id)) return;
  asked.add(id);
  loadFont(id).then(
    () => listeners.forEach((l) => l()),
    () => failed.add(id),
  );
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescape = (s: string) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) =>
    e[0] === '#'
      ? String.fromCodePoint(parseInt(e[1] === 'x' || e[1] === 'X' ? e.slice(2) : e.slice(1), e[1] === 'x' || e[1] === 'X' ? 16 : 10))
      : (ENTITIES[e] ?? m),
  );

/** A run of letters, and where it starts anew (a tspan's own x, y, dx, dy). */
type Run = { text: string; x?: number; y?: number; dx: number; dy: number };

/**
 * The text's runs from its markup: plain letters and `<tspan>`s one level deep. Null when a tspan changes the look
 * (its own font, size or paint: then the browser's picture keeps every letter right).
 */
function runsOf(markup: string): Run[] | null {
  const runs: Run[] = [];
  const re = /<tspan\b([^>]*)>([\s\S]*?)<\/tspan>|<[^>]+>|([^<]+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(markup))) {
    if (m[3] !== undefined) {
      runs.push({ text: unescape(m[3]), dx: 0, dy: 0 });
      continue;
    }
    if (m[1] === undefined) {
      // Another element inside (a textPath, an a, a nested tspan): not this way.
      if (!/^<\/?tspan\b/.test(m[0]) && !/^<!--/.test(m[0])) return null;
      continue;
    }
    const attrs = new Map<string, string>();
    for (const a of m[1].matchAll(/([\w:-]+)\s*=\s*"([^"]*)"|([\w:-]+)\s*=\s*'([^']*)'/g)) attrs.set(a[1] ?? a[3], a[2] ?? a[4]);
    for (const k of attrs.keys()) if (!/^(x|y|dx|dy|id|class|xml:space)$/.test(k)) return null;
    if (/<[a-z]/i.test(m[2])) return null;
    const num = (k: string) => (attrs.has(k) ? parseFloat(attrs.get(k)!) : undefined);
    runs.push({ text: unescape(m[2]), x: num('x'), y: num('y'), dx: num('dx') ?? 0, dy: num('dy') ?? 0 });
  }
  // White space as SVG shows it by default: runs of it as one space, none at the ends.
  const tidy = runs.map((r) => ({ ...r, text: r.text.replace(/\s+/g, ' ') })).filter((r) => r.text);
  if (tidy.length) {
    tidy[0].text = tidy[0].text.replace(/^ /, '');
    tidy[tidy.length - 1].text = tidy[tidy.length - 1].text.replace(/ $/, '');
  }
  return tidy.filter((r) => r.text);
}

/**
 * The outlines of a `<text>` (path data in the drawing's units), or null: no font for it yet (asked for), a font
 * nobody has, a generic family, or markup past what's laid out here (then the browser's picture stands in).
 */
export function textOutline(doc: SvgDoc, n: SvgNode, style: Style): string | null {
  // (As written: the clean attributes drop what the card never drew before, the font ones among them.)
  const own = Object.fromEntries(n.attrs.map((a) => [a.name, a.value]));
  const look = (k: string) => own[k] ?? style[k];
  const family = firstFamily(look('font-family'));
  if (!family) return null;
  const size = parseFloat(look('font-size') ?? '16') || 16;
  const bold = /^(bold|bolder|[6-9]00)$/.test(look('font-weight') ?? '');
  const italic = /^(italic|oblique)/.test(look('font-style') ?? '');
  const anchor = look('text-anchor') ?? 'start';
  const spacing = parseFloat(look('letter-spacing') ?? '0') || 0;
  const markup = doc.source.slice(n.openEnd, n.closeStart);
  const id = fontIdFor(family, bold, italic);
  const key = `${id}|${size}|${anchor}|${spacing}|${own.x ?? ''}|${own.y ?? ''}|${markup}`;
  const known = made.get(key);
  if (known !== undefined) return known;
  const font = fontNow(id);
  if (!font) {
    // (Asked for once; in tests, where nothing can be fetched, whoever needs it loads it.)
    if (!failed.has(id) && typeof document !== 'undefined') ask(id);
    return null;
  }
  const d = layOut(font, runsOf(markup), parseFloat(own.x ?? '0') || 0, parseFloat(own.y ?? '0') || 0, size, anchor, spacing);
  made.set(key, d);
  if (made.size > 2000) made.clear();
  return d;
}

/** The letters set along their lines, as SVG lays a text out: each run with its own x or y starts a new chunk, anchored. */
function layOut(font: Font, runs: Run[] | null, x0: number, y0: number, size: number, anchor: string, spacing: number): string | null {
  if (!runs) return null;
  const options = { kerning: true, letterSpacing: spacing / size };
  // Chunks: the runs that share one anchor point (a run with its own x or y starts the next).
  const chunks: Run[][] = [];
  for (const r of runs) {
    if (!chunks.length || r.x !== undefined || r.y !== undefined) chunks.push([r]);
    else chunks[chunks.length - 1].push(r);
  }
  let x = x0;
  let y = y0;
  const parts: string[] = [];
  for (const chunk of chunks) {
    const first = chunk[0];
    if (first.x !== undefined) x = first.x;
    if (first.y !== undefined) y = first.y;
    x += first.dx;
    y += first.dy;
    const width = chunk.reduce((w, r) => w + font.getAdvanceWidth(r.text, size, options) + (r === first ? 0 : r.dx), 0);
    let pen = anchor === 'middle' ? x - width / 2 : anchor === 'end' ? x - width : x;
    for (const r of chunk) {
      if (r !== first) {
        pen += r.dx;
        y += r.dy;
      }
      const d = font.getPath(r.text, pen, y, size, options).toPathData(3);
      if (d) parts.push(d);
      pen += font.getAdvanceWidth(r.text, size, options);
    }
    x = pen;
  }
  return parts.join(' ');
}
