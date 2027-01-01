/**
 * Opening an artboard cuts its shapes into triangles on this thread, a pause with a couple of thousand of them. The one
 * under the pointer is cut ahead, a few milliseconds a frame, so pressing it (or letting something go in it) finds
 * its shapes cut.
 */
import { cutLayers, type SceneOptions } from './scene';
import { parseSvg } from '../svgDoc';

/** From this many letters, a drawing is worth it. */
const HEAVY = 60_000;
/** The pointer stays over it this long first (ms): passing over the artboards cuts none of them. */
const STAYS = 60;
/** How much of a frame it takes (ms). */
const SLICE = 4;

/** How the open drawing is cut now: the next one opened is cut the same. */
let how: SceneOptions | null = null;
export const noteCut = (opts: SceneOptions) => void (how = opts);

const ready = new Map<string, string>();
let wait: ReturnType<typeof setTimeout> | undefined;
let frame = 0;

/** The pointer is over this drawing now (null: over none). */
export function warmUp(source: string | null) {
  clearTimeout(wait);
  cancelAnimationFrame(frame);
  if (!source || source.length < HEAVY || !how || how.near) return;
  const opts = how;
  const as = `${opts.tol} ${opts.currentColor} ${opts.zoom ?? ''} ${opts.outline ?? ''}`;
  if (ready.get(source) === as) return;
  wait = setTimeout(() => {
    const doc = parseSvg(source);
    const job = cutLayers(doc, opts, doc.root?.children ?? []);
    const step = () => {
      const end = performance.now() + SLICE;
      while (performance.now() < end)
        if (job.next().done) {
          ready.delete(source);
          ready.set(source, as);
          if (ready.size > 12) ready.delete(ready.keys().next().value!);
          return;
        }
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  }, STAYS);
}
