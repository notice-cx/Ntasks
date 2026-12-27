/**
 * Word search over the task_search index (migrations/0026_task_search.sql),
 * which holds one entry for each task. A search finds the entries first and
 * then reads only those tasks, so its cost follows what it finds, not the
 * tasks it looks among.
 *
 * The order of the matches comes from each task's own text alone. FTS5's own
 * scores, bm25() and `rank`, weigh a word by how many entries of the whole
 * index hold it, so the order they give would tell a sender which words stand
 * in tasks of Areas they may not read. Use neither.
 */

/** The columns of task_search a search looks in, a step at a time: first what names a task, last its discussion. A
 * match's place is the first step whose columns hold every word, so 0 is the best. */
const STEPS: readonly string[] = Object.freeze([
  'id title',
  'id title labels',
  'id title labels description acceptance',
  'id title labels description acceptance notes design comments',
]);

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
 * The full-text queries for the tasks that hold every one of `words` and are
 * in one of these `scopes`, one for each step of STEPS: each finds the tasks
 * the steps before it do not. Null when no word has a letter or a digit,
 * which are all the index holds. A word finds itself and the longer words
 * that start with it. Each word is quoted, so nothing in it is read as query
 * syntax; one with punctuation, such as `web-a1b2` or `src/app.ts`, finds its
 * parts next to each other.
 */
export function searchQueries(words: readonly string[], scopes: readonly string[]): readonly string[] | null {
  const wanted = words
    .filter((word) => /[\p{L}\p{N}]/u.test(word))
    .map((word) => `"${word.replaceAll(/[\0"]/gu, ' ')}" *`);
  if (wanted.length === 0) return null;
  const held = STEPS.map((columns) => `{${columns}} : (${wanted.join(' AND ')})`);
  return held.map((here, place) => {
    const found = place === 0 ? here : `(${here} NOT ${held[place - 1]!})`;
    return `scope : (${scopes.join(' OR ')}) AND ${found}`;
  });
}

/**
 * The CTEs that end in `found(doc, place)`: each entry that answers the
 * searchQueries in `params`, once, with its task's rowid and its place.
 * `areas` is the condition on `areas` that picks the Areas searched, or null
 * for every Area. The statement still checks each task's own Area and status:
 * the index only narrows what it reads.
 */
export function foundBy(params: readonly string[], areas: string | null): string {
  const within =
    areas === null
      ? "SELECT ''"
      : `SELECT coalesce(' AND scope : (' || group_concat('area' || prefix, ' OR ') || ')', '') FROM areas WHERE ${areas}`;
  const steps = params.map(
    (param, place) =>
      `SELECT rowid, ${place} FROM task_search WHERE task_search MATCH ${param} || (SELECT query FROM within)`,
  );
  return `within(query) AS MATERIALIZED (${within}), found(doc, place) AS MATERIALIZED (${steps.join(' UNION ALL ')})`;
}
