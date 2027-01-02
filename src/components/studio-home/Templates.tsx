import { useState } from 'react';
import { ARTBOARD_GROUPS, type ArtboardPreset } from '@/lib/studio/artboardSizes';

type Template = ArtboardPreset & { kind: string };

/** What people come to make, in this order; the sizes are the Artboard tool's own. */
const KINDS = ['Icon', 'Logo', 'App icon', 'Social media', 'Print'];
const ALL: Template[] = KINDS.flatMap((kind) => (ARTBOARD_GROUPS.find((g) => g.title === kind)?.presets ?? []).map((p) => ({ ...p, kind })));
/** The ones shown first: a few of each, so the page is a choice and not a catalogue. */
const POPULAR = ['Icon 24', 'Square logo', 'Horizontal logo', 'iOS app icon', 'Favicon', 'Instagram post', 'Link preview', 'Business card'].flatMap(
  (name) => ALL.find((t) => t.name === name) ?? [],
);
/** An icon's name here says what it's for: its size is right under it. */
const ICONS: Record<number, string> = {
  16: 'Small icon',
  20: 'Compact icon',
  24: 'Standard icon',
  32: 'Medium icon',
  48: 'Large icon',
  64: 'Extra large icon',
  128: 'Detailed icon',
};

/** The biggest a shape is drawn, in percent of its card (14 × 9, like a file's). */
const WIDE = 46;
const TALL = 54;

/** What goes on it, in a few lines: a star on an icon, a mark and a name on a logo, a picture on a post, text on a card. */
function Sketch({ kind, wide }: { kind: string; wide: boolean }) {
  const line = { fill: 'none', stroke: 'currentColor', strokeLinecap: 'round', strokeLinejoin: 'round' } as const;
  if (kind === 'Logo' && wide)
    return (
      <svg viewBox="0 0 48 24" {...line}>
        <circle cx="10" cy="12" r="5" />
        <path d="M21 12h20" className="is-name" />
      </svg>
    );
  return (
    <svg viewBox="0 0 24 24" {...line}>
      {kind === 'Logo' ? (
        <>
          <circle cx="12" cy="9.5" r="4.5" />
          <path d="M7.5 18.5h9" className="is-name" />
        </>
      ) : kind === 'Social media' ? (
        <>
          <circle cx="8.5" cy="8.5" r="1.75" />
          <path d="M4 18l5-5 3 3 4.5-5L20 15" />
        </>
      ) : kind === 'Print' ? (
        <path d="M6 9h7M6 12.5h12M6 16h9" />
      ) : (
        <path d="M12 5.5l2 4.2 4.6.6-3.4 3.2.9 4.6-4.1-2.3-4.1 2.3.9-4.6-3.4-3.2 4.6-.6z" />
      )}
    </svg>
  );
}

/** The artboard in its own shape, all about as big; icons on their pixel grid, rounded where the shop or the site rounds it. */
function Shape({ t: { kind, name, w, h } }: { t: Template }) {
  const k = Math.min(WIDE / w, (TALL * 9) / 14 / h);
  const round = name === 'Profile picture' || name.startsWith('Android') ? '50%' : kind === 'App icon' ? '23%' : undefined;
  const cells = kind === 'Icon' ? { backgroundSize: `${400 / w}% ${400 / h}%` } : undefined;
  return (
    <span className={`sth-template-frame${cells ? ' is-grid' : ''}`} style={{ width: `${w * k}%`, aspectRatio: `${w} / ${h}`, borderRadius: round, ...cells }}>
      <Sketch kind={kind} wide={w > h * 1.5} />
    </span>
  );
}

/** Templates: pick what you make; it opens as a new file at that size. */
export function Templates({ onPick }: { onPick: (kind: string, preset: ArtboardPreset) => void }) {
  const [only, setOnly] = useState<string | null>(null);
  return (
    <>
      <div className="sth-kinds" role="group" aria-label="What you make">
        {[null, ...KINDS].map((k) => (
          <button key={k} type="button" aria-pressed={only === k} onClick={() => setOnly(k)}>
            {k === null ? 'Popular' : k === 'Social media' ? 'Social' : k}
          </button>
        ))}
      </div>
      <div className="sth-grid sth-grid--templates">
        {(only ? ALL.filter((t) => t.kind === only) : POPULAR).map((t) => (
          <button key={t.name} type="button" className="sth-template" onClick={() => onPick(t.kind, { name: t.name, w: t.w, h: t.h })}>
            <span className="sth-template-art">
              <Shape t={t} />
            </span>
            <strong>{t.kind === 'Icon' ? (ICONS[t.w] ?? t.name) : t.name}</strong>
            <small>
              {t.w} × {t.h}
            </small>
          </button>
        ))}
      </div>
    </>
  );
}
