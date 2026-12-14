/**
 * A task's "done when" criteria, read from its acceptance text. Acceptance
 * stays free Markdown; when a person accepts a task as done on their own
 * call, each line or list item of it is one criterion they find met or waive.
 * The Worker records the criteria from this and the web app shows them from
 * it, so both number them the same way.
 */

/** A list item's marker, and a task-list box after it: `- `, `* `, `+ `, `1. ` or `1) `, then `[ ] ` or `[x] `. */
const ITEM = /^\s*(?:[-*+]|\d{1,9}[.)])\s+(?:\[([ xX])\]\s+)?/u;
/** A Markdown heading, which titles criteria and is none itself. */
const HEADING = /^\s{0,3}#{1,6}(?:\s|$)/u;

/** One criterion: its text, and whether its task-list box is ticked (`- [x]`). */
export interface Criterion {
  readonly text: string;
  readonly ticked: boolean;
}

/** Evidence for one unchecked criterion in a task's acceptance. */
export interface AcceptanceCheck {
  readonly criterion: string;
  readonly evidence: string;
}

/**
 * The criteria in `acceptance`, in order: each list item, and each other line
 * that is not blank or a heading. An indented line that is not a list item
 * continues the criterion before it, as a list item wrapped over two lines does.
 */
export function criteriaOf(acceptance: string): Criterion[] {
  return readCriteria(acceptance);
}

function readCriteria(acceptance: string, start?: (number: number, line: number) => void): Criterion[] {
  const criteria: { text: string; ticked: boolean }[] = [];
  for (const [index, line] of acceptance.split(/\r?\n/u).entries()) {
    if (line.trim() === '' || HEADING.test(line)) continue;
    const item = ITEM.exec(line);
    const last = criteria.at(-1);
    if (item === null && /^\s/u.test(line) && last !== undefined) {
      last.text += ` ${line.trim()}`;
      continue;
    }
    const text = (item === null ? line : line.slice(item[0].length)).trim();
    if (text !== '') {
      criteria.push({ text, ticked: item?.[1] === 'x' || item?.[1] === 'X' });
      start?.(criteria.length, index);
    }
  }
  return criteria;
}

/** Outstanding criteria keep the number they had in the task. */
export function outstandingCriteria(acceptance: string): readonly { number: number; text: string }[] {
  return criteriaOf(acceptance)
    .map(({ text, ticked }, index) => ({ text, ticked, number: index + 1 }))
    .filter(({ ticked }) => !ticked);
}

/** Outstanding criteria removed, changed or ticked in an edit, in their old order. */
export function changedOutstandingCriteria(prior: string, next: string): ReturnType<typeof outstandingCriteria> {
  const remaining = new Map<string, number>();
  for (const { text } of outstandingCriteria(next)) remaining.set(text, (remaining.get(text) ?? 0) + 1);
  return outstandingCriteria(prior).filter(({ text }) => {
    const count = remaining.get(text) ?? 0;
    if (count === 0) return true;
    remaining.set(text, count - 1);
    return false;
  });
}

/** Retain the original Markdown and mark only checklist items verified by a close. */
export function verifiedChecklist(acceptance: string): string {
  return acceptance
    .split('\n')
    .map((line) =>
      line.replace(ITEM, (marker, box) =>
        box === ' ' && line.slice(marker.length).trim() ? marker.replace('[ ]', '[x]') : marker,
      ),
    )
    .join('\n');
}

/** Only boxes backed by the invalidated results need to be unchecked on reopen. */
export function reopenChecks(acceptance: string, required: readonly number[]): string {
  const lines = acceptance.split('\n');
  readCriteria(acceptance, (number, line) => {
    if (required.includes(number))
      lines[line] = lines[line]!.replace(ITEM, (marker) => marker.replace(/\[x\]/iu, '[ ]'));
  });
  return lines.join('\n');
}

/** Whether any criterion still needs to be checked before automatic closure. */
export function hasOutstandingAcceptance(acceptance: string): boolean {
  return criteriaOf(acceptance).some((criterion) => !criterion.ticked);
}
