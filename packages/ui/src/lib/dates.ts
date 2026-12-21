/**
 * Every date the pages show, in the person's own time zone: the one place
 * that turns an instant into a day and a day into words. The zone is the
 * browser's unless the app is given another (`TimeZoneProvider`). A day is
 * written `YYYY-MM-DD`; its words never depend on the zone, so they are
 * drawn as UTC from the day's own midnight.
 */
import { addDays, zoneDays, type ZoneDays } from '@ntasks/domain';
import { createContext, createElement, useContext, type ReactNode } from 'react';

export { addDays };

/** Each zone's days, built once: a page shows one person's zone. */
const zones = new Map<string, ZoneDays>();
function daysOf(zone: string): ZoneDays {
  let days = zones.get(zone);
  if (days === undefined) {
    days = zoneDays(zone);
    zones.set(zone, days);
  }
  return days;
}

/** The day instant `ms` falls on in `zone`, as `YYYY-MM-DD`. */
export function dayIn(ms: number, zone: string): string {
  return daysOf(zone).dayIn(ms);
}

const DAY_MS = 86_400_000;

/** Each zone's full wall clock, built once. */
const wallClocks = new Map<string, Intl.DateTimeFormat>();

/** How far the clocks of `zone` run ahead of UTC at instant `ms`, in milliseconds; negative west of UTC. */
function offsetAt(ms: number, zone: string): number {
  let clock = wallClocks.get(zone);
  if (clock === undefined) {
    clock = new Intl.DateTimeFormat('en-US', {
      timeZone: zone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    wallClocks.set(zone, clock);
  }
  const part = Object.fromEntries(clock.formatToParts(ms).map(({ type, value }) => [type, Number(value)]));
  const wall = Date.UTC(part.year!, part.month! - 1, part.day!, part.hour!, part.minute!, part.second!);
  return wall - Math.floor(ms / 1000) * 1000;
}

/**
 * The instant the clocks of `zone` show `minutes` past midnight on `day`. On
 * a day the clocks change, a time they show twice is its first showing, and a
 * time they skip is read by the clock before the change, so it falls that
 * much after it: 2:30 on the night New York's clocks skip to 3:00 is 3:30.
 */
export function zonedTime(day: string, minutes: number, zone: string): number {
  const [year, month, date] = day.split('-').map(Number);
  const wall = Date.UTC(year!, month! - 1, date!, 0, minutes);
  // No zone changes its clocks twice within two days, so the offsets a day either side are the only candidates.
  const before = offsetAt(wall - DAY_MS, zone);
  const fits = [before, offsetAt(wall + DAY_MS, zone)]
    .map((offset) => ({ offset, at: wall - offset }))
    .filter(({ offset, at }) => offsetAt(at, zone) === offset)
    .map(({ at }) => at);
  return fits.length > 0 ? Math.min(...fits) : wall - before;
}

/** The browser's time zone, such as America/Los_Angeles; UTC when it names none. */
export function browserTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

const TimeZone = createContext<string | null>(null);

/** Sets the time zone the pages under it show dates in. */
export function TimeZoneProvider({ zone, children }: { zone: string; children: ReactNode }) {
  return createElement(TimeZone.Provider, { value: zone }, children);
}

/** The time zone dates are shown in: the one set above, else the browser's. */
export function useTimeZone(): string {
  return useContext(TimeZone) ?? browserTimeZone();
}

/** The time zone set above, or null where none is. */
export function useGivenTimeZone(): string | null {
  return useContext(TimeZone);
}

/** Every time zone this browser knows, by IANA name, for a person to choose from. Browsers list the
 * places' zones without UTC itself, which is offered too. */
export function timeZoneNames(): readonly string[] {
  const known = (Intl as { supportedValuesOf?: (key: 'timeZone') => string[] }).supportedValuesOf?.('timeZone') ?? [];
  return [...new Set([...(known.length > 0 ? known : [browserTimeZone()]), 'UTC'])];
}

/** The day `addDays` days after the one `nowMs` falls on in `zone`: today, tomorrow, in a week. */
export function dayFrom(nowMs: number, zone: string, add = 0): string {
  return addDays(dayIn(nowMs, zone), add);
}

const SHORT = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const SHORT_YEAR = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const LONG = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
const LONG_YEAR = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});
const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });

/** A day's own midnight as an instant, for its words; NaN when it is no day. */
const midnightOf = (day: string) =>
  /^\d{4}-\d{2}-\d{2}$/u.test(day) ? Date.parse(`${day}T00:00:00.000Z`) : Number.NaN;

/** A day as `Nov 6`, with the year when it is not this year's in `zone`. */
export function calendarDay(day: string, nowMs: number, zone: string): string {
  const at = midnightOf(day);
  if (Number.isNaN(at)) return day;
  return day.slice(0, 4) === dayIn(nowMs, zone).slice(0, 4) ? SHORT.format(at) : SHORT_YEAR.format(at);
}

/** Each zone's clock time, built once. */
const clocks = new Map<string, Intl.DateTimeFormat>();

/** The time the clocks of `zone` show at instant `ms`, as `9:00 AM`. */
export function clockTime(ms: number, zone: string): string {
  let clock = clocks.get(zone);
  if (clock === undefined) {
    clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: zone });
    clocks.set(zone, clock);
  }
  return clock.format(ms);
}

/** An instant as `Nov 13, 9:00 AM` in `zone`, with the year when it is not this year's there. */
export function calendarTime(at: string, nowMs: number, zone: string): string {
  const ms = Date.parse(at);
  if (Number.isNaN(ms)) return at;
  return `${calendarDay(dayIn(ms, zone), nowMs, zone)}, ${clockTime(ms, zone)}`;
}

/** A day as `Tue, Nov 10`, or with `withYear` `Tue, Nov 10, 2026`. */
export function dayLabel(day: string, withYear = false): string {
  const at = midnightOf(day);
  return Number.isNaN(at) ? day : (withYear ? LONG_YEAR : LONG).format(at);
}

/** A day's weekday, 0 for Sunday to 6 for Saturday. */
export function weekdayOf(day: string): number {
  return new Date(midnightOf(day)).getUTCDay();
}

/** A day as its weekday and date, `Tue 10`. */
export function weekdayDay(day: string): string {
  const at = midnightOf(day);
  return Number.isNaN(at) ? day : `${WEEKDAY.format(at)} ${Number(day.slice(8))}`;
}
