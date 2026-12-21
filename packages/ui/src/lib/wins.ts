/**
 * What the Recent activity page shows of the wins the server reads (docs/api.md,
 * "Wins"): the day each win falls on, in the person's time zone, and the
 * chips that sum each day up.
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

/** `Projects finished` when all `count` are Projects, `epics finished` when none is, and `finished` for both. */
function finishedLabel(count: number, projects: number): string {
  const noun = projects === count ? 'Project' : projects === 0 ? 'epic' : null;
  return noun === null ? 'finished' : `${noun}${count === 1 ? '' : 's'} finished`;
}

/** What a day's chips count: its tasks done and left open, then its wins. */
export type DayStatKind = 'done' | 'open' | 'pullRequests' | 'commits' | 'decided' | 'finished';

/** One chip of a day's summary. */
export interface DayStat {
  readonly kind: DayStatKind;
  readonly count: number;
  /** One or two words after the number. */
  readonly label: string;
  /** The smaller figure inside the chip: how many of the tasks done were created that day, or of the changes are live. */
  readonly part: { readonly count: number; readonly label: string } | null;
  /** The count's whole meaning, for its tooltip and its accessible name. */
  readonly words: string;
}

/**
 * One day of Recent activity as chips, each left out at none: the tasks done,
 * and how many of them were created that day; the new tasks not closed that
 * day; the pull requests merged and the commits merged without one, each with
 * how many are live; the decisions answered; and the Projects and epics
 * finished. The tasks come from the open tasks chart's day, when it was read;
 * the rest from the day's wins. Today's words say `created today` and `still
 * open`. Live counts the merged changes whose delivery has since reached
 * live, whenever it did.
 */
export function dayStats(wins: readonly Win[], tasks: RecordedDay | undefined, today: boolean): DayStat[] {
  const flow = tasks === undefined ? null : dayFlow(tasks);
  const shipped = wins.filter((win) => win.kind === 'shipped');
  const merged = (
    kind: 'pullRequests' | 'commits',
    list: readonly ShippedWin[],
    [one, many]: readonly [string, string],
    [oneWords, manyWords]: readonly [string, string],
  ): DayStat | null => {
    if (list.length === 0) return null;
    const live = list.filter((win) => win.stage === 'live').length;
    return {
      kind,
      count: list.length,
      label: list.length === 1 ? one : many,
      part: live > 0 ? { count: live, label: 'live' } : null,
      words: `${counted(list.length, oneWords, manyWords)}${live > 0 ? `, ${formatInt(live)} of them live` : ''}`,
    };
  };
  const sameDay = tasks?.doneSameDay ?? 0;
  const decided = wins.filter((win) => win.kind === 'decided').length;
  const finished = wins.filter((win) => win.kind === 'finished');
  const projects = finished.filter((win) => win.projectAreaKey !== undefined).length;
  const stats: (DayStat | null)[] = [
    tasks !== undefined && tasks.done > 0
      ? {
          kind: 'done',
          count: tasks.done,
          label: 'done',
          part: sameDay > 0 ? { count: sameDay, label: 'same day' } : null,
          words: `${counted(tasks.done, 'task', 'tasks')} done${
            sameDay > 0 ? `, ${formatInt(sameDay)} of them created ${today ? 'today' : 'that day'}` : ''
          }`,
        }
      : null,
    flow !== null && flow.newOpen > 0
      ? {
          kind: 'open',
          count: flow.newOpen,
          label: today ? 'still open' : 'left open',
          part: null,
          words: `${counted(flow.newOpen, 'new task', 'new tasks')} ${today ? 'still open' : 'not closed that day'}`,
        }
      : null,
    merged(
      'pullRequests',
      shipped.filter((win) => win.pullRequest !== null),
      ['pull request', 'pull requests'],
      ['pull request merged', 'pull requests merged'],
    ),
    merged(
      'commits',
      shipped.filter((win) => win.pullRequest === null),
      ['commit', 'commits'],
      ['commit merged without a pull request', 'commits merged without a pull request'],
    ),
    decided > 0
      ? {
          kind: 'decided',
          count: decided,
          label: decided === 1 ? 'decision' : 'decisions',
          part: null,
          words: counted(decided, 'decision answered', 'decisions answered'),
        }
      : null,
    finished.length > 0
      ? {
          kind: 'finished',
          count: finished.length,
          label: finishedLabel(finished.length, projects),
          part: null,
          words: counted(finished.length, 'Project or epic finished', 'Projects and epics finished'),
        }
      : null,
  ];
  return stats.filter((stat) => stat !== null);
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
