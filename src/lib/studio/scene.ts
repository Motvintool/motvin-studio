/**
 * Tools on the scene (see sceneModel): the maths is `shapes.ts`, the very code the text path uses, so a move on the
 * scene and a move on the text can't drift apart.
 */
import { selectionBounds, setSelectionBox, translateNodes } from './edit';
import { fastMoveD } from './gl/fast';
import { mapShape, scaleShape } from './shapes';
import { parseSvg, SHAPE_TAGS, type SvgNode } from './svgDoc';
import type { Point } from './pathData';
import { sceneOf, svgOf, updateNodes, withAttrs, type Scene, type SceneNode } from './sceneModel';

export * from './sceneModel';

/** A scene node read as the text model reads its own, for `shapes.ts`. */
export function asSvgNode(n: SceneNode, id: number): SvgNode {
  return {
    id,
    tag: n.tag,
    attrs: n.attrs as SvgNode['attrs'],
    start: 0,
    openEnd: 0,
    end: 0,
    closeStart: 0,
    nameEnd: 0,
    selfClosing: n.selfClosing,
    parent: null,
    children: [],
  };
}

/**
 * Whether a move or resize of these shapes is plain: no component instance and no clip or mask in the drawing. Then
 * the scene's own maths gives the very text `translateNodes` and `setSelectionBox` would; otherwise those handle the
 * instances and clips (they move as wholes), and component sets' boxes, and the scene follows.
 */
export function plainMove(source: string): boolean {
  return !source.includes('data-mvs-instance="') && !source.includes('data-mvs-set-box="') && !/\s(clip-path|mask)="url\(/.test(source);
}

/** Moves the shapes by dx, dy (`translateNodes` on objects; for a plain drawing, see plainMove). */
export function translateScene(scene: Scene, ids: number[], dx: number, dy: number): Scene {
  if (!dx && !dy) return scene;
  // Plain paths go to the engine in one batch (the hot part of moving a whole page); everything else is mapped here.
  const moved = movedPaths(scene, ids, dx, dy);
  return updateNodes(scene, ids, (n, id) => {
    if (!SHAPE_TAGS.has(n.tag)) return n;
    const d = moved?.get(id);
    return withAttrs(n, d !== undefined ? { d } : mapShape(asSvgNode(n, id), (p) => [p[0] + dx, p[1] + dy]));
  });
}

/** `<path>`s among the ids (a `d` of their own), moved by the engine in one go; null when it isn't here or for few. */
function movedPaths(scene: Scene, ids: number[], dx: number, dy: number): Map<number, string> | null {
  const want = new Set(ids);
  const picked: number[] = [];
  const ds: string[] = [];
  let i = -1;
  const walk = (n: SceneNode) => {
    const id = ++i;
    if (want.has(id) && n.tag === 'path') {
      const d = n.attrs.find((a) => a.name === 'd')?.value;
      if (d !== undefined) {
        picked.push(id);
        ds.push(d);
      }
    }
    for (const c of n.children) walk(c);
  };
  if (scene.root) walk(scene.root);
  if (ds.length < 16) return null;
  const out = fastMoveD(ds, dx, dy);
  if (!out) return null;
  return new Map(picked.map((id, k) => [id, out[k]]));
}

/** Scales the shapes about `origin` (`setSelectionBox`'s sizing on objects). */
export function scaleScene(scene: Scene, ids: number[], sx: number, sy: number, origin: Point): Scene {
  if (sx === 1 && sy === 1) return scene;
  return updateNodes(scene, ids, (n, id) => (SHAPE_TAGS.has(n.tag) ? withAttrs(n, scaleShape(asSvgNode(n, id), sx, sy, origin)) : n));
}

/** Moves and sizes the shapes so their box `from` becomes `to` (`setSelectionBox` on objects). */
export function setBoxScene(scene: Scene, ids: number[], from: [number, number, number, number], to: { x: number; y: number; w: number; h: number }): Scene {
  const w = from[2] - from[0];
  const h = from[3] - from[1];
  const sized = scaleScene(scene, ids, w > 1e-9 ? to.w / w : 1, h > 1e-9 ? to.h / h : 1, [from[0], from[1]]);
  return translateScene(sized, ids, to.x - from[0], to.y - from[1]);
}

/**
 * The move and resize tools, text in and text out, objects inside: a plain drawing is moved on its scene (cached, so a
 * drag re-reads nothing); one with instances or clips goes the text way, which moves those as wholes.
 */
export function moveText(source: string, ids: number[], dx: number, dy: number): string {
  if (!dx && !dy) return source;
  return plainMove(source) ? svgOf(translateScene(sceneOf(source), ids, dx, dy)) : translateNodes(source, ids, dx, dy);
}
export function sizeText(source: string, ids: number[], to: { x: number; y: number; w: number; h: number }): string {
  if (!plainMove(source)) return setSelectionBox(source, ids, to);
  const from = selectionBounds(parseSvg(source), ids);
  return from ? svgOf(setBoxScene(sceneOf(source), ids, from, to)) : source;
}
