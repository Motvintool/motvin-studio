/**
 * The cutting worker: a closed artboard's SVG is parsed and cut into triangles here, off the page's thread, so a big
 * file's zoom and pan never wait on it (Figma cuts away from its UI thread the same way). The result is plain data
 * (typed arrays, numbers, strings) the painter uploads to the card.
 */
import { loadFast } from './fast';
import { parseSvg, viewBoxOf } from '../svgDoc';
import { cssColor } from './cssColor';
import { planLayers, type SceneOptions } from './scene';
import { packScene, type Packed } from './artLayer';

export type CutJob = { id: number; source: string; opts: Omit<SceneOptions, 'color'> };
export type CutDone =
  | { id: number; packed: Packed; triangles: number; box: [number, number, number, number] }
  | { id: number; reason: string; box: [number, number, number, number] | null };

// The Rust engine, when it's built: the first jobs may be cut by the TypeScript while it loads.
void loadFast();
self.onmessage = (e: MessageEvent<CutJob>) => {
  const { id, source, opts } = e.data;
  let box: CutDone['box'] = null;
  try {
    const doc = parseSvg(source);
    box = [...viewBoxOf(doc)] as [number, number, number, number];
    const plan = planLayers(doc, { ...opts, color: cssColor }, doc.root?.children ?? []);
    if ('reason' in plan) return self.postMessage({ id, reason: plan.reason, box } satisfies CutDone);
    const svg = plan.layers.find((l) => 'svg' in l);
    if (svg && 'svg' in svg) return self.postMessage({ id, reason: svg.reason, box } satisfies CutDone);
    const triangles = plan.layers.reduce((n, l) => n + ('gpu' in l ? l.gpu.triangles : 0), 0);
    const paints = plan.layers.flatMap((l) => ('gpu' in l ? l.gpu.paints : []));
    // Packed for the card here, and the arrays handed over (not copied): the page's thread only uploads them.
    const packed = packScene(paints, paints.length, true);
    const buffers = [packed.pos.buffer, packed.col.buffer, packed.pnt.buffer, packed.anc.buffer] as ArrayBuffer[];
    self.postMessage({ id, packed, triangles, box } satisfies CutDone, { transfer: buffers });
  } catch (err) {
    self.postMessage({ id, reason: err instanceof Error ? err.message : String(err), box } satisfies CutDone);
  }
};
