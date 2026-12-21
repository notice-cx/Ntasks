/**
 * What the Recent activity page shows of the wins the server reads (docs/api.md,
 * "Wins"): the day each win falls on, in the person's time zone, and the
 * words for each day.
 */
import type { ShippedWin, Win, WinsPage } from '../api/types';
import { dayFlow, type RecordedDay } from './burndown';
import { dayIn } from './dates';
import { formatInt } from './format';

/** The wins of each day in `zone` that has any, newest day first, each day's newest win first. */
export function winsByDay<T extends Pick<Win, 'at'>>(wins: readonly T[], zone: string): { day: string; wins: T[] }[] {
  const days = new Map<string, T[]>();
  for (const win of wins) {
    const day = dayIn(Date.parse(win.at), zone);
    const list = days.get(day);
    if (list) list.push(win);
    else days.set(day, [win]);
  }
  return [...days]
    .sort(([a], [b]) => b.localeCompare(a))
    .map(([day, list]) => ({ day, wins: [...list].sort((a, b) => b.at.localeCompare(a.at)) }));
}

/** `1 task` or `2 tasks`, with the number formatted. */
function counted(count: number, one: string, many: string): string {
  return `${formatInt(count)} ${count === 1 ? one : many}`;
}

/**
 * One day of Recent activity in a line, each part left out at none:
 * `18 tasks done (12 of them created that day) · 6 new tasks not closed that
 * day · 4 pull requests merged (3 live)`. The tasks come from the open tasks
 * chart's day, when it was read; the rest from the day's wins. Today's line
 * says `created today` and `still open`. Live counts the merged changes whose
 * delivery has since reached live, whenever it did.
 */
export function daySummary(wins: readonly Win[], tasks: RecordedDay | undefined, today: boolean): string {
  const flow = tasks === undefined ? null : dayFlow(tasks);
  const shipped = wins.filter((win) => win.kind === 'shipped');
  const merged = (list: readonly ShippedWin[], one: string, many: string) => {
    if (list.length === 0) return null;
    const live = list.filter((win) => win.stage === 'live').length;
    return `${counted(list.length, one, many)}${live > 0 ? ` (${formatInt(live)} live)` : ''}`;
  };
  const sameDay = tasks?.doneSameDay ?? 0;
  const decided = wins.filter((win) => win.kind === 'decided').length;
  const finished = wins.filter((win) => win.kind === 'finished').length;
  return [
    tasks !== undefined && tasks.done > 0
      ? `${counted(tasks.done, 'task', 'tasks')} done${
          sameDay > 0 ? ` (${formatInt(sameDay)} of them created ${today ? 'today' : 'that day'})` : ''
        }`
      : null,
    flow !== null && flow.newOpen > 0
      ? `${counted(flow.newOpen, 'new task', 'new tasks')} ${today ? 'still open' : 'not closed that day'}`
      : null,
    merged(
      shipped.filter((win) => win.pullRequest !== null),
      'pull request merged',
      'pull requests merged',
    ),
    merged(
      shipped.filter((win) => win.pullRequest === null),
      'commit merged without a pull request',
      'commits merged without a pull request',
    ),
    decided > 0 ? counted(decided, 'decision answered', 'decisions answered') : null,
    finished > 0 ? counted(finished, 'Project or epic finished', 'Projects and epics finished') : null,
  ]
    .filter((part) => part !== null)
    .join(' · ');
}

/** How many of these changes merged with a pull request, and how many with only a commit. */
export function mergedBy(wins: readonly Win[]): { pullRequests: number; commits: number } {
  const shipped = wins.filter((win) => win.kind === 'shipped');
  const pullRequests = shipped.filter((win) => win.pullRequest !== null).length;
  return { pullRequests, commits: shipped.length - pullRequests };
}

/** A pull request's number from its URL, as `#42`, or its kind when the URL names none. */
export function pullRequestLabel(url: string): string {
  const number = /\/pull\/(\d+)/u.exec(url)?.[1];
  return number === undefined ? 'Pull request' : `#${number}`;
}

/** The first day a change shipped among these pages, when no change shipped before them. */
export function firstShipped(pages: readonly WinsPage[]): string | null {
  const oldest = pages.at(-1);
  if (oldest === undefined || oldest.shippedBefore) return null;
  const days = pages.flatMap((page) => page.days).filter((day) => day.shipped > 0);
  return days.map((day) => day.day).sort()[0] ?? null;
}
