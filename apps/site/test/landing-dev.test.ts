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

test('the landing dev server serves the images for the homepage and social cards', async () => {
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
    for (const path of ['/', '/design/social-card.html']) {
      const page: URL = new URL(path, origin);
      const html = await (await fetch(page)).text();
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
