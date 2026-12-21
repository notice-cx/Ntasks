import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureSeed } from '@/api/fixture-data';
import { zonedTime } from '@/lib/dates';
import { backLabel, laterChoices, typedTime } from '@/lib/review-later';
import { renderApp } from './render';

function current(): string | null {
  return document.querySelector('[data-focus-decision]')?.getAttribute('data-focus-decision') ?? null;
}

function inbox(): string[] {
  return [...document.querySelectorAll('[data-inbox-row]')].map((row) => row.getAttribute('data-inbox-row')!);
}

describe('review later', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sets a request aside from Focus without changing the task', async () => {
    const api = createFixtureTasksApi();
    const before = structuredClone(api.state.tasks.find((task) => task.id === 'web-g7p2'));
    renderApp('/tasks/focus', api);
    expect(await screen.findByText('1 of 4')).toBeTruthy();
    expect(current()).toBe('web-g7p2');

    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Tomorrow morning/ }));
    await waitFor(() => expect(current()).toBe('web-d4x1'));
    expect(await screen.findByText(/web-g7p2 comes back to your list tomorrow at 9:00 AM/)).toBeTruthy();

    const board = await api.board('web');
    expect(Object.keys(board.reviewLater ?? {})).toEqual(['web-g7p2']);
    // The task, its priority, dates and version stay as they were: only this person's list changed.
    expect(api.state.tasks.find((task) => task.id === 'web-g7p2')).toEqual(before);
    await waitFor(() => expect(screen.getByText('1 of 3')).toBeTruthy());
  });

  it('offers no Undo for a save that ends after another workspace opened', async () => {
    const api = createFixtureTasksApi();
    const save = api.reviewLater!;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const undone = vi.fn();
    // Sent at once, in the workspace open then; only its answer waits.
    api.reviewLater = (id, project, at, options) => {
      const answer = save(id, project, at, options);
      if (at === null) undone(id);
      return at === null ? answer : held.then(() => answer);
    };
    renderApp('/tasks/focus', api);
    expect(await screen.findByText('1 of 4')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Tomorrow morning/ }));

    fireEvent.click(await screen.findByRole('button', { name: 'Example' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Example Labs' }));
    await screen.findByRole('link', { name: /Example research/ });
    await act(async () => {
      release();
      await held;
    });
    await act(async () => {
      vi.advanceTimersByTime(100);
    });
    expect(screen.queryByText(/comes back to your list/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(undone).not.toHaveBeenCalled();
  });

  it('sends one save while a typed time is on its way', async () => {
    const api = createFixtureTasksApi();
    const save = api.reviewLater!;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const sent = vi.fn();
    api.reviewLater = (id, project, at, options) => {
      sent(at);
      const answer = save(id, project, at, options);
      return held.then(() => answer);
    };
    renderApp('/tasks/focus', api);
    expect(await screen.findByText('1 of 4')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    const day = new Date(Date.now() + 2 * 86_400_000);
    const pad = (part: number) => String(part).padStart(2, '0');
    fireEvent.change(await screen.findByLabelText('Pick a time'), {
      target: { value: `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}T10:00` },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Set' }));
    await waitFor(() => expect((screen.getByRole('button', { name: 'Set' }) as HTMLButtonElement).disabled).toBe(true));
    fireEvent.submit(screen.getByLabelText('Pick a time').closest('form')!);
    expect(sent).toHaveBeenCalledTimes(1);
    await act(async () => {
      release();
      await held;
    });
  });

  it('closes the Undo of an earlier save once the request is set aside again', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks', api);
    fireEvent.click(await screen.findByRole('link', { name: /^Focus/ }));
    expect(await screen.findByText('1 of 4')).toBeTruthy();
    expect(current()).toBe('web-g7p2');
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Tomorrow morning/ }));
    expect(await screen.findByText(/web-g7p2 comes back to your list/)).toBeTruthy();

    fireEvent.click(screen.getByRole('link', { name: /^Back/ }));
    const later = await screen.findByRole('region', { name: 'Later' });
    fireEvent.click(within(later).getByRole('button', { name: /Later/ }));
    fireEvent.click(await within(later).findByRole('button', { name: /^Review now/ }));
    await waitFor(() => expect(inbox()).toContain('web-g7p2'));

    fireEvent.click(screen.getByRole('link', { name: /^Focus/ }));
    expect(await screen.findByText('1 of 4')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Next week/ }));
    await waitFor(async () => expect(Object.keys((await api.board('web')).reviewLater ?? {})).toEqual(['web-g7p2']));
    // Only the newer save offers Undo, once the earlier toast has gone; its Undo would clear the time just set.
    await act(async () => {
      vi.advanceTimersByTime(500);
    });
    expect(screen.getAllByRole('button', { name: 'Undo' })).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(async () => expect(Object.keys((await api.board('web')).reviewLater ?? {})).toEqual([]));
  });

  it('keeps it in Later until its time, and Review now brings it back early', async () => {
    const api = createFixtureTasksApi();
    await api.reviewLater!('web-d4x1', 'web', new Date(Date.now() + 2 * 3_600_000).toISOString());
    renderApp('/tasks?view=waiting', api);
    const later = await screen.findByRole('region', { name: 'Later' });
    await waitFor(() => expect(inbox()).toContain('web-g7p2'));
    expect(inbox()).not.toContain('web-d4x1');

    fireEvent.click(within(later).getByRole('button', { name: /Later/ }));
    const row = later.querySelector('[data-later-row="web-d4x1"]')!;
    expect(row.textContent).toMatch(/Back (today|tomorrow) at \d{1,2}:\d{2} [AP]M · /u);
    fireEvent.click(within(row as HTMLElement).getByRole('button', { name: /^Review now/ }));
    await waitFor(() => expect(inbox()).toContain('web-d4x1'));
    expect(screen.queryByRole('region', { name: 'Later' })).toBeNull();
  });

  it('shows a request that is part of a task as that task in Later, and no other group lists the task', async () => {
    const api = createFixtureTasksApi();
    await api.reviewLater!('web-g7p2', 'web', new Date(Date.now() + 2 * 3_600_000).toISOString());
    renderApp('/tasks', api);
    const later = await screen.findByRole('region', { name: 'Later' });
    fireEvent.click(within(later).getByRole('button', { name: /Later/ }));
    const row = later.querySelector('[data-later-row="web-g7p2"]') as HTMLElement;
    const link = within(row).getByRole('link', { name: 'Send the new sign-in page to every visitor' });
    expect(link.getAttribute('href')).toMatch(/web-k3m9\.3$/u);
    expect(
      within(row).getByRole('button', { name: 'Review now: Send the new sign-in page to every visitor' }),
    ).toBeTruthy();
    expect(document.querySelector('[data-task-row="web-k3m9.3"]')).toBeNull();
    expect(inbox()).not.toContain('web-g7p2');
  });

  it('keeps a request set aside in Later on a board filtered by a value only its task holds', async () => {
    const api = createFixtureTasksApi();
    // The filtered read holds only the task, so the request and its Later time come from the whole read.
    api.state.tasks.find((task) => task.id === 'web-k3m9.3')!.fields = { area: 'Sign-in' };
    await api.reviewLater!('web-g7p2', 'web', new Date(Date.now() + 2 * 3_600_000).toISOString());
    renderApp('/tasks?project=web&field.area=Sign-in', api);
    const later = await screen.findByRole('region', { name: 'Later' });
    fireEvent.click(within(later).getByRole('button', { name: /Later/ }));
    const row = later.querySelector('[data-later-row="web-g7p2"]') as HTMLElement;
    expect(within(row).getByRole('link', { name: 'Send the new sign-in page to every visitor' })).toBeTruthy();
    expect(inbox()).toEqual([]);
    expect(document.querySelector('[data-task-row="web-k3m9.3"]')).toBeNull();
  });

  it('comes back on its own when its time passes, without another read', async () => {
    const api = createFixtureTasksApi();
    await api.reviewLater!('web-d4x1', 'web', new Date(Date.now() + 5 * 60_000).toISOString());
    renderApp('/tasks?view=waiting', api);
    await screen.findByRole('region', { name: 'Later' });
    expect(inbox()).not.toContain('web-d4x1');
    await act(async () => {
      vi.advanceTimersByTime(5 * 60_000 + 100);
    });
    await waitFor(() => expect(inbox()).toContain('web-d4x1'));
  });

  it('brings a request back early when its proposal changes or it becomes more urgent', async () => {
    const api = createFixtureTasksApi();
    const task = api.state.tasks.find((entry) => entry.id === 'web-d4x1')!;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    await api.reviewLater!('web-d4x1', 'web', tomorrow);
    expect((await api.board('web')).reviewLater).toHaveProperty('web-d4x1');
    task.proposalVersion = 'changed-proposal';
    expect((await api.board('web')).reviewLater).not.toHaveProperty('web-d4x1');

    await api.reviewLater!('web-d4x1', 'web', tomorrow);
    task.priority = Math.max(0, task.priority - 1);
    expect((await api.board('web')).reviewLater).not.toHaveProperty('web-d4x1');

    // A due date before the time comes first.
    task.dueAt = new Date(Date.now() + 3_600_000).toISOString();
    await api.reviewLater!('web-d4x1', 'web', tomorrow);
    expect((await api.board('web')).reviewLater?.['web-d4x1']).toBe(task.dueAt);
    // A due date changed afterwards brings it back, even to a later one.
    await api.updateTask('web-d4x1', 'web', {
      dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10),
    });
    expect((await api.board('web')).reviewLater).not.toHaveProperty('web-d4x1');
  });

  it('keeps a request back once a priority rise is undone, and refuses one changed since the page showed it', async () => {
    const api = createFixtureTasksApi();
    const task = api.state.tasks.find((entry) => entry.id === 'web-d4x1')!;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    const priority = task.priority;
    await api.reviewLater!('web-d4x1', 'web', tomorrow);
    await api.updateTask('web-d4x1', 'web', { priority: Math.max(0, priority - 1) });
    await api.updateTask('web-d4x1', 'web', { priority });
    expect((await api.board('web')).reviewLater).not.toHaveProperty('web-d4x1');
    await expect(api.reviewLater!('web-d4x1', 'web', tomorrow, { proposalVersion: 'f'.repeat(32) })).rejects.toThrow(
      /changed after this page showed it/u,
    );
  });

  it('brings an approval back early when the pull request it gates changes', async () => {
    const api = createFixtureTasksApi();
    const gate = api.state.tasks.find((task) => task.issueType === 'gate' && task.status === 'open' && !task.steps)!;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    await api.reviewLater!(gate.id, gate.project, tomorrow);
    expect((await api.board(gate.project)).reviewLater).toHaveProperty(gate.id);
    await api.updateTask(gate.id, gate.project, {
      addExternalLinks: [{ url: 'https://github.com/example/app/pull/12', title: 'The change', kind: 'pull-request' }],
    });
    expect((await api.board(gate.project)).reviewLater).not.toHaveProperty(gate.id);
  });

  it('drops the time of an approval answered and then disputed', async () => {
    const api = createFixtureTasksApi();
    const gate = api.state.tasks.find((task) => task.issueType === 'gate' && task.status === 'open' && !task.steps)!;
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    await api.reviewLater!(gate.id, gate.project, tomorrow);
    expect((await api.board(gate.project)).reviewLater).toHaveProperty(gate.id);
    await api.resolveGate(gate.id, gate.project);
    await api.dispute(gate.id, gate.project);
    expect((await api.board(gate.project)).reviewLater).not.toHaveProperty(gate.id);
  });

  it('answers until when, leaves it off Home meanwhile, and brings it back once its wording is edited', async () => {
    const api = createFixtureTasksApi({ seed: { ...fixtureSeed(Date.now()), home: {} } });
    const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
    expect((await api.home!())!.asks.map((ask) => ask.taskId)).toContain('web-d4x1');
    expect(await api.reviewLater!('web-d4x1', 'web', tomorrow)).toBe(tomorrow);
    expect((await api.home!())!.asks.map((ask) => ask.taskId)).not.toContain('web-d4x1');
    await api.updateTask('web-d4x1', 'web', { title: 'Pick the onboarding headline again' });
    expect((await api.board('web')).reviewLater).not.toHaveProperty('web-d4x1');
    expect((await api.home!())!.asks.map((ask) => ask.taskId)).toContain('web-d4x1');
    expect(await api.reviewLater!('web-d4x1', 'web', null)).toBeNull();
  });
});

describe('review later times', () => {
  it('names times by the clock of the person’s time zone, across a clock change', () => {
    // Clocks in New York move forward at 2:00 on 2026-03-08.
    expect(new Date(zonedTime('2026-03-07', 9 * 60, 'America/New_York')).toISOString()).toBe(
      '2026-03-07T14:00:00.000Z',
    );
    expect(new Date(zonedTime('2026-03-08', 9 * 60, 'America/New_York')).toISOString()).toBe(
      '2026-03-08T13:00:00.000Z',
    );
    expect(typedTime('2026-12-21T09:30', 'America/Los_Angeles')).toBe('2026-12-21T17:30:00.000Z');
    expect(typedTime('tomorrow', 'America/Los_Angeles')).toBeNull();
    // Late on the day the clocks moved, which is already the next day in UTC.
    expect(typedTime('2027-03-14T23:30', 'America/New_York')).toBe('2027-03-15T03:30:00.000Z');
    // A time the clocks skip, read by the clock before the change, and one they show twice, at its first showing.
    expect(typedTime('2026-03-08T02:30', 'America/New_York')).toBe('2026-03-08T07:30:00.000Z');
    expect(typedTime('2026-11-01T01:30', 'America/New_York')).toBe('2026-11-01T05:30:00.000Z');
    // Lord Howe Island moves its clocks by half an hour: 10:30 ahead of UTC once they move back on 2027-04-04.
    expect(new Date(zonedTime('2027-04-04', 9 * 60, 'Australia/Lord_Howe')).toISOString()).toBe(
      '2027-04-03T22:30:00.000Z',
    );
    expect(typedTime('2027-04-04T01:45', 'Australia/Lord_Howe')).toBe('2027-04-03T14:45:00.000Z');
  });

  it('offers this evening, tomorrow morning and next week', () => {
    // Wednesday, 7:00 in Los Angeles.
    const wednesday = Date.parse('2026-12-16T15:00:00.000Z');
    expect(laterChoices(wednesday, 'America/Los_Angeles')).toEqual([
      { label: 'This evening', at: '2026-12-17T02:00:00.000Z' },
      { label: 'Tomorrow morning', at: '2026-12-17T17:00:00.000Z' },
      { label: 'Next week', at: '2026-12-21T17:00:00.000Z' },
    ]);
    // Late in the evening the next choice is the next morning, a date later.
    const late = Date.parse('2026-12-17T06:00:00.000Z');
    expect(laterChoices(late, 'America/Los_Angeles').map((choice) => choice.label)).toEqual([
      'Tomorrow morning',
      'Next week',
    ]);
    expect(backLabel('2026-12-17T17:00:00.000Z', late, 'America/Los_Angeles')).toBe('tomorrow at 9:00 AM');
    expect(backLabel('2026-12-21T17:00:00.000Z', late, 'America/Los_Angeles')).toBe('Mon, Dec 21 at 9:00 AM');
    expect(backLabel('2027-01-04T17:00:00.000Z', late, 'America/Los_Angeles')).toBe('Mon, Jan 4, 2027 at 9:00 AM');
  });
});
