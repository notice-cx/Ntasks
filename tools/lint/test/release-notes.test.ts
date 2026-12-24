// Run by `node --test`. The script keeps every package of a merged release
// pull request when its notes hold angle brackets. release-please parses the
// pull request's text as HTML twice, decoding its entities each time, so
// `decoded` stands in for one reading: a bracket left bare before the second
// one would open a tag and take in the package sections after it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { test } from 'node:test';

const script = join(import.meta.dirname, '../../../.github/scripts/release-notes.mjs');

function protectedNotes(text: string): string {
  const run = spawnSync(process.execPath, [script], { input: text, encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  return run.stdout;
}

const decoded = (text: string) =>
  text.replace(/&(lt|gt|amp);/gu, (_, name) => ({ lt: '<', gt: '>', amp: '&' })[name as 'lt']);

const section = (name: string, entries: string) =>
  `<details><summary>${name}: 1.2.0</summary>\n\n${entries}\n</details>`;
const COMMAND = ['* record a placeholder as person:&lt;name&gt; & keep it', '* say `run <command> --all` in the help'];
const PAGES = ['* show a &lt;details&gt; placeholder', '* a plain entry with &amp; in it'];
const body = `:robot: A release\n---\n\n${section('ntasks', COMMAND.join('\n'))}\n\n${section('ui', PAGES[0]!)}\n\n---\nThe footer`;

test('both packages keep their notes as written after release-please reads them twice', () => {
  const once = protectedNotes(body);
  const isTagLine = (line: string) => line.startsWith('<details>') || line === '</details>';
  // Before each reading, the only brackets are the tags around the two sections.
  for (const text of [
    once,
    once
      .split('\n')
      .map((line) => (isTagLine(line) ? line : decoded(line)))
      .join('\n'),
  ]) {
    const bracketed = text.split('\n').filter((line) => /[<>]/u.test(line));
    assert.deepEqual(bracketed, [
      '<details><summary>ntasks: 1.2.0</summary>',
      '</details>',
      '<details><summary>ui: 1.2.0</summary>',
      '</details>',
    ]);
  }
  const twice = decoded(decoded(once)).split('\n');
  for (const entry of [...COMMAND, PAGES[0]!]) assert.ok(twice.includes(entry), entry);
});

test('a second run, and notes without a bracket, change nothing', () => {
  const once = protectedNotes(body);
  assert.equal(protectedNotes(once), once);
  const plain = section('ui', PAGES[1]!);
  assert.equal(protectedNotes(plain), plain);
});
