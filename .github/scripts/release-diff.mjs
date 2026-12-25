// Reads the diff a merge makes on standard input. When the diff is a release,
// exits with 1 if it changes any line a release leaves alone.
//
// release-please can write a file of its release pull request from a copy it
// read before another pull request merged, and the release then takes that
// merged change out again. Its later runs compare only the pull request's
// text, so they leave the file as it is.
import { readFileSync } from 'node:fs';

const MANIFEST = '.release-please-manifest.json';
const VERSION = /\d+\.\d+\.\d+(?:-[\w.-]+)?/u;

/** Each file of a diff made with --no-renames, with the lines it loses and gains and whether its mode changes. */
function filesOf(diff) {
  const files = [];
  let inHunk = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      const path = /^diff --git a\/(.+) b\/\1$/u.exec(line)?.[1] ?? line;
      files.push({ path, removed: [], added: [], newMode: false });
      inHunk = false;
    } else if (line.startsWith('@@')) {
      inHunk = true;
    } else if (!inHunk && line.startsWith('new mode ')) {
      files.at(-1).newMode = true;
    } else if (inHunk && line.startsWith('-')) {
      files.at(-1).removed.push(line.slice(1));
    } else if (inHunk && line.startsWith('+')) {
      files.at(-1).added.push(line.slice(1));
    }
  }
  return files;
}

/** The line without its version, or undefined for a line whose version no release raises. */
function withoutVersion(path, line) {
  const holdsVersion =
    line.includes('x-release-please-version') ||
    (path === MANIFEST && /^ {2}"[^"]+": "/u.test(line)) ||
    (/(?:^|\/)package\.json$/u.test(path) && line.startsWith('  "version": "'));
  return holdsVersion ? line.replace(VERSION, '') : undefined;
}

/** The lines of a file's diff that differ in more than their version. */
function otherLines({ path, removed, added }) {
  const unmatched = (lines, others) => {
    const matches = new Set(others.map((line) => withoutVersion(path, line)));
    return lines.filter((line) => {
      const rest = withoutVersion(path, line);
      return rest === undefined || !matches.has(rest);
    });
  };
  // A release adds an entry to a changelog and changes none that is there.
  const isChangelog = /(?:^|\/)CHANGELOG\.md$/u.test(path);
  return [
    ...unmatched(removed, added).map((line) => `-${line}`),
    ...(isChangelog ? [] : unmatched(added, removed).map((line) => `+${line}`)),
  ];
}

const files = filesOf(readFileSync(0, 'utf8'));

/** The version each manifest line gives its package, by the package's path. */
const versionsIn = (lines) =>
  new Map([...lines.join('\n').matchAll(/^ {2}"([^"]+)": "([^"]+)"/gmu)].map(([, name, version]) => [name, version]));

// A release is a diff that gives a package in the manifest another version.
const manifest = files.find(({ path }) => path === MANIFEST) ?? { removed: [], added: [] };
const versions = versionsIn(manifest.added);
const isRelease = [...versionsIn(manifest.removed)].some(
  ([name, version]) => versions.has(name) && versions.get(name) !== version,
);

if (isRelease) {
  const problems = files.flatMap((file) => {
    const mode = file.newMode ? [`${file.path}: changed its mode`] : [];
    // A file with neither lines nor a mode in the diff is empty or binary.
    if (file.removed.length + file.added.length === 0)
      return file.newMode ? mode : [`${file.path}: changed without a line`];
    const lines = otherLines(file);
    return lines.length > 0 ? [...mode, `${file.path}:`, ...lines] : mode;
  });
  if (problems.length > 0) {
    console.log(
      '::error::This release changes more than versions and changelogs, so it may take out a change main already holds. ' +
        'Rebuild the release pull request before merging it: tools/cli/README.md, under Releasing, has the steps.',
    );
    console.log(problems.join('\n'));
    process.exitCode = 1;
  }
}
