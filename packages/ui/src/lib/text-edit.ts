/**
 * An edit of a task's Markdown, made from the words the page showed, so that a
 * save never replaces words its writer has not seen.
 */
import type { LiveTask, TaskEdit } from '../api/types';

/** The task's Markdown fields, each read and edited in place. */
export const TEXT_FIELDS = ['description', 'acceptance', 'design', 'notes'] as const;
export type TextField = (typeof TEXT_FIELDS)[number];

/** The task an edit was made from. A `version` of null is not known: the task is read before the edit is sent. */
export type EditedFrom = Pick<LiveTask, TextField> & { readonly version?: number | null };

/** The texts an edit sets. */
export function textsOf(edit: TaskEdit): Partial<Pick<LiveTask, TextField>> {
  return Object.fromEntries(TEXT_FIELDS.flatMap((field) => (edit[field] === undefined ? [] : [[field, edit[field]]])));
}

/** One line that differs between two texts. */
export interface ChangedLine {
  readonly kind: 'removed' | 'added';
  readonly text: string;
}

/** The most pairs of lines compared to find which ones moved; longer texts show as replaced whole. */
const MOST_PAIRS = 1_000_000;

const normalize = (text: string) => text.replace(/\r\n?/gu, '\n');

/** The lines `after` lost from and gained over `before`, including Markdown paragraph breaks. */
export function changedLines(before: string, after: string): ChangedLine[] {
  const linesOf = (text: string) => (text === '' ? [] : normalize(text).split('\n'));
  const [a, b] = [linesOf(before), linesOf(after)];
  while (a.length > 0 && a[0] === b[0]) {
    a.shift();
    b.shift();
  }
  while (a.length > 0 && a.at(-1) === b.at(-1)) {
    a.pop();
    b.pop();
  }
  const removed = (text: string): ChangedLine => ({ kind: 'removed', text });
  const added = (text: string): ChangedLine => ({ kind: 'added', text });
  if (a.length * b.length > MOST_PAIRS) return [...a.map(removed), ...b.map(added)];
  // common[i][j] is the length of the longest run of lines a from i and b from j share, in order.
  const common = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i -= 1)
    for (let j = b.length - 1; j >= 0; j -= 1)
      common[i]![j] = a[i] === b[j] ? common[i + 1]![j + 1]! + 1 : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  const lines: ChangedLine[] = [];
  let [i, j] = [0, 0];
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i += 1;
      j += 1;
    } else if (j === b.length || (i < a.length && common[i + 1]![j]! >= common[i]![j + 1]!)) {
      lines.push(removed(a[i]!));
      i += 1;
    } else {
      lines.push(added(b[j]!));
      j += 1;
    }
  }
  return lines;
}

/** Only line ending conventions are interchangeable. Two trailing spaces can insert a Markdown line break. */
export function sameText(one: string | undefined, other: string | undefined): boolean {
  return one === other || normalize(one ?? '') === normalize(other ?? '');
}

/** Whether a text `edit` replaces is no longer as `from` had it, and is not already as the edit leaves it. */
export function overtaken(edit: TaskEdit, from: EditedFrom, now: Pick<LiveTask, TextField>): boolean {
  return TEXT_FIELDS.some(
    (field) => edit[field] !== undefined && !sameText(now[field], from[field]) && !sameText(now[field], edit[field]),
  );
}

/** A text the edit replaces changed after its writer read it, so nothing was saved. */
export class TextChanged extends Error {
  override name = 'TextChanged';
}
