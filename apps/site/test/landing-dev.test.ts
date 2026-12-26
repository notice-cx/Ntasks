import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const site = fileURLToPath(new URL('../', import.meta.url));

/** Every URL the page's img src and source srcset attributes name. */
function imageUrls(html: string): string[] {
  const urls: string[] = [];
  for (const [, attribute, value = ''] of html.matchAll(/<(?:img|source)\b[^>]*?\s(src|srcset)="([^"]*)"/gu)) {
    if (attribute === 'src') urls.push(value);
    else urls.push(...value.split(',').map((candidate) => candidate.trim().split(/\s+/u)[0] ?? ''));
  }
  return urls.filter((url) => url !== '');
}

test('the dev server serves the guides and the images on the site and social cards', async () => {
  const server = await createServer({
    root: site,
    configFile: `${site}vite.config.ts`,
    logLevel: 'silent',
    server: { port: 0, strictPort: true, host: '127.0.0.1', hmr: false, watch: null },
  });
  try {
    await server.listen();
    const origin = server.resolvedUrls?.local[0];
    assert.ok(origin);
    const demo = await fetch(new URL('/demo/', origin));
    assert.equal(demo.status, 200);
    assert.doesNotMatch(await demo.text(), /statcounter\.com/iu);
    for (const path of [
      '/',
      '/how-it-works/',
      '/how-it-works/beads/',
      '/ntasks-vs-paperclip/',
      '/build/',
      '/design/social-card.html',
    ]) {
      const page: URL = new URL(path, origin);
      const html = await (await fetch(page)).text();
      if (path === '/') assert.match(html, /statcounter\.com/iu);
      if (path === '/how-it-works/') assert.match(html, /<title>How Ntasks works<\/title>/u);
      if (path === '/build/') assert.match(html, /<title>Build with Ntasks<\/title>/u);
      if (path === '/ntasks-vs-paperclip/') {
        assert.match(html, /<title>Ntasks vs Paperclip<\/title>/u);
        continue;
      }
      if (path === '/how-it-works/beads/') {
        assert.match(html, /<title>From Beads to Ntasks<\/title>/u);
        continue;
      }
      const images = imageUrls(html)
        .map((url) => new URL(url, page))
        .filter((url) => url.origin === page.origin);
      assert.ok(images.length > 0, path);
      for (const image of images) {
        const response = await fetch(image);
        await response.arrayBuffer();
        assert.equal(response.status, 200, image.pathname);
        assert.match(response.headers.get('content-type') ?? '', /^image\//u, image.pathname);
      }
    }
  } finally {
    await server.close();
  }
});
