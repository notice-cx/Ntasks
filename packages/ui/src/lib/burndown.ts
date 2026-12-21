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

/** The steps of a scale's top, each times a whole power of ten. */
const STEPS = [1, 2, 3, 4, 5, 6, 8];
/** Finer steps, for the bars, so their busiest day fills more of their height. */
export const FINE_STEPS = [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8];

/**
 * The smallest of `steps` times a whole power of ten that is at least
 * `value`, and at least 1. A step that would make a fraction, such as 1.5, is
 * skipped, so the scale stays in whole numbers.
 */
export function niceCeil(value: number, steps: readonly number[] = STEPS): number {
  let power = 1;
  for (;;) {
    for (const step of steps) if (Number.isInteger(step * power) && step * power >= value) return step * power;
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

/** The value `share` of the way through `sorted`, from 0 to 1, between its two nearest values. */
function quantile(sorted: readonly number[], share: number): number {
  const at = share * (sorted.length - 1);
  const below = Math.floor(at);
  const above = Math.min(below + 1, sorted.length - 1);
  return sorted[below]! + (sorted[above]! - sorted[below]!) * (at - below);
}

/**
 * The top of one side of the bars, in tasks, from each day's total on that
 * side: the tallest, rounded up to one of FINE_STEPS. When that would leave a
 * typical day, the median of the days with a bar on this side, under half
 * the side, it is the 90th percentile rounded up instead, and the few taller
 * bars are cut at the edge.
 */
function sideTop(totals: readonly number[]): number {
  const full = niceCeil(Math.max(0, ...totals), FINE_STEPS);
  const some = totals.filter((total) => total > 0).sort((a, b) => a - b);
  if (some.length === 0 || 2 * quantile(some, 0.5) >= full) return full;
  return Math.min(full, niceCeil(quantile(some, 0.9), FINE_STEPS));
}

/**
 * The tops of the bars' two sides, in tasks: above the middle line from each
 * day's `up` total, below it from its `down` total, each fitted to its own
 * bars (sideTop). Both sides draw the same pixels per task, so a day's
 * created and closed still compare at a glance, and each side's share of the
 * panel follows its top. A side's top is never below a third of the other's,
 * so its share stays at least a quarter and its tick words clear the middle
 * line's.
 */
export function barScale(up: readonly number[], down: readonly number[]): { up: number; down: number } {
  const tops = { up: sideTop(up), down: sideTop(down) };
  const least = Math.max(tops.up, tops.down) / 3;
  return {
    up: niceCeil(Math.max(tops.up, least), FINE_STEPS),
    down: niceCeil(Math.max(tops.down, least), FINE_STEPS),
  };
}

/**
 * The heights in px of one side of a day's stacked bar: each count drawn on
 * a scale where `max` fills `room`, but never shorter than `least`, so a part
 * of one task still shows beside a part of a hundred. A count of none draws
 * nothing. When the parts, `gap` apart, would outgrow `room`, the tallest
 * gives up the difference. `cut` is that part's index when the counts
 * outgrow `max` itself, so the bar is drawn shorter than it is; otherwise
 * null.
 */
export function stackHeights(
  counts: readonly number[],
  { max, room, least, gap }: { max: number; room: number; least: number; gap: number },
): { heights: number[]; cut: number | null } {
  const heights = counts.map((count) => (count > 0 ? Math.max(least, Math.round((count / max) * room)) : 0));
  const shown = heights.filter((height) => height > 0).length;
  const over = heights.reduce((sum, height) => sum + height, 0) + Math.max(0, shown - 1) * gap - room;
  const tallest = heights.indexOf(Math.max(...heights));
  if (over > 0) heights[tallest] = Math.max(least, heights[tallest]! - over);
  const outgrows = counts.reduce((sum, count) => sum + count, 0) > max;
  return { heights, cut: outgrows ? tallest : null };
}

/** How the open count changed over a recorded day: its tasks created and not closed, less its older tasks closed. */
export function dayChange(day: RecordedDay): number {
  return day.created - day.done - day.closedNotDone;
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
