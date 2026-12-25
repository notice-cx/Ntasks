import type { ProjectActivity } from '@ntasks/domain';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { TasksApi } from '@/api/client';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureRule } from '@/api/fixture-data';
import type { WinsPage } from '@/api/types';
import { LIVE_POLL_MS } from '@/hooks/useChangeFeed';
import { planningSeed } from './planning-seed';
import { renderApp } from './render';

/** A person whose host acts for them through its service credential, as the API records them. */
const PERSON = 'service:Example/tower:11111111-0000-4000-8000-000000000001';
/** What a page shows of that ID when no name comes with it. */
const ID = 'tower:11111111-0000-4000-8000-000000000001';
const NAME = 'Sam Rivera';
const ACTORS = [{ principalId: PERSON, displayName: NAME }];
/** The invented tasks' senders, each of which stands for that person here. */
const SENDERS: readonly unknown[] = [
  'agent:claude',
  'agent:codex',
  'agent:example',
  'service:Release checks',
  'Example Owner',
];

/** Reads that answer with one object, which holds the names beside what was asked for. */
const READS = [
  'home',
  'areaOverview',
  'goalDetail',
  'getProject',
  'decisionImpact',
  'wins',
  'rule',
  'board',
  'task',
  'search',
  'changes',
] as const satisfies readonly (keyof TasksApi)[];
type Read = (typeof READS)[number] | 'ruleActivity';

/** Tasks one person filed and holds, over a host that sends their name with the reads `names` picks. */
function hostApi(names: (read: Read) => boolean): TasksApi {
  const now = Date.now();
  const { seed } = planningSeed();
  const reviewed = fixtureRule(now);
  seed.rules = [reviewed.rule];
  const work = seed.tasks.find((task) => task.id === 'web-timing')!;
  Object.assign(work, { status: 'in_progress', assignee: 'agent:claude' });
  const closedAt = new Date(now - 90 * 86_400_000).toISOString();
  seed.tasks.push(reviewed.task, {
    ...work,
    id: 'web-a0b1',
    title: 'Retire the old pricing page',
    status: 'closed',
    resolution: 'done',
    closedAt,
  });
  const api = createFixtureTasksApi({ seed, rules: true });
  const at = new Date(now - 60_000).toISOString();
  const change: ProjectActivity = {
    seq: 1,
    taskId: 'web-timing',
    title: 'Check the timing setup',
    actor: PERSON,
    action: 'commented',
    choice: null,
    at,
  };
  // What the invented tasks leave out of these answers and the Worker sends.
  const full: TasksApi = {
    ...api,
    areaOverview: async (...args) => ({ ...(await api.areaOverview!(...args)), changes: [change] }),
    getProject: async (...args) => ({ ...(await api.getProject!(...args)), changes: [change] }),
    goalDetail: async (...args) => {
      const { goal, next } = await api.goalDetail!(...args);
      return {
        goal,
        next,
        history: [
          { kind: 'observation', version: 1, observation: { ...goal.latestObservation!, version: 1, value: 41 } },
        ],
      };
    },
    decisionImpact: async (...args) => ({
      ...(await api.decisionImpact!(...args)),
      review: { id: 1, by: PERSON, at, taskId: null, outcome: 'reviewed', reason: 'The work can start.' },
    }),
    wins: async (...args) => {
      const page = await api.wins(...args);
      const result: NonNullable<WinsPage['results']>[number] = {
        kind: 'result',
        id: 'web-timing',
        title: 'Check the timing setup',
        at,
        projectId: 'p-web',
        by: PERSON,
        model: null,
        summary: null,
        link: null,
        check: 'pnpm test',
      };
      return { ...page, results: [result] };
    },
  };
  const sent = (answer: unknown): unknown =>
    JSON.parse(JSON.stringify(answer), (_key, value: unknown) => (SENDERS.includes(value) ? PERSON : value));
  const host: Record<string, unknown> = { ...full };
  for (const read of READS) {
    const call = full[read] as (...args: unknown[]) => Promise<object>;
    host[read] = async (...args: unknown[]) => ({
      ...(sent(await call(...args)) as object),
      actors: names(read) ? ACTORS : [],
    });
  }
  host.ruleActivity = async () =>
    (await full.ruleActivity!()).map((entry) => ({
      ...(sent(entry) as object),
      actors: names('ruleActivity') ? ACTORS : [],
    }));
  return host as unknown as TasksApi;
}

const { goalId, projectId } = planningSeed();

afterEach(() => {
  vi.useRealTimers();
});

const PAGES = [
  { page: 'Home', path: '/tasks', ready: 'Across your areas' },
  { page: 'Recent activity', path: '/tasks/activity/recent', ready: 'Check passed' },
  { page: 'an Area', path: '/areas/web', ready: 'Recent changes' },
  { page: 'a Project', path: `/areas/web/projects/${projectId}`, ready: 'Recent changes' },
  { page: 'a goal', path: `/areas/web/goals/${goalId}`, ready: 'Pilot testers' },
  { page: 'Rules', path: '/tasks/rules', ready: 'Latest report' },
  { page: 'a rule', path: '/tasks/rules/rule-1', ready: 'Reviewed by' },
  { page: 'rule activity', path: '/tasks/rules?view=activity', ready: 'Rule activity' },
];

it.each(PAGES)('shows a person’s name on $page when the host sends it', async ({ path, ready }) => {
  const shown = async (named: boolean) => {
    renderApp(
      path,
      hostApi(() => named),
    );
    await waitFor(() => expect(document.body.textContent).toContain(ready));
    await waitFor(() => expect(document.body.textContent).toContain(named ? NAME : ID));
    const { textContent, innerHTML } = document.body;
    cleanup();
    return { text: textContent ?? '', html: innerHTML };
  };
  const named = await shown(true);
  const unnamed = await shown(false);
  expect(named.html).not.toContain(ID);
  expect(unnamed.text).not.toContain(NAME);
  // Every place that shows the ID when no name is sent shows the name when one is.
  expect(named.text.split(NAME)).toHaveLength(unnamed.text.split(ID).length);
});

it('names the person who reviewed an answer', async () => {
  const api = hostApi((read) => read === 'decisionImpact');
  await api.choose('web-d4x1', 'web', 'a');
  renderApp('/tasks/web-d4x1', api);
  const result = await screen.findByRole('region', { name: 'Decision result' });
  expect(await within(result).findByRole('heading', { name: `Reviewed by ${NAME}` })).toBeTruthy();
});

it('names the sender of a change whom the board did not name', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const api = hostApi((read) => read === 'changes');
  renderApp('/tasks/live', api);
  await screen.findByRole('region', { name: 'In progress' });
  await act(() => vi.advanceTimersByTimeAsync(LIVE_POLL_MS + 10));
  await api.comment('web-timing', 'web', 'The setup is ready.');
  await act(() => vi.advanceTimersByTimeAsync(LIVE_POLL_MS + 10));
  expect(await screen.findByText(`${NAME} commented`)).toBeTruthy();
});

it('names the holder of a task that only the search found', async () => {
  const api = hostApi((read) => read === 'search');
  renderApp('/tasks?view=all&q=web-a0b1', api);
  await screen.findByRole('link', { name: 'Retire the old pricing page' });
  const row = document.querySelector<HTMLElement>('[data-task-row="web-a0b1"]')!;
  expect(within(row).getByRole('img', { name: NAME }).textContent).toBe('SR');
});
