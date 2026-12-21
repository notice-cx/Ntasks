import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureSeed } from '@/api/fixture-data';
import type { Win, WinsPage } from '@/api/types';
import { dayLabel, weekdayDay } from '@/lib/dates';
import { dayStats, firstShipped, mergedBy, winsByDay, type DayStat } from '@/lib/wins';
import { renderApp } from './render';
import { sourceFiles, withoutComments } from './shipped-copy';

const DAY = 24 * 3_600_000;

describe('the words and days of the wins', () => {
  it('names days in words', () => {
    expect(dayLabel('2026-11-10')).toBe('Tue, Nov 10');
    expect(weekdayDay('2026-11-10')).toBe('Tue 10');
  });

  it("sums up a day's tasks and wins in chips, each left out at none", () => {
    const shipped = (stage: 'merged' | 'live', pullRequest: string | null): Win => ({
      kind: 'shipped',
      at: '2026-11-10T12:00:00.000Z',
      projectId: 'p',
      stage,
      pullRequest,
      commit: pullRequest === null ? '9f8e7d6' : null,
      tasks: [{ id: 'p-1', title: 'A change' }],
    });
    const decided: Win = {
      kind: 'decided',
      at: '2026-11-10T12:00:00.000Z',
      projectId: 'p',
      id: 'p-2',
      title: 'A choice',
      option: 'a',
      label: 'A',
      by: 'person:sam',
    };
    const finished: Win = {
      kind: 'finished',
      at: '2026-11-10T12:00:00.000Z',
      projectId: 'p',
      id: 'p-3',
      title: 'An epic',
      done: 2,
    };
    const project: Win = { ...finished, id: 'p-4', projectAreaKey: 'p' };
    const pr = (n: number) => `https://github.com/example/web/pull/${n}`;
    const wins = [shipped('live', pr(1)), shipped('live', pr(2)), shipped('live', pr(3)), shipped('merged', pr(4))];
    // 36 created, 30 of them closed that day (12 as done); 20 done and 20 closed some other way in all.
    const day = {
      day: '2026-11-10',
      open: 312,
      created: 36,
      done: 20,
      closedNotDone: 20,
      closedSameDay: 30,
      doneSameDay: 12,
    };
    /** Each chip as it shows, and its whole meaning. */
    const chips = (stats: DayStat[]) =>
      stats.map(
        (stat) =>
          `${stat.kind}: ${stat.count} ${stat.label}${stat.part ? ` [${stat.part.count} ${stat.part.label}]` : ''} = ${stat.words}`,
      );
    expect(chips(dayStats(wins, day, false))).toEqual([
      'done: 20 done [12 same day] = 20 tasks done, 12 of them created that day',
      'open: 6 left open = 6 new tasks not closed that day',
      'pullRequests: 4 pull requests [3 live] = 4 pull requests merged, 3 of them live',
    ]);
    expect(chips(dayStats(wins, day, true)).slice(0, 2)).toEqual([
      'done: 20 done [12 same day] = 20 tasks done, 12 of them created today',
      'open: 6 still open = 6 new tasks still open',
    ]);
    const one = { day: '2026-11-10', open: 3, created: 1, done: 1, closedNotDone: 0, closedSameDay: 0, doneSameDay: 0 };
    expect(chips(dayStats([shipped('merged', null), decided, finished], one, false))).toEqual([
      'done: 1 done = 1 task done',
      'open: 1 left open = 1 new task not closed that day',
      'commits: 1 commit = 1 commit merged without a pull request',
      'decided: 1 decision = 1 decision answered',
      'finished: 1 epic finished = 1 Project or epic finished',
    ]);
    // Without the day's tasks, as while they load, or from a server that sends no same-day counts.
    expect(chips(dayStats([shipped('live', null), finished, finished], undefined, false))).toEqual([
      'commits: 1 commit [1 live] = 1 commit merged without a pull request, 1 of them live',
      'finished: 2 epics finished = 2 Projects and epics finished',
    ]);
    expect(dayStats([project], undefined, false)[0]?.label).toBe('Project finished');
    expect(dayStats([project, project], undefined, false)[0]?.label).toBe('Projects finished');
    expect(dayStats([project, finished], undefined, false)[0]?.label).toBe('finished');
    const older = { day: '2026-11-10', open: 3, created: 5, done: 2, closedNotDone: 0 };
    expect(chips(dayStats([], older, false))).toEqual(['done: 2 done = 2 tasks done']);
    expect(dayStats([], { ...one, created: 0, done: 0 }, false)).toEqual([]);
    expect(mergedBy([...wins, shipped('merged', null), decided])).toEqual({ pullRequests: 4, commits: 1 });
  });

  it("groups wins by their day in the viewer's time zone, newest first", () => {
    const win = (id: string, at: string): Win => ({
      kind: 'finished',
      at,
      projectId: 'p',
      id,
      title: id,
      done: 1,
    });
    const wins = [
      win('a', '2026-11-09T23:59:00.000Z'),
      win('b', '2026-11-10T00:01:00.000Z'),
      win('c', '2026-11-09T08:00:00.000Z'),
    ];
    const days = winsByDay(wins, 'UTC');
    expect(days.map(({ day, wins }) => [day, wins.map((entry) => (entry.kind === 'shipped' ? '' : entry.id))])).toEqual(
      [
        ['2026-11-10', ['b']],
        ['2026-11-09', ['a', 'c']],
      ],
    );
    // In Los Angeles all three fall on 9 Nov: 8 am UTC is midnight there, and the other two are evening.
    expect(winsByDay(wins, 'America/Los_Angeles').map(({ day, wins: list }) => [day, list.length])).toEqual([
      ['2026-11-09', 3],
    ]);
  });

  it('says from which day merges are recorded only when none shipped before the days read', () => {
    const page = (shippedBefore: boolean, shipped: number[]): WinsPage => ({
      readAt: '2026-11-10T00:20:00.000Z',
      from: '2026-11-04T00:00:00.000Z',
      to: '2026-11-11T00:00:00.000Z',
      earlier: '2026-11-04',
      projects: 1,
      shippedBefore,
      totals: { shipped: 0, decided: 0, finished: 0, approved: 0 },
      days: shipped.map((count, i) => ({
        day: `2026-11-${String(4 + i).padStart(2, '0')}`,
        shipped: count,
        decided: 0,
        finished: 0,
      })),
      wins: [],
    });
    expect(firstShipped([page(false, [0, 0, 0, 0, 0, 3, 1])])).toBe('2026-11-09');
    expect(firstShipped([page(true, [0, 0, 0, 0, 0, 3, 1])])).toBeNull();
    expect(firstShipped([page(false, [0, 0, 0, 0, 0, 0, 0])])).toBeNull();
  });
});

describe('recent activity', () => {
  it('shows recorded counts and their dated evidence together in Recent activity', async () => {
    const api = createFixtureTasksApi();
    await api.choose('web-d4x1', 'web', 'a');
    const wins = api.wins;
    api.wins = async (options, signal) => {
      const page = await wins(options, signal);
      return {
        ...page,
        results: [
          {
            kind: 'result',
            id: 'web-pilot',
            title: 'Verify the pilot report',
            at: new Date(
              Date.parse(page.wins.find((entry) => entry.kind === 'decided')?.at ?? page.readAt) - 1_000,
            ).toISOString(),
            projectId: 'web',
            by: 'agent:claude',
            model: 'claude-sonnet-5-5',
            summary: 'Reread the report against the dry run.',
            link: 'https://example.com/pilot/report',
            check: 'pnpm test',
          },
        ],
      };
    };
    renderApp('/tasks/productivity', api);

    await screen.findByRole('heading', { name: 'Last 7 days' });
    const summary = document.querySelector('[data-wins-summary]') as HTMLElement;
    const totals = within(summary)
      .getAllByRole('term')
      .map((term) => [term.textContent, within(term.parentElement!).getByRole('definition').textContent]);
    // One change merged with a pull request, the other with only a commit.
    expect(totals).toEqual([
      ['Pull requests merged', '1'],
      ['Commits merged without a pull request', '1'],
      ['Approvals given and steps done', '1'],
      ['Decisions answered', '1'],
    ]);
    expect(document.title).toBe('Recent activity — Ntasks');
    // The fixture's merges are its first, so the page says from when they are recorded.
    expect(document.querySelector('[data-wins-note]')?.textContent).toMatch(/^Merges recorded since \w{3} \d+\./);

    await screen.findByText('Choose the sign-in methods the page offers', { exact: true });
    // The open tasks come first, shown without a click.
    const openTasks = await screen.findByRole('region', { name: 'Open tasks' });
    expect(openTasks.closest('details')).toBeNull();
    const feed = document.querySelector('[data-wins-page]')!;
    expect(feed.compareDocumentPosition(openTasks) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    const kinds = [...document.querySelectorAll('[data-wins-row]')].map((row) => row.getAttribute('data-wins-row'));
    expect(kinds).toEqual(['decided', 'result', 'shipped', 'shipped']);
    const result = document.querySelector('[data-wins-row="result"]') as HTMLElement;
    expect(result.textContent).toContain('Reread the report against the dry run.');
    expect(within(result).getByText('Claude', { exact: true })).toBeTruthy();
    expect(within(result).getByText('pnpm test').closest('details')?.open).toBe(false);
    expect(within(result).getByRole('link', { name: 'View evidence' }).getAttribute('href')).toBe(
      'https://example.com/pilot/report',
    );
    expect(within(result).getByRole('link', { name: 'Verify the pilot report' }).getAttribute('href')).toContain(
      'web-pilot',
    );
    const decided = document.querySelector('[data-wins-row="decided"]') as HTMLElement;
    expect(decided.textContent).toContain('Choose the sign-in methods the page offers');
    expect(decided.textContent).toContain('Chose Email link only');
    const [live, merged] = [...document.querySelectorAll('[data-wins-row="shipped"]')] as HTMLElement[];
    expect(live!.textContent).toContain('Show the password rules under the field');
    expect(within(live!).getByRole('link', { name: 'example/web#39' }).getAttribute('href')).toBe(
      'https://github.com/example/web/pull/39',
    );
    expect(live!.textContent).toContain('Live');
    expect(merged!.textContent).toContain('9f8e7d6');
    expect(merged!.textContent).toContain('Merged');
    // A close with nothing shipped, and a close as no longer needed, are not wins.
    expect(screen.queryByText('Update the screenshots in the setup guide')).toBeNull();
    expect(screen.queryByText('Remove the old landing page')).toBeNull();

    expect(document.title).toBe('Recent activity — Ntasks');
    const nav = screen.getByRole('link', { name: 'Recent activity' });
    expect(nav.getAttribute('aria-current')).toBe('page');
    fireEvent.click(screen.getByRole('link', { name: 'Browse recent task closures' }));
    expect(await screen.findByRole('link', { name: 'Update the screenshots in the setup guide' })).toBeTruthy();
  });

  it('draws a finished epic apart, folds a busy day after eight wins, and reads the days before', async () => {
    const seed = fixtureSeed(Date.now());
    const at = new Date(Date.now() - 2 * 3_600_000).toISOString();
    for (let n = 1; n <= 10; n++) {
      seed.tasks.push({
        ...seed.tasks[0]!,
        id: `web-e${n}`,
        title: n === 1 ? 'Released workflow' : `Finished epic ${n}`,
        issueType: 'epic',
        status: 'closed',
        resolution: 'done',
        closedAt: at,
        updatedAt: at,
      });
    }
    seed.tasks.push({
      ...seed.tasks[0]!,
      id: 'web-e1.1',
      title: 'Its task',
      issueType: 'task',
      parent: 'web-e1',
      status: 'closed',
      resolution: 'done',
      closedAt: at,
    });
    const api = createFixtureTasksApi({ seed });
    renderApp(
      '/tasks/activity/recent',
      {
        ...api,
        wins: async (...args) => {
          const page = await api.wins(...args);
          return {
            ...page,
            wins: page.wins.map((win) =>
              win.kind === 'finished' && win.id === 'web-e1' ? { ...win, projectAreaKey: 'web' } : win,
            ),
          };
        },
      },
      undefined,
      'UTC',
    );

    const today = new Date(Date.now() - 2 * 3_600_000).toISOString().slice(0, 10);
    const group = await screen.findByRole('region', { name: dayLabel(today) });
    const finished = () => group.querySelectorAll('[data-wins-row="finished"]').length;
    expect(finished()).toBe(8);
    // The day's line counts its tasks from the open tasks chart's day, and its wins from the feed.
    const tasks = (await api.burndown({ timeZone: 'UTC' })).days.find((entry) => entry.day === today)!;
    expect(tasks.done).toBeGreaterThan(10);
    const summary = within(group).getByRole('list', { name: 'Summary' });
    expect(
      within(summary)
        .getAllByRole('button')
        .map((chip) => chip.getAttribute('aria-label')),
    ).toEqual([`${tasks.done} tasks done`, '10 Projects and epics finished']);
    // A chip's tooltip says its whole meaning on a press, as on a touch screen, and the name already says it.
    const chip = within(summary).getByRole('button', { name: '10 Projects and epics finished' });
    expect(chip.textContent).toBe('10finished');
    fireEvent.click(chip);
    expect((await screen.findByRole('tooltip')).textContent).toBe('10 Projects and epics finished');
    expect(chip.getAttribute('aria-describedby')).toBeNull();
    fireEvent.click(within(group).getByRole('button', { name: 'Show 2 more' }));
    expect(finished()).toBe(10);
    const planned = within(group).getByRole('link', { name: 'Released workflow' });
    const legacy = within(group).getByRole('link', { name: 'Finished epic 2' });
    expect(planned.getAttribute('href')).toBe('/areas/web/projects/web-e1');
    expect(planned.closest('[data-wins-row]')?.textContent).toContain('Project finished · 1 direct child done');
    expect(legacy.getAttribute('href')).toBe('/tasks/web-e2');
    expect(legacy.closest('[data-wins-row]')?.textContent).toContain('Epic finished');

    fireEvent.click(screen.getByRole('button', { name: 'Show the 7 days before' }));
    expect(await screen.findByText(/^No activity from /)).not.toBeNull();
  });

  it('reads one project when one is chosen, and reaches back eight weeks', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks/activity/recent?project=docs', api, undefined, 'UTC');
    await screen.findByText('Fix the broken links in the README', { exact: true });
    expect(screen.getByRole('button', { name: /Example docs/ })).not.toBeNull();
    expect(screen.getByRole('link', { name: 'Browse recent task closures' }).getAttribute('href')).toBe(
      '/tasks?view=done&area=docs',
    );
    await waitFor(() => expect(document.title).toBe('Recent activity · Example docs — Ntasks'));
    expect([...document.querySelectorAll('[data-wins-row]')].map((row) => row.textContent)).toEqual([
      expect.stringContaining('Fix the broken links in the README'),
    ]);
    for (let read = 1; read < 8; read++) {
      fireEvent.click(await screen.findByRole('button', { name: 'Show the 7 days before' }));
      await waitFor(() => expect(screen.getAllByText(/^No activity from /)).toHaveLength(read));
    }
    expect(await screen.findByText('The feed reaches back 8 weeks.')).not.toBeNull();
    // The oldest read starts 55 days before today.
    const oldest = Date.now() - 55 * DAY;
    expect(screen.getAllByText(/^No activity from /).at(-1)?.textContent).toContain(
      dayLabel(new Date(oldest).toISOString().slice(0, 10)),
    );
  });
});

describe("the viewer's time zone", () => {
  // 8 pm on 9 Nov in Los Angeles, already 10 Nov in UTC; the answer came at 6 pm there.
  const NOW = Date.parse('2026-11-10T04:00:00.000Z');
  function answered() {
    const seed = fixtureSeed(NOW);
    const decision = seed.tasks.find((task) => task.id === 'web-d4x1')!;
    decision.choice = { option: 'a', label: 'Email link only', by: 'Example Owner', at: '2026-11-10T02:00:00.000Z' };
    return createFixtureTasksApi({ now: () => NOW, seed });
  }
  const groupOf = (row: Element | null) => row?.closest('section')?.getAttribute('aria-label');

  it('puts a 6 pm win in Los Angeles under that day, today there', async () => {
    renderApp('/tasks/productivity', answered(), undefined, 'America/Los_Angeles');
    await screen.findByText('Choose the sign-in methods the page offers', { exact: true });
    expect(groupOf(document.querySelector('[data-wins-row="decided"]'))).toBe('Mon, Nov 9');
  });

  it('regroups the feed in another time zone', async () => {
    renderApp('/tasks/activity/recent', answered(), undefined, 'UTC');
    await screen.findByText('Choose the sign-in methods the page offers', { exact: true });
    expect(groupOf(document.querySelector('[data-wins-row="decided"]'))).toBe('Tue, Nov 10');
  });

  it('regroups the feed when the person chooses a time zone in Settings, and saves it with their account', async () => {
    const api = answered();
    renderApp('/tasks/settings/you', api);
    const pick = async (zone: string) => {
      const select = (await screen.findByLabelText('Time zone')) as HTMLSelectElement;
      await waitFor(() => expect(select.disabled).toBe(false));
      fireEvent.change(select, { target: { value: zone } });
      await waitFor(async () => expect((await api.account()).timeZone).toBe(zone));
    };
    const decidedDay = async () => {
      fireEvent.click(await screen.findByRole('link', { name: 'Recent activity' }));
      await waitFor(() => expect(document.querySelector('[data-wins-row="decided"]')).not.toBeNull());
      return groupOf(document.querySelector('[data-wins-row="decided"]'));
    };
    await pick('America/Los_Angeles');
    expect(await decidedDay()).toBe('Mon, Nov 9');
    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('link', { name: 'You' }));
    await pick('UTC');
    expect(await decidedDay()).toBe('Tue, Nov 10');
    // Two pages and a list of every time zone, rendered twice.
  }, 20_000);

  it('every date the pages show goes through lib/dates.ts', () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    // Days and their words come from lib/dates.ts; the fixture's invented data may build its own dates.
    const skip = new Set(['src/lib/dates.ts', 'src/api/fixture.ts', 'src/api/fixture-data.ts']);
    const forbidden = [
      /Intl\.DateTimeFormat\(/u,
      /toISOString\(\)\.slice\(0, 10\)/u,
      /\.get(?:FullYear|Month|Date|Day|Hours)\(\)/u,
      /\.setDate\(/u,
      /toLocale(?:Date|Time)?String\(/u,
    ];
    const found = sourceFiles(root, 'src', skip).flatMap((file) => {
      const text = withoutComments(readFileSync(path.join(root, file), 'utf8'));
      return forbidden.filter((pattern) => pattern.test(text)).map((pattern) => `${file}: ${pattern.source}`);
    });
    expect(found).toEqual([]);
  });
});
