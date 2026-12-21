import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TasksApi } from '@/api/client';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureSeed } from '@/api/fixture-data';
import type { BurndownDay, BurndownPage } from '@/api/types';
import {
  barScale,
  dayChange,
  dayCounts,
  dayFlow,
  dayParts,
  FINE_STEPS,
  isRecorded,
  niceCeil,
  openChange,
  splitsSameDay,
  stackHeights,
  taskWord,
  weekTicks,
} from '@/lib/burndown';
import { dayLabel } from '@/lib/dates';
import { formatInt } from '@/lib/format';
import { renderApp } from './render';

const day = (date: string, open: number | null, created = 0, done = 0, closedNotDone = 0): BurndownDay =>
  open === null
    ? { day: date, open: null, created: null, done: null, closedNotDone: null }
    : { day: date, open, created, done, closedNotDone };

describe('the scale and words of the burn-down', () => {
  it('rounds a scale up to a whole 1, 2, 3, 4, 5, 6 or 8 times a power of ten', () => {
    expect([0, 1, 7, 9, 13, 26, 52, 312, 1_450].map((value) => niceCeil(value))).toEqual([
      1, 1, 8, 10, 20, 30, 60, 400, 2_000,
    ]);
    // The bars' finer steps stay whole: 1.5 and 2.5 count from 15 and 25.
    expect([1.2, 2.2, 12, 22, 120, 1_450].map((value) => niceCeil(value, FINE_STEPS))).toEqual([
      2, 3, 15, 25, 150, 1_500,
    ]);
  });

  it('names each week back from the last day, and the change since the first recorded day', () => {
    const days = Array.from({ length: 56 }, (_, i) => day(`d${i}`, i < 10 ? null : 60 - i));
    expect(weekTicks(days)).toEqual([6, 13, 20, 27, 34, 41, 48, 55]);
    expect(openChange(days)).toEqual({ since: 'd10', change: -45 });
    expect(openChange([day('a', null), day('b', 3)])).toBeNull();
    expect(dayCounts({ day: 'a', open: 312, created: 14, done: 20, closedNotDone: 0 })).toBe(
      '312 open, 14 created, 20 done',
    );
    expect(dayCounts({ day: 'a', open: 1_204, created: 1, done: 0, closedNotDone: 2 })).toBe(
      '1,204 open, 1 created, 0 done, 2 closed, not done',
    );
  });

  it('splits a day into new work left open, work created and closed that day, and older work closed', () => {
    // 36 created, 30 of them closed that day, 12 of those as done; 20 done and 20 closed some other way in all.
    const busy = { day: 'a', open: 312, created: 36, done: 20, closedNotDone: 20, closedSameDay: 30, doneSameDay: 12 };
    expect(dayFlow(busy)).toEqual({ newOpen: 6, sameDay: 30, olderDone: 8, olderNotDone: 2 });
    expect(dayCounts(busy)).toBe(
      '312 open, 6 new not closed that day, 30 created and closed the same day, 8 older tasks done, 2 older tasks closed, not done',
    );
    expect(dayParts(busy, true).slice(1)).toEqual([
      '6 new still open',
      '30 created and closed today',
      '8 older tasks done',
      '2 older tasks closed, not done',
    ]);
    expect(dayCounts({ ...busy, created: 0, done: 0, closedNotDone: 0, closedSameDay: 0, doneSameDay: 0 })).toBe(
      '312 open',
    );
    // One older task of each kind is one task, not tasks.
    const quiet = { day: 'a', open: 1, created: 1, done: 1, closedNotDone: 1, closedSameDay: 0, doneSameDay: 0 };
    expect(dayCounts(quiet)).toBe(
      '1 open, 1 new not closed that day, 1 older task done, 1 older task closed, not done',
    );
    expect([0, 1, 2].map(taskWord)).toEqual(['tasks', 'task', 'tasks']);
    // A server that sends no same-day counts draws the chart as before.
    expect(dayFlow({ day: 'a', open: 1, created: 1, done: 0, closedNotDone: 0 })).toBeNull();
    expect(splitsSameDay([day('a', null), { ...day('b', 1), closedSameDay: 0, doneSameDay: 0 }])).toBe(true);
    expect(splitsSameDay([day('a', 1)])).toBe(false);
    // The open count moves by the new tasks left open, less the older ones closed.
    expect(dayChange(busy)).toBe(6 - 8 - 2);
    expect(dayChange({ day: 'a', open: 1_204, created: 1, done: 0, closedNotDone: 2 })).toBe(-1);
  });

  it('draws every part of a stack that holds a task, however small beside the rest', () => {
    const scale = { max: 100, room: 64, least: 4, gap: 1 };
    // On scale: 50 of 100 fills half of 64 px.
    expect(stackHeights([50, 0], scale)).toEqual({ heights: [32, 0], cut: null });
    // One task beside 99 still shows, and the tallest gives up the room it needs; all 100 fit the scale.
    expect(stackHeights([99, 1], scale)).toEqual({ heights: [59, 4], cut: null });
    expect(stackHeights([1, 1], scale)).toEqual({ heights: [4, 4], cut: null });
    expect(stackHeights([0, 0], scale)).toEqual({ heights: [0, 0], cut: null });
    // 130 tasks on a scale of 80 fill the side, the tallest part cut to fit.
    expect(stackHeights([120, 10], { ...scale, max: 80 })).toEqual({ heights: [55, 8], cut: 0 });
  });

  it('fits each side of the bars to its own days, and cuts an outlier rather than flatten the rest', () => {
    // Each side ends at its tallest bar, rounded up, when a typical day fills at least half of it.
    expect(barScale([30, 40, 50, 60], [20, 30, 40])).toEqual({ up: 60, down: 40 });
    // One day of 200 beside days of 40 would leave them a fifth of the side: the 90th percentile, 56, sets it.
    expect(barScale([...Array<number>(9).fill(40), 200], Array<number>(10).fill(40))).toEqual({ up: 60, down: 40 });
    // Both sides draw the same pixels per task, so the quieter one keeps at least a third of the other's top.
    expect(barScale([5, 5, 5], [100, 100])).toEqual({ up: 40, down: 100 });
    expect(barScale([0, 0], [10])).toEqual({ up: 4, down: 10 });
  });
});

/** The rows of the chart's table, as their cells' text. */
function tableRows(section: HTMLElement): string[][] {
  const table = within(section).getByRole('table', { name: 'Open tasks by day, last 8 weeks' });
  return within(table)
    .getAllByRole('row')
    .slice(1)
    .map((row) => [...row.querySelectorAll('th, td')].map((cell) => cell.textContent ?? ''));
}

const readout = (section: HTMLElement) => section.querySelector('[data-burndown-readout]')?.textContent;

/** The open tasks section, first on the page and shown without a click. */
async function openTasks() {
  const section = await screen.findByRole('region', { name: 'Open tasks' });
  expect(section.closest('details')).toBeNull();
  const feed = document.querySelector('[data-wins-page]');
  if (feed !== null) expect(feed.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
  return section;
}

describe('work trends in Recent activity', () => {
  it('shows every day of the eight weeks, today first in words, and a day pointed at or stepped to', async () => {
    const api = createFixtureTasksApi();
    const page = await api.burndown({ timeZone: 'UTC' });
    renderApp('/tasks/productivity', api, undefined, 'UTC');

    const section = await openTasks();
    await waitFor(() => expect(section.querySelector('[data-burndown-plot]')).not.toBeNull());
    const today = page.days.at(-1)!;
    if (!isRecorded(today)) throw new Error('The invented history records today.');
    const summary = section.querySelector('[data-burndown-summary]')?.textContent ?? '';
    expect(summary).toContain(`${today.open} open`);
    const change = openChange(page.days)!;
    expect(summary).toContain(`${Math.abs(change.change)} ${change.change < 0 ? 'fewer' : 'more'} than on`);
    expect(tableRows(section)).toEqual(
      page.days.map((entry) => {
        if (!isRecorded(entry)) return [dayLabel(entry.day), 'Not recorded'];
        const flow = dayFlow(entry)!;
        return [
          dayLabel(entry.day),
          ...[entry.open, flow.newOpen, flow.sameDay, flow.olderDone, flow.olderNotDone].map(String),
        ];
      }),
    );
    // The invented history reaches past the eight weeks, so every day is recorded, and holds work logged as it started.
    expect(section.querySelector('[data-burndown-gap]')).toBeNull();
    expect(page.days.some((entry) => isRecorded(entry) && dayFlow(entry)!.sameDay > 0)).toBe(true);
    // The key names the break only when a bar is cut.
    const cut = section.querySelector('[data-burndown-cut]') !== null;
    expect([...section.querySelectorAll('[aria-label="Key"] li')].map((item) => item.textContent)).toEqual([
      'Open',
      'New',
      'Same day',
      'Older done',
      'Closed, not done',
      ...(cut ? ['Taller than shown'] : []),
    ]);
    // The table keeps each kind's whole words for a screen reader.
    expect(
      within(within(section).getByRole('table'))
        .getAllByRole('columnheader')
        .map((cell) => cell.textContent),
    ).toEqual([
      'Day',
      'Open',
      'New, not closed that day',
      'Created and closed the same day',
      'Older tasks done',
      'Older tasks closed, not done',
    ]);
    // Every part of a bar that holds a task is drawn at least 4 px tall, and a stack never leaves the 129 px panel.
    const parts = [...section.querySelectorAll<HTMLElement>('[data-burndown-part]')];
    expect(parts.length).toBeGreaterThan(0);
    expect(parts.every((part) => Number.parseFloat(part.style.height) >= 4)).toBe(true);
    for (const column of section.querySelectorAll('[data-burndown-day]')) {
      const up = [...column.querySelectorAll<HTMLElement>('[style*="bottom"]')];
      const reach = Math.max(
        0,
        ...up.map((part) => Number.parseFloat(part.style.bottom) + Number.parseFloat(part.style.height)),
      );
      expect(reach).toBeLessThanOrEqual(65 + 64);
    }
    // Under the dates, today's counts as chips: its open count, then each kind of bar that holds a task.
    const card = section.querySelector(`[data-burndown-card="${today.day}"]`)!;
    const todayFlow = dayFlow(today)!;
    const held = (
      [
        ['New', todayFlow.newOpen],
        ['Same day', todayFlow.sameDay],
        ['Older done', todayFlow.olderDone],
        ['Closed, not done', todayFlow.olderNotDone],
      ] as const
    ).filter(([, count]) => count > 0);
    expect([...card.querySelectorAll('[data-stat]')].map((chip) => chip.textContent)).toEqual([
      expect.stringMatching(new RegExp(`^${today.open}open`)),
      ...held.map(([label, count]) => `${count}${label.toLowerCase()}`),
    ]);

    const plot = within(section).getByRole('group', { name: 'Open tasks' });
    const said = (index: number) => {
      const entry = page.days[index]!;
      const name = index === 55 ? 'Today' : dayLabel(entry.day);
      return `${name}: ${isRecorded(entry) ? dayParts(entry, index === 55).join(', ') : 'Not recorded'}`;
    };
    expect(readout(section)).toBe(said(55));
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(readout(section)).toBe(said(54));
    fireEvent.keyDown(plot, { key: 'Home' });
    expect(readout(section)).toBe(said(0));
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(readout(section)).toBe(said(0));
    fireEvent.keyDown(plot, { key: 'End' });
    expect(readout(section)).toBe(said(55));
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    fireEvent.blur(plot);
    expect(readout(section)).toBe(said(55));

    // A pointer finds the day under it: the plot is 560 px wide, so each day is 10 px.
    plot.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 0, width: 560, height: 200 });
    fireEvent.pointerMove(plot, { clientX: 100 + 10 * 20 + 4, pointerType: 'mouse' });
    expect(readout(section)).toBe(said(20));
    expect(section.querySelector('[data-burndown-card]')?.getAttribute('data-burndown-card')).toBe(page.days[20]!.day);
    fireEvent.pointerLeave(plot, { pointerType: 'mouse' });
    expect(readout(section)).toBe(said(55));
    // A tapped day stays once the finger lifts, until focus leaves the chart.
    fireEvent.pointerDown(plot, { clientX: 100 + 10 * 30 + 4, pointerType: 'touch' });
    fireEvent.pointerLeave(plot, { pointerType: 'touch' });
    expect(readout(section)).toBe(said(30));
    fireEvent.blur(plot);
    expect(readout(section)).toBe(said(55));
  });

  it('draws created and closed as before for a server that sends no same-day counts', async () => {
    const fixture = createFixtureTasksApi();
    const api: TasksApi = {
      ...fixture,
      burndown: async (...args) => {
        const page = await fixture.burndown(...args);
        return {
          ...page,
          days: page.days.map(({ closedSameDay: _closed, doneSameDay: _done, ...rest }) => rest),
        };
      },
    };
    renderApp('/tasks/productivity', api, undefined, 'UTC');
    const section = await openTasks();
    await waitFor(() => expect(section.querySelector('[data-burndown-plot]')).not.toBeNull());
    expect([...section.querySelectorAll('[aria-label="Key"] li')].map((item) => item.textContent)).toEqual([
      'Open',
      'Created',
      'Done',
      'Closed, not done',
      ...(section.querySelector('[data-burndown-cut]') !== null ? ['Taller than shown'] : []),
    ]);
    const page = await fixture.burndown({ timeZone: 'UTC' });
    const today = page.days.at(-1)!;
    expect(readout(section)).toBe(
      `Today: ${today.open} open, ${today.created} created, ${today.done} done${today.closedNotDone! > 0 ? `, ${today.closedNotDone} closed, not done` : ''}`,
    );
    expect(tableRows(section).at(-1)).toEqual([
      dayLabel(today.day),
      ...[today.open, today.created, today.done, today.closedNotDone].map(String),
    ]);
  });

  it('fits each side to its own bars, and cuts a spike at the edge with its true count in the readout', async () => {
    const fixture = createFixtureTasksApi();
    const spikeAt = 40;
    const spiked = (page: BurndownPage): BurndownPage => ({
      ...page,
      days: page.days.map((entry, index) =>
        index === spikeAt && isRecorded(entry) ? { ...entry, created: entry.created + 1_000 } : entry,
      ),
    });
    const api: TasksApi = { ...fixture, burndown: async (...args) => spiked(await fixture.burndown(...args)) };
    const page = spiked(await fixture.burndown({ timeZone: 'UTC' }));
    renderApp('/tasks/productivity', api, undefined, 'UTC');
    const section = await openTasks();
    await waitFor(() => expect(section.querySelector('[data-burndown-plot]')).not.toBeNull());

    const flows = page.days.filter(isRecorded).map((entry) => dayFlow(entry)!);
    const scale = barScale(
      flows.map((flow) => flow.newOpen + flow.sameDay),
      flows.map((flow) => flow.olderDone + flow.olderNotDone),
    );
    // A thousand new tasks on one day leave the rest of the scale to the other days.
    expect(scale.up).toBeLessThan(1_000);
    expect(section.querySelector('[data-burndown-scale]')?.textContent).toBe(`+${scale.up}0−${scale.down}`);
    const spike = page.days[spikeAt]!;
    const cut = section.querySelector(`[data-burndown-day="${spike.day}"] [data-burndown-cut]`);
    expect(cut?.getAttribute('data-burndown-part')).toBe('New');
    expect([...section.querySelectorAll('[aria-label="Key"] li')].at(-1)?.textContent).toBe('Taller than shown');

    const plot = within(section).getByRole('group', { name: 'Open tasks' });
    plot.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 0, width: 560, height: 200 });
    fireEvent.pointerMove(plot, { clientX: 100 + 10 * spikeAt + 4, pointerType: 'mouse' });
    if (!isRecorded(spike)) throw new Error('The invented history records every day.');
    expect(readout(section)).toBe(`${dayLabel(spike.day)}: ${dayParts(spike).join(', ')}`);
    expect(readout(section)).toContain(`${formatInt(dayFlow(spike)!.newOpen)} new not closed that day`);
  });

  it('shows the days before a project was first recorded as not recorded, never as zero', async () => {
    const api = createFixtureTasksApi();
    const page = await api.burndown({ project: 'docs', timeZone: 'UTC' });
    const first = page.days.findIndex(isRecorded);
    // The docs project's invented history starts three weeks ago.
    expect(first).toBeGreaterThan(8);
    renderApp('/tasks/productivity?project=docs', api, undefined, 'UTC');

    const section = await openTasks();
    await waitFor(() => expect(section.querySelector('[data-burndown-plot]')).not.toBeNull());
    const rows = tableRows(section);
    expect(rows.slice(0, first).every((cells) => cells.length === 2 && cells[1] === 'Not recorded')).toBe(true);
    expect(rows[first]).toHaveLength(6);
    const gap = section.querySelector('[data-burndown-gap]');
    expect(gap?.getAttribute('data-burndown-gap')).toBe(String(first));
    expect(gap?.textContent).toBe('Not recorded');
    fireEvent.keyDown(within(section).getByRole('group', { name: 'Open tasks' }), { key: 'Home' });
    expect(readout(section)).toBe(`${dayLabel(page.days[0]!.day)}: Not recorded`);
  });

  it('says so when a project holds no tasks', async () => {
    const seed = fixtureSeed(Date.now());
    seed.projects.push({
      projectId: 'p-empty',
      logicalKey: 'empty',
      displayName: 'Example empty',
      prefix: 'empty',
      deploys: false,
    });
    seed.fields.set('empty', []);
    renderApp('/tasks/productivity?project=empty', createFixtureTasksApi({ seed }), undefined, 'UTC');

    const section = await openTasks();
    await waitFor(() => expect(section.querySelector('[data-burndown-empty]')).not.toBeNull());
    expect(section.querySelector('[data-burndown-summary]')?.textContent).toBe('');
    expect(within(section).queryByRole('table')).toBeNull();
    expect(within(section).queryByRole('group')).toBeNull();
  });

  it('holds its place while it loads, keeps the wins when it fails, and loads again on Retry', async () => {
    const fixture = createFixtureTasksApi();
    let refuse: (error: Error) => void = () => undefined;
    let answer: () => Promise<BurndownPage> = () =>
      new Promise((_, reject) => {
        refuse = reject;
      });
    const api: TasksApi = { ...fixture, burndown: () => answer() };
    renderApp('/tasks/productivity', api, undefined, 'UTC');

    await screen.findByRole('heading', { name: 'Last 7 days' });
    const place = await openTasks();
    expect(within(place).getByRole('status').textContent).toBe('Loading…');
    expect(place.querySelector('[data-burndown-plot]')).toBeNull();
    // Each day's line waits for the tasks it counts, and shows the wins meanwhile.
    expect(document.querySelector('[data-wins-day-summary]')).not.toBeNull();
    expect(document.querySelector('[data-wins-day-summary] [data-stat="done"]')).toBeNull();

    refuse(new Error('The task store did not answer.'));
    const failed = await within(place).findByRole('alert');
    expect(failed.textContent).toContain('The task store did not answer.');
    expect(screen.getByRole('heading', { name: 'Last 7 days' })).not.toBeNull();

    answer = () => fixture.burndown({ timeZone: 'UTC' });
    fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(place.querySelector('[data-burndown-plot]')).not.toBeNull());
  });

  it('follows the project menu', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks/productivity', api, undefined, 'UTC');
    const section = await openTasks();
    await waitFor(() => expect(section.querySelector('[data-burndown-plot]')).not.toBeNull());
    expect(section.querySelector('[data-burndown-gap]')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /All Areas/ }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Example docs' }));
    await waitFor(() => expect(document.querySelector('[data-burndown-gap]')).not.toBeNull());
    const docs = await api.burndown({ project: 'docs', timeZone: 'UTC' });
    expect(document.querySelector('[data-burndown-summary]')?.textContent).toContain(`${docs.days.at(-1)!.open} open`);
  });
});
