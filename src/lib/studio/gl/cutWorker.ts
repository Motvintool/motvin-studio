/** Hands a closed artboard's cutting to the cutting worker (see cut.worker.ts); null when there is none (then it's cut here). */
import { loadFast } from './fast';
import type { SceneOptions } from './scene';
import type { CutDone } from './cut.worker';

let worker: Worker | null = null;
let jobs = 0;
let rest: ReturnType<typeof setTimeout> | undefined;
const waiting = new Map<number, (d: CutDone | null) => void>();

/** Whether a worker can be had at all (not in tests, nor in a browser without them). */
export function cutsAway(): boolean {
  return typeof Worker !== 'undefined' && typeof OffscreenCanvas !== 'undefined';
}

/** The job's id, to tell its result from a later job's, and the result once cut; null when there is no worker. */
// (The page cuts freshly closed artboards and the open one itself: its engine loads with the first.)
void loadFast();

export function cutAway(source: string, opts: Omit<SceneOptions, 'color'>): { id: number; done: Promise<CutDone | null> } | null {
  if (!cutsAway()) return null;
  try {
    worker ??= new Worker(new URL('./cut.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
  const mine = worker;
  mine.onmessage = (e: MessageEvent<CutDone>) => {
    waiting.get(e.data.id)?.(e.data);
    waiting.delete(e.data.id);
    clearTimeout(rest);
    // (Let go once nothing has been cut for a while: a file that's all on the card needs no worker.)
    rest = setTimeout(() => {
      if (waiting.size) return;
      worker?.terminate();
      worker = null;
    }, 30_000);
  };
  mine.onerror = () => {
    waiting.forEach((f) => f(null));
    waiting.clear();
    worker = null;
  };
  const id = ++jobs;
  const done = new Promise<CutDone | null>((resolve) => {
    waiting.set(id, resolve);
    mine.postMessage({ id, source, opts });
  });
  return { id, done };
}
