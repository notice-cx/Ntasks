/**
 * The times a person can set a request aside until, in their own time zone,
 * and the words for when it comes back (docs/concepts.md#review-later).
 */
import { addDays, clockTime, dayIn, dayLabel, weekdayOf, zonedTime } from './dates';

const HOUR_MS = 3_600_000;

/** The hour the evening and morning choices bring a request back at, by the person's clock. */
const EVENING_HOUR = 18;
const MORNING_HOUR = 9;

/** The furthest ahead a request can be set aside, as the server allows: 366 days. */
export const REVIEW_LATER_DAYS = 366;

export interface LaterChoice {
  readonly label: string;
  /** When the request comes back, as UTC ISO 8601 text. */
  readonly at: string;
}

/** This evening while there is an hour of the day left before it, tomorrow morning, and next Monday morning. */
export function laterChoices(nowMs: number, zone: string): readonly LaterChoice[] {
  const today = dayIn(nowMs, zone);
  const choices: LaterChoice[] = [];
  const evening = zonedTime(today, EVENING_HOUR * 60, zone);
  if (evening - nowMs >= HOUR_MS) choices.push({ label: 'This evening', at: new Date(evening).toISOString() });
  choices.push({
    label: 'Tomorrow morning',
    at: new Date(zonedTime(addDays(today, 1), MORNING_HOUR * 60, zone)).toISOString(),
  });
  // Next Monday is 1 to 7 days ahead.
  const monday = addDays(today, (8 - weekdayOf(today)) % 7 || 7);
  choices.push({ label: 'Next week', at: new Date(zonedTime(monday, MORNING_HOUR * 60, zone)).toISOString() });
  return choices;
}

/** A time a person typed, `YYYY-MM-DDTHH:MM` by their clock, as UTC ISO 8601 text; null for anything else. */
export function typedTime(value: string, zone: string): string | null {
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/u.exec(value);
  if (match === null) return null;
  const [, day, hours, minutes] = match;
  const at = zonedTime(day!, Number(hours) * 60 + Number(minutes), zone);
  return Number.isNaN(at) ? null : new Date(at).toISOString();
}

/** When a request comes back, in words: `today at 6:00 PM`, `tomorrow at 9:00 AM`, `Mon, Dec 28 at 9:00 AM`. */
export function backLabel(until: string, nowMs: number, zone: string): string {
  const ms = Date.parse(until);
  const time = clockTime(ms, zone);
  const day = dayIn(ms, zone);
  const today = dayIn(nowMs, zone);
  if (day === today) return `today at ${time}`;
  if (day === addDays(today, 1)) return `tomorrow at ${time}`;
  return `${dayLabel(day, day.slice(0, 4) !== today.slice(0, 4))} at ${time}`;
}
