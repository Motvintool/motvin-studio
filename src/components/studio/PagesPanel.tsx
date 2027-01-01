'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { StudioPage } from '@/lib/studio/files';
import { dividerTitle, isDivider, pageRun, pagesNamed, PAGE_STATUSES, sectionOf, shownPages, statusOf, tintOf, titled } from '@/lib/studio/pageList';
import { RenameLabel } from './RenameLabel';

/**
 * Figma's Pages: one row per page, the open one filled in. Click opens, double-click renames, a drag moves, ⇧ and
 * ⌘-click pick several to move, duplicate or delete together. The line under it drags to show more or fewer pages.
 */
export type PagesProps = {
  pages: Pick<StudioPage, 'id' | 'name' | 'frames' | 'away' | 'tint' | 'status'>[];
  pageId: string;
  onOpenPage?: (id: string) => void;
  onAddPage?: () => void;
  /** Folds both side panels away (the top bar's button brings them back). */
  onCollapse?: () => void;
  onRenamePage?: (id: string, name: string) => void;
  /** Right-click on a page's row: the menu for it, or for all the picked ones, at the pointer. */
  onPageMenu?: (ids: string[], at: { x: number; y: number }) => void;
  /** The pages that menu is open for: their rows are lit. */
  pageMenuFor?: string[] | null;
  /** Where that menu's Move item under the pointer would put them: the line shows above that row (the number of pages: below the last). */
  pageGoing?: number | null;
  /** Page rows dragged above another (or to the end, `null`). */
  onMovePages?: (ids: string[], before: string | null) => void;
  onDeletePages?: (ids: string[]) => void;
  /** The colour or status pointed at in a menu: shown on its rows meanwhile. */
  pageTried?: PageTried | null;
  /** Dividers whose pages are folded away. */
  foldedPages?: string[];
  onFoldPages?: (ids: string[], fold: boolean) => void;
  /** Pages to pick now (a divider's Select pages). */
  pickPages?: string[] | null;
  /** A page to start renaming now (from its menu, or just added). */
  renamingPage?: string | null;
  onRenamingPageStarted?: () => void;
};

const HEIGHT_KEY = 'mvs-pages-height';
/** Two rows always show, and the layers keep this much. */
const LEAST = 61;
const LAYERS_LEAST = 140;

/** A section's fold (Pages, Layers), remembered on this computer. */
export function useFold(key: string) {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) !== 'folded';
    } catch {
      return true;
    }
  });
  const toggle = (next = !open) => {
    setOpen(next);
    try {
      if (next) localStorage.removeItem(key);
      else localStorage.setItem(key, 'folded');
    } catch {
      /* not remembered */
    }
  };
  return [open, toggle] as const;
}

const Chevron = ({ open }: { open: boolean }) => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
    <path d={open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} />
  </svg>
);

/** A section's title: click folds it. Its chevron shows under the pointer, and always while folded, like Figma's. */
export function SectionToggle({ open, onToggle, className, children }: { open: boolean; onToggle: () => void; className: string; children: string }) {
  return (
    <button type="button" className={`mvs-section-toggle ${className}`} aria-expanded={open} onClick={onToggle}>
      <Chevron open={open} />
      <span>{children}</span>
    </button>
  );
}

/** Folds both side panels away. */
export const CollapseButton = ({ onCollapse }: { onCollapse: () => void }) => (
  <button type="button" className="mvs-side-add" aria-label="Collapse panels" onClick={onCollapse}>
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true">
      <rect x="3.5" y="5" width="17" height="14" rx="2.5" />
      <path d="M9.5 5v14" />
    </svg>
  </button>
);

const SearchIcon = ({ size }: { size: number }) => (
  <svg
    width={size}
    height={size}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth={size > 14 ? 1.7 : 2}
    strokeLinecap="round"
    aria-hidden="true"
  >
    <circle cx="11" cy="11" r="6.5" />
    <path d="M16 16l4 4" />
  </svg>
);

export type PageTried = { ids: string[]; tint?: string; status?: string };
/** How far the work on a page is: a dot, its words under the pointer. */
const StatusDot = ({ page }: { page: { status?: string } }) => {
  const status = statusOf(page);
  return status ? <span className="mvs-page-status" role="img" title={status} aria-label={status} style={{ background: PAGE_STATUSES[status] }} /> : null;
};
const NONE: string[] = [];

export function PagesPanel({
  pages,
  pageId,
  onOpenPage,
  onAddPage,
  onCollapse,
  onRenamePage,
  onPageMenu,
  pageMenuFor = null,
  pageGoing = null,
  onMovePages,
  onDeletePages,
  pageTried = null,
  foldedPages = NONE,
  onFoldPages,
  pickPages = null,
  renamingPage = null,
  onRenamingPageStarted,
}: PagesProps) {
  const [open, toggle] = useFold('mvs-pages-fold');
  const box = useRef<HTMLDivElement | null>(null);
  const list = useRef<HTMLDivElement | null>(null);

  // A page to rename is in view, whatever was folded.
  if (renamingPage !== null && !open) toggle(true);

  /* ---- renaming (a divider shows its name while it's renamed) */
  const [editing, setEditing] = useState<string | null>(null);
  /** The divider being given a title from its menu: whatever is typed, it stays a divider. */
  const titling = useRef<string | null>(null);
  const editHere = (id: string) => {
    titling.current = null;
    setEditing(id);
  };

  /** The rows there are: a folded divider's pages aren't, but for the open one and one being named. */
  const shown = shownPages(pages, foldedPages, pageId, [renamingPage, editing]);
  /** From the keyboard or the chevron; ⌥ does every section. */
  const fold = (id: string, all: boolean) => {
    const ids = all ? pages.filter((p) => p.id !== pageId && isDivider(p)).map((p) => p.id) : [id];
    onFoldPages?.(ids, !foldedPages.includes(id));
  };

  /* ---- several pages picked */
  const [marked, setMarked] = useState<string[]>([]);
  const [picked, setPicked] = useState(pickPages);
  if (pickPages !== picked) {
    setPicked(pickPages);
    if (pickPages) setMarked(pickPages);
  }
  const many = marked.filter((id) => shown.some((p) => p.id === id));
  const isMany = many.length > 1;
  /** Where a ⇧-click's run starts. */
  const anchor = useRef<string | null>(null);
  const swallow = useRef(false);
  const click = (e: React.MouseEvent, id: string, line: boolean) => {
    if (swallow.current) return;
    if (e.shiftKey) return setMarked(pageRun(shown, shown.some((p) => p.id === anchor.current) ? anchor.current! : pageId, id));
    anchor.current = id;
    if (e.metaKey || e.ctrlKey) {
      const base = isMany ? many : [pageId];
      return setMarked(base.includes(id) ? base.filter((x) => x !== id) : [...base, id]);
    }
    setMarked([]);
    if (!line) onOpenPage?.(id);
  };
  const manyRef = useRef(many);
  const deleteRef = useRef(onDeletePages);
  useEffect(() => {
    manyRef.current = many;
    deleteRef.current = onDeletePages;
  });
  useEffect(() => {
    if (!isMany) return;
    const key = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t?.closest('input, textarea, [contenteditable="true"], [role="dialog"], .mvs-context') || document.querySelector('.mvs-context')) return;
      if (e.key !== 'Escape' && e.key !== 'Delete' && e.key !== 'Backspace') return;
      // The picked pages take these keys; the layers picked on the canvas don't get them as well.
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key !== 'Escape') deleteRef.current?.(manyRef.current);
      setMarked([]);
    };
    const away = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.('.mvs-pages-list, .mvs-context, [role="dialog"]')) setMarked([]);
    };
    window.addEventListener('keydown', key, true);
    window.addEventListener('pointerdown', away, true);
    return () => {
      window.removeEventListener('keydown', key, true);
      window.removeEventListener('pointerdown', away, true);
    };
  }, [isMany]);

  /* ---- dragging rows */
  const [drag, setDrag] = useState<{ ids: string[]; at: number } | null>(null);
  const stopDrag = useRef<(() => void) | null>(null);
  useEffect(() => () => stopDrag.current?.(), []);
  const startDrag = (e: React.PointerEvent, id: string) => {
    if (e.button !== 0 || (e.target as HTMLElement).closest('input')) return;
    // (A folded divider takes its pages along.)
    const withPages = (x: string) => (foldedPages.includes(x) ? [x, ...sectionOf(pages, x, pageId).map((p) => p.id)] : [x]);
    const ids = (isMany && many.includes(id) ? many : [id]).flatMap(withPages);
    const y0 = e.clientY;
    let y = y0;
    let at = -1;
    let frame = 0;
    /** The line goes where the pointer is, and the list scrolls on while it's near an end. */
    const follow = () => {
      const el = list.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (y < r.top + 20) el.scrollTop -= 6;
      else if (y > r.bottom - 20) el.scrollTop += 6;
      const rows = [...el.querySelectorAll('[data-page-id]')];
      const under = rows.findIndex((row) => {
        const b = row.getBoundingClientRect();
        return y < b.top + b.height / 2;
      });
      const next = under < 0 ? rows.length : under;
      if (next !== at) setDrag({ ids, at: (at = next) });
      frame = requestAnimationFrame(follow);
    };
    const move = (ev: PointerEvent) => {
      y = ev.clientY;
      if (!frame && Math.abs(y - y0) >= 4) follow();
    };
    const end = (keep: boolean) => {
      const began = frame !== 0;
      cancelAnimationFrame(frame);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      window.removeEventListener('keydown', esc, true);
      stopDrag.current = null;
      if (!began) return;
      setDrag(null);
      // The click that follows the release doesn't open the page it lands on.
      swallow.current = true;
      setTimeout(() => (swallow.current = false), 0);
      if (keep) onMovePages?.(ids, shown[at]?.id ?? null);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const esc = (ev: KeyboardEvent) => {
      if (ev.key !== 'Escape' || !frame) return;
      ev.preventDefault();
      ev.stopImmediatePropagation();
      end(false);
      // (The button is still down: the click its release makes is this drag's too.)
      swallow.current = true;
      window.addEventListener('pointerup', () => setTimeout(() => (swallow.current = false), 0), { once: true });
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
    window.addEventListener('keydown', esc, true);
    stopDrag.current = cancel;
  };

  /* ---- the line where they'll go, across the panel: between two rows, or over the first */
  const going = pageGoing === null ? null : pages.slice(pageGoing).find((p) => shown.includes(p));
  const lineAt = drag?.at ?? (pageGoing === null ? null : going ? shown.indexOf(going) : shown.length);
  const dropLine = useRef<HTMLDivElement | null>(null);
  const placeLine = () => {
    const [el, rows, bar] = [dropLine.current, list.current, box.current];
    if (!el || !rows || !bar || lineAt === null) return;
    const all = rows.querySelectorAll('[data-page-id]');
    const y = lineAt < all.length ? all[lineAt].getBoundingClientRect().top - 1 : all[all.length - 1].getBoundingClientRect().bottom;
    const r = rows.getBoundingClientRect();
    el.style.top = `${y - bar.getBoundingClientRect().top}px`;
    // (Scrolled out of the list: not shown over what's around it.)
    el.style.visibility = y < r.top - 2 || y > r.bottom + 2 ? 'hidden' : 'visible';
  };
  useLayoutEffect(placeLine);

  /* ---- find */
  const [finding, setFinding] = useState(false);
  const [words, setWords] = useState('');
  const searching = finding && words.trim() !== '';
  const found = searching ? pagesNamed(pages, words) : [];
  const closeFind = () => {
    setFinding(false);
    setWords('');
  };
  // A page being named is in the whole list.
  if (renamingPage !== null && finding) closeFind();
  const openFind = () => {
    if (!open) toggle(true);
    setFinding(true);
  };

  /* ---- the open page stays in view */
  useLayoutEffect(() => {
    if (open && !searching) list.current?.querySelector(`[data-page-id="${CSS.escape(renamingPage ?? pageId)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [open, searching, pageId, renamingPage, pages.length]);

  /* ---- the line between Pages and Layers */
  const setHeight = (h: number | null) => {
    if (h === null) box.current?.style.removeProperty('--mvs-pages-h');
    else box.current?.style.setProperty('--mvs-pages-h', `${h}px`);
  };
  const saveHeight = (h: number | null) => {
    try {
      if (h === null) localStorage.removeItem(HEIGHT_KEY);
      else localStorage.setItem(HEIGHT_KEY, String(Math.round(h)));
    } catch {
      /* not remembered */
    }
  };
  useLayoutEffect(() => {
    try {
      const h = Number(localStorage.getItem(HEIGHT_KEY));
      if (h >= LEAST) setHeight(h);
    } catch {
      /* the usual height */
    }
  }, []);
  /** No taller than its pages or than leaves room for the layers. */
  const fitHeight = (h: number) => {
    const el = list.current!;
    const room = (box.current?.parentElement?.clientHeight ?? 0) - (box.current!.offsetHeight - el.offsetHeight) - LAYERS_LEAST;
    return Math.max(LEAST, Math.min(h, el.scrollHeight, room));
  };
  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !list.current) return;
    e.preventDefault();
    const handle = e.currentTarget;
    handle.setPointerCapture(e.pointerId);
    const from = list.current.offsetHeight - e.clientY;
    let h: number | null = null;
    let frame = 0;
    const move = (ev: PointerEvent) => {
      h = from + ev.clientY;
      // One layout per screen frame, however fast the pointer moves.
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        setHeight((h = fitHeight(h!)));
      });
    };
    const up = () => {
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', move);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', up);
      if (h === null) return;
      setHeight((h = fitHeight(h)));
      saveHeight(h);
    };
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', up);
  };
  const keyResize = (e: React.KeyboardEvent) => {
    if ((e.key !== 'ArrowUp' && e.key !== 'ArrowDown') || !list.current) return;
    e.preventDefault();
    e.stopPropagation();
    const h = fitHeight(list.current.offsetHeight + (e.key === 'ArrowUp' ? -31 : 31));
    setHeight(h);
    saveHeight(h);
  };

  /** From the keyboard (Tab to the list): ↑ ↓ go along it, Enter opens, F2 renames. */
  const rowKey = (e: React.KeyboardEvent<HTMLDivElement>, id: string, line: boolean) => {
    if (e.target !== e.currentTarget || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const to = e.key === 'ArrowUp' ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling;
      (to as HTMLElement | null)?.focus();
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (line) fold(id, e.altKey);
      else onOpenPage?.(id);
    } else if (e.key === 'F2') editHere(id);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const heading = open ? 'Pages' : (pages.find((p) => p.id === pageId)?.name ?? 'Pages');
  return (
    <div ref={box} className="mvs-pages">
      <div className="mvs-pages-head mvs-section-head">
        <SectionToggle open={open} onToggle={() => toggle()} className="mvs-pages-toggle">
          {heading}
        </SectionToggle>
        <div className="mvs-section-actions">
          <button
            type="button"
            className={`mvs-side-add${finding ? ' is-on' : ''}`}
            aria-label="Search pages"
            aria-pressed={finding}
            onClick={() => (finding ? closeFind() : openFind())}
          >
            <SearchIcon size={16} />
          </button>
          <button type="button" className="mvs-side-add" aria-label="New page" onClick={() => onAddPage?.()}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M12 6v12M6 12h12" />
            </svg>
          </button>
          {onCollapse && <CollapseButton onCollapse={onCollapse} />}
        </div>
      </div>
      {open && finding && (
        <div className="mvs-pages-find">
          <label className="mvs-search">
            <SearchIcon size={14} />
            <input
              type="search"
              autoFocus
              value={words}
              placeholder="Search pages…"
              aria-label="Search pages"
              spellCheck={false}
              onChange={(e) => setWords(e.target.value)}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') closeFind();
                else if (e.key === 'Enter' && found[0]) onOpenPage?.(found[0].id);
              }}
            />
          </label>
        </div>
      )}
      {open && searching && (
        <div className="mvs-pages-list" role="listbox" aria-label="Pages found">
          {found.map((p) => (
            <div
              key={p.id}
              role="option"
              aria-selected={p.id === pageId}
              className={`mvs-page${p.id === pageId ? ' is-on' : ''}${pageMenuFor?.includes(p.id) ? ' is-picked' : ''}`}
              onClick={() => onOpenPage?.(p.id)}
              onContextMenu={(e) => {
                e.preventDefault();
                e.stopPropagation();
                onPageMenu?.([p.id], { x: e.clientX, y: e.clientY });
              }}
            >
              <span className="mvs-page-name">{p.name}</span>
              <StatusDot page={p} />
            </div>
          ))}
          {!found.length && <p className="mvs-pages-none">No pages match “{words.trim()}”.</p>}
        </div>
      )}
      {open && !searching && (
        <div
          ref={list}
          className={`mvs-pages-list${drag ? ' is-moving' : ''}`}
          role="listbox"
          aria-label="Pages"
          aria-multiselectable="true"
          onScroll={placeLine}
        >
          {shown.map((p) => {
            const line = p.id !== pageId && isDivider(p) && renamingPage !== p.id && editing !== p.id;
            const lit = (!line && pageMenuFor?.includes(p.id)) || (isMany && many.includes(p.id));
            const title = line ? dividerTitle(p.name) : '';
            const inside = line ? sectionOf(pages, p.id, pageId).length : 0;
            const isFolded = inside > 0 && foldedPages.includes(p.id);
            const tint = line ? tintOf(pageTried?.ids.includes(p.id) ? pageTried : p) : undefined;
            return (
              <div
                key={p.id}
                role="option"
                aria-selected={p.id === pageId || lit}
                aria-current={p.id === pageId ? 'page' : undefined}
                aria-label={line ? title || 'Page divider' : undefined}
                tabIndex={p.id === pageId ? 0 : -1}
                data-page-id={p.id}
                className={`mvs-page${p.id === pageId ? ' is-on' : ''}${lit ? ' is-picked' : ''}${line ? ' is-divider' : ''}${isFolded ? ' is-folded' : ''}${tint ? ' is-tinted' : ''}`}
                style={tint ? ({ '--tint': tint } as React.CSSProperties) : undefined}
                aria-expanded={inside > 0 ? !isFolded : undefined}
                onPointerDown={(e) => startDrag(e, p.id)}
                onMouseDown={(e) => {
                  if ((e.target as HTMLElement).closest('input')) return;
                  // The keyboard stays with the canvas (arrows nudge, ⌫ deletes), as in Figma; a name being typed is kept.
                  e.preventDefault();
                  if (document.activeElement instanceof HTMLElement && document.activeElement.matches('input, textarea')) document.activeElement.blur();
                }}
                onClick={(e) => click(e, p.id, line)}
                onDoubleClick={() => line && editHere(p.id)}
                onKeyDown={(e) => rowKey(e, p.id, line)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  const all = isMany && many.includes(p.id);
                  if (!all) setMarked([]);
                  onPageMenu?.(all ? many : [p.id], { x: e.clientX, y: e.clientY });
                }}
              >
                {line ? (
                  <>
                    {inside > 0 && (
                      <button
                        type="button"
                        className="mvs-page-fold"
                        tabIndex={-1}
                        aria-label={isFolded ? 'Unfold pages' : 'Fold pages'}
                        onPointerDown={(e) => e.stopPropagation()}
                        onDoubleClick={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          fold(p.id, e.altKey);
                        }}
                      >
                        <Chevron open={!isFolded} />
                      </button>
                    )}
                    {title && <span className="mvs-page-title">{title}</span>}
                    <span className="mvs-page-line" />
                    {isFolded && <span className="mvs-page-count">{inside}</span>}
                  </>
                ) : (
                  <>
                    <RenameLabel
                      className="mvs-page-name"
                      label="Page name"
                      value={p.name}
                      allowSpaces
                      onRename={(n) => onRenamePage?.(p.id, titling.current === p.id ? titled(n) : n)}
                      autoEdit={renamingPage === p.id || editing === p.id}
                      onAutoEdit={() => {
                        setEditing(p.id);
                        // (This runs again on each draw while the box is open: only the first says where it was opened from.)
                        if (renamingPage !== p.id) return;
                        titling.current = p.id !== pageId && isDivider(p) ? p.id : null;
                        onRenamingPageStarted?.();
                      }}
                      onEditEnd={() => setEditing(null)}
                    />
                    {renamingPage !== p.id && editing !== p.id && <StatusDot page={pageTried?.ids.includes(p.id) ? pageTried : p} />}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}
      {open && !searching && lineAt !== null && <div ref={dropLine} className="mvs-pages-drop" aria-hidden="true" />}
      {open && (
        <div
          className="mvs-pages-resizer"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize pages"
          tabIndex={0}
          onPointerDown={startResize}
          onKeyDown={keyResize}
          onDoubleClick={() => {
            setHeight(null);
            saveHeight(null);
          }}
        />
      )}
    </div>
  );
}
