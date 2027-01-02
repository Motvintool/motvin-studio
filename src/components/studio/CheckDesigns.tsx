'use client';

import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { CHECK_TABS, type CheckAgainst, type CheckFinding, type CheckFix, type CheckPick, type CheckTab, type CheckTarget } from '@/lib/studio/checkDesigns';
import type { Library } from '@/lib/studio/libraries';
import { leafOf } from '@/lib/studio/variables';
import { Segmented } from './EditPanel';
import { ContextMenu, type MenuItem } from './MenuBar';
import { dragByHead } from './popDrag';
import { IconBtn } from './VariablesUI';

const CLOSE = 'M6 6l12 12M18 6L6 18';
const RELOAD = 'M20 11a8 8 0 1 0-2.3 6.3M20 5v6h-6';
const CONTRAST = 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M12 8h5.5M12 12h9M12 16h5.5';
const SETTINGS = 'M4 8h10M18 8h2M4 16h2M10 16h10M16 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM8 14a2 2 0 1 0 0 4 2 2 0 0 0 0-4z';
/** Kept for the next time: the contrast level, the counts and (by file) the libraries left out. */
const KEEP = 'mvs-check';
type Kept = { level: 'AA' | 'AAA'; counts: boolean; off: Record<string, string[]> };
const readKept = (): Kept => {
  try {
    return { level: 'AA', counts: true, off: {}, ...(JSON.parse(localStorage.getItem(KEEP) ?? '{}') as Partial<Kept>) };
  } catch {
    return { level: 'AA', counts: true, off: {} };
  }
};
const DONE: Record<CheckTab, string> = {
  colours: 'No colours to fix.',
  dimensions: 'No sizes to fix.',
  type: 'No text to fix.',
  components: 'No components to look at.',
};
const WHY: Record<CheckFinding['why'], (f: CheckFinding) => string> = {
  raw: () => '',
  gone: () => 'Not in this file or its libraries',
  library: (f) => `From ${f.note}`,
  contrast: (f) => f.note ?? '',
  detached: () => 'Detached from its component',
};

/**
 * Figma's Check designs: what was set by hand and could follow a variable or style. Click a row to go to its layers,
 * point at a suggestion to see it on the canvas, Apply takes the rows picked (or all in the tab).
 */
export function CheckDesigns({
  fileId,
  where,
  libs,
  find,
  onShow,
  onHover,
  onPreview,
  onApply,
  onIgnore,
  onReload,
  onClose,
}: {
  fileId: string;
  /** What is checked, in words. */
  where: string;
  libs: Library[];
  /** A new one whenever the drawing, the styles or the variables change. */
  find: (by: Pick<CheckAgainst, 'off' | 'contrast'>) => CheckFinding[];
  onShow: (targets: CheckTarget[]) => void;
  onHover: (targets: CheckTarget[] | null) => void;
  onPreview: (pick: CheckPick | null) => void;
  onApply: (picks: CheckPick[]) => void;
  /** A detached component that should stay so. */
  onIgnore: (targets: CheckTarget[]) => void;
  /** Checks what's picked now. */
  onReload: () => void;
  onClose: () => void;
}) {
  const [kept, setKept] = useState(readKept);
  const keep = (next: Kept) => {
    setKept(next);
    try {
      localStorage.setItem(KEEP, JSON.stringify(next));
    } catch {
      // (Storage full: it holds until the window closes.)
    }
  };
  const [contrast, setContrast] = useState(false);
  const off = useMemo(() => new Set(kept.off[fileId] ?? []), [kept, fileId]);
  const level = contrast ? kept.level : null;
  // (A drag redraws the page many times a second: the list follows when there's time.)
  const look = useDeferredValue(find);
  const all = useMemo(() => look({ off, contrast: level }), [look, off, level]);
  const counts = useMemo(() => new Map(CHECK_TABS.map(({ tab }) => [tab, all.filter((f) => f.tab === tab).length])), [all]);
  const [picked, setTab] = useState<CheckTab | null>(null);
  const [first] = useState<CheckTab>(() => CHECK_TABS.find(({ tab }) => counts.get(tab))?.tab ?? 'colours');
  const tab = picked ?? first;
  const list = all.filter((f) => f.tab === tab);
  const groups = [...new Set(list.map((f) => f.group))];
  const order = groups.flatMap((g) => list.filter((f) => f.group === g)).map((f) => f.key);
  const [on, setOn] = useState<string[]>([]);
  const last = useRef<string | null>(null);
  /** Another value than the one suggested, by row. */
  const [chosen, setChosen] = useState<Record<string, string>>({});
  const [menu, setMenu] = useState<{ x: number; y: number; items: MenuItem[] } | null>(null);
  const fixOf = (f: CheckFinding): CheckFix | undefined => f.fixes.find((x) => x.id === chosen[f.key]) ?? (f.near ? f.fixes[0] : undefined);
  const mine = on.filter((k) => order.includes(k));
  const ready = list.filter((f) => (!mine.length || mine.includes(f.key)) && fixOf(f));

  const close = useRef(onClose);
  useEffect(() => {
    close.current = onClose;
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || document.querySelector('.mvs-context')) return;
      e.stopPropagation();
      close.current();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);
  // Nothing stays lit or previewed once it's gone.
  const clear = useRef(() => {});
  useEffect(() => {
    clear.current = () => {
      onHover(null);
      onPreview(null);
    };
  });
  useEffect(() => () => clear.current(), []);

  const click = (f: CheckFinding, e: React.MouseEvent) => {
    if (e.shiftKey && last.current && order.includes(last.current)) {
      const [a, b] = [order.indexOf(last.current), order.indexOf(f.key)];
      return setOn(order.slice(Math.min(a, b), Math.max(a, b) + 1));
    }
    last.current = f.key;
    if (e.metaKey || e.ctrlKey) return setOn((now) => (now.includes(f.key) ? now.filter((k) => k !== f.key) : [...now, f.key]));
    setOn([f.key]);
    onShow(f.targets);
  };
  const choose = (f: CheckFinding, el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const now = fixOf(f);
    setMenu({
      x: r.left,
      y: r.bottom + 4,
      items: f.fixes.slice(0, 40).map((x) => ({
        label: x.kind === 'hex' ? `#${x.name}` : x.name,
        title: x.lib,
        shortcut: x.far === 0 ? 'Match' : x.kind === 'hex' ? undefined : x.swatch ? x.swatch.slice(1, 7).toUpperCase() : x.value,
        icon: x.swatch ? <i className="mvs-check-dot" style={{ background: x.swatch }} /> : undefined,
        checked: x.id === now?.id,
        onPoint: (over: boolean) => onPreview(over ? { targets: f.targets, fix: x } : null),
        onSelect: () => {
          onPreview(null);
          setChosen((c) => ({ ...c, [f.key]: x.id }));
        },
      })),
    });
  };
  const settings = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const lib = (id: string, name: string): MenuItem => ({
      label: name,
      checked: !off.has(id),
      onSelect: () => {
        const next = new Set(off);
        if (!next.delete(id)) next.add(id);
        keep({ ...kept, off: { ...kept.off, [fileId]: [...next] } });
      },
    });
    setMenu({
      x: r.right - 200,
      y: r.bottom + 4,
      items: [
        { label: 'Show counts', checked: kept.counts, onSelect: () => keep({ ...kept, counts: !kept.counts }) },
        { kind: 'separator' },
        { label: 'Contrast AA', checked: kept.level === 'AA', onSelect: () => keep({ ...kept, level: 'AA' }) },
        { label: 'Contrast AAA', checked: kept.level === 'AAA', onSelect: () => keep({ ...kept, level: 'AAA' }) },
        { kind: 'separator' },
        lib('', 'This file'),
        ...libs.map((l) => lib(l.id, l.name)),
      ],
    });
  };
  const apply = () => {
    onPreview(null);
    onHover(null);
    onApply(ready.map((f) => ({ targets: f.targets, fix: fixOf(f)! })));
    setOn([]);
  };
  const [at] = useState(() => {
    const panel = [...document.querySelectorAll('.mvs-app aside')].map((a) => a.getBoundingClientRect()).find((r) => r.left > window.innerWidth / 2 && r.width);
    return { top: 64, right: panel ? window.innerWidth - panel.left + 12 : 12 };
  });
  return (
    <div className="mvs-fx-pop mvs-var-pop mvs-check-pop" role="dialog" aria-label="Check designs" style={at} onPointerLeave={() => onHover(null)}>
      <div className="mvs-fx-pop-head" onPointerDown={dragByHead}>
        <span className="mvs-paint-pop-title">Check designs{kept.counts && all.length > 0 && <em>{all.length}</em>}</span>
        <IconBtn label="Check color contrast" d={CONTRAST} on={contrast} onClick={() => (setContrast(!contrast), setTab('colours'))} />
        <IconBtn label="Settings" d={SETTINGS} onClick={(e) => settings(e.currentTarget)} />
        <IconBtn label="Check again" d={RELOAD} onClick={onReload} />
        <IconBtn label="Close" d={CLOSE} onClick={onClose} />
      </div>
      <div className="mvs-check-tabs">
        <Segmented
          value={tab}
          options={CHECK_TABS.map((t) => t.tab)}
          labels={CHECK_TABS.map((t) => (kept.counts && counts.get(t.tab) ? `${t.label} ${counts.get(t.tab)}` : t.label))}
          onChange={(v) => {
            setTab(v as CheckTab);
            setOn([]);
          }}
        />
      </div>
      <div className="mvs-check-list">
        {!list.length && <p className="mvs-check-none">{DONE[tab]}</p>}
        {groups.map((g) => {
          const rows = list.filter((f) => f.group === g);
          return (
            <div key={g} role="group" aria-label={g}>
              <button type="button" className="mvs-check-group" onClick={() => setOn(rows.map((f) => f.key))}>
                {g}
              </button>
              {rows.map((f) => {
                const fix = fixOf(f);
                const why = WHY[f.why](f);
                return (
                  <div
                    key={f.key}
                    className={`mvs-check-row${mine.includes(f.key) ? ' is-on' : ''}`}
                    onPointerEnter={() => onHover(f.targets)}
                    onPointerLeave={() => onHover(null)}
                  >
                    <button type="button" className="mvs-check-what" aria-pressed={mine.includes(f.key)} onClick={(e) => click(f, e)}>
                      {f.swatch && <i className="mvs-check-dot" style={{ background: f.swatch }} />}
                      <span>
                        {f.value}
                        {why && <small>{why}</small>}
                      </span>
                      {kept.counts && f.targets.length > 1 && <em>{f.targets.length}</em>}
                    </button>
                    {f.why === 'detached' && (
                      <button type="button" className="mvs-check-fix" onClick={() => onIgnore(f.targets)}>
                        Ignore
                      </button>
                    )}
                    {f.fixes.length > 0 && (
                      <button
                        type="button"
                        className="mvs-check-fix"
                        aria-haspopup="menu"
                        aria-label={fix ? `${f.value} to ${fix.name}` : `Choose for ${f.value}`}
                        title={fix?.name}
                        onPointerEnter={() => fix && onPreview({ targets: f.targets, fix })}
                        onPointerLeave={() => onPreview(null)}
                        onClick={(e) => choose(f, e.currentTarget)}
                      >
                        {fix?.swatch && <i className="mvs-check-dot" style={{ background: fix.swatch }} />}
                        <span>{fix ? (fix.kind === 'hex' ? `#${fix.name}` : leafOf(fix.name)) : 'Choose…'}</span>
                        {fix?.far === 0 && <em>Match</em>}
                        <svg
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="1.8"
                          strokeLinecap="round"
                          aria-hidden="true"
                        >
                          <path d="m7 10 5 5 5-5" />
                        </svg>
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <div className="mvs-check-foot">
        <span>{where}</span>
        {tab !== 'components' && (
          <button type="button" className="mvs-side-btn mvs-side-btn--primary" disabled={!ready.length} onClick={apply}>
            {mine.length ? `Apply ${ready.length}` : 'Apply all'}
          </button>
        )}
      </div>
      <ContextMenu
        at={menu}
        items={menu?.items ?? []}
        onClose={() => {
          setMenu(null);
          onPreview(null);
        }}
      />
    </div>
  );
}
