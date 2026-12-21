import { ArrowDown, ArrowUp } from 'lucide-react';
import { useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { BurndownDay, BurndownPage } from '../api/types';
import {
  dayChange,
  dayFlow,
  dayParts,
  FINE_STEPS,
  holdsTasks,
  isRecorded,
  niceCeil,
  splitsSameDay,
  stackHeights,
  weekTicks,
  type RecordedDay,
} from '../lib/burndown';
import { calendarDay, dayLabel } from '../lib/dates';
import { formatInt } from '../lib/format';
import { cn } from '../lib/utils';
import { StatChip } from './ui/stat-chip';

/** The open tasks panel's height, in px. */
const LINE_HEIGHT = 112;
/** Each half of the created and closed panel, in px: created above its middle line, closed below. */
const FLOW_HALF = 64;
/** The shortest a part of a bar that holds any task is drawn, in px, and the space between two parts. */
const LEAST_PART = 4;
const PART_GAP = 1;
/** The space between the two panels, in px: room for the tick words that sit centred on each panel's edge. */
const PANEL_GAP = 20;
/** The fewest days a not-recorded stretch spans before it carries its words; a shorter one says them on hover. */
const GAP_LABEL_DAYS = 8;

/** One kind of bar: its short words in the key and the readout, its whole words in the table, and how it is drawn. */
interface BarKind {
  readonly label: string;
  readonly words: string;
  /** The bar's classes. */
  readonly bar: string;
  /** The key's and the readout's mark, when it differs from a square of the bar. */
  readonly mark?: string;
  readonly count: (day: RecordedDay) => number;
}

// The chart draws SPLIT only when every recorded day carries the same-day counts (splitsSameDay).
const flow = (day: RecordedDay) => dayFlow(day)!;
/**
 * The bars of a day whose same-day work is counted: above the middle line the
 * new tasks not closed that day, then, hollow, those created and closed that
 * day; below it the older tasks closed. The solid bars add up to the day's
 * change in open tasks.
 */
const SPLIT: { readonly up: readonly BarKind[]; readonly down: readonly BarKind[] } = {
  up: [
    { label: 'New', words: 'New, not closed that day', bar: 'bg-ink-3', count: (day) => flow(day).newOpen },
    {
      label: 'Same day',
      words: 'Created and closed the same day',
      bar: 'border border-ink-3',
      mark: 'size-2.25 rounded-xs border border-ink-3',
      count: (day) => flow(day).sameDay,
    },
  ],
  down: [
    { label: 'Older done', words: 'Older tasks done', bar: 'bg-done', count: (day) => flow(day).olderDone },
    {
      label: 'Closed, not done',
      words: 'Older tasks closed, not done',
      bar: 'bg-ink-3/60',
      count: (day) => flow(day).olderNotDone,
    },
  ],
};
/** The bars of a server that sends no same-day counts: created above, closed below. */
const WHOLE: typeof SPLIT = {
  up: [{ label: 'Created', words: 'Created', bar: 'bg-ink-3', count: (day) => day.created }],
  down: [
    { label: 'Done', words: 'Done', bar: 'bg-done', count: (day) => day.done },
    { label: 'Closed, not done', words: 'Closed, not done', bar: 'bg-ink-3/60', count: (day) => day.closedNotDone },
  ],
};
/** The key's mark for the open line. */
const OPEN_MARK = 'h-0.5 w-3 rounded-full bg-ink';
/** A kind's mark in the key and the readout. */
const markOf = (kind: BarKind) => kind.mark ?? cn('size-2.25 rounded-xs', kind.bar);

/**
 * The open tasks of the last eight weeks: a line of the tasks open at each
 * day's end, over each day's tasks that moved it (above a middle line, the new
 * tasks not closed that day; below it, the older tasks closed, done in green)
 * and, hollow above the new ones, the tasks created and closed the same day,
 * which never were open at a day's end. Under the dates, a readout points at
 * one day and shows its counts as chips: today, or the day pointed at,
 * tapped, or stepped to with the arrow keys. A day nothing was recorded by is
 * a band in Surface that says Not recorded; it is never drawn as zero.
 * `titleId` names the heading the chart sits under.
 */
export function BurndownChart({
  page,
  nowMs,
  zone,
  titleId,
}: {
  page: BurndownPage;
  nowMs: number;
  zone: string;
  titleId: string;
}) {
  const days = page.days;
  const n = days.length;
  const [pointed, setPointed] = useState<number | null>(null);
  const first = days.findIndex(isRecorded);

  if (first === -1 || !holdsTasks(days)) {
    return (
      <p className="m-0 py-2 text-meta text-ink-3" data-burndown="" data-burndown-empty="">
        No tasks in the last 8 weeks
      </p>
    );
  }

  const bars = splitsSameDay(days) ? SPLIT : WHOLE;
  const recorded = days.filter(isRecorded);
  const openMax = 2 * niceCeil(Math.max(...recorded.map((day) => day.open)) / 2);
  const total = (kinds: readonly BarKind[], day: RecordedDay) => kinds.reduce((sum, kind) => sum + kind.count(day), 0);
  const flowMax = niceCeil(
    Math.max(...recorded.map((day) => Math.max(total(bars.up, day), total(bars.down, day)))),
    FINE_STEPS,
  );
  const x = (index: number) => `${((index + 0.5) / n) * 100}%`;
  const y = (open: number) => (1 - open / openMax) * 100;
  const points = days.flatMap((day, index) => (isRecorded(day) ? [`${index + 0.5},${y(day.open)}`] : []));
  const at = pointed ?? n - 1;
  const heights = (kinds: readonly BarKind[], day: RecordedDay) =>
    stackHeights(
      kinds.map((kind) => kind.count(day)),
      { max: flowMax, room: FLOW_HALF, least: LEAST_PART, gap: PART_GAP },
    );

  function pointAt(event: PointerEvent<HTMLDivElement>) {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return;
    setPointed(Math.min(n - 1, Math.max(0, Math.floor(((event.clientX - box.left) / box.width) * n))));
  }
  function step(event: KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, (at: number) => number> = {
      ArrowLeft: (at) => at - 1,
      ArrowRight: (at) => at + 1,
      Home: () => 0,
      End: () => n - 1,
    };
    const move = moves[event.key];
    if (move === undefined) return;
    event.preventDefault();
    setPointed((at) => Math.min(n - 1, Math.max(0, move(at ?? n - 1))));
  }

  return (
    <div className="flex flex-col gap-3" data-burndown="">
      <Legend bars={bars} />
      <div className="flex">
        <div aria-hidden className="nums relative w-10 shrink-0 text-meta text-ink-3 max-sm:w-8">
          <div className="relative" style={{ height: LINE_HEIGHT }}>
            <Tick at={0}>{formatInt(openMax)}</Tick>
            <Tick at={50}>{formatInt(openMax / 2)}</Tick>
            <Tick at={100}>0</Tick>
          </div>
          <div className="relative" style={{ marginTop: PANEL_GAP, height: 2 * FLOW_HALF + 1 }}>
            <Tick at={0}>{`+${formatInt(flowMax)}`}</Tick>
            <Tick at={50}>0</Tick>
            <Tick at={100}>{`−${formatInt(flowMax)}`}</Tick>
          </div>
        </div>
        <div
          role="group"
          aria-labelledby={titleId}
          tabIndex={0}
          className="relative min-w-0 flex-1 touch-pan-y rounded-xs outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          onPointerMove={pointAt}
          onPointerDown={pointAt}
          // A finger leaves when it lifts: the day it tapped stays until a tap elsewhere takes focus away.
          onPointerLeave={(event) => {
            if (event.pointerType === 'mouse') setPointed(null);
          }}
          onKeyDown={step}
          onBlur={() => setPointed(null)}
          data-burndown-plot=""
        >
          {/* Behind the marks: the days not recorded, and the day pointed at. */}
          <div
            aria-hidden
            className="pointer-events-none absolute inset-x-0 top-0"
            style={{ height: LINE_HEIGHT + PANEL_GAP + 2 * FLOW_HALF + 1 }}
          >
            {first > 0 ? (
              <div
                className="absolute inset-y-0 left-0 flex items-center justify-center bg-surface"
                style={{ width: `${(first / n) * 100}%` }}
                data-burndown-gap={first}
              >
                {first >= GAP_LABEL_DAYS ? <span className="text-meta text-ink-3">Not recorded</span> : null}
              </div>
            ) : null}
            {pointed !== null ? (
              <div
                className="absolute inset-y-0 bg-hover"
                style={{ left: `${(pointed / n) * 100}%`, width: `${100 / n}%` }}
              />
            ) : null}
          </div>
          <div aria-hidden className="relative" style={{ height: LINE_HEIGHT }}>
            {[0, 50, 100].map((at) => (
              <div key={at} className="absolute inset-x-0 border-t border-border" style={{ top: `${at}%` }} />
            ))}
            <svg
              className="absolute inset-0 size-full overflow-visible text-ink"
              viewBox={`0 0 ${n} 100`}
              preserveAspectRatio="none"
            >
              <polygon
                points={`${first + 0.5},100 ${points.join(' ')} ${n - 0.5},100`}
                fill="currentColor"
                fillOpacity={0.08}
              />
              <polyline
                points={points.join(' ')}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            {isRecorded(days[at]!) ? (
              <span
                className="absolute size-2 -translate-1/2 rounded-full bg-ink ring-2 ring-background"
                style={{ left: x(at), top: `${y(days[at]!.open!)}%` }}
                data-burndown-dot=""
              />
            ) : null}
          </div>
          <div aria-hidden className="relative flex" style={{ marginTop: PANEL_GAP, height: 2 * FLOW_HALF + 1 }}>
            <div className="absolute inset-x-0 h-px bg-border-strong" style={{ top: FLOW_HALF }} />
            {days.map((day) => (
              <div key={day.day} className="relative flex-1" data-burndown-day={day.day}>
                {isRecorded(day) ? <Flow day={day} bars={bars} heights={heights} /> : null}
              </div>
            ))}
          </div>
          <div aria-hidden className="relative mt-1.5 h-4 text-meta text-ink-3">
            {weekTicks(days).map((index, k, all) => (
              <span
                key={index}
                className={cn(
                  'absolute whitespace-nowrap',
                  index === n - 1 ? 'right-0' : '-translate-x-1/2',
                  (all.length - 1 - k) % 2 === 1 && 'max-sm:hidden',
                )}
                style={index === n - 1 ? undefined : { left: x(index) }}
              >
                {calendarDay(days[index]!.day, nowMs, zone)}
              </span>
            ))}
          </div>
          <Readout days={days} at={at} bars={bars} x={x} />
        </div>
      </div>
      <BurndownTable days={days} bars={bars} />
    </div>
  );
}

/** A tick's words in the gutter, centred on its line, `at` percent down. */
function Tick({ at, children }: { at: number; children: string }) {
  return (
    <span className="absolute right-2 -translate-y-1/2 whitespace-nowrap max-sm:right-1.5" style={{ top: `${at}%` }}>
      {children}
    </span>
  );
}

/** One day's bars: each kind above the middle line stacked up from it, each kind below stacked down, PART_GAP apart. */
function Flow({
  day,
  bars,
  heights,
}: {
  day: RecordedDay;
  bars: typeof SPLIT;
  heights: (kinds: readonly BarKind[], day: RecordedDay) => number[];
}) {
  const bar = 'absolute inset-x-[20%] max-sm:inset-x-[10%]';
  const stack = (kinds: readonly BarKind[]) => {
    const sizes = heights(kinds, day);
    let offset = 0;
    return kinds.flatMap((kind, index) => {
      const size = sizes[index]!;
      if (size === 0) return [];
      const at = offset;
      offset += size + PART_GAP;
      return [{ kind, size, at }];
    });
  };
  const up = stack(bars.up);
  const down = stack(bars.down);
  return (
    <>
      {up.map(({ kind, size, at }, index) => (
        <span
          key={kind.label}
          className={cn(bar, kind.bar, index === up.length - 1 && 'rounded-t-[2px]')}
          style={{ bottom: FLOW_HALF + 1 + at, height: size }}
          data-burndown-part={kind.label}
        />
      ))}
      {down.map(({ kind, size, at }, index) => (
        <span
          key={kind.label}
          className={cn(bar, kind.bar, index === down.length - 1 && 'rounded-b-[2px]')}
          style={{ top: FLOW_HALF + 1 + at, height: size }}
          data-burndown-part={kind.label}
        />
      ))}
    </>
  );
}

/**
 * The counts of the day at `at`, under the dates: a caret under its bar, then
 * the day, its open count with how it moved, and a chip for each kind of bar
 * that holds a task, each with the bar's mark. The row slides with the day and
 * stays inside the chart: at the first day its left edge is the chart's, at
 * the last its right edge. A screen reader hears the same counts in words.
 */
function Readout({
  days,
  at,
  bars,
  x,
}: {
  days: readonly BurndownDay[];
  at: number;
  bars: typeof SPLIT;
  x: (index: number) => string;
}) {
  const day = days[at]!;
  const today = at === days.length - 1;
  const name = today ? 'Today' : dayLabel(day.day);
  const share = (at / Math.max(1, days.length - 1)) * 100;
  const change = isRecorded(day) ? dayChange(day) : 0;
  const Arrow = change < 0 ? ArrowDown : ArrowUp;
  return (
    <>
      <p className="sr-only" aria-live="polite" data-burndown-readout="">
        {`${name}: ${isRecorded(day) ? dayParts(day, today).join(', ') : 'Not recorded'}`}
      </p>
      <div aria-hidden className="relative mt-1 pt-2.5" data-burndown-card={day.day}>
        <span
          className="absolute top-0 size-0 -translate-x-1/2 border-x-[5px] border-b-[6px] border-x-transparent border-b-border-strong"
          style={{ left: x(at) }}
        />
        <div
          className="relative flex w-fit max-w-full flex-wrap items-center gap-1.5"
          style={{ left: `${share}%`, translate: `-${share}% 0` }}
        >
          <span className="pe-0.5 text-label font-medium whitespace-nowrap text-ink">{name}</span>
          {isRecorded(day) ? (
            <>
              <StatChip
                icon={<span className={cn('block', OPEN_MARK)} />}
                count={day.open}
                label="open"
                part={change === 0 ? null : { count: Math.abs(change), label: '', icon: <Arrow size={12} /> }}
                kind="open"
              />
              {[...bars.up, ...bars.down].map((kind) =>
                kind.count(day) > 0 ? (
                  <StatChip
                    key={kind.label}
                    icon={<span className={cn('block shrink-0', markOf(kind))} />}
                    count={kind.count(day)}
                    label={kind.label.toLowerCase()}
                    kind={kind.label}
                  />
                ) : null,
              )}
            </>
          ) : (
            <span className="text-meta text-ink-3">Not recorded</span>
          )}
        </div>
      </div>
    </>
  );
}

/** The key: the open line and each kind of bar, in a short word or two. */
function Legend({ bars }: { bars: typeof SPLIT }) {
  const items = [
    { label: 'Open', mark: OPEN_MARK },
    ...[...bars.up, ...bars.down].map((kind) => ({ label: kind.label, mark: markOf(kind) })),
  ];
  return (
    <ul className="m-0 flex list-none flex-wrap items-center gap-x-3 gap-y-1 p-0 text-meta text-ink-2" aria-label="Key">
      {items.map((item) => (
        <li key={item.label} className="inline-flex items-center gap-1.5 whitespace-nowrap">
          <span aria-hidden className={cn('shrink-0', item.mark)} />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

/**
 * Every day's counts as a table, for a screen reader: the chart's values without pointing at them.
 * The wrapper is what hides it: a table grows to fit its cells whatever width it is given, so a
 * hidden table on its own widens the page on a phone.
 */
function BurndownTable({ days, bars }: { days: readonly BurndownDay[]; bars: typeof SPLIT }) {
  const kinds = [...bars.up, ...bars.down];
  return (
    <div className="sr-only">
      <table data-burndown-table="">
        <caption>Open tasks by day, last 8 weeks</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Open</th>
            {kinds.map((kind) => (
              <th key={kind.label} scope="col">
                {kind.words}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {days.map((day) => (
            <tr key={day.day}>
              <th scope="row">{dayLabel(day.day)}</th>
              {isRecorded(day) ? (
                <>
                  <td>{formatInt(day.open)}</td>
                  {kinds.map((kind) => (
                    <td key={kind.label}>{formatInt(kind.count(day))}</td>
                  ))}
                </>
              ) : (
                <td colSpan={1 + kinds.length}>Not recorded</td>
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
