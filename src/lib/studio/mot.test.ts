import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import type { StudioFile, StudioFrame } from './files';
import { FORMAT, frameOf, MOT_KIND, pack, packMot, packParts, readHead, readMot, readPart, unpack, wireFrame } from './mot';
import { prettifySvg } from './tidy';

const svg = (d: string) =>
  prettifySvg(`<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path d="${d}" fill="#000" data-name="Path 1" /></svg>`);
const frame = (id: string, d: string, free = false): StudioFrame => ({ id, name: id, source: svg(d), x: 0, y: 0, ...(free ? { free } : {}) });
const file = (): StudioFile => ({
  id: 'f1',
  owner: 'me',
  tool: 'logo',
  name: 'Test',
  source: svg('M0 0h5'),
  frames: [frame('a', 'M0 0h5'), frame('b', 'M1 1v3', true)],
  pages: [
    { id: 'p1', name: 'Page 1', frames: [] },
    { id: 'p2', name: 'Page 2', frames: [frame('c', 'M2 2l1 1')] },
  ],
  pageId: 'p1',
  projectId: null,
  createdAt: 1,
  updatedAt: 2,
  trashedAt: null,
});
const bare = ({ owner: _o, ...f }: StudioFile) => f;

describe('.mot version 5', () => {
  it('writes an artboard as its tree where that is exact, else as text', () => {
    const w = wireFrame(frame('a', 'M0 0h5'));
    expect(w.tree).toBeDefined();
    expect(w.source).toBeUndefined();
    expect(frameOf(w)).toEqual(frame('a', 'M0 0h5'));
    const odd: StudioFrame = { id: 'o', name: 'o', source: `<?xml version="1.0"?>\n<svg viewBox='0 0 1 1'><path d="M0 0"/></svg>\n`, x: 0, y: 0 };
    expect(wireFrame(odd).tree).toBeDefined();
    expect(frameOf(wireFrame(odd))).toEqual(odd);
    const broken: StudioFrame = { id: 'x', name: 'x', source: '<svg><g></svg>', x: 0, y: 0 };
    expect(wireFrame(broken)).toEqual(broken);
  });
  it('comes back the same, whole or in parts', async () => {
    const f = file();
    expect(await readMot(await packMot(f))).toEqual(bare(f));
    const data = (await unpack(await packMot(f))) as { version: number; needs: number; file: { frames: { tree?: unknown; source?: string }[] } };
    expect([data.version, data.needs]).toEqual([FORMAT, FORMAT]);
    expect(data.file.frames.every((x) => x.tree && x.source === undefined)).toBe(true);
    const parts = await packParts(f);
    expect(parts.head).toBeGreaterThan(0);
    expect(await readMot(parts.blob)).toEqual(bare(f));
    const head = await readHead(parts.blob);
    const away = head.pages![1].away!;
    expect(await readPart(parts.blob.slice(away[0], away[1]))).toEqual(f.pages![1].frames);
  });
  it('is binary, not text, once unzipped', async () => {
    const { gunzipSync } = await import('node:zlib');
    const bytes = gunzipSync(Buffer.from(await (await packMot(file())).arrayBuffer()));
    expect(() => JSON.parse(bytes.toString())).toThrow();
    expect(bytes.subarray(0, 8).toString('latin1')).toContain('MVB1');
  });
  it('reads the old form, text in the file', async () => {
    const f = bare(file());
    const old = await pack({ kind: MOT_KIND, version: 3, needs: 1, file: f });
    expect(await readMot(old)).toEqual(f);
    const v4 = await pack({ kind: MOT_KIND, version: 4, needs: 4, file: { ...f, frames: f.frames!.map(wireFrame) } });
    expect(await readMot(v4)).toEqual(f);
  });
  it('reads back the same from a real file', async () => {
    const at = decodeURIComponent(new URL('../../../../studio-test-files/Big mix.mot', import.meta.url).pathname);
    if (!existsSync(at)) return;
    const data = JSON.parse(gunzipSync(readFileSync(at)).toString()) as { file: StudioFile };
    const whole: StudioFile = { ...data.file, owner: 'me', pages: data.file.pages?.slice(0, 1) };
    const old = (await pack({ kind: MOT_KIND, version: 3, needs: 1, file: bare(whole) })).size;
    const blob = await packMot(whole);
    console.log(`Big mix (1 page; test numbers of 17 digits stay text): old ${(old / 1e6).toFixed(2)} MB, binary ${(blob.size / 1e6).toFixed(2)} MB`);
    const back = await readMot(blob);
    const sources = (f: Partial<StudioFile>) => [...(f.frames ?? []), ...(f.pages ?? []).flatMap((p) => p.frames)].map((x) => x.source);
    const [a, b] = [sources(whole), sources(back)];
    expect(b.length).toBe(a.length);
    expect(b.filter((x, i) => x !== a[i]).length).toBe(0);
  }, 60000);
});
