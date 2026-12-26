import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig, normalizePath, type Plugin } from 'vite';
import {
  BLOSSOM_PATH,
  BLOSSOM_VIEWBOX,
  CLAUDE_ORANGE,
  CLAUDE_PATH,
  CLAUDE_VIEWBOX,
} from '../../packages/ui/src/components/ui/brand-marks.ts';
import { climbPictures, climbPreload } from './lib/climb.ts';
import { withWordmarks, wordmark } from './lib/mark.ts';
import { DESCRIPTION, PRODUCT_TITLE, SITE_TITLE } from './lib/site.ts';
import { headHtml, iconHead, socialHead } from './lib/social.ts';
import { withStatcounter } from './lib/statcounter.ts';
import { landingSchema, llmsText } from './lib/discovery.ts';

// The product pages and the site's 404 page are built into dist/.
// VitePress then builds the docs into dist/docs/ (.vitepress/config.ts).

const repo = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(`${repo}${path}`);

/** The dev server's route to a file outside its root, followed by the file's absolute path. */
const FS_PREFIX = '/@fs/';

// Files served at a fixed address, which the docs' pages link to as well.
const FIXED = {
  'favicon.svg': 'apps/web/public/brand/notice-icon.svg',
  'favicon-32.png': 'apps/web/public/brand/notice-icon-32.png',
  'apple-touch-icon.png': 'apps/web/public/brand/notice-icon-180.png',
};

const agentMarks = `
  <symbol id="i-claude" viewBox="${CLAUDE_VIEWBOX}"><path fill="${CLAUDE_ORANGE}" stroke="none" d="${CLAUDE_PATH}"/></symbol>
  <symbol id="i-codex" viewBox="${BLOSSOM_VIEWBOX}"><path fill="currentColor" stroke="none" d="${BLOSSOM_PATH}"/></symbol>`;

const guides = [
  {
    file: 'how-it-works/index.html',
    title: 'How Ntasks works',
    description:
      'Follow a sign-in project through Ntasks. Try a decision, pick up work from another agent and check the result against a goal.',
  },
  {
    file: 'how-it-works/beads/index.html',
    title: 'From Beads to Ntasks',
    description:
      'How we adapted Steve Yegge’s ideas from Beads to product decisions, independent checks and measured results.',
  },
  {
    file: 'ntasks-vs-paperclip/index.html',
    title: 'Ntasks vs Paperclip',
    description:
      'See how Ntasks catches a test that reviewers can miss, tells the next agent what to check and compares the result with your product goal.',
  },
  {
    file: 'build/index.html',
    title: 'Build with Ntasks',
    description:
      'Embed the React task UI, connect an agent over MCP and report independent checks from your test runner.',
  },
];

function landing(): Plugin {
  return {
    name: 'ntasks-landing',
    transformIndexHtml(html, { server, filename }) {
      const guide = guides.find(({ file }) => normalizePath(filename).endsWith('/' + file));
      const { title, description } = guide ?? { title: SITE_TITLE, description: DESCRIPTION };
      const header = read('apps/site/partials/header.html').toString();
      // Keep third-party scripts out of the workspace where visitors can enter task details.
      const demo = normalizePath(filename).endsWith('/demo/index.html');
      const page = (demo ? html : withStatcounter(html))
        .replace('<!--theme-->', read('apps/site/partials/theme.html').toString())
        .replace(
          '<!--site-header-->',
          guide ? header.replace(`href="/${guide.file.replace('index.html', '')}"`, '$& aria-current="page"') : header,
        )
        .replace('<!--site-footer-->', read('apps/site/partials/footer.html').toString())
        .replaceAll('<!--Ntasks-->', wordmark('Ntasks'))
        .replaceAll('<!--Notice-->', wordmark('Notice'))
        .replace('<!--agent-marks-->', agentMarks)
        .replace('<!--social-title-->', withWordmarks(PRODUCT_TITLE))
        .replace(
          '<!--product-head-->',
          headHtml([
            ['title', {}, title],
            ['meta', { property: 'og:title', content: title }],
            ['meta', { name: 'twitter:title', content: title }],
            ['meta', { name: 'description', content: description }],
            ['meta', { property: 'og:description', content: description }],
            ['meta', { name: 'twitter:description', content: description }],
            ...socialHead,
            ...(guide ? [] : [landingSchema]),
          ]),
        )
        .replace('<!--icons-->', headHtml(iconHead));
      // The build bundles each file a relative URL names, such as
      // ../../docs/images/. The dev server serves only this folder at /, so
      // there a URL that leaves it goes through Vite's /@fs/ file route.
      return server
        ? page.replace(
            /"(?:\.\.\/){2,3}(?=docs\/images\/)/gu,
            `"${FS_PREFIX}${normalizePath(repo).replace(/^\//u, '')}`,
          )
        : page;
    },
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'llms.txt', source: llmsText(read('docs/index.md').toString()) });
      for (const [fileName, source] of Object.entries(FIXED)) {
        this.emitFile({ type: 'asset', fileName, source: read(source) });
      }
    },
  };
}

/** The mountain and its trail, placed before Vite reads the page so that it bundles their pictures. */
function climb(): Plugin {
  return {
    name: 'ntasks-climb',
    transformIndexHtml: {
      order: 'pre',
      handler: (html) =>
        html
          .replace('<!--climb-preload-->', climbPreload)
          .replace('<!--climb-->', read('apps/site/partials/climb.html').toString().trim())
          .replace('<!--climb-pictures-->', climbPictures),
    },
  };
}

export default defineConfig({
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    rolldownOptions: { input: ['index.html', 'demo/index.html', ...guides.map(({ file }) => file), '404.html'] },
  },
  plugins: [climb(), landing()],
});
