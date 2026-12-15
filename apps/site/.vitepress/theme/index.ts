import { useData, withBase, type Theme } from 'vitepress';
import DefaultTheme from 'vitepress/theme-without-fonts';
import { h, nextTick } from 'vue';
import '@fontsource-variable/inter/opsz.css';
import '@fontsource-variable/jetbrains-mono/index.css';
import '@fontsource-variable/stack-sans-notch/index.css';
import '../../src/tokens.css';
import './custom.css';
import markSvg from '../../../web/public/brand/notice-icon.svg?raw';
import { inlineMark } from '../../lib/mark.ts';
import { DOCS_BASE } from '../../lib/site.ts';
import { onNewPage, recordPageview } from '../../lib/statcounter.ts';
import { MermaidDiagram } from './mermaid.ts';

const mark = inlineMark(markSvg, 'nt-mark');

export default {
  extends: DefaultTheme,
  Layout: () => {
    const { frontmatter, site } = useData();
    const section = frontmatter.value.docsSection;
    return h(
      DefaultTheme.Layout,
      { class: { 'docs-site': site.value.base === DOCS_BASE } },
      {
        'nav-bar-title-before': () =>
          site.value.base === DOCS_BASE ? null : h('span', { class: 'nt-mark-slot', innerHTML: mark }),
        'doc-before': () =>
          typeof section === 'string'
            ? h('nav', { class: 'docs-path', 'aria-label': 'Breadcrumb' }, [
                h('ol', { role: 'list' }, [
                  h('li', [h('a', { href: withBase('/') }, 'Docs')]),
                  h('li', [h('span', { 'aria-hidden': 'true' }, '/'), section]),
                ]),
              ])
            : null,
      },
    );
  },
  enhanceApp({ app, router }) {
    app.component('MermaidDiagram', MermaidDiagram);
    if (typeof window === 'undefined') return;
    const opened = onNewPage(location.pathname, recordPageview);
    const after = router.onAfterRouteChange;
    router.onAfterRouteChange = async (to) => {
      await after?.(to);
      // The page's title changes on the next render; the counter records it.
      await nextTick();
      opened(location.pathname);
    };
  },
} satisfies Theme;
