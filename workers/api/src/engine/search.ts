/**
 * Word search over the task_search index (migrations/0025_task_search.sql),
 * which holds one entry for each task. A search finds the entries first and
 * then reads only those tasks, so its cost follows what it finds, not the
 * tasks it looks among.
 */

/** How much a word counts in each column of task_search, in the table's
 * order: most in what names a task, least in its discussion. `scope` says
 * which searches an entry answers, so it counts for nothing. */
const WEIGHTS = Object.freeze({
  scope: 0,
  id: 10,
  title: 10,
  labels: 5,
  description: 3,
  acceptance: 3,
  notes: 1,
  design: 1,
  comments: 1,
});

/** How well an entry matches, lowest first. */
const RANK = `bm25(task_search, ${Object.values(WEIGHTS).join(', ')})`;

const DAY_MS = 24 * 60 * 60 * 1000;
/** The longest window of closed tasks named day by day. A longer one reads every closed match, and the statement's
 * own `closed_at` clause leaves out the older ones. */
const DAYS_NAMED = 100;

/** The scope word of the tasks that are not closed. */
export const OPEN_SCOPE = 'open';

/** The scope words of the closed tasks a search looks among, as the index's view writes them: those closed on each day
 * from `since` to `now`, or with null every closed task. */
export function closedScopes(since: string | null, now: string): readonly string[] {
  if (since === null) return ['closed'];
  const first = Date.parse(since.slice(0, 10));
  // A day past today, so a clock that runs ahead hides no close.
  const days = Math.max(Math.floor((Date.parse(now) - first) / DAY_MS) + 2, 1);
  if (days > DAYS_NAMED) return ['closed'];
  return Array.from({ length: days }, (_, day) => {
    const date = new Date(first + day * DAY_MS).toISOString().slice(0, 10);
    return `closed${date.replaceAll('-', '')}`;
  });
}

/**
 * The full-text query for the tasks that hold every one of `words` and are in
 * one of these `scopes`; null when no word has a letter or a digit, which are
 * all the index holds. A word finds itself and the longer words that start
 * with it, and itself counts more. Each word is quoted, so nothing in it is
 * read as query syntax; one with punctuation, such as `web-a1b2` or
 * `src/app.ts`, finds its parts next to each other.
 */
export function searchQuery(words: readonly string[], scopes: readonly string[]): string | null {
  const wanted = words
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .map((word) => `"${word.replaceAll(/[\0"]/gu, ' ')}"`);
  if (wanted.length === 0) return null;
  const held = wanted.map((word) => `(${word} OR ${word} *)`).join(' AND ');
  return `scope : (${scopes.join(' OR ')}) AND - scope : (${held})`;
}

/**
 * The CTE `found(doc, rank)`: the entries that answer the searchQuery in
 * `param`, each with its task's rowid. `areas` is the condition on `areas`
 * that picks the Areas searched, or null for every Area. The statement still
 * checks each task's own Area and status: the index only narrows what it reads.
 */
export function foundBy(param: string, areas: string | null): string {
  const query =
    areas === null
      ? param
      : `${param} || coalesce((SELECT ' AND scope : (' || group_concat('area' || prefix, ' OR ') || ')' FROM areas WHERE ${areas}), '')`;
  return `found(doc, rank) AS MATERIALIZED (SELECT rowid, ${RANK} FROM task_search WHERE task_search MATCH ${query})`;
}
