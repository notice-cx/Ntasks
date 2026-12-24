// Reads a release pull request's text on standard input and prints it with
// every angle bracket in its notes escaped twice.
//
// release-please parses that text as HTML two times before it lists the
// releases to create, and each time turns `&lt;name&gt;` into `<name>`. The
// second time, `<name>` is a tag nobody closes: it takes in every package
// section after it, and those packages get no release. Escaped twice, the
// notes come out of both readings as they were written.
import { readFileSync } from 'node:fs';

/** The lines release-please puts around each package's notes, whose tags must stay tags. */
const SECTION_LINE = /^(?:<details><summary>[^<>]*<\/summary>|<\/details>)\r?$/u;
/** A bracket, or one escaped once. One this script escaped is neither, so a second run changes nothing. */
const BRACKET = /[<>]|&(?:lt|gt);/u;

const escaped = (text) => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

process.stdout.write(
  readFileSync(0, 'utf8')
    .split('\n')
    .map((line) => (SECTION_LINE.test(line) || !BRACKET.test(line) ? line : escaped(escaped(line))))
    .join('\n'),
);
