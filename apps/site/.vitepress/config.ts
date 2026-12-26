import { copyFileSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitepress';
import { docsSidebar, pageSummary } from '../lib/docs-index.ts';
import { docsMarkdownOptions } from '../lib/markdown.ts';
import { wordmark } from '../lib/mark.ts';
import { BRANCH, DESCRIPTION, DOCS_BASE, REPOSITORY, SITE_ORIGIN, SPEC_BASE } from '../lib/site.ts';
import { iconHead, socialHead } from '../lib/social.ts';
import { withStatcounter } from '../lib/statcounter.ts';
import { docsSchema } from '../lib/discovery.ts';

// The docs: the repository's docs/ folder, rendered in place and served
// under /docs/ beside the landing page, which vite.config.ts builds into the
// same dist/.
const docsDir = fileURLToPath(new URL('../../../docs/', import.meta.url));
const sidebar = docsSidebar(docsDir);

export default defineConfig({
  title: 'Ntasks',
  titleTemplate: ':title · Ntasks docs',
  description: DESCRIPTION,
  lang: 'en-US',
  base: DOCS_BASE,
  srcDir: '../../docs',
  outDir: 'dist/docs',
  cleanUrls: true,
  // A dead link to another page fails the build; scripts/check-links.ts
  // then checks every link's heading as well. Links to localhost are the
  // addresses of a local run.
  ignoreDeadLinks: 'localhostLinks',
  sitemap: {
    hostname: `${SITE_ORIGIN}${DOCS_BASE}`,
    // The product pages sit outside the docs' base.
    transformItems: (items) => [
      { url: `${SITE_ORIGIN}/` },
      { url: `${SITE_ORIGIN}/how-it-works/` },
      { url: `${SITE_ORIGIN}/build/` },
      ...items,
    ],
  },
  buildEnd(site) {
    // The sitemap includes the landing page, which sits outside the docs directory.
    copyFileSync(`${site.outDir}/sitemap.xml`, `${site.outDir}/../sitemap.xml`);
  },
  head: [
    // The landing page's build writes the icons at these paths.
    ...iconHead,
    ['meta', { property: 'og:site_name', content: 'Ntasks' }],
    ['meta', { property: 'og:type', content: 'website' }],
    ...socialHead,
  ],
  transformPageData(pageData) {
    const source = readFileSync(`${docsDir}${pageData.relativePath}`, 'utf8');
    pageData.description ||= pageSummary(source) ?? DESCRIPTION;
    if (pageData.relativePath === 'index.md') {
      pageData.frontmatter.titleTemplate = false;
      pageData.frontmatter.pageClass = 'docs-index';
      pageData.frontmatter.outline = false;
      pageData.frontmatter.editLink = false;
      pageData.frontmatter.prev = false;
      pageData.frontmatter.next = false;
    } else {
      const link = `/${pageData.relativePath.replace(/\.md$/, '')}`;
      pageData.frontmatter.docsSection = sidebar.find((group) => group.items.some((item) => item.link === link))?.text;
    }
  },
  transformHead({ pageData }) {
    if (pageData.isNotFound) return [['meta', { name: 'robots', content: 'noindex' }]];
    const path = pageData.relativePath.replace(/(^|\/)index\.md$/, '$1').replace(/\.md$/, '');
    const url = `${SITE_ORIGIN}${DOCS_BASE}${path}`;
    return [
      ['link', { rel: 'canonical', href: url }],
      ['meta', { property: 'og:title', content: pageData.title || 'Ntasks docs' }],
      ['meta', { property: 'og:description', content: pageData.description }],
      ['meta', { property: 'og:url', content: url }],
      ['meta', { name: 'twitter:title', content: pageData.title || 'Ntasks docs' }],
      ['meta', { name: 'twitter:description', content: pageData.description }],
      docsSchema(pageData.title || 'Ntasks docs', pageData.description, url),
    ];
  },
  // Statcounter's no-script image belongs in the body, where `head` cannot put it.
  transformHtml: withStatcounter,
  vite: {
    plugins: [
      {
        // A page compiled from docs/ imports Vue, which resolves only from
        // this package: docs/ has no node_modules. VitePress points the
        // browser's bundle at Vue itself, and an alias here would override
        // that, so this resolves Vue for the server-side render only.
        name: 'ntasks-docs-vue',
        enforce: 'pre',
        resolveId(id, importer, options) {
          if (!options?.ssr || !importer?.startsWith(docsDir)) return null;
          if (id !== 'vue' && id !== 'vue/server-renderer') return null;
          return fileURLToPath(import.meta.resolve(id));
        },
      },
    ],
  },
  markdown: docsMarkdownOptions,
  themeConfig: {
    siteTitle: wordmark('Ntasks'),
    // The title links to the
    // landing page, which is outside the docs' base; `target` keeps the docs'
    // router from treating it as a docs page.
    logoLink: { link: '/', target: '_self' },
    nav: [
      { text: 'How it works', link: `${SITE_ORIGIN}/how-it-works/`, target: '_self', noIcon: true },
      { text: 'Demo', link: `${SITE_ORIGIN}/demo/`, target: '_self', noIcon: true },
      { text: 'Docs', link: '/', activeMatch: '^/' },
      { text: 'Spec', link: `${SITE_ORIGIN}${SPEC_BASE}`, target: '_self', noIcon: true },
    ],
    sidebar: [{ text: 'Overview', link: '/' }, ...sidebar],
    sidebarMenuLabel: 'Browse docs',
    socialLinks: [{ icon: 'github', link: REPOSITORY, ariaLabel: 'Ntasks on GitHub' }],
    search: { provider: 'local' },
    outline: { level: [2, 3], label: 'On this page' },
    editLink: { pattern: `${REPOSITORY}/edit/${BRANCH}/docs/:path`, text: 'Edit this page on GitHub' },
    externalLinkIcon: true,
    footer: {
      message: `Ntasks is open source under the <a href="${REPOSITORY}/blob/${BRANCH}/LICENSE">AGPL-3.0 licence</a>.`,
      copyright: 'Copyright © 2026 Reindex Ventures LLC',
    },
  },
});
