/**
 * The cutting engine compiled from Rust (engine/) to WebAssembly: fills and strokes as triangles. The TypeScript in
 * tessellate.ts stays the reference and the fallback (and what the tests compare against). Loaded once per thread
 * (the page and the cutting worker each); till it's here, or where it isn't, the TypeScript cuts.
 *
 * Measured (Dec 2026, 2,200 curved shapes): fills cut 2× quicker (14 ms against 29 at tol 0.1; 42 against 70 at
 * 0.02), so fillTriangles uses it. Strokes came back slower (30 ms against 12): copying points in and triangles out
 * costs more than cutting a stroke does, so strokeTriangles doesn't, though fastStroke is here and tested for when
 * the triangles can stay in the engine's memory.
 */
import type { Contour } from './tessellate';

type Engine = {
  memory: WebAssembly.Memory;
  alloc(n: number): number;
  free(p: number, n: number): void;
  out_ptr(): number;
  out_len(): number;
  anc_ptr(): number;
  anc_len(): number;
  txt_ptr(): number;
  txt_len(): number;
  txt_lens_ptr(): number;
  move_paths(bytes: number, lens: number, n: number, dx: number, dy: number): number;
  fill(pts: number, lens: number, rings: number, rule: number): number;
  stroke(
    pts: number,
    lens: number,
    closed: number,
    rings: number,
    width: number,
    join: number,
    cap: number,
    miter: number,
    tol: number,
    anchors: number,
  ): number;
};

let engine: Engine | null = null;
let loading: Promise<Engine | null> | null = null;
/** Set in tests and by the Performance panel: the TypeScript cuts even when the engine is here. */
let off = false;

export const setFastOff = (v: boolean) => {
  off = v;
};
/** Whether the engine cuts right now. */
export const fastOn = () => !!engine && !off;

/** The module's bytes: from the served file in a browser or worker; from disk in tests. */
async function bytes(): Promise<ArrayBuffer | null> {
  try {
    const inPage = typeof document !== 'undefined' || typeof (globalThis as { WorkerGlobalScope?: unknown }).WorkerGlobalScope !== 'undefined';
    if (inPage) {
      const url = (await import('./wasm/cut.wasm?url')).default;
      const r = await fetch(url);
      return r.ok ? r.arrayBuffer() : null;
    }
    const fs = await import(/* @vite-ignore */ 'node:fs/promises');
    const path = await import(/* @vite-ignore */ 'node:path');
    const here = path.dirname(new URL(import.meta.url).pathname);
    const b = await fs.readFile(path.join(here, 'wasm', 'cut.wasm'));
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
  } catch {
    return null;
  }
}

/** Loads the engine once; resolves to whether it's here. */
export function loadFast(): Promise<boolean> {
  if (engine) return Promise.resolve(true);
  if (!loading) {
    loading = bytes()
      .then(async (b) => {
        if (!b || b.byteLength < 8) return null;
        const { instance } = await WebAssembly.instantiate(b, {});
        engine = instance.exports as unknown as Engine;
        return engine;
      })
      .catch(() => null);
  }
  return loading.then((e) => !!e);
}

/** The contours as the engine takes them: a flat point list, ring lengths, closed flags; freed after the call. */
function send(e: Engine, contours: Contour[]) {
  const rings = contours.filter((c) => c.pts.length > 0);
  const total = rings.reduce((n, c) => n + c.pts.length, 0);
  const pPts = e.alloc(total * 16);
  const pLens = e.alloc(rings.length * 4 + 4);
  const pClosed = e.alloc(rings.length + 1);
  const pts = new Float64Array(e.memory.buffer, pPts, total * 2);
  const lens = new Uint32Array(e.memory.buffer, pLens, rings.length);
  const closed = new Uint8Array(e.memory.buffer, pClosed, rings.length);
  let at = 0;
  rings.forEach((c, i) => {
    lens[i] = c.pts.length;
    closed[i] = c.closed ? 1 : 0;
    for (const [x, y] of c.pts) {
      pts[at++] = x;
      pts[at++] = y;
    }
  });
  const free = () => {
    e.free(pPts, total * 16);
    e.free(pLens, rings.length * 4 + 4);
    e.free(pClosed, rings.length + 1);
  };
  return { pPts, pLens, pClosed, n: rings.length, free };
}

const read = (e: Engine, ptr: number, len: number): number[] => Array.from(new Float64Array(e.memory.buffer, ptr, len));

/** The fill as triangles; null when too tangled (as fillTriangles); undefined when the engine isn't here. */
export function fastFill(contours: Contour[], rule: 'nonzero' | 'evenodd'): number[] | null | undefined {
  const e = engine;
  if (!e || off) return undefined;
  const sent = send(e, contours);
  try {
    const n = e.fill(sent.pPts, sent.pLens, sent.n, rule === 'evenodd' ? 1 : 0);
    return n < 0 ? null : read(e, e.out_ptr(), n);
  } finally {
    sent.free();
  }
}

const JOINS = { miter: 0, round: 1, bevel: 2 } as const;
const CAPS = { butt: 0, round: 1, square: 2 } as const;

/** The stroke as triangles (and its anchors, when asked for); undefined when the engine isn't here. */
export function fastStroke(
  contours: Contour[],
  style: { width: number; join: keyof typeof JOINS; cap: keyof typeof CAPS; miterLimit: number },
  tol: number,
  anchors?: number[],
): number[] | undefined {
  const e = engine;
  if (!e || off) return undefined;
  const sent = send(e, contours);
  try {
    const n = e.stroke(sent.pPts, sent.pLens, sent.pClosed, sent.n, style.width, JOINS[style.join], CAPS[style.cap], style.miterLimit, tol, anchors ? 1 : 0);
    const out = read(e, e.out_ptr(), n);
    if (anchors) anchors.push(...read(e, e.anc_ptr(), e.anc_len()));
    return out;
  } finally {
    sent.free();
  }
}

const encoder = typeof TextEncoder !== 'undefined' ? new TextEncoder() : null;
const decoder = typeof TextDecoder !== 'undefined' ? new TextDecoder() : null;

/**
 * Path data moved by dx, dy, each string as `serializePath(mapPath(parsePath(d), shift))` would write it; undefined
 * when the engine isn't here (or the text isn't plain ASCII), and the TypeScript does it.
 *
 * Measured (Jan 2027, the 300 MB test file's biggest page, 4,938 paths): see engine/README.md.
 */
export function fastMoveD(ds: string[], dx: number, dy: number): string[] | undefined {
  const e = engine;
  if (!e || off || !encoder || !decoder || !e.move_paths || !ds.length) return undefined;
  let total = 0;
  for (const d of ds) total += d.length;
  // Room for the text as UTF-8 (a non-ASCII letter takes more than one byte; then the engine says no).
  const room = total * 3 + 8;
  const pBytes = e.alloc(room);
  const pLens = e.alloc(ds.length * 4 + 4);
  try {
    const bytes = new Uint8Array(e.memory.buffer, pBytes, room);
    const lens = new Uint32Array(e.memory.buffer, pLens, ds.length);
    let at = 0;
    ds.forEach((d, i) => {
      const { written } = encoder.encodeInto(d, bytes.subarray(at));
      lens[i] = written;
      at += written;
    });
    if (e.move_paths(pBytes, pLens, ds.length, dx, dy) < 0) return undefined;
    // The results are ASCII too: one decode, then slices.
    const text = decoder.decode(new Uint8Array(e.memory.buffer, e.txt_ptr(), e.txt_len()));
    const outLens = new Uint32Array(e.memory.buffer, e.txt_lens_ptr(), ds.length);
    const out: string[] = new Array(ds.length);
    let from = 0;
    for (let i = 0; i < ds.length; i++) {
      out[i] = text.slice(from, from + outLens[i]);
      from += outLens[i];
    }
    return out;
  } finally {
    e.free(pBytes, room);
    e.free(pLens, ds.length * 4 + 4);
  }
}
