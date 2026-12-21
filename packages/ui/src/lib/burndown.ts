/**
 * What the Recent activity page's open tasks chart draws from the days the
 * server counts (docs/api.md, "Burn-down"): each panel's scale, the days the
 * axis names, how a day's tasks split into new, same-day and older work, and
 * the words for a day and for the change in open tasks.
 */
import type { BurndownDay } from '../api/types';
import { formatInt } from './format';

/** A day Ntasks has a record for: every count is a number. */
export type RecordedDay = { [K in keyof BurndownDay]: NonNullable<BurndownDay[K]> };

export function isRecorded(day: BurndownDay): day is RecordedDay {
  return day.open !== null && day.created !== null && day.done !== null && day.closedNotDone !== null;
}

/** The smallest of 1, 2, 3, 4, 5, 6 and 8 times a whole power of ten that is at least `value`, and at least 1. */
export function niceCeil(value: number): number {
  let power = 1;
  for (;;) {
    for (const step of [1, 2, 3, 4, 5, 6, 8]) if (step * power >= value) return step * power;
    power *= 10;
  }
}

/** The days the axis names: the last, and each one a week before it. */
export function weekTicks(days: readonly BurndownDay[]): number[] {
  const ticks: number[] = [];
  for (let index = days.length - 1; index >= 0; index -= 7) ticks.unshift(index);
  return ticks;
}

/** Whether any recorded day holds a task: open, created or closed. */
export function holdsTasks(days: readonly BurndownDay[]): boolean {
  return days.some((day) => isRecorded(day) && day.open + day.created + day.done + day.closedNotDone > 0);
}

/** How the open count moved from the end of the first recorded day to the last day; null with fewer than two recorded. */
export function openChange(days: readonly BurndownDay[]): { since: string; change: number } | null {
  const first = days.find(isRecorded);
  const last = days.at(-1);
  if (first === undefined || last === undefined || !isRecorded(last) || first === last) return null;
  return { since: first.day, change: last.open - first.open };
}

/**
 * A recorded day's tasks split by whether they moved the open count: those
 * created and not closed by the day's end, those created and closed that day,
 * which never were open at a day's end, and the older ones closed. The solid
 * parts add up to the day's change in open tasks: `newOpen` less `olderDone`
 * and `olderNotDone`. Null when the server sent no same-day counts.
 */
export interface DayFlow {
  readonly newOpen: number;
  readonly sameDay: number;
  readonly olderDone: number;
  readonly olderNotDone: number;
}

export function dayFlow(day: RecordedDay): DayFlow | null {
  const { closedSameDay, doneSameDay } = day;
  if (typeof closedSameDay !== 'number' || typeof doneSameDay !== 'number') return null;
  return {
    newOpen: day.created - closedSameDay,
    sameDay: closedSameDay,
    olderDone: day.done - doneSameDay,
    olderNotDone: day.closedNotDone - (closedSameDay - doneSameDay),
  };
}

/** Whether every recorded day carries the same-day counts, so the chart can split them out. */
export function splitsSameDay(days: readonly BurndownDay[]): boolean {
  return days.every((day) => !isRecorded(day) || dayFlow(day) !== null);
}

/**
 * A recorded day's counts in words, the open count first, a part that is
 * none left out after it: `312 open, 6 new not closed that day, 30 created
 * and closed the same day, 20 older tasks done`. Today's say `still open`
 * and `today`. A day without same-day counts says what was created and
 * closed: `312 open, 14 created, 20 done`.
 */
export function dayParts(day: RecordedDay, today = false): string[] {
  const flow = dayFlow(day);
  const parts =
    flow === null
      ? [
          `${formatInt(day.created)} created`,
          `${formatInt(day.done)} done`,
          day.closedNotDone > 0 ? `${formatInt(day.closedNotDone)} closed, not done` : null,
        ]
      : [
          flow.newOpen > 0 ? `${formatInt(flow.newOpen)} new ${today ? 'still open' : 'not closed that day'}` : null,
          flow.sameDay > 0 ? `${formatInt(flow.sameDay)} created and closed ${today ? 'today' : 'the same day'}` : null,
          flow.olderDone > 0 ? `${formatInt(flow.olderDone)} older ${taskWord(flow.olderDone)} done` : null,
          flow.olderNotDone > 0
            ? `${formatInt(flow.olderNotDone)} older ${taskWord(flow.olderNotDone)} closed, not done`
            : null,
        ];
  return [`${formatInt(day.open)} open`, ...parts.filter((part) => part !== null)];
}

/** `task` for one, `tasks` for any other count. */
export function taskWord(count: number): string {
  return count === 1 ? 'task' : 'tasks';
}

export function dayCounts(day: RecordedDay, today = false): string {
  return dayParts(day, today).join(', ');
}
