/** The two export helpers Studio uses from the library's editor (the same code as motvin-web/src/lib/render/editor.ts). */
export function toDataUrl(svg: string): string {
  return `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`;
}

/** Rasterises the current SVG to a PNG data URL at the requested square size. */
export async function toPngDataUrl(svg: string, size: number): Promise<string> {
  const image = new Image();
  image.crossOrigin = 'anonymous';

  await new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () => reject(new Error('Could not rasterise SVG'));
    image.src = toDataUrl(svg);
  });

  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas unavailable');
  context.drawImage(image, 0, 0, size, size);
  return canvas.toDataURL('image/png');
}

export function toJsx(svg: string): string {
  return svg
    .replace(/stroke-width/g, 'strokeWidth')
    .replace(/stroke-linecap/g, 'strokeLinecap')
    .replace(/stroke-linejoin/g, 'strokeLinejoin')
    .replace(/stroke-dasharray/g, 'strokeDasharray')
    .replace(/flood-color/g, 'floodColor')
    .replace(/flood-opacity/g, 'floodOpacity')
    .replace(/fill-rule/g, 'fillRule')
    .replace(/clip-rule/g, 'clipRule')
    .replace(/fill-opacity/g, 'fillOpacity')
    .replace(/preserveAspectRatio/g, 'preserveAspectRatio')
    .replace(/xmlns="[^"]+"\s?/, '');
}

/**
 * Vue single-file-component template. Kept literal so a paste into a `.vue`
 * file works without shaping the artwork's SVG twice.
 */
export function toVue(svg: string): string {
  return `<template>\n${svg}\n</template>`;
}

/**
 * `<img>` tag holding the SVG as a data URL — the most portable form; every
 * browser and every editor accepts it.
 */
export function toHtmlImg(svg: string, name: string): string {
  return `<img src="${toDataUrl(svg)}" alt="${name}">`;
}

/**
 * CSS `mask-image` declaration block; useful for one-colour icons where the
 * consuming stylesheet paints the "ink" through `background-color`.
 */
export function toCssMask(svg: string, name: string): string {
  const url = toDataUrl(svg);
  const cls = name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'icon';
  return `.icon-${cls} {\n  mask: url("${url}") center / contain no-repeat;\n  -webkit-mask: url("${url}") center / contain no-repeat;\n  background-color: currentColor;\n}`;
}
