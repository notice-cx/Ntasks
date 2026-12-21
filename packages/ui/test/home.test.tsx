import { QueryClient, focusManager } from '@tanstack/react-query';
import { goalIdOf, isProjectId, type AreaId } from '@ntasks/domain';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ApiError, createHttpTasksApi } from '@/api/client';
import { createFixtureTasksApi } from '@/api/fixture';
import { emptySeed, fixtureSeed } from '@/api/fixture-data';
import { HOME_POLL_MS } from '@/hooks/useOperatorHome';
import { UNDO_WINDOW_MS } from '@/lib/answer-queue';
import { enabledButton, renderApp } from './render';

function planningFixture({ parkedInOpenPhase = false } = {}) {
  const now = Date.now();
  const seed = fixtureSeed(now);
  const root = seed.tasks.find((task) => task.id === 'web-k3m9')!;
  const decision = seed.tasks.find((task) => task.id === 'web-d4x1')!;
  const phase = {
    ...root,
    id: 'web-k3m9.9',
    title: 'Build sign-in',
    parent: root.id,
    status: parkedInOpenPhase ? 'open' : 'closed',
  };
  const independent = {
    ...root,
    id: 'web-timing',
    title: 'Check the timing setup',
    issueType: 'task',
    parent: root.id,
    dependencies: [],
  };
  const waiting = {
    ...independent,
    id: 'web-schedule',
    title: 'Schedule the pilot sessions',
    dependencies: [{ id: decision.id, type: 'blocks' as const, title: null, status: null }],
  };
  decision.parent = root.id;
  const built = { ...seed.tasks.find((task) => task.id === 'web-k3m9.1')!, parent: phase.id };
  const parked = {
    ...independent,
    id: 'web-translate',
    title: 'Translate sign-in',
    parent: phase.id,
    status: 'deferred',
  };
  seed.tasks = [root, decision, phase, built, independent, waiting, ...(parkedInOpenPhase ? [parked] : [])];
  const areaId = seed.projects[0]!.projectId as AreaId;
  if (!isProjectId(root.id)) throw new Error('Expected a Project fixture ID');
  const goalId = goalIdOf('c3333333-0000-4000-8000-000000000001')!;
  const at = new Date(now).toISOString();
  const progress = { done: 1, total: 3, retired: 0 };
  seed.home = {
    planning: {
      web: {
        goal: {
          id: goalId,
          areaId,
          title: 'Make sign-in faster',
          attainment: 'missed',
          createdAt: at,
          updatedAt: at,
          version: 2,
          criterionVersion: 1,
          criterion: {
            comparison: 'lt',
            target: 30,
            unit: 'seconds',
            measure: 'Sign-in time',
            population: 'Pilot testers',
          },
          latestObservation: {
            value: 34,
            unit: 'seconds',
            population: 'Pilot testers',
            actor: 'agent:example',
            source: 'https://example.test/evidence',
            recordedAt: at,
            observedAt: at,
            version: 2,
            criterionVersion: 1,
          },
        },
        project: {
          id: root.id,
          title: root.title,
          status: 'open',
          progress,
          phases: [{ id: phase.id, title: phase.title, status: 'closed', progress: { ...progress, total: 1 } }],
        },
      },
    },
    outcomes: [
      {
        seq: 1,
        taskId: phase.id,
        areaKey: 'web',
        areaName: seed.projects[0]!.displayName,
        title: phase.title,
        actor: 'agent:example',
        model: null,
        at,
        kind: 'closed',
        summary: 'Recorded the results of the build checks.',
        proof: { url: 'https://example.test/build-checks', label: 'Build report' },
      },
      {
        seq: 2,
        taskId: root.id,
        areaKey: 'web',
        areaName: seed.projects[0]!.displayName,
        title: root.title,
        actor: 'agent:example',
        model: null,
        at,
        kind: 'closed',
        deliveryStage: 'live',
        summary: '**Published** the new sign-in page.',
        proof: null,
      },
    ],
  };
  return { api: createFixtureTasksApi({ seed }), decision, independent, waiting, phase };
}

it('opens the named decision and keeps measurement, Project delivery, and recorded evidence distinct', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { api, decision, independent, waiting, phase } = planningFixture();
    const home = vi.fn(api.home!);
    const board = vi.fn(api.board);
    renderApp('/tasks', { ...api, home, board });
    const asks = await screen.findByRole('region', { name: 'Waiting for you' });
    expect(home).toHaveBeenCalledTimes(1);
    expect(board).not.toHaveBeenCalled();
    expect((await api.task(waiting.id, 'web')).task.ready).toBe(false);
    expect((await api.task(independent.id, 'web')).task.ready).toBe(true);
    expect(within(asks).getByRole('heading', { name: 'Which sign-in methods should the page offer?' })).toBeTruthy();
    expect(within(asks).getByText('Filed by Claude')).toBeTruthy();
    expect(within(asks).getByText(/Recommended/)).toBeTruthy();
    expect(
      within(asks).getByText('One path to test. People without email access on this device wait for the link.'),
    ).toBeTruthy();
    expect(within(asks).getByText(/Ready after answering.*Schedule the pilot sessions/)).toBeTruthy();
    expect(within(asks).queryByText(independent.title)).toBeNull();
    expect(within(asks).getByRole('navigation', { name: 'Decision context' }).textContent).toContain(
      'Ship the new sign-in page',
    );
    const areas = screen.getByRole('region', { name: 'Across your areas' });
    expect(within(areas).getByText('34 seconds').getAttribute('data-goal-result')).toBe('missed');
    expect(within(areas).getByRole('progressbar').getAttribute('aria-valuetext')).toContain('1 of 3 done');
    expect(within(areas).getByRole('img', { name: 'Phase complete' })).toBeTruthy();
    const outcomes = screen.getByRole('region', { name: 'Handled by agents' });
    expect(within(outcomes).getByRole('link', { name: phase.title }).getAttribute('href')).toBe(`/tasks/${phase.id}`);
    const closure = within(outcomes).getByText('Closed by example').closest('li')!;
    expect(closure.textContent).toMatch(/^Recorded the results/u);
    expect(within(closure).getByRole('link', { name: 'Build report' }).getAttribute('href')).toBe(
      'https://example.test/build-checks',
    );
    const shipped = within(outcomes).getByText('Closed by example · Live').closest('li')!;
    expect(within(shipped).getByText('Published the new sign-in page.')).toBeTruthy();

    const review = within(asks).getByRole('link', { name: 'Review decision' });
    expect(review.getAttribute('href')).toBe(`/tasks/focus?area=web&task=${decision.id}`);
    fireEvent.click(review);
    const pick = await screen.findByRole('radio', { name: /Email link and password/ });
    fireEvent.click(pick);
    fireEvent.click(await enabledButton('Answer'));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    await waitFor(() => expect(decision.status).toBe('closed'));
    fireEvent.click(screen.getByRole('link', { name: 'Back to Home' }));
    expect(await screen.findByText('Nothing needs your response.')).toBeTruthy();
    expect(screen.queryByRole('link', { name: 'Connect an agent' })).toBeNull();
    expect((await api.task(waiting.id, 'web')).task.ready).toBe(true);
    expect((await api.task(independent.id, 'web')).task.ready).toBe(true);
  } finally {
    vi.useRealTimers();
  }
});

it('marks a phase complete only once it closes, even when parked work is all it has left', async () => {
  const { api } = planningFixture({ parkedInOpenPhase: true });
  renderApp('/tasks', api);
  const areas = await screen.findByRole('region', { name: 'Across your areas' });
  // Its only open task is parked, which progress leaves out.
  expect(within(areas).getByText('1 of 1 done')).toBeTruthy();
  expect(within(areas).queryByRole('img', { name: 'Phase complete' })).toBeNull();
});

it('says which tasks an answer alone leaves waiting, because they also wait on other work', async () => {
  const { api, decision, independent, waiting } = planningFixture();
  api.state.tasks.push({
    ...waiting,
    id: 'web-trail',
    title: 'Bring back interactive trail maps',
    dependencies: [
      { id: decision.id, type: 'blocks', title: null, status: null },
      { id: independent.id, type: 'blocks', title: null, status: null },
    ],
  });
  renderApp('/tasks', api);
  const asks = await screen.findByRole('region', { name: 'Waiting for you' });
  expect(within(asks).getByText('1 task also waits on other work · Bring back interactive trail maps')).toBeTruthy();
  expect(within(asks).getByText('Ready after answering · Schedule the pilot sessions')).toBeTruthy();
});

it('refreshes Home and the sidebar together for remote changes while the tab is visible', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  try {
    const { api, decision, independent } = planningFixture();
    const home = vi.fn(api.home!);
    const board = vi.fn(api.board);
    renderApp('/tasks', { ...api, home, board }, new QueryClient());
    const waiting = () => screen.getByRole('link', { name: /^Waiting for you/u });
    const ask = await screen.findByRole('region', { name: 'Waiting for you' });
    expect(home).toHaveBeenCalledTimes(1);
    expect(waiting().textContent).toContain('1');

    await api.updateTask(independent.id, 'web', { addLabels: ['human'] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOME_POLL_MS + 10);
    });
    expect((await within(ask).findByRole('link', { name: 'Open Waiting for you' })).getAttribute('href')).toBe(
      '/tasks?view=waiting',
    );
    expect(within(ask).getAllByRole('heading', { level: 3 })).toHaveLength(1);
    expect(waiting().textContent).toContain('2');
    expect(home).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByRole('link', { name: 'Settings' }));
    await screen.findByRole('heading', { level: 1, name: 'Settings' });
    await api.choose(decision.id, 'web', 'a');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOME_POLL_MS + 10);
    });
    expect(home).toHaveBeenCalledTimes(3);
    expect(waiting().textContent).toContain('1');

    focusManager.setFocused(false);
    await api.updateTask(independent.id, 'web', { removeLabels: ['human'] });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(HOME_POLL_MS + 10);
    });
    expect(home).toHaveBeenCalledTimes(3);
    expect(waiting().textContent).toContain('1');

    await act(async () => {
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(waiting().textContent).toBe('Waiting for you'));
    expect(home).toHaveBeenCalledTimes(4);
    expect(board).not.toHaveBeenCalled();
  } finally {
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  }
});

it('offers read-only viewers the exact task and lets an empty workspace stay on Home', async () => {
  const { api, decision } = planningFixture();
  const readOnly = renderApp('/tasks', {
    ...api,
    home: async () => {
      const page = (await api.home!())!;
      return { ...page, canDecide: false, asks: page.asks.map((ask) => ({ ...ask, canDecide: false })) };
    },
  });
  const fallback = await screen.findByRole('link', { name: 'View task' });
  expect(fallback.getAttribute('href')).toBe(`/tasks/${decision.id}`);
  expect(screen.queryByRole('link', { name: 'Review decision' })).toBeNull();
  readOnly.unmount();

  const empty = createFixtureTasksApi({ seed: { ...emptySeed(), home: {} } });
  const withoutManageGrant = renderApp('/tasks', {
    ...empty,
    home: async () => ({ ...(await empty.home!())!, canManageAreas: false }),
  });
  expect(await screen.findByText('No Areas to show.')).toBeTruthy();
  expect(screen.queryByRole('link', { name: 'Create an Area' })).toBeNull();
  expect(screen.getByText('Nothing needs your response.')).toBeTruthy();
  expect(screen.getByText('No recent agent outcomes.')).toBeTruthy();
  withoutManageGrant.unmount();

  renderApp('/tasks', empty);
  fireEvent.click(await screen.findByRole('link', { name: 'Create an Area' }));
  const form = await screen.findByRole('form', { name: 'New Area' });
  const name = within(form).getByRole('textbox', { name: 'Name' });
  expect(document.activeElement).toBe(name);
  fireEvent.keyDown(name, { key: 'Escape' });
  const newArea = await enabledButton('New Area');
  expect(document.activeElement).toBe(newArea);
  fireEvent.click(newArea);
  const reopened = await screen.findByRole('form', { name: 'New Area' });
  fireEvent.change(within(reopened).getByRole('textbox', { name: 'Name' }), { target: { value: 'Example Support' } });
  fireEvent.change(within(reopened).getByRole('textbox', { name: 'Prefix' }), { target: { value: 'support' } });
  fireEvent.click(await enabledButton('Create Area', reopened));
  await within(await screen.findByRole('list', { name: 'Areas' })).findByRole('link', { name: 'Example Support' });
  fireEvent.click(screen.getByRole('link', { name: 'Home' }));
  const areas = await screen.findByRole('region', { name: 'Across your areas' });
  expect(within(areas).getByRole('link', { name: 'Example Support' })).toBeTruthy();
  expect((await screen.findByRole('link', { name: 'Connect an agent' })).getAttribute('href')).toBe(
    'https://ntasks.notice.cx/docs/agents#set-up-with-one-command',
  );
});

it('opens an active Area outside the Home preview through the full Area list', async () => {
  const example = fixtureSeed(Date.now()).projects[0]!;
  const seed = {
    ...emptySeed(),
    home: {},
    projects: Array.from({ length: 13 }, (_, index) => ({
      ...example,
      projectId: `area-${index + 1}`,
      logicalKey: `area-${index + 1}`,
      displayName: `Example Area ${index + 1}`,
      prefix: `a${index + 1}`,
    })),
  };
  const api = createFixtureTasksApi({ seed });
  renderApp('/tasks', {
    ...api,
    home: async () => {
      const page = (await api.home!())!;
      return { ...page, areas: page.areas.slice(0, 12) };
    },
  });
  const preview = await screen.findByRole('region', { name: 'Across your areas' });
  expect(within(preview).queryByRole('link', { name: 'Example Area 13' })).toBeNull();
  fireEvent.click(await within(preview).findByRole('link', { name: 'View all Areas' }));
  const all = await screen.findByRole('list', { name: 'Areas' });
  expect(within(all).getByRole('link', { name: 'Example Area 13' }).getAttribute('href')).toBe('/areas/area-13');
});

it('requests Home in the selected workspace and distinguishes an older server from a refusal', async () => {
  const fetch = vi.fn(async (_path: string, _init?: RequestInit) =>
    Response.json({ error: 'not_found' }, { status: 404 }),
  );
  const api = createHttpTasksApi(fetch);
  api.selectWorkspace('first');
  expect(await api.home()).toBeNull();
  expect(fetch.mock.calls[0]?.[0]).toBe('/api/home');
  expect(new Headers(fetch.mock.calls[0]?.[1]?.headers).get('x-ntasks-workspace')).toBe('first');
  fetch.mockResolvedValueOnce(Response.json({ error: 'insufficient_scope' }, { status: 403 }));
  await expect(api.home()).rejects.toMatchObject<Partial<ApiError>>({ status: 403 });
});
