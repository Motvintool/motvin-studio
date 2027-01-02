'use client';

import { useState } from 'react';
import { ARTBOARD_GROUPS, type ArtboardPreset } from '@/lib/studio/artboardSizes';
import type { StudioTool } from '@/lib/studio/files';

/**
 * The Artboard tool's panel, like Figma's frame presets: sizes grouped by use (Icon, App icon, Logo, Social media,
 * Print). Click one to add an artboard that size; or drag a box on the canvas.
 */
export function ArtboardPresets({ kind, onPick }: { kind: StudioTool; onPick: (p: ArtboardPreset) => void }) {
  const [open, setOpen] = useState<string[]>([kind === 'logo' ? 'Logo' : 'Icon']);
  return (
    <section className="mvs-side-section mvs-boards" aria-label="Artboard sizes">
      <div className="mvs-side-head">
        <h3>Artboard</h3>
      </div>
      {ARTBOARD_GROUPS.map((g) => {
        const on = open.includes(g.title);
        return (
          <div key={g.title} className="mvs-boards-group">
            <button
              type="button"
              className={`mvs-boards-head${on ? ' is-open' : ''}`}
              aria-expanded={on}
              onClick={() => setOpen((list) => (on ? list.filter((t) => t !== g.title) : [...list, g.title]))}
            >
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M10.2 8c1.5 1.4 2.6 2.6 3.2 3.3.4.4.4 1 0 1.4-.6.7-1.7 1.9-3.2 3.3" />
              </svg>
              {g.title}
            </button>
            {on &&
              g.presets.map((p) => (
                <button key={p.name} type="button" className="mvs-boards-row" onClick={() => onPick(p)}>
                  <span>{p.name}</span>
                  <em>
                    {p.w}×{p.h}
                  </em>
                </button>
              ))}
          </div>
        );
      })}
    </section>
  );
}
