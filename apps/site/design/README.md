# Website images and social assets

The landing page shows the footer links task Codex picked up from Claude.
How it works follows the sign-in project from the decision through delivery
and its goal. The desktop and phone captures come from the demo’s sample
workspace via `pnpm screenshots`.

## The climb

The landing page and the social cards open with Half Dome and a trail up it:
the solid part Claude Code finished, up to a green check mark, and the dotted
part Codex carries on to the summit. `partials/climb.html` draws the trail,
its stops and the names over the picture. Its coordinates are pixels of the
1502 × 588 art, so the trail stays on the rock at every size. The trail
starts behind the app preview and draws itself once when the page opens. With
reduced motion it is complete from the start.

The art is the right side of `src/images/ridgeline.webp`, a Yosemite Valley
illustration generated with OpenAI image generation. The film, the README
banner and the web app's Home still use the whole valley. `climb-night` has the
art's own colors. `climb-day` maps the same tones to blue ink on warm paper,
for the light theme. Their sky is transparent: the page draws it, so the sun
and moon rise and set behind the ridge when the theme changes. December uses
the visitor's local date on page load. Reduced motion keeps the sky still and
omits the sleigh, snow and shooting star.

These ImageMagick and libavif commands made them, from this folder:

```sh
magick ../src/images/ridgeline.webp -crop 1502x588+520+190 +repage \
  -filter Lanczos -resize 200% -unsharp 0x1.3+0.85+0 \
  \( +clone -fuzz 5% -fill magenta -draw 'color 0,0 floodfill' \
     -fill white +opaque magenta -fill black -opaque magenta \
     -colorspace gray -morphology Open Disk:1 -blur 0x0.7 \) \
  -alpha off -compose CopyOpacity -composite night.png
magick xc:'#182b68' xc:'#365ab2' xc:'#7e9fdb' xc:'#d2e0f4' xc:'#fffaf0' \
  +append -filter triangle -resize 256x1! ink.png
magick night.png \
  \( +clone -alpha off -colorspace gray -level 3%,70% -colorspace sRGB ink.png -clut \) \
  \( night.png -alpha extract \) \
  -delete 0 -alpha off -compose CopyOpacity -composite day.png
for time in night day; do
  magick $time.png -filter Lanczos -resize 50% $time-1502.png
  magick $time.png -filter Lanczos -resize 2300x $time-2300.png
  avifenc -q 50 --qalpha 60 -s 3 -y 420 $time-1502.png ../src/images/climb-$time.avif
  avifenc -q 48 --qalpha 60 -s 3 -y 420 $time-2300.png ../src/images/climb-$time-2x.avif
  cwebp -q 62 -alpha_q 80 -m 6 $time-1502.png -o ../src/images/climb-$time.webp
done
rm night*.png day*.png ink.png
```

## Intro video

Run `pnpm --filter @ntasks/site run dev:landing` and open `/design/intro.html`
at 1280 × 720 with a device scale of 1. Wait for the fonts and illustration to load.
Pause the animations returned by `document.getAnimations()`. For each frame
from 0 through 1949, set every animation’s `currentTime` to the frame
number times 1000 / 30 milliseconds and capture the viewport. Encode at
30 fps as H.264 with yuv420p and fast start. The 65-second film uses
a stereo AAC mix at 48 kHz of local Kokoro narration (af_heart, speed 1.02)
and an original instrumental score at 96 bpm. For a visual update, copy
the existing audio stream into the new file without re-encoding it.

The film follows the footer link task from Claude Code to Codex and shows
what happens if the commit changes. The film and landing page share the UI
package’s agent marks.

Keep `public/ntasks-intro.mp4`, the English captions in
`public/ntasks-intro.vtt` and the transcript in `index.html` in sync.
The browser loads the film when the visitor presses **Watch a handoff example**.

## README banner

Open `/design/social-card.html` on the landing development server at
2022 × 778 with a device scale of 1. At this width-to-height ratio the page
shows the Ntasks wordmark over Yosemite. After the fonts and landscape load,
capture the viewport as `docs/images/ntasks-yosemite.webp`.

## Social cards

`social-card.html` is the source for the JPEG social assets in `public/`:

| File | Dimensions | Use |
|---|---|---|
| `social.jpg` | 1200 × 630 | Open Graph and X large-image link previews, including Messages |
| `social-square.jpg` | 1080 × 1080 | Square posts and manual social sharing |
| `social-story.jpg` | 1080 × 1920 | Portrait story posts |

Run the landing development server and open `/design/social-card.html`.
Capture the page at each size above with a device scale of 1, once its local
fonts and image have loaded and the trail has reached the summit, about three
seconds after the page opens. The layout changes at the square and portrait
sizes. The source uses the site's dark theme, installed fonts, Notice mark
and the climb.
The design source is not included in the site build.

`public/social.webp` retains the old link-preview URL and is a WebP export
of `social.jpg`. Favicons use the existing Notice mark: SVG, 32 px and 96 px
PNG, a 16/32/48 px ICO, and the existing 180 px Apple touch icon. The 96 px
and ICO files are resized from `apps/web/public/brand/notice-icon-180.png`.

The shared metadata in `lib/social.ts` supplies image dimensions, MIME type
and alt text, and the icons for both the landing page and docs. Each docs
page keeps its own title, description and canonical URL. `lib/discovery.ts`
supplies WebSite/SoftwareApplication JSON-LD, docs page/breadcrumb JSON-LD,
and an `llms.txt` directory generated from `docs/index.md`. The directory is
an aid for readers and agents, not a promise of search ranking or inclusion.

The HTML is readable without client JavaScript. `robots.txt` allows crawlers
and lists the generated sitemaps for the product documentation and the Shared Work Protocol. Both 404 pages are marked `noindex`.
The build checks that referenced social images and favicons exist locally;
it never requests production URLs. Platform rendering and cached previews
can only be checked against an approved deployment.

Reference contracts: [Open Graph](https://ogp.me/),
[Messages rich previews](https://developer.apple.com/documentation/technotes/tn3156-create-rich-previews-for-messages),
[Google AI search guidance](https://developers.google.com/search/docs/appearance/ai-features),
and [Google favicon guidance](https://developers.google.com/search/docs/appearance/favicon-in-search).
