/**
 * A `.mot` file: one Studio file with everything in it (artboards, pages, styles, pictures), compressed. The same in
 * Google Drive and as a local copy, but for one with several pages in Drive: there each page is a part of its own
 * after the first one (`packParts`), so a page comes down when it's opened, like Figma's.
 */
import { OldStudioError } from './browserStore';
import type { StudioFile, StudioFrame, StudioPage } from './files';
import { firstPageOf, onPage } from './firstPage';
import { printOf, printOfFrame } from './saveKey';
import { freshKey, sceneOf, svgOf, writeSvg, type SceneAttr, type SceneLayout, type SceneNode } from './sceneModel';
import { decodeValue, encodeValue, looksBinary } from './motBinary';

export const MOT_KIND = 'motvin-studio-file';
export const MOT_MIME = 'application/octet-stream';
/**
 * How Studio's files are written now. Goes up only when an older Studio would harm what's in them; what it merely
 * doesn't know, it carries along. `needs` in a file is the oldest Studio that may open it.
 */
/**
 * 5: the file's data is Studio's own binary form (motBinary.ts) of the version-4 object trees, gzipped: smaller, and
 * not readable as text. Versions 1–4 (gzipped JSON) still open.
 */
export const FORMAT = 5;
/** What a file in parts asks for. */
export const PARTS_FORMAT = 2;

type Bare = Omit<StudioFile, 'owner'>;

/*
 * Version 4: an artboard's drawing is written as its object tree, not as SVG text: [tag, [[name, value, lay?]…],
 * [children…], flags (1: self-closing), layout?] (see sceneModel). Only where the text comes back letter for letter
 * from the tree; any other drawing stays text, so nothing can be lost. A file with no tree in it still says `needs` 1
 * or 2, so older Studios open it.
 */
type TreeAttr = [string, string] | [string, string, [string, string]];
type Tree = [string, TreeAttr[], Tree[], number] | [string, TreeAttr[], Tree[], number, SceneLayout];
type WireFrame = Omit<StudioFrame, 'source'> & { source?: string; tree?: Tree; after?: string };
type Wire<T> = Omit<T, 'frames' | 'pages'> & { frames?: WireFrame[]; pages?: (Omit<StudioPage, 'frames'> & { frames: WireFrame[] })[] };

const treeOf = (n: SceneNode): Tree => {
  const attrs = n.attrs.map((a): TreeAttr => (a.lay ? [a.name, a.value, a.lay] : [a.name, a.value]));
  const t: Tree = [n.tag, attrs, n.children.map(treeOf), n.selfClosing ? 1 : 0];
  return n.lay ? [...t, n.lay] : t;
};
const nodeOf = (t: Tree): SceneNode => {
  const n: SceneNode = {
    key: freshKey(),
    tag: t[0],
    attrs: t[1].map(([name, value, lay]): SceneAttr => (lay ? { name, value, lay } : { name, value })),
    children: t[2].map(nodeOf),
    selfClosing: !!(t[3] & 1),
  };
  if (t[4]) n.lay = t[4];
  return n;
};
/** An artboard for the file: its tree where that gives the very same text back, else its text. */
export function wireFrame(f: StudioFrame): WireFrame {
  const scene = sceneOf(f.source);
  if (!scene.root || writeSvg(scene) !== f.source) return f;
  const { source: _source, ...rest } = f;
  void _source;
  return { ...rest, tree: treeOf(scene.root), ...(scene.after ? { after: scene.after } : {}) };
}
export function frameOf(w: WireFrame): StudioFrame {
  if (!w.tree) return w as StudioFrame;
  const { tree, after, ...rest } = w;
  return { ...rest, source: svgOf(after ? { root: nodeOf(tree), after } : { root: nodeOf(tree) }) };
}
const hasTree = (frames?: WireFrame[]) => !!frames?.some((f) => f.tree);
/** A file for the wire: every artboard as its tree where that is exact. */
function wireOf<T extends { frames?: StudioFrame[]; pages?: StudioPage[] }>(file: T): { wire: Wire<T>; trees: boolean } {
  const frames = file.frames?.map(wireFrame);
  const pages = file.pages?.map((p) => ({ ...p, frames: p.frames.map(wireFrame) }));
  const trees = hasTree(frames) || !!pages?.some((p) => hasTree(p.frames));
  return { wire: { ...file, ...(frames && { frames }), ...(pages && { pages }) } as Wire<T>, trees };
}
function unwire<T extends { frames?: StudioFrame[]; pages?: StudioPage[] }>(w: Wire<T>): T {
  const frames = w.frames?.map(frameOf);
  const pages = w.pages?.map((p) => ({ ...p, frames: p.frames.map(frameOf) }));
  return { ...w, ...(frames && { frames }), ...(pages && { pages }) } as unknown as T;
}

export function assertReadable(data: { needs?: unknown } | null) {
  if (Number(data?.needs) > FORMAT) throw new OldStudioError();
}

/** Gzipped JSON: the form every Studio reads (the Drive list, change records, a file's index). */
export async function pack(value: object): Promise<Blob> {
  return zip(new Blob([JSON.stringify(value)]));
}

/** Gzipped binary (motBinary): a file's own data, from version 5. */
export async function packBinary(value: object): Promise<Blob> {
  return zip(new Blob([encodeValue(value) as BlobPart]));
}

async function zip(plain: Blob): Promise<Blob> {
  if (typeof CompressionStream === 'undefined') return plain;
  return new Response(plain.stream().pipeThrough(new CompressionStream('gzip'))).blob();
}

/** The value in a blob: gzipped or not, binary or JSON. */
export async function unpack(blob: Blob): Promise<unknown> {
  const [a, b] = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const zipped = a === 0x1f && b === 0x8b;
  const bytes = new Uint8Array(await (zipped ? new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : blob.arrayBuffer()));
  if (looksBinary(bytes)) return decodeValue(bytes);
  return JSON.parse(new TextDecoder().decode(bytes));
}

/** Everything of it is on this computer: its drawing came down, and every page's too. */
export const isWhole = (f: Pick<StudioFile, 'arriving' | 'pages'>) => !f.arriving && !f.pages?.some((p) => p.away);

/** What a file is without what only this browser keeps of it. Never of one that isn't all here: that would lose the rest. */
function bareOf({ owner: _owner, from: _from, cover: _cover, split: _split, ...file }: StudioFile): Bare {
  void [_owner, _from, _cover, _split];
  if (!isWhole(file)) throw new Error('This file hasn’t come down from Google Drive yet.');
  return file;
}

export async function packMot(f: StudioFile): Promise<Blob> {
  const { wire } = wireOf(bareOf(f));
  return packBinary({ kind: MOT_KIND, version: FORMAT, needs: FORMAT, file: wire });
}

/* A file in parts: these letters, how long the first part is, the first part (the file with its first page, the one it opens on),
   then each other page's artboards. Where they are is in the first part, counted from where that one ends. */
const PARTS = 'MOTPARTS';
const LEAD = PARTS.length + 4;
type Part = { id: string; from: number; to: number };

/** Files of more letters than this say in Drive which drawings are in them, so an edit can go up on its own (see driveChanges). */
export const WITH_INDEX = 1_000_000;

/** A file for Drive; `head`: how much of it opens the file, when the other pages are parts of their own; `index`: where it says what's in it. */
export async function packParts(f: StudioFile): Promise<{ blob: Blob; head?: number; index?: [number, number] }> {
  const file = onPage(bareOf(f), firstPageOf(f)?.id);
  const others = (file.pages ?? []).filter((p) => p.frames.length);
  const big = roughSize(file) > WITH_INDEX;
  if (!others.length && !big) return { blob: await packMot(f) };
  const parts: Part[] = [];
  const blobs: Blob[] = [];
  let at = 0;
  for (const p of others) {
    const blob = await packBinary(p.frames.map(wireFrame));
    parts.push({ id: p.id, from: at, to: at + blob.size });
    blobs.push(blob);
    at += blob.size;
  }
  const pages = file.pages?.map((p) => (p.frames.length ? { ...p, frames: [] } : p));
  // (Its first artboard is mostly also its `source`: a big picture in it needn't come down twice.)
  const twice = file.frames?.findIndex((x) => x.source === file.source) ?? -1;
  const once = wireOf(twice < 0 ? { ...file, ...(pages && { pages }) } : { ...file, ...(pages && { pages }), source: '' });
  const first = await packBinary({
    kind: MOT_KIND,
    version: FORMAT,
    needs: FORMAT,
    file: once.wire,
    parts,
    ...(twice < 0 ? {} : { sourceOf: twice }),
  });
  const lead = new Uint8Array(LEAD);
  lead.set(new TextEncoder().encode(PARTS));
  new DataView(lead.buffer).setUint32(PARTS.length, first.size);
  const head = LEAD + first.size;
  if (!big) return { blob: new Blob([lead, first, ...blobs]), head };
  const inside: Record<string, string[]> = { '': [printOf(file.source), ...(file.frames ?? []).map(printOfFrame)] };
  for (const p of others) inside[p.id] = p.frames.map(printOfFrame);
  const index = await pack(inside);
  return { blob: new Blob([lead, first, ...blobs, index]), head, index: [head + at, head + at + index.size] };
}

/** How long the first part is; null: not a file in parts. */
async function headOf(blob: Blob): Promise<number | null> {
  const lead = new Uint8Array(await blob.slice(0, LEAD).arrayBuffer());
  if (lead.length < LEAD || new TextDecoder().decode(lead.subarray(0, PARTS.length)) !== PARTS) return null;
  return LEAD + new DataView(lead.buffer).getUint32(PARTS.length);
}

/** The file from its first part alone: the other pages say where in it they are (`away`). */
export async function readHead(blob: Blob): Promise<Bare> {
  const head = await headOf(blob);
  if (head === null) return readMot(blob);
  const data = (await unpack(blob.slice(LEAD, head)).catch(() => null)) as { parts?: Part[] } | null;
  const file = bareFrom(data);
  const where = new Map((data?.parts ?? []).map((p) => [p.id, p]));
  return {
    ...file,
    pages: file.pages?.map((p) => {
      const at = where.get(p.id);
      return at ? { ...p, away: [head + at.from, head + at.to] as [number, number] } : p;
    }),
  };
}

/** One page's artboards, from its part. */
export async function readPart(blob: Blob): Promise<StudioFrame[]> {
  const frames = await unpack(blob);
  if (!Array.isArray(frames)) throw new Error('This page can’t be read.');
  return (frames as WireFrame[]).map(frameOf);
}

function bareFrom(data: unknown): Bare {
  const d = data as { kind?: string; needs?: unknown; file?: Wire<Bare>; sourceOf?: number } | null;
  if (d?.kind !== MOT_KIND || typeof d.file?.id !== 'string' || typeof d.file.source !== 'string') throw new Error('This is not a Motvin Studio file.');
  assertReadable(d);
  const file = unwire<Bare>(d.file);
  if (d.sourceOf === undefined) return file;
  const source = file.frames?.[d.sourceOf]?.source;
  if (typeof source !== 'string') throw new Error('This is not a Motvin Studio file.');
  return { ...file, source };
}

/** What a `.mot` file holds. Throws when it isn't one, or needs a newer Studio. */
export async function readMot(blob: Blob): Promise<Bare> {
  if ((await headOf(blob)) === null) return bareFrom(await unpack(blob).catch(() => null));
  const file = await readHead(blob);
  const pages = await Promise.all(
    (file.pages ?? []).map(async ({ away, ...p }) => (away ? { ...p, frames: await readPart(blob.slice(away[0], away[1])) } : p)),
  );
  return { ...file, pages };
}

/** Saves a file to this computer as a `.mot`. */
export async function downloadMot(file: StudioFile) {
  const url = URL.createObjectURL(await packMot(file));
  Object.assign(document.createElement('a'), { href: url, download: motName(file.name) }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** A name a computer takes: no slashes and such. */
export const motName = (name: string) => `${name.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-').trim() || 'Untitled'}.mot`;

/** Roughly how many letters a file holds. */
export function roughSize(f: Partial<StudioFile>): number {
  // (`len`: its drawing is kept beside the file, see fileParts.)
  const frames = (list?: { source: string; len?: number }[]) => (list ?? []).reduce((n, x) => n + (x.source.length || (x.len ?? 0)), 0);
  return (
    (f.source?.length || (f.split?.len ?? 0)) +
    frames(f.frames) +
    (f.pages ?? []).reduce((n, p) => n + frames(p.frames), 0) +
    ((f.reference as { src?: string } | null | undefined)?.src?.length ?? 0)
  );
}
