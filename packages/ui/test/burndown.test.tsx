import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { TasksApi } from '@/api/client';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureSeed } from '@/api/fixture-data';
import type { BurndownDay, BurndownPage } from '@/api/types';
import {
  dayCounts,
  dayFlow,
  dayParts,
  isRecorded,
  niceCeil,
  openChange,
  splitsSameDay,
  taskWord,
  weekTicks,
} from '@/lib/burndown';
import { dayLabel } from '@/lib/dates';
import { renderApp } from './render';

const day = (date: string, open: number | null, created = 0, done = 0, closedNotDone = 0): BurndownDay =>
  open === null
    ? { day: date, open: null, created: null, done: null, closedNotDone: null }
    : { day: date, open, created, done, closedNotDone };

describe('the scale and words of the burn-down', () => {
  it('rounds a scale up to a whole 1, 2, 3, 4, 5, 6 or 8 times a power of ten', () => {
    expect([0, 1, 7, 9, 13, 26, 52, 312, 1_450].map(niceCeil)).toEqual([1, 1, 8, 10, 20, 30, 60, 400, 2_000]);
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
    expect([...section.querySelectorAll('[aria-label="Key"] li')].map((item) => item.textContent)).toEqual([
      'Open',
      'New, not closed that day',
      'Created and closed the same day',
      'Older tasks done',
      'Older tasks closed, not done',
    ]);

    const plot = within(section).getByRole('group', { name: 'Open tasks' });
    const said = (index: number) => {
      const entry = page.days[index]!;
      return `${dayLabel(entry.day)}: ${isRecorded(entry) ? dayParts(entry, index === 55).join(', ') : 'Not recorded'}`;
    };
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(readout(section)).toBe(said(54));
    fireEvent.keyDown(plot, { key: 'Home' });
    expect(readout(section)).toBe(said(0));
    fireEvent.keyDown(plot, { key: 'ArrowLeft' });
    expect(readout(section)).toBe(said(0));
    fireEvent.keyDown(plot, { key: 'End' });
    expect(readout(section)).toBe(said(55));
    fireEvent.blur(plot);
    const todayWords = dayParts(today, true).slice(1).join(', ') || 'nothing created or closed';
    expect(readout(section)).toBe(`Today: ${todayWords}`);

    // A pointer finds the day under it: the plot is 560 px wide, so each day is 10 px.
    plot.getBoundingClientRect = () => DOMRect.fromRect({ x: 100, y: 0, width: 560, height: 200 });
    fireEvent.pointerMove(plot, { clientX: 100 + 10 * 20 + 4 });
    expect(readout(section)).toBe(said(20));
    fireEvent.pointerLeave(plot);
    expect(readout(section)).toContain('Today: ');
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
    ]);
    const page = await fixture.burndown({ timeZone: 'UTC' });
    const today = page.days.at(-1)!;
    expect(readout(section)).toBe(
      `Today: ${today.created} created, ${today.done} done${today.closedNotDone! > 0 ? `, ${today.closedNotDone} closed, not done` : ''}`,
    );
    expect(tableRows(section).at(-1)).toEqual([
      dayLabel(today.day),
      ...[today.open, today.created, today.done, today.closedNotDone].map(String),
    ]);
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
    expect(document.querySelector('[data-wins-day-summary]')?.textContent).not.toMatch(/tasks? done/);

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
