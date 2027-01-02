import { blankIcon, readSettings } from './files';

/** One artboard size, like Figma's frame presets but for icons and logos. */
export type ArtboardPreset = { name: string; w: number; h: number };

/** Sizes people make icons and logos at: icon grids, app stores, brand marks, social and print. */
export const ARTBOARD_GROUPS: { title: string; presets: ArtboardPreset[] }[] = [
  {
    title: 'Icon',
    presets: [16, 20, 24, 32, 48, 64, 128].map((n) => ({ name: `Icon ${n}`, w: n, h: n })),
  },
  {
    title: 'App icon',
    presets: [
      { name: 'iOS app icon', w: 1024, h: 1024 },
      { name: 'macOS app icon', w: 1024, h: 1024 },
      { name: 'Android adaptive icon', w: 432, h: 432 },
      { name: 'Google Play icon', w: 512, h: 512 },
      { name: 'Apple touch icon', w: 180, h: 180 },
      { name: 'Web app icon', w: 512, h: 512 },
      { name: 'Favicon', w: 32, h: 32 },
      { name: 'Favicon large', w: 48, h: 48 },
    ],
  },
  {
    title: 'Logo',
    presets: [
      { name: 'Square logo', w: 512, h: 512 },
      { name: 'Horizontal logo', w: 1200, h: 400 },
      { name: 'Wordmark', w: 1000, h: 300 },
      { name: 'Stacked logo', w: 800, h: 600 },
      { name: 'Monogram', w: 500, h: 500 },
      { name: 'Emblem', w: 600, h: 600 },
    ],
  },
  {
    title: 'Social media',
    presets: [
      { name: 'Profile picture', w: 400, h: 400 },
      { name: 'Instagram post', w: 1080, h: 1080 },
      { name: 'Link preview', w: 1200, h: 630 },
      { name: 'X header', w: 1500, h: 500 },
      { name: 'LinkedIn banner', w: 1584, h: 396 },
      { name: 'YouTube banner', w: 2560, h: 1440 },
    ],
  },
  {
    title: 'Print',
    presets: [
      { name: 'Business card', w: 1050, h: 600 },
      { name: 'Sticker', w: 1200, h: 1200 },
      { name: 'Letterhead (A4)', w: 2480, h: 3508 },
      { name: 'T-shirt print', w: 4500, h: 5400 },
    ],
  },
];

/** A blank icon at the size and line width in Settings. */
export const newBlank = () => {
  const { defaultSize, defaultStroke } = readSettings();
  return blankIcon(defaultSize, defaultStroke);
};

/** A blank artboard of any size (the Artboard tool and its presets). */
export const blankBoard = (w: number, h: number) =>
  newBlank()
    .replace(/\bwidth="[^"]*"/, `width="${w}"`)
    .replace(/\bheight="[^"]*"/, `height="${h}"`)
    .replace(/viewBox="[^"]*"/, `viewBox="0 0 ${w} ${h}"`);
