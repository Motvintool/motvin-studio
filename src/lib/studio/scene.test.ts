import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { moveText, nodesOf, plainMove, sceneOf, setBoxScene, sizeText, svgOf, translateScene, updateNodes, withAttrs, writeSvg } from './scene';
import { selectionBounds, setSelectionBox, translateNodes } from './edit';
import { nameOf, parseSvg } from './svgDoc';
import { prettifySvg } from './tidy';

const plain = (v: string) => nameOf({ attrs: [{ name: 'v', value: v }] } as never, 'v');
/** Tags, attributes (as read) and children: what the drawing is, whatever the whitespace. */
const shapeOf = (source: string) => parseSvg(source).nodes.map((n) => [n.tag, n.selfClosing, ...n.attrs.map((a) => `${a.name}=${plain(a.value)}`)]);

const SAMPLES = [
  `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#f00" />
      <stop offset="1" stop-color="#00f" />
    </linearGradient>
  </defs>
  <g data-name="Group 1">
    <rect x="2" y="2" width="9" height="9" fill="url(#g)" data-name="Rectangle 1" />
    <circle cx="17" cy="17" r="5" fill="#0c8" data-name="Ellipse 1" />
  </g>
  <path d="M1 1L5 5" stroke="#000" data-name="Path 1" />
</svg>`,
  // From elsewhere: single quotes, a style element, odd spacing, a quote in a name.
  `<?xml version="1.0"?><svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 10 10'><style>.a{fill:red}</style><g><g></g><path d='M0 0h5' data-name='Say &quot;hi&quot;' class="a"/></g><ellipse   cx="5" cy = "5" rx="2" ry="1"></ellipse></svg>`,
  `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="100 50 40 40" overflow="visible"></svg>`,
];

const MOT = decodeURIComponent(new URL('../../../../studio-test-files/Big mix.mot', import.meta.url).pathname);
function bigFrames(most: number): string[] {
  if (!existsSync(MOT)) return [];
  const file = JSON.parse(gunzipSync(readFileSync(MOT)).toString()).file as { frames: { source: string }[]; pages?: { frames: { source: string }[] }[] };
  const all = [...file.frames, ...(file.pages ?? []).flatMap((p) => p.frames)].map((f) => f.source);
  return all.filter((_, i) => i % Math.ceil(all.length / most) === 0);
}

describe('scene ↔ SVG text', () => {
  it('gives any text back letter for letter', () => {
    for (const s of [
      ...SAMPLES,
      prettifySvg(SAMPLES[0]),
      '<svg viewBox="0 0 9 9"><!-- a note --><text x="1" y="2">Hi <tspan dy="1">there</tspan> all</text></svg>\n',
    ])
      expect(writeSvg(sceneOf(s))).toBe(s);
  });
  it('writes a moved shape plainly and leaves the rest as it was', () => {
    const s = `<svg viewBox='0 0 9 9'>\n  <rect x = '1' y='1' width='2' height='2'/>\n  <circle cx='5' cy='5' r='1' />\n</svg>`;
    const moved = updateNodes(sceneOf(s), [1], (n) => withAttrs(n, { x: '3', y: '2', 'data-name': 'Box' }));
    expect(svgOf(moved)).toBe(`<svg viewBox='0 0 9 9'>\n  <rect x="3" y="2" width='2' height='2' data-name="Box"/>\n  <circle cx='5' cy='5' r='1' />\n</svg>`);
  });
  it('numbers nodes as parseSvg does', () => {
    for (const s of SAMPLES) expect(nodesOf(sceneOf(s)).map((n) => n.tag)).toEqual(parseSvg(s).nodes.map((n) => n.tag));
  });
  it('gives a drawing that doesn’t parse back as it was', () => {
    expect(svgOf(sceneOf('<svg><g></svg>'))).toBe('<svg><g></svg>');
    expect(svgOf(sceneOf('not svg'))).toBe('not svg');
  });
  it('shares what didn’t change, and changes only the attribute asked', () => {
    const a = sceneOf(SAMPLES[0]);
    const b = updateNodes(a, [6], (n) => withAttrs(n, { fill: '#123456', 'data-name': null, 'data-x': '1' }));
    const [ra, rb] = [a.root!, b.root!];
    expect(rb).not.toBe(ra);
    expect(rb.children[0]).toBe(ra.children[0]); // defs untouched
    expect(nodesOf(b)[6].attrs.map((x) => x.name)).toEqual(['x', 'y', 'width', 'height', 'fill', 'data-x']);
    expect(svgOf(b)).toContain('<rect x="2" y="2" width="9" height="9" fill="#123456" data-x="1" />');
    expect(updateNodes(a, [6], (n) => n)).toBe(a);
    expect(withAttrs(ra.children[1], { 'data-name': 'Group 1' })).toBe(ra.children[1]);
  });
  it('round-trips real files', () => {
    const frames = bigFrames(40);
    if (existsSync(MOT)) expect(frames.length).toBeGreaterThan(20);
    for (const s of frames) expect(writeSvg(sceneOf(s))).toBe(s);
  });
});

describe('moving and sizing on the scene', () => {
  const shapeIds = (s: string) => parseSvg(s).shapes.map((n) => n.id);
  const same = (a: string, b: string) => expect(shapeOf(a)).toEqual(shapeOf(b));
  it('moves as translateNodes does', () => {
    for (const s of [SAMPLES[0], ...bigFrames(12)]) {
      if (!plainMove(s)) continue;
      const ids = shapeIds(s).filter((_, i) => i % 3 === 0);
      same(svgOf(translateScene(sceneOf(s), ids, 3.5, -2)), translateNodes(s, ids, 3.5, -2));
    }
  });
  it('sizes as setSelectionBox does', () => {
    for (const s of [SAMPLES[0], ...bigFrames(12)]) {
      if (!plainMove(s)) continue;
      const ids = shapeIds(s).slice(0, 5);
      const doc = parseSvg(s);
      const from = selectionBounds(doc, ids);
      if (!from) continue;
      const to = { x: from[0] + 4, y: from[1] - 1, w: (from[2] - from[0]) * 1.5, h: (from[3] - from[1]) * 0.8 };
      same(svgOf(setBoxScene(sceneOf(s), ids, from, to)), setSelectionBox(s, ids, to));
    }
  });
  it('does nothing for no move', () => {
    const a = sceneOf(SAMPLES[0]);
    expect(translateScene(a, [6], 0, 0)).toBe(a);
  });
  it('knows a plain drawing', () => {
    expect(plainMove(SAMPLES[0])).toBe(true);
    expect(plainMove('<svg><g data-mvs-instance="k"/></svg>')).toBe(false);
    expect(plainMove('<svg><g clip-path="url(#c)"/></svg>')).toBe(false);
  });
});

describe('the move and resize tools', () => {
  it('go by objects for a plain drawing and by text for one with instances', () => {
    const s = SAMPLES[0];
    expect(moveText(s, [6], 2, 3)).toBe(svgOf(translateScene(sceneOf(s), [6], 2, 3)));
    const inst = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><g data-mvs-instance="k" data-mvs-made="symbol"><path d="M0 0h5" /></g></svg>';
    expect(moveText(inst, [2], 2, 3)).toBe(translateNodes(inst, [2], 2, 3));
    expect(sizeText(s, [6], { x: 0, y: 0, w: 10, h: 10 })).toBe(
      svgOf(setBoxScene(sceneOf(s), [6], selectionBounds(parseSvg(s), [6])!, { x: 0, y: 0, w: 10, h: 10 })),
    );
  });
});

describe('the engine inside a scene move', () => {
  it('gives the same text as the TypeScript, engine on or off', async () => {
    const { loadFast, setFastOff } = await import('./gl/fast');
    if (!(await loadFast())) return;
    for (const s of bigFrames(6)) {
      if (!plainMove(s)) continue;
      const ids = parseSvg(s).shapes.map((n) => n.id);
      setFastOff(true);
      const slow = svgOf(translateScene(sceneOf(s), ids, 2.5, -1));
      setFastOff(false);
      const fast = svgOf(translateScene(sceneOf(s), ids, 2.5, -1));
      expect(fast).toBe(slow);
      expect(fast).toBe(translateNodes(s, ids, 2.5, -1));
    }
  });
});

describe('the doc written from the tree', () => {
  it('is what reading the text gives, position for position', async () => {
    const { parseSvgFresh } = await import('./svgDoc');
    const { writeDoc } = await import('./sceneModel');
    for (const s of [...SAMPLES, ...bigFrames(30)]) {
      const { text, doc } = writeDoc(sceneOf(s));
      expect(text).toBe(s);
      const fresh = parseSvgFresh(s);
      expect(doc!.nodes).toEqual(fresh.nodes);
      expect(doc!.shapes.map((n) => n.id)).toEqual(fresh.shapes.map((n) => n.id));
      expect(doc!.root!.id).toBe(fresh.root!.id);
    }
  });
});
