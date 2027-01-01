'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { canFallBack, GPU_LOST } from '@/lib/studio/gl/backend';
import { MARGIN, BoardPainter, type Board, type Look, type View } from '@/lib/studio/gl/boards';
import { warmUp } from '@/lib/studio/gl/warm';
import type { ViewStore, ViewState } from '@/lib/studio/view';

/** The theme's colours for the artboards' backgrounds and grids. */
function lookNow(el: Element): Look {
  const css = getComputedStyle(el);
  return {
    board: css.getPropertyValue('--st-board').trim(),
    grid: css.getPropertyValue('--st-grid').trim(),
    strong: css.getPropertyValue('--st-grid-strong').trim(),
  };
}

/**
 * Every artboard but the open one, with its background and grid, in one picture the size of the viewport
 * (see BoardPainter). It sits under everything else, and is drawn in the same frame the canvas moves in, like the open one (GlArt).
 */
export function GlBoards({
  boards,
  k,
  x,
  y,
  pan,
  size,
  theme,
  live,
  placeOf,
  front = false,
}: {
  boards: Board[];
  /** The loose layers in front of the open one: this canvas sits over the open drawing (under the editor's marks). */
  front?: boolean;
  /** Page units → the canvas's pixels, and where the page's zero is on it. */
  k: number;
  x: number;
  y: number;
  /** Where the canvas is in the viewport, and the viewport's size. */
  pan: { x: number; y: number };
  size: { w: number; h: number };
  /** Changes with the theme. */
  theme: string;
  /** The view as of the last gesture step, and what it gives on screen: followed in the same frame, ahead of React. */
  live?: ViewStore;
  placeOf?: (v: ViewState) => { k: number; x: number; y: number };
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const painter = useRef<BoardPainter | null>(null);
  const view = useRef<View | null>(null);
  const list = useRef(boards);
  // (The card was reset: a new canvas starts again.)
  const [life, setLife] = useState(0);
  useLayoutEffect(() => {
    list.current = boards;
    painter.current?.setBoards(boards);
  }, [boards]);
  useLayoutEffect(() => {
    if (canvasRef.current) painter.current?.setLook(lookNow(canvasRef.current));
  }, [theme]);
  // The canvas sits MARGIN above and left of the view and holds a picture that wide; a pan within the margin only
  // moves it (what the painter gives back), as with Figma's tiles.
  const panNow = useRef(pan);
  const placed = useRef('');
  const place = (canvas: HTMLCanvasElement, off: { dx: number; dy: number }) => {
    const t = `translate(${off.dx - panNow.current.x}px, ${off.dy - panNow.current.y}px)`;
    if (t === placed.current) return;
    placed.current = t;
    canvas.style.transform = t;
  };
  // Drawn right as the page moves, so the picture and the page are never a frame apart.
  useLayoutEffect(() => {
    panNow.current = pan;
    view.current = { k, x: x + pan.x, y: y + pan.y, w: size.w, h: size.h, dpr: devicePixelRatio };
    if (painter.current && canvasRef.current) place(canvasRef.current, painter.current.show(view.current));
  }, [boards, k, x, y, pan.x, pan.y, size.w, size.h]);
  // A gesture step: the picture moves with it in that frame (drawn by the tick below), before React has drawn anything.
  const moved = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!live || !placeOf) return;
    return live.subscribe((v, gesture) => {
      const prev = view.current;
      if (!gesture || !prev) return;
      const at = placeOf(v);
      view.current = { ...prev, k: at.k, x: at.x + v.pan.x, y: at.y + v.pan.y };
      moved.current = v.pan;
    });
  }, [live, placeOf]);
  useEffect(() => {
    const canvas = canvasRef.current;
    const p = canvas && BoardPainter.create(canvas);
    if (!canvas || !p) return;
    painter.current = p;
    p.setBoards(list.current);
    p.setLook(lookNow(canvas));
    let looked = 0;
    let frame = 0;
    // The artboard under the pointer is made ready to be opened (see warmUp), also with something held over it.
    let pointer: { x: number; y: number } | null = null;
    let over: string | null = null;
    const onPointer = (e: PointerEvent) => void (pointer = { x: e.clientX, y: e.clientY });
    if (!front) window.addEventListener('pointermove', onPointer, { passive: true });
    // The viewport's place on the page, read at most twice a second: read every frame it made the browser lay the
    // page out each time the pointer moved (a tenth of every frame during a drag).
    let where: { r: DOMRect | undefined; at: number } | null = null;
    const lookUnder = (v: View) => {
      const now = performance.now();
      if (!where || now - where.at > 500) where = { r: canvas.closest('.mvs-viewport')?.getBoundingClientRect(), at: now };
      const r = where.r;
      const [px, py] = r && pointer ? [(pointer.x - r.left - v.x) / v.k, (pointer.y - r.top - v.y) / v.k] : [NaN, NaN];
      const b = list.current.findLast((o) => !o.free && px >= o.x && px <= o.x + o.w && py >= o.y && py <= o.y + o.h);
      if ((b?.source ?? null) !== over) warmUp((over = b?.source ?? null));
    };
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const v = view.current;
      if (!v?.w || !v.h || document.hidden) return;
      if (moved.current) {
        panNow.current = moved.current;
        moved.current = null;
      }
      // (The page's colours can change a moment after React hears of it.)
      if (performance.now() - looked > 500) {
        looked = performance.now();
        p.setLook(lookNow(canvas));
      }
      if (pointer) {
        lookUnder(v);
        pointer = null;
      }
      place(canvas, p.tick(v.dpr === devicePixelRatio ? v : (view.current = { ...v, dpr: devicePixelRatio })));
    };
    frame = requestAnimationFrame(tick);
    // (WebGPU gone: at once, on WebGL 2; WebGL 2 reset: a moment later, on it again.)
    const backend = p.backend;
    const lost = () => {
      if (!painter.current) return;
      cancelAnimationFrame(frame);
      p.dispose(true);
      painter.current = null;
      setTimeout(() => setLife((n) => n + 1), canFallBack(backend) ? 0 : 500);
    };
    canvas.addEventListener('webglcontextlost', lost);
    window.addEventListener(GPU_LOST, lost);
    (canvas as { painter?: BoardPainter }).painter = p;
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', onPointer);
      if (over) warmUp(null);
      canvas.removeEventListener('webglcontextlost', lost);
      window.removeEventListener(GPU_LOST, lost);
      if (painter.current) p.dispose();
      painter.current = null;
    };
  }, [life, front]);
  return (
    <canvas
      key={life}
      ref={canvasRef}
      className={`mvs-gl-boards${front ? ' is-front' : ''}`}
      style={{ width: size.w + 2 * MARGIN, height: size.h + 2 * MARGIN, transform: `translate(${-MARGIN - pan.x}px, ${-MARGIN - pan.y}px)` }}
      aria-hidden="true"
    />
  );
}
