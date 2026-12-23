import { headHtml } from './social.ts';

/** The width src/climb.css gives the art. On phones and tablets the smaller file holds all the detail there is. */
const SIZES = '(max-width: 840px) 500px, max(100vw, min(125vw, 2100px))';

const srcset = (name: string) => `/src/images/${name}.avif 1502w, /src/images/${name}-2x.avif 2300w`;

const PICTURES = [
  { theme: 'dark', name: 'climb-night' },
  { theme: 'light', name: 'climb-day' },
];

/** The mountain by night and by day. Lazy loading keeps the browser from fetching the one the theme hides. */
export const climbPictures = PICTURES.map(
  ({ theme, name }) => `<picture class="only-${theme}">
        <source type="image/avif" srcset="${srcset(name)}" sizes="${SIZES}" />
        <img src="/src/images/${name}.webp" width="1502" height="588" alt="" loading="lazy" />
      </picture>`,
).join('\n');

/** Fetches the picture of the system's theme at once. The page finds out which one shows only after its styles load. */
export const climbPreload = headHtml(
  PICTURES.map(({ theme, name }) => [
    'link',
    {
      rel: 'preload',
      as: 'image',
      type: 'image/avif',
      media: `(prefers-color-scheme: ${theme})`,
      imagesrcset: srcset(name),
      imagesizes: SIZES,
      fetchpriority: 'high',
    },
  ]),
);
