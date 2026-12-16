import type { HeadConfig } from 'vitepress';
import { readIndex } from './docs-index.ts';
import { DESCRIPTION, DOCS_BASE, REPOSITORY, SITE_ORIGIN, SPEC_BASE } from './site.ts';

/** Escaping < keeps page titles from ending an inline JSON-LD script. */
export function jsonLd(value: object): HeadConfig {
  return ['script', { type: 'application/ld+json' }, JSON.stringify(value).replaceAll('<', '\\u003c')];
}

export const landingSchema = jsonLd({
  '@context': 'https://schema.org',
  '@graph': [
    {
      '@type': 'WebSite',
      '@id': `${SITE_ORIGIN}/#website`,
      name: 'Ntasks',
      url: `${SITE_ORIGIN}/`,
      description: DESCRIPTION,
      inLanguage: 'en',
    },
    {
      '@type': 'SoftwareApplication',
      '@id': `${SITE_ORIGIN}/#software`,
      name: 'Ntasks',
      url: `${SITE_ORIGIN}/`,
      description: DESCRIPTION,
      applicationCategory: 'DeveloperApplication',
      operatingSystem: 'Web',
      runtimePlatform: 'Cloudflare Workers',
      license: `${REPOSITORY}/blob/main/LICENSE`,
      image: `${SITE_ORIGIN}/social.jpg`,
      softwareHelp: { '@type': 'CreativeWork', name: 'Ntasks documentation', url: `${SITE_ORIGIN}${DOCS_BASE}` },
      featureList: [
        'Independent checks from a selected service for the recorded commit',
        'Handoffs with previous work, current rules and outstanding checks',
        'Regression test suggestions after failures on different commits',
        'Measured Goals and Project phases within Areas',
        'Agent-maintained tasks, dependencies and handoffs over MCP',
        'Reviews of stale tasks and work affected by a decision',
        'Standing rules for agent actions and human approvals',
        'Decisions and approvals with the work an answer can release',
        'Completion proof, delivery status and work history',
      ],
    },
  ],
});

/** Docs reference the landing page's graph so crawlers see one website and product. */
export function docsSchema(title: string, description: string, url: string): HeadConfig {
  const items = [
    { '@type': 'ListItem', position: 1, name: 'Ntasks', item: `${SITE_ORIGIN}/` },
    { '@type': 'ListItem', position: 2, name: 'Docs', item: `${SITE_ORIGIN}${DOCS_BASE}` },
  ];
  if (url !== `${SITE_ORIGIN}${DOCS_BASE}`) items.push({ '@type': 'ListItem', position: 3, name: title, item: url });
  return jsonLd({
    '@context': 'https://schema.org',
    '@type': 'WebPage',
    name: title,
    description,
    url,
    inLanguage: 'en',
    isPartOf: { '@id': `${SITE_ORIGIN}/#website` },
    about: { '@id': `${SITE_ORIGIN}/#software` },
    breadcrumb: { '@type': 'BreadcrumbList', itemListElement: items },
  });
}

/** A compact documentation directory, generated from the sidebar's source. */
export function llmsText(index: string): string {
  return [
    '# Ntasks',
    '',
    `> ${DESCRIPTION}`,
    '',
    `- [Website](${SITE_ORIGIN}/)`,
    `- [How it works](${SITE_ORIGIN}/how-it-works/)`,
    `- [Build with Ntasks](${SITE_ORIGIN}/build/)`,
    `- [Ntasks vs Paperclip](${SITE_ORIGIN}/ntasks-vs-paperclip/)`,
    `- [Source code](${REPOSITORY})`,
    `- [Documentation](${SITE_ORIGIN}${DOCS_BASE})`,
    `- [Shared Work Protocol](${SITE_ORIGIN}${SPEC_BASE}): Public specification, MCP profile, HTTP binding and schemas.`,
    ...readIndex(index).flatMap((group) => [
      '',
      `## ${group.text}`,
      '',
      ...group.files.map(
        (page) => `- [${page.text}](${SITE_ORIGIN}${DOCS_BASE}${page.file.replace(/\.md$/, '')}): ${page.description}`,
      ),
    ]),
    '',
  ].join('\n');
}
