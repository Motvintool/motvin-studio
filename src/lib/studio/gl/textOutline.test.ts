import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { loadFont } from '../text';
import { parseSvg } from '../svgDoc';
import { textOutline } from './textOutline';

const read = (file: string) => readFile(`public${file}`).then((b) => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);

const docOf = (text: string) => parseSvg(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 40">${text}</svg>`);
const textNode = (doc: ReturnType<typeof parseSvg>) => doc.nodes[doc.root!.children[0]];

describe('textOutline', () => {
  it('is the browser’s picture till the font is loaded, then outlines', async () => {
    const doc = docOf('<text x="10" y="30" font-family="Geist" font-size="20">Hi</text>');
    // (A font nobody asked for yet: null, and asked for.)
    const before = textOutline(doc, textNode(doc), {});
    await loadFont('geist', read);
    const d = textOutline(doc, textNode(doc), {});
    expect(before === null || typeof before === 'string').toBe(true);
    expect(d).toMatch(/^M/);
    // The letters start at x = 10 (the H's stem is at the left of the advance).
    const xs = [...d!.matchAll(/M(-?[\d.]+)/g)].map((m) => parseFloat(m[1]));
    expect(Math.min(...xs)).toBeGreaterThanOrEqual(9.5);
    expect(Math.min(...xs)).toBeLessThan(14);
  });

  it('anchors in the middle and at the end', async () => {
    await loadFont('geist', read);
    const at = (anchor: string) => {
      const doc = docOf(`<text x="50" y="30" font-family="Geist" font-size="20" text-anchor="${anchor}">Hi</text>`);
      const d = textOutline(doc, textNode(doc), {})!;
      const xs = [...d.matchAll(/[ML](-?[\d.]+)/g)].map((m) => parseFloat(m[1]));
      return [Math.min(...xs), Math.max(...xs)];
    };
    const [s0, s1] = at('start');
    const [m0, m1] = at('middle');
    const [e0, e1] = at('end');
    expect(s0).toBeGreaterThanOrEqual(49.5);
    expect(Math.abs((m0 + m1) / 2 - 50)).toBeLessThan(2);
    expect(e1).toBeLessThanOrEqual(50.5);
    expect(e1 - e0).toBeCloseTo(s1 - s0, 0);
  });

  it('inherits the font from the style, and reads tspans with their own places', async () => {
    await loadFont('geist-bold', read).catch(() => loadFont('geist', read));
    const doc = docOf('<text x="0" y="20">A<tspan x="0" y="40">B</tspan></text>');
    const d = textOutline(doc, textNode(doc), { 'font-family': 'Geist', 'font-size': '16' })!;
    expect(d).toMatch(/^M/);
    const ys = [...d.matchAll(/[ML]-?[\d.]+ (-?[\d.]+)/g)].map((m) => parseFloat(m[1]));
    // Two lines: letters reaching down to about y = 20 and to about y = 40.
    expect(Math.max(...ys)).toBeGreaterThan(38);
    expect(Math.min(...ys)).toBeLessThan(10);
  });

  it('leaves a generic family, and a tspan with its own look, to the browser', async () => {
    await loadFont('geist', read);
    expect(textOutline(docOf('<text font-family="sans-serif">x</text>'), textNode(docOf('<text font-family="sans-serif">x</text>')), {})).toBeNull();
    const styled = docOf('<text font-family="Geist">a<tspan fill="red">b</tspan></text>');
    expect(textOutline(styled, textNode(styled), {})).toBeNull();
  });
});
