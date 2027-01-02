'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { bringLibraries } from '@/lib/studio/fileDown';
import { getLibraries, listLibraries, onFilesChange, publishLibrary } from '@/lib/studio/files';
import {
  emptyLibrary,
  LIB_KINDS,
  libraryChanges,
  libraryInfo,
  libraryItems,
  libraryWithout,
  sameLibrary,
  type LibComponent,
  type LibItem,
  type Library,
  type LibraryInfo,
} from '@/lib/studio/libraries';
import type { ColourStyle } from '@/lib/studio/styles';
import { resolveValue, typeOf, type Variables } from '@/lib/studio/variables';
import { thumbOf, Tile } from './ComponentPicker';
import { Section } from './EditPanel';
import { ContextMenu } from './MenuBar';

const PAGE = 20;
const count = (n: number, one: string) => (n ? `${n} ${one}${n === 1 ? '' : 's'}` : '');
/** "2 styles, 1 component". */
const holds = (i: LibraryInfo) =>
  [
    count(i.styles, 'style'),
    count(i.variables, 'variable'),
    count(i.components, 'component'),
    i.brushes === 1 ? '1 brush' : i.brushes ? `${i.brushes} brushes` : '',
  ]
    .filter(Boolean)
    .join(', ') || 'Nothing yet';

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
/** "1 new, 2 changed". */
const news = (c: ReturnType<typeof libraryChanges>) =>
  [c.added.length && `${c.added.length} new`, c.changed.length && `${c.changed.length} changed`, c.removed.length && `${c.removed.length} removed`]
    .filter(Boolean)
    .join(', ');

const Chevron = ({ open }: { open: boolean }) => (
  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" aria-hidden="true">
    <path d={open ? 'M6 9l6 6 6-6' : 'M9 6l6 6-6 6'} />
  </svg>
);

/** What a thing looks like: a component's drawing, a colour, or a letter for the rest. */
function Look({ item, vars }: { item: LibItem; vars: Variables }) {
  const thumb = useMemo(() => {
    if (item.kind !== 'Components') return undefined;
    const c = item.thing as LibComponent;
    return thumbOf({ inner: c.inner, name: c.name, defs: c.defs && new Map(c.defs), look: c.look });
  }, [item]);
  if (item.kind === 'Components') return <Tile c={{ key: item.id, name: item.name, where: '', thumb }} />;
  const value = item.kind === 'Variables' ? resolveValue(vars, item.id) : (item.thing as ColourStyle).color;
  const isColour =
    typeof value === 'string' && (item.kind === 'Styles' || (item.kind === 'Variables' && typeOf(item.thing as Variables['vars'][number]) === 'color'));
  return (
    <span className="mvs-lib-look" style={isColour ? { background: value } : undefined}>
      {isColour
        ? ''
        : item.kind === 'Brushes'
          ? '~'
          : item.kind === 'Variables'
            ? typeof value === 'number'
              ? '#'
              : typeof value === 'boolean'
                ? '?'
                : 'T'
            : 'font' in item.thing
              ? 'Ag'
              : 'fx'}
    </span>
  );
}

type Tag = 'New' | 'Changed' | 'Will be removed';
/** What publishing does to a thing: a coloured dot, its words under the pointer. */
const Dot = ({ tag }: { tag: Tag }) => <span className={`mvs-lib-dot is-${tag.split(' ').pop()!.toLowerCase()}`} role="img" aria-label={tag} title={tag} />;
/** "+2" in the dots' colour, its words under the pointer. */
const Sum = ({ is, sign, n }: { is: 'new' | 'changed' | 'removed'; sign: string; n: number }) => (
  <span className={`mvs-lib-sum is-${is}`} role="img" aria-label={`${n} ${is}`} title={`${n} ${is}`}>
    {sign}
    {n}
  </span>
);
/** Rows shown of each kind before Show more (a big icon file has thousands). */
const ROWS = 30;
/** A library's things by kind. With `skip`: ticks to choose them by. */
function Things({
  library,
  skip,
  onSkip,
  tags,
  places,
}: {
  library: Library;
  skip?: Set<string>;
  onSkip?: (next: Set<string>) => void;
  tags?: Map<string, Tag>;
  places?: Map<string, string>;
}) {
  const [words, setWords] = useState('');
  const [more, setMore] = useState<Record<string, number>>({});
  const items = useMemo(() => libraryItems(library), [library]);
  /** Names more than one thing has: those say their page as well. */
  const twice = useMemo(() => {
    const seen = new Set<string>();
    return new Set(items.filter((i) => seen.size === seen.add(i.name).size).map((i) => i.name));
  }, [items]);
  const q = words.trim().toLowerCase();
  const found = q ? items.filter((i) => i.name.toLowerCase().includes(q)) : items;
  const set = (ids: string[], on: boolean) => {
    const next = new Set(skip);
    for (const id of ids)
      if (on) next.delete(id);
      else next.add(id);
    onSkip?.(next);
  };
  /** One tick for several: half-ticked when only some are. */
  const all = (list: LibItem[], label: string) => {
    const on = list.filter((i) => !skip?.has(i.id)).length;
    return (
      <label className="mvs-check">
        <input
          type="checkbox"
          checked={on === list.length}
          ref={(el) => {
            if (el) el.indeterminate = on > 0 && on < list.length;
          }}
          onChange={(e) =>
            set(
              list.map((i) => i.id),
              e.target.checked,
            )
          }
        />
        <span>{label}</span>
      </label>
    );
  };
  return (
    <div className="mvs-lib-things">
      {items.length > 8 && (
        <input
          className="mvs-field"
          placeholder="Find in this library"
          aria-label="Find in this library"
          spellCheck={false}
          value={words}
          onChange={(e) => setWords(e.target.value)}
        />
      )}
      {skip && new Set(found.map((i) => i.kind)).size > 1 && <div className="mvs-lib-kind">{all(found, q ? 'Everything found' : 'Everything')}</div>}
      {LIB_KINDS.map((kind) => {
        const list = found.filter((i) => i.kind === kind);
        if (!list.length) return null;
        const shown = list.slice(0, more[kind] ?? ROWS);
        return (
          <div key={kind} role="group" aria-label={kind}>
            <div className="mvs-lib-kind">
              {skip ? all(list, kind) : <b>{kind}</b>}
              <em>{skip ? `${list.filter((i) => !skip.has(i.id)).length} of ${list.length}` : list.length}</em>
            </div>
            {shown.map((i) => {
              const row = (
                <>
                  <Look item={i} vars={library.variables} />
                  <span className="mvs-lib-name">
                    {i.name}
                    {twice.has(i.name) && places?.has(i.id) && <small>{places.get(i.id)}</small>}
                  </span>
                  {tags?.has(i.id) && <Dot tag={tags.get(i.id)!} />}
                </>
              );
              return skip ? (
                <label key={i.id} className={`mvs-check mvs-lib-thing${skip.has(i.id) ? ' is-off' : ''}`}>
                  <input type="checkbox" checked={!skip.has(i.id)} onChange={(e) => set([i.id], e.target.checked)} />
                  {row}
                </label>
              ) : (
                <div key={i.id} className="mvs-lib-thing">
                  {row}
                </div>
              );
            })}
            {list.length > shown.length && (
              <button type="button" className="mvs-side-btn mvs-side-btn--wide" onClick={() => setMore((m) => ({ ...m, [kind]: shown.length + 100 }))}>
                Show more ({list.length - shown.length})
              </button>
            )}
          </div>
        );
      })}
      {!found.length && <p className="mvs-lib-none">{q ? 'Nothing matches.' : 'Nothing in it.'}</p>}
    </div>
  );
}

/** The libraries a file uses that were published again (or are gone) since it took them. */
export function useLibraryNews(owner: string, used: Library[]): { fresh: Library[] } {
  const [news, setNews] = useState<{ fresh: Library[] }>({ fresh: [] });
  const ids = used.map((l) => l.id).join();
  useEffect(() => {
    let on = true;
    let timer = 0;
    const look = () => {
      if (!ids) return setNews((n) => (n.fresh.length ? { fresh: [] } : n));
      // (One published again on another computer, in a file never opened here: it comes down now.)
      void bringLibraries(owner, ids.split(','), Object.fromEntries(used.map((u) => [u.id, u.at])))
        .catch(() => {})
        .then(() => getLibraries(owner, ids.split(',')))
        .then((now) => {
          if (!on) return;
          const fresh = now.filter((l) => used.some((u) => u.id === l.id && u.at < l.at && !sameLibrary(u, l)));
          setNews((n) => (n.fresh.map((l) => l.at).join() === fresh.map((l) => l.at).join() ? n : { fresh }));
        })
        .catch(() => {});
    };
    // (Every save here says so too: many in a row are one look.)
    const soon = () => {
      clearTimeout(timer);
      timer = window.setTimeout(look, 400);
    };
    look();
    const off = onFilesChange(soon);
    return () => {
      on = false;
      clearTimeout(timer);
      off();
    };
  }, [owner, ids, used]);
  return news;
}

/** With nothing picked: the libraries this file uses, and what's waiting to be updated. */
export function LibrariesSection({
  used,
  fresh,
  onOpen,
  onUpdate,
}: {
  used: Library[];
  fresh: Library[];
  onOpen: () => void;
  onUpdate: (list: Library[]) => void;
}) {
  return (
    <Section title="Libraries">
      <button type="button" className="mvs-side-btn mvs-side-btn--wide" onClick={onOpen}>
        {used.length ? `Open libraries (${used.length})` : 'Open libraries'}
      </button>
      {fresh.length > 0 && (
        <button type="button" className="mvs-side-btn mvs-side-btn--wide mvs-side-btn--primary" onClick={() => onUpdate(fresh)}>
          {fresh.length === 1 ? 'Update available' : `${fresh.length} updates available`}
        </button>
      )}
    </Section>
  );
}

/**
 * Libraries, like Figma's: publish this file's styles, variables, components and brushes, and add what other files
 * published. Lists a page of files at a time.
 */
export function LibrariesPanel({
  owner,
  fileId,
  make,
  places,
  used,
  fresh,
  onUse,
  onSwap,
  onUpdate,
  onDone,
  onClose,
}: {
  owner: string;
  fileId: string;
  /** What this file would publish now. */
  make: () => Library;
  /** The page each component is on. */
  places: () => Map<string, string>;
  used: Library[];
  fresh: Library[];
  /** The libraries this file uses from now on. */
  onUse: (list: Library[]) => void;
  /** Swap library: the same things, by name, from another one. */
  onSwap: (from: string, to: Library) => void;
  onUpdate: (list: Library[]) => void;
  onDone: (message: string) => void;
  onClose: () => void;
}) {
  const [swap, setSwap] = useState<{ x: number; y: number; from: string } | null>(null);
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState(PAGE);
  const [found, setFound] = useState<{ items: LibraryInfo[]; total: number } | null>(null);
  const [mine, setMine] = useState<Library | null | undefined>(undefined);
  const [draft] = useState(make);
  const [pageOf] = useState(places);
  const load = useCallback(() => {
    void listLibraries({ owner, search: query, not: fileId, limit: shown })
      .then(setFound)
      .catch(() => setFound({ items: [], total: 0 }));
    void getLibraries(owner, [fileId])
      .then((l) => setMine(l[0] ?? null))
      .catch(() => setMine(null));
  }, [owner, fileId, query, shown]);
  useEffect(() => {
    load();
    return onFilesChange(load);
  }, [load]);
  /** What's left unticked: as it was published, until something is changed here. */
  const [touched, setTouched] = useState<Set<string> | null>(null);
  const skip = useMemo(() => touched ?? new Set(mine?.skip), [touched, mine]);
  const chosen = useMemo(() => libraryWithout(draft, [...skip]), [draft, skip]);
  const [note, setNote] = useState('');
  const [choosing, setChoosing] = useState(false);
  /** The library whose things are on show. */
  const [inside, setInside] = useState<{ id: string; library: Library | null } | null>(null);
  const changes = useMemo(() => (mine ? libraryChanges(mine, chosen) : null), [mine, chosen]);
  const tags = useMemo(
    () =>
      new Map<string, Tag>([
        ...(changes?.added ?? []).map((i) => [i.id, 'New'] as const),
        ...(changes?.changed ?? []).map((i) => [i.id, 'Changed'] as const),
        ...(changes?.removed ?? []).map((i) => [i.id, 'Will be removed'] as const),
      ]),
    [changes],
  );
  const total = useMemo(() => libraryItems(draft).length, [draft]);
  const nothing = emptyLibrary(draft);
  const none = emptyLibrary(chosen);
  const same = !!mine && sameLibrary(mine, chosen);
  const look = async (id: string) => {
    if (inside?.id === id) return setInside(null);
    const had = used.find((u) => u.id === id);
    setInside({ id, library: had ?? null });
    if (had) return;
    try {
      await bringLibraries(owner, [id]);
      const [l] = await getLibraries(owner, [id]);
      if (!l) throw new Error('That library is gone');
      setInside((was) => (was?.id === id ? { id, library: l } : was));
    } catch (e) {
      setInside((was) => (was?.id === id ? null : was));
      onDone((e as Error).message);
    }
  };
  const publish = async (library: Library | null) => {
    try {
      const saved = await publishLibrary(owner, fileId, library);
      if (!saved) return onDone('Could not publish this file');
      setMine(library);
      setNote('');
      if (library) setTouched(null);
      onDone(library ? (mine ? 'Changes published' : 'Published. Other files can use it now') : 'Unpublished');
    } catch {
      onDone('Could not publish this file');
    }
  };
  const add = async (id: string) => {
    try {
      await bringLibraries(owner, [id]);
    } catch (e) {
      return onDone((e as Error).message);
    }
    const [l] = await getLibraries(owner, [id]).catch(() => []);
    if (!l) return onDone('That library is gone');
    onUse([...used.filter((u) => u.id !== id), l]);
  };
  // The ones in use come first (also when they were unpublished since), then the others found.
  const needle = query.trim().toLowerCase();
  const rows = [
    ...used.filter((l) => l.name.toLowerCase().includes(needle)).map((l) => ({ info: libraryInfo(l), on: true })),
    ...(found?.items ?? []).filter((i) => !used.some((u) => u.id === i.id)).map((i) => ({ info: i, on: false })),
  ];
  return (
    <div className="mvs-rename-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="mvs-menu-pop mvs-lib-pop"
        role="dialog"
        aria-label="Libraries"
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onClose();
        }}
      >
        <div className="mvs-lib-head">
          <div className="mvs-rename-title">Libraries</div>
          <button type="button" className="mvs-icon-btn" aria-label="Close" onClick={onClose}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>
        <div className="mvs-lib-row">
          <span>
            <b>This file</b>
            <em>
              {nothing
                ? 'Add a style, variable, component or brush to publish'
                : [none ? 'Nothing ticked' : holds(libraryInfo(chosen)), mine && `published ${day(mine.at)}`].filter(Boolean).join(' · ')}
            </em>
          </span>
          {mine && (
            <button type="button" className="mvs-side-btn" onClick={() => void publish(null)}>
              Unpublish
            </button>
          )}
          {mine !== undefined && (
            <button
              type="button"
              className="mvs-side-btn mvs-side-btn--primary"
              disabled={none || same}
              onClick={() => void publish({ ...chosen, at: Date.now(), ...(note.trim() ? { note: note.trim() } : {}) })}
            >
              {same ? 'Published' : mine ? 'Publish changes' : 'Publish'}
            </button>
          )}
        </div>
        {!nothing && mine !== undefined && (
          <div className="mvs-lib-choose">
            <button type="button" className="mvs-lib-more" aria-expanded={choosing} onClick={() => setChoosing(!choosing)}>
              <Chevron open={choosing} />
              Choose what to publish
              <em>
                {changes && news(changes) ? (
                  // (Says what the dots in the list mean.)
                  <>
                    {changes.added.length > 0 && <Sum is="new" sign="+" n={changes.added.length} />}
                    {changes.changed.length > 0 && <Sum is="changed" sign="~" n={changes.changed.length} />}
                    {changes.removed.length > 0 && <Sum is="removed" sign="−" n={changes.removed.length} />}
                  </>
                ) : (
                  skip.size > 0 && `${total - libraryItems(chosen).length} left out`
                )}
              </em>
            </button>
            {choosing && <Things library={draft} skip={skip} onSkip={setTouched} tags={tags} places={pageOf} />}
            {choosing && changes && changes.removed.some((i) => !skip.has(i.id)) && (
              <p className="mvs-lib-none">
                Deleted from this file:{' '}
                {changes.removed
                  .filter((i) => !skip.has(i.id))
                  .map((i) => i.name)
                  .join(', ')}
              </p>
            )}
            {mine && !same && !none && (
              <input
                className="mvs-field"
                placeholder="What changed? (optional)"
                aria-label="What changed"
                maxLength={200}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            )}
          </div>
        )}
        <input
          autoFocus
          className="mvs-field"
          placeholder="Search files"
          aria-label="Search libraries"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setShown(PAGE);
          }}
        />
        {fresh.length > 1 && (
          <button type="button" className="mvs-side-btn mvs-side-btn--wide mvs-side-btn--primary" onClick={() => onUpdate(fresh)}>
            Update all {fresh.length}
          </button>
        )}
        <ContextMenu
          at={swap}
          items={rows
            .filter((r) => r.info.id !== swap?.from)
            .map((r) => ({
              label: r.info.name,
              onSelect: () =>
                void getLibraries(owner, [r.info.id]).then(([lib]) => (lib && swap ? onSwap(swap.from, lib) : onDone('That library could not be opened'))),
            }))}
          onClose={() => setSwap(null)}
        />
        <div className="mvs-lib-list">
          {rows.map(({ info: i, on }) => {
            const next = fresh.find((l) => l.id === i.id);
            const have = next && used.find((u) => u.id === i.id);
            const isOpen = inside?.id === i.id;
            return (
              <div key={i.id} className="mvs-lib-item">
                <div className="mvs-lib-row">
                  <button type="button" className="mvs-lib-peek" aria-expanded={isOpen} aria-label={`What’s in ${i.name}`} onClick={() => void look(i.id)}>
                    <Chevron open={isOpen} />
                    <span>
                      <b>{i.name}</b>
                      <em>{have ? `Update: ${news(libraryChanges(have, next)) || 'small changes'}` : `${holds(i)} · ${day(i.at)}`}</em>
                    </span>
                  </button>
                  {next && (
                    <button type="button" className="mvs-side-btn mvs-side-btn--primary" onClick={() => onUpdate([next])}>
                      Update
                    </button>
                  )}
                  {on && rows.length > 1 && (
                    <button
                      type="button"
                      className="mvs-side-btn"
                      aria-haspopup="menu"
                      title="Use another library’s components, styles and variables of the same names"
                      onClick={(e) => {
                        const r = e.currentTarget.getBoundingClientRect();
                        setSwap(swap ? null : { x: r.left, y: r.bottom + 4, from: i.id });
                      }}
                    >
                      Swap
                    </button>
                  )}
                  <button type="button" className="mvs-side-btn" onClick={() => (on ? onUse(used.filter((u) => u.id !== i.id)) : void add(i.id))}>
                    {on ? 'Remove' : 'Add'}
                  </button>
                </div>
                {next?.note && <p className="mvs-lib-none">“{next.note}”</p>}
                {isOpen &&
                  (inside.library ? (
                    <>
                      <Things library={inside.library} />
                      <a className="mvs-lib-open" href={`/studio/icon/${i.id}`} target="_blank" rel="noreferrer">
                        Open file
                      </a>
                    </>
                  ) : (
                    <p className="mvs-lib-none">Opening…</p>
                  ))}
              </div>
            );
          })}
          {found && !rows.length && <p className="mvs-lib-none">{needle ? 'Nothing matches.' : 'No other file is published yet.'}</p>}
          {found && found.total > found.items.length && (
            <button type="button" className="mvs-side-btn mvs-side-btn--wide" onClick={() => setShown((n) => n + PAGE)}>
              Show more
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
