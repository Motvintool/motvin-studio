import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import {
  appendToRootEdit,
  applyEdits,
  applyTextEdits,
  innerEdit,
  insertAfterEdit,
  insertEdit,
  parseSvg,
  removeAttrEdit,
  removeNodeEdit,
  replaceNodeEdit,
  setAttrEdit,
  type TextEdit,
} from './svgDoc';

const DOCS = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">
  <defs>
    <linearGradient id="g"><stop offset="0" /></linearGradient>
  </defs>
  <g data-name="Group 1">
    <rect x="2" y="2" width="9" height="9" fill="url(#g)" data-name="Rectangle 1" />
    <circle cx="17" cy="17" r="5" fill="#0c8" data-name="Ellipse 1" />
  </g>
  <path d="M1 1L5 5" stroke="#000" data-name="Path 1" />
</svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path d="M1 1L5 5"/><rect x='1' y = '2' width="3" height="4" hidden/><g><path d="M0 0"/></g></svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" />`,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n</svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24">\n  <path d="M1 1"/>\r\n  <path d="M2 2"/>\n  <text x="1" y="2">Hi <tspan>there</tspan> you</text></svg>\n`,
];

/** A small random set of edits on the doc, as the tools make them. */
function someEdits(source: string, seed: number): TextEdit[] {
  const doc = parseSvg(source);
  let r = seed;
  const rnd = (n: number) => (r = (r * 1103515245 + 12345) & 0x7fffffff) % n;
  const edits: TextEdit[] = [];
  const count = 1 + rnd(4);
  const used = new Set<number>();
  // One edit per attribute of a node, as the tools make them (two on the same one is no real edit).
  const touched = new Set<string>();
  const once = (id: number, name: string) => {
    if (touched.has(`${id} ${name}`)) return false;
    touched.add(`${id} ${name}`);
    return true;
  };
  for (let i = 0; i < count; i++) {
    const n = doc.nodes[rnd(doc.nodes.length)];
    if (!n || n === doc.root || used.has(n.id)) continue;
    switch (rnd(10)) {
      case 6:
        used.add(n.id);
        for (const c of n.children) used.add(c);
        edits.push(replaceNodeEdit(n, rnd(3) ? `<path d="M${rnd(9)} 0" data-name="Put ${i}" />` : ''));
        break;
      case 7:
        edits.push(insertEdit(n, (['before', 'after', 'open', 'inside'] as const)[rnd(4)], rnd(4) ? `<rect x="${rnd(9)}" width="1" height="1" />` : `\n  `));
        break;
      case 8:
        used.add(n.id);
        for (const c of n.children) used.add(c);
        edits.push(innerEdit(n, rnd(3) ? `<rect x="${rnd(9)}" width="1" height="1" /><rect x="0" width="1" height="1" />` : 'words'));
        break;
      case 9:
        edits.push(insertEdit(n, 'after', `<g><path d="M0 0" /></g>\n  <circle r="1" />`));
        break;
      case 0:
        if (once(n.id, 'fill')) edits.push(setAttrEdit(n, 'fill', `#${rnd(999)}`));
        break;
      case 1: {
        const name = n.attrs[0]?.name ?? 'x';
        if (once(n.id, name)) edits.push(setAttrEdit(n, name, 'a "quoted" & <v>'));
        break;
      }
      case 2: {
        const name = n.attrs[rnd(n.attrs.length + 1)]?.name ?? 'fill';
        const e = once(n.id, name) ? removeAttrEdit(source, n, name) : null;
        if (e) edits.push(e);
        break;
      }
      case 3:
        used.add(n.id);
        for (const c of n.children) used.add(c);
        edits.push(removeNodeEdit(source, n));
        break;
      case 4:
        edits.push(insertAfterEdit(source, n, `<rect x="${rnd(9)}" y="1" width="2" height="2" data-name="New ${i}" />`));
        break;
      default: {
        const e = appendToRootEdit(doc, `<circle cx="${rnd(9)}" cy="1" r="1" />`);
        if (e) edits.push(e);
      }
    }
  }
  // No tool changes an attribute of an element it removes in the same step (the text path would write junk).
  const dead = new Set<number>();
  const mark = (id: number) => {
    dead.add(id);
    for (const c of doc.nodes[id].children) mark(c);
  };
  for (const e of edits) if (e.op && (e.op.kind === 'remove' || e.op.kind === 'replace' || e.op.kind === 'inner') && 'id' in e.op) mark(e.op.id);
  return edits.filter((e) => !e.op || !('id' in e.op) || e.op.kind === 'remove' || e.op.kind === 'replace' || e.op.kind === 'inner' || !dead.has(e.op.id));
}

describe('edits on the tree read the same as edits on the text', () => {
  it('on small drawings, many random edit sets', () => {
    for (const source of DOCS)
      for (let seed = 1; seed < 400; seed++) {
        const edits = someEdits(source, seed);
        if (!edits.length) continue;
        const text = applyTextEdits(source, edits);
        const tree = applyEdits(source, edits);
        expect(tree, `seed ${seed}\n${JSON.stringify(edits.map((e) => e.op))}`).toBe(text);
      }
  });
  it('mostly goes to the tree', async () => {
    const { editStats } = await import('./svgDoc');
    expect(editStats.tree).toBeGreaterThan(editStats.text * 3);
  });
  it('on real artboards', () => {
    const at = decodeURIComponent(new URL('../../../../studio-test-files/Big mix.mot', import.meta.url).pathname);
    if (!existsSync(at)) return;
    const file = JSON.parse(gunzipSync(readFileSync(at)).toString()).file as { frames: { source: string }[]; pages?: { frames: { source: string }[] }[] };
    const frames = [...file.frames, ...(file.pages ?? []).flatMap((p) => p.frames)];
    let checked = 0;
    for (let i = 0; i < frames.length; i += 23) {
      const source = frames[i].source;
      for (let seed = 1; seed < 12; seed++) {
        const edits = someEdits(source, seed);
        if (!edits.length) continue;
        checked++;
        expect(applyEdits(source, edits), `frame ${i} seed ${seed}`).toBe(applyTextEdits(source, edits));
      }
    }
    expect(checked).toBeGreaterThan(30);
  });
});
