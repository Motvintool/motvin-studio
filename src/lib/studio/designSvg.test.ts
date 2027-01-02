import { describe, expect, it } from 'vitest';
import { forDesignApps, readEffects } from './designSvg';
import { parseSvg } from './svgDoc';
import { filterChain, liveValue, type LiveEffect } from './warp';

const svg = (fx: LiveEffect[], on = '<path d="M1 1H9" stroke="currentColor" filter="url(#a)"/>') =>
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" width="10" height="10">${on}<defs><filter id="a" x="-50%" y="-50%" width="200%" height="200%">${filterChain(fx, () => null)}</filter></defs></svg>`;
const soft = { kind: 'soft', dx: 0, dy: 4, r: 2, color: '#336699', opacity: 0.25, under: false } as LiveEffect;
const inner = { kind: 'inner', dx: 1, dy: 2, r: 3, color: '#000000', opacity: 0.5 } as LiveEffect;
const blur = { kind: 'blur', r: 5 } as LiveEffect;

describe('an SVG for design apps', () => {
  it('writes a drop shadow the way Figma does, round the layer', () => {
    const out = forDesignApps(svg([soft]), '#ffffff');
    expect(out).toContain('<g filter="url(#filter0_d)"><path d="M1 1H9" stroke="#ffffff"');
    expect(out).toContain('filterUnits="userSpaceOnUse"');
    expect(out).toContain('<feOffset dy="4" /><feGaussianBlur stdDeviation="2" /><feComposite in2="hardAlpha" operator="out" />');
    expect(out).toContain('values="0 0 0 0 0.2 0 0 0 0 0.4 0 0 0 0 0.6 0 0 0 0.25 0"');
    expect(out).toContain('in="SourceGraphic" in2="effect1_dropShadow" result="shape"');
    expect(out).not.toContain('feMerge');
    expect(parseSvg(out).error).toBeFalsy();
  });
  it('shadows, inner shadows, spread and blur together', () => {
    const out = forDesignApps(svg([{ ...soft, spread: 3 } as LiveEffect, inner, blur]));
    expect(out).toContain('#filter0_dif');
    expect(out).toContain('<feMorphology radius="3" operator="dilate" in="SourceAlpha" result="effect1_dropShadow" />');
    expect(out).toContain('k2="-1" k3="1"');
    expect(out).toContain('stdDeviation="5" result="effect3_foregroundBlur"');
    // (Code keeps Auto.)
    expect(out).toContain('currentColor');
  });
  it('leaves what Figma has no filter for, and a turned layer keeps its own box', () => {
    const noise = svg([{ kind: 'glow', r: 2, color: '#ff0000' } as LiveEffect]);
    expect(forDesignApps(noise)).toBe(noise);
    const turned = forDesignApps(svg([soft], '<path transform="rotate(20)" d="M1 1H9" filter="url(#a)"/>'));
    expect(turned).toContain('transform="rotate(20)" d="M1 1H9" filter="url(#filter0_d)"');
    expect(turned).toContain('x="-50%"');
  });
});

describe("another app's effects", () => {
  const list = [soft, { ...soft, dy: 20, r: 20, spread: 3, color: '#ff0000' } as LiveEffect, inner, { ...inner, spread: 2 } as LiveEffect, blur];
  it('come back as they went, on the layer itself', () => {
    const back = readEffects(forDesignApps(svg(list), '#ffffff'));
    expect(back).toContain(`data-mvs-live="${liveValue(list)}"`);
    expect(back).not.toContain('<g filter');
    expect(back).toMatch(/<path data-mvs-live="[^"]*" d="M1 1H9"/);
    expect(back).not.toContain('hardAlpha');
  });
  it("Studio's own form too (Copy SVG from before)", () => {
    expect(readEffects(svg([soft, inner]))).toContain(`data-mvs-live="${liveValue([soft, inner])}"`);
  });
  it("Figma's own export, its group kept when it holds more, and CSS's drop shadow", () => {
    const figma = `<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40" viewBox="0 0 40 40" fill="none"><g filter="url(#filter0_d_1_2)"><rect x="4" width="32" height="32" fill="#D9D9D9"/><path d="M0 0H9"/></g><defs><filter id="filter0_d_1_2" x="0" y="0" width="40" height="40" filterUnits="userSpaceOnUse" color-interpolation-filters="sRGB"><feFlood flood-opacity="0" result="BackgroundImageFix"/><feColorMatrix in="SourceAlpha" type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 127 0" result="hardAlpha"/><feOffset dy="4"/><feGaussianBlur stdDeviation="2"/><feComposite in2="hardAlpha" operator="out"/><feColorMatrix type="matrix" values="0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0.25 0"/><feBlend mode="normal" in2="BackgroundImageFix" result="effect1_dropShadow_1_2"/><feBlend mode="normal" in="SourceGraphic" in2="effect1_dropShadow_1_2" result="shape"/></filter></defs></svg>`;
    expect(readEffects(figma)).toContain(`<g data-mvs-live="${liveValue([{ ...soft, color: '#000000' } as LiveEffect])}"`);
    const css = readEffects(
      '<svg viewBox="0 0 9 9"><filter id="s"><feDropShadow dx="1" dy="2" stdDeviation="3" flood-color="#123456" flood-opacity="0.5"/></filter><path d="M1 1H9" filter="url(#s)"/></svg>',
    );
    expect(css).toContain(liveValue([{ kind: 'soft', dx: 1, dy: 2, r: 3, color: '#123456', opacity: 0.5 }]));
  });
  it('another filter stays, its area going with the layer', () => {
    const out = readEffects(
      '<svg viewBox="0 0 9 9"><filter id="s" x="0" y="0" width="9" height="9" filterUnits="userSpaceOnUse"><feTurbulence/></filter><path d="M1 1H9V9" filter="url(#s)"/></svg>',
    );
    expect(out).toContain('x="-100%" y="-100%" width="300%" height="300%"');
    expect(out).toContain('filter="url(#s)"');
  });
});
