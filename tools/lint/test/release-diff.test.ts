// Run by `node --test`. The fixture is the diff of a release pull request that
// release-please built from an old packages/ui/package.json: it took out two
// exports main had just gained. Its changelogs are cut to one entry each.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, '../../../.github/scripts/release-diff.mjs');
const stale = readFileSync(join(import.meta.dirname, '../fixtures/stale-release.diff'), 'utf8');
// Built from the current file, the same release keeps the exports: they are context.
const release = stale.replaceAll(/^-(?= {4})/gmu, ' ');

function check(diff: string) {
  const run = spawnSync(process.execPath, [script], { input: diff, encoding: 'utf8' });
  return { status: run.status, lines: run.stdout.split('\n') };
}

/** The diff with one line removed from the first hunk of a file's section. */
function losing(diff: string, path: string, line: string): string {
  const header = `+++ b/${path}\n`;
  const [before, after] = diff.split(header) as [string, string];
  return `${before}${header}${after.replace(/^@@.*\n/u, (hunk) => `${hunk}-${line}\n`)}`;
}

test('a release that takes out what main gained fails, and names each line', () => {
  const { status, lines } = check(stale);
  assert.equal(status, 1);
  assert.ok(lines[0]?.startsWith('::error::'));
  assert.equal(lines[1], 'packages/ui/package.json:');
  assert.ok(lines.includes('-    "./naming.json": "./dist/naming.json",'));
  assert.equal(lines.filter((line) => line.startsWith('-')).length, 11);
});

test('a release that only raises versions and adds changelog entries passes', () => {
  assert.deepEqual(check(release), { status: 0, lines: [''] });
});

test('a release fails when it loses a changelog entry, changes a marked line or a mode, or touches another file', () => {
  const marked = "export const SERVER_INFO = Object.freeze({ name: 'ntasks', version: '0.8.0' });";
  const uiHeader = 'diff --git a/packages/ui/package.json b/packages/ui/package.json\n';
  assert.ok(release.includes(marked) && release.includes(uiHeader));
  for (const [diff, line] of [
    [losing(release, 'CHANGELOG.md', '* an entry main holds'), '-* an entry main holds'],
    [release.replace(marked, marked.replace("name: 'ntasks'", "name: 'old'")), 'workers/api/src/mcp/server.ts:'],
    [
      `${release}diff --git a/install.sh b/install.sh\nold mode 100755\nnew mode 100644\n`,
      'install.sh: changed its mode',
    ],
    // Beside a version the release may raise.
    [
      release.replace(uiHeader, `${uiHeader}old mode 100755\nnew mode 100644\n`),
      'packages/ui/package.json: changed its mode',
    ],
    [
      `${release}diff --git a/logo.png b/logo.png\nindex 1111111..2222222 100644\nBinary files a/logo.png and b/logo.png differ\n`,
      'logo.png: changed without a line',
    ],
  ] as const) {
    const { status, lines } = check(diff);
    assert.equal(status, 1);
    assert.ok(lines.includes(line), line);
  }
});

test('a change that releases nothing may change any line', () => {
  const ordinary = stale.slice(stale.indexOf('diff --git a/packages/ui/package.json'));
  assert.equal(check(ordinary).status, 0);
  const newPackage = [
    'diff --git a/.release-please-manifest.json b/.release-please-manifest.json',
    '@@ -1,4 +1,5 @@',
    ' {',
    '   ".": "0.8.0",',
    '-  "packages/ui": "0.8.0"',
    '+  "packages/ui": "0.8.0",',
    '+  "packages/new": "0.0.0"',
    ' }',
    '',
  ].join('\n');
  assert.equal(check(newPackage + ordinary).status, 0);
});
