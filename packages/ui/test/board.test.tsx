import { focusManager } from '@tanstack/react-query';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { areaCalls } from '@/api/areas';
import { ApiError } from '@/api/client';
import { createFixtureTasksApi } from '@/api/fixture';
import { FIXTURE_ACTOR } from '@/api/fixture-data';
import { newQueryClient } from '@/App';
import { SOURCE_URL } from '@/lib/page-state';
import { NO_FILTERS, readBoard } from '@/lib/board-read';
import { UNDO_WINDOW_MS } from '@/lib/answer-queue';
import { enabledButton, renderApp } from './render';

/** The ids of the rows in a group, in order. */
function rowIds(group: HTMLElement): string[] {
  return [...group.querySelectorAll('[data-task-row]')].map((row) => row.getAttribute('data-task-row') ?? '');
}

const group = (name: string) => screen.findByRole('region', { name });

describe('the board', () => {
  it('opens on what waits for you, then each status without an empty Next group', async () => {
    renderApp('/tasks');
    const waiting = await group('Waiting for you');
    // Approvals first among equal urgency, then the oldest question.
    expect(rowIds(waiting)).toEqual(['web-g7p2', 'web-d4x1', 'docs-r4s9', 'web-q8n5']);
    expect(within(waiting).getByText('4')).toBeTruthy();
    const order = [...document.querySelectorAll('[data-group]')].map((section) => section.getAttribute('data-group'));
    expect(order).toEqual(['waiting', 'in-progress', 'open', 'blocked', 'parked', 'done']);
  });

  it('lists every other task once, in the group its status mark names', async () => {
    renderApp('/tasks');
    const open = await group('Open');
    // Live work by priority: the top-priority bug leads. An epic is a row too, with its progress.
    expect(rowIds(open)[0]).toBe('web-b2r6');
    expect(rowIds(open)).toContain('web-k3m9');
    expect(within(open).getByRole('img', { name: '1 of 4 done' })).toBeTruthy();
    expect(rowIds(await group('In progress')).sort()).toEqual(['docs-n6j1', 'web-k3m9.2', 'web-w6n2']);
    // Blocked by status, and open but waiting on a task that is not closed.
    expect(rowIds(await group('Blocked')).sort()).toEqual(['docs-k8f2', 'docs-w8e3', 'web-k3m9.4']);
    const all = [...document.querySelectorAll('[data-group]:not([data-group="waiting"]) [data-task-row]')].map((row) =>
      row.getAttribute('data-task-row'),
    );
    expect(all).not.toContain('web-d4x1');
    expect(all).not.toContain('web-g7p2');
    // The approval is part of the task it holds, so the two are one row in Waiting for you, which shows the task.
    expect(all).not.toContain('web-k3m9.3');
    const approval = (await group('Waiting for you')).querySelector<HTMLElement>('[data-inbox-row="web-g7p2"]')!;
    expect(within(approval).getAllByText('web-k3m9.3').length).toBeGreaterThan(0);
    expect(
      within(approval).getByRole('link', { name: 'Send the new sign-in page to every visitor' }).getAttribute('href'),
    ).toBe('/tasks/web-k3m9.3');
    expect(new Set(all).size).toBe(all.length);
  });

  it('uses a registered Project’s delivery count and destination', async () => {
    const api = createFixtureTasksApi();
    const root = api.state.tasks.find((task) => task.id === 'web-k3m9')!;
    root.acceptance = '- [ ] A sign-in works.';
    renderApp('/tasks', {
      ...api,
      board: async (...args) => {
        const board = await api.board(...args);
        return {
          ...board,
          epics:
            board.epics?.map((entry) =>
              entry.id === root.id ? { ...entry, projectProgress: { done: 3, total: 5, retired: 0 } } : entry,
            ) ?? null,
        };
      },
    });
    const open = await group('Open');
    const row = open.querySelector<HTMLElement>('[data-task-row="web-k3m9"]')!;
    expect(within(row).getByRole('link', { name: root.title }).getAttribute('href')).toBe(
      '/areas/web/projects/web-k3m9',
    );
    expect(within(row).getByText('3 of 5 done')).toBeTruthy();
    expect(within(row).queryByRole('img', { name: '1 of 4 done' })).toBeNull();
    expect(within(row).queryByLabelText('0 of 1 checks done')).toBeNull();
  });

  it('offers one search reset while keeping the selected Area', async () => {
    renderApp('/tasks?view=waiting&area=docs&q=nothing-like-this');
    expect(await screen.findByText('No requests match this search')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }));
    const waiting = await group('Waiting for you');
    expect(rowIds(waiting)).toEqual(['docs-r4s9']);
  });

  it('names the Area when no requests are waiting there', async () => {
    const api = createFixtureTasksApi();
    const request = api.state.tasks.find((task) => task.id === 'docs-r4s9')!;
    request.status = 'closed';
    renderApp('/tasks?view=waiting&area=docs', api);
    expect(await screen.findByText(/^Nothing is waiting for you in /)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('shows last activity on a held task without the helper name', async () => {
    renderApp('/tasks');
    const held = (await group('In progress')).querySelector('[data-task-row="web-k3m9.2"]') as HTMLElement;
    expect(held.textContent).not.toContain('a11y-check-1');
    expect(held.querySelector('[data-row-activity]')?.textContent).toContain('12m');
    const unheld = (await group('Open')).querySelector('[data-task-row="web-b2r6"]') as HTMLElement;
    expect(unheld.querySelector('[data-row-helper], [data-row-activity]')).toBeNull();
  });

  it('shows estimates on ready tasks only when set', async () => {
    renderApp('/tasks');
    const open = await group('Open');
    const estimate = (section: HTMLElement, id: string) =>
      section.querySelector(`[data-task-row="${id}"] [data-row-estimate]`)?.textContent ?? null;
    expect(estimate(open, 'web-b2r6')).toContain('45m');
    expect(estimate(open, 'web-t5w3')).toBeNull();
    // A task someone holds is past choosing, whatever its estimate.
    expect(estimate(await group('In progress'), 'web-k3m9.2')).toBeNull();
  });

  it('folds Done, and opens it on a press', async () => {
    renderApp('/tasks');
    const done = await group('Done');
    expect(rowIds(done)).toEqual([]);
    fireEvent.click(within(done).getByRole('button', { name: /Done/ }));
    expect(rowIds(done)).toContain('web-h1z8');
    expect(done.querySelector('[data-task-row="web-h1z8"]')?.getAttribute('data-status-tint')).toBe('closed');
    expect(done.querySelector('[data-task-row="web-j6y4"]')?.getAttribute('data-status-tint')).toBe('done');
  });

  it('shows the view the tabs pick, which is part of the address', async () => {
    renderApp('/tasks');
    await group('Waiting for you');
    const views = screen.getByRole('group', { name: 'View' });
    fireEvent.click(within(views).getByRole('button', { name: 'Active' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Parked' })).toBeNull());
    expect(screen.queryByRole('region', { name: 'Done' })).toBeNull();
    fireEvent.click(within(views).getByRole('button', { name: 'Done' }));
    const done = await group('Done');
    expect(screen.queryByRole('region', { name: 'Waiting for you' })).toBeNull();
    // In the Done view the group is open.
    expect(rowIds(done)).toContain('web-h1z8');
  });

  it('narrows the groups by the filters, which are the address, and shows each one set', async () => {
    renderApp('/tasks?status=blocked');
    const blocked = await group('Blocked');
    await waitFor(() => expect(rowIds(blocked).sort()).toEqual(['docs-k8f2', 'docs-w8e3', 'web-k3m9.4']));
    // The blocked task an approval is part of stays one row with it in Waiting for you.
    expect(rowIds(await group('Waiting for you'))).toEqual(['web-g7p2']);
    expect(screen.queryByRole('region', { name: 'Open' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Clear Status: Blocked' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Clear Status: Blocked' }));
    expect(await group('Open')).toBeTruthy();
  });

  it('sets a filter from the Filter menu', async () => {
    renderApp('/tasks');
    await group('Open');
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Priority' }), { target: { value: 'top' } });
    await waitFor(() => expect(screen.queryByRole('region', { name: 'In progress' })).toBeNull());
    expect(rowIds(await group('Open'))).toEqual(['web-b2r6']);
    expect(screen.getByRole('button', { name: 'Filter, 1 set' })).toBeTruthy();
  });

  it("filters one project's board by a custom field from the Filter menu, through the server's filter", async () => {
    const api = createFixtureTasksApi();
    const board = vi.spyOn(api, 'board');
    renderApp('/tasks?project=web', api);
    await group('Open');
    fireEvent.click(screen.getByRole('button', { name: 'Filter, 1 set' }));
    const area = await screen.findByRole('combobox', { name: 'Product area' });
    // Each option with how many of the project's tasks hold it.
    expect([...area.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
      'Any',
      'Accessibility · 1',
      'Email · 1',
      'Sign-in · 0',
      'Performance · 0',
    ]);
    expect(screen.queryByRole('combobox', { name: 'Sprint' })).toBeNull();
    fireEvent.change(area, { target: { value: 'Accessibility' } });
    await waitFor(() => expect(rowIds(document.body)).toEqual(['web-k3m9.2']));
    expect(board).toHaveBeenCalledWith('web', expect.anything(), { area: 'Accessibility' });
    expect(screen.queryByRole('region', { name: 'Open' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Filter, 2 set' })).toBeTruthy();
    // The menu's counts stay the whole project's, as for every other filter.
    const project = screen.getByRole('combobox', { name: 'Area' }) as HTMLSelectElement;
    expect(project.selectedOptions[0]?.textContent).toBe('Example web app · 12');

    fireEvent.click(screen.getByRole('button', { name: 'Clear Product area: Accessibility' }));
    expect(rowIds(await group('Open'))).toContain('web-b2r6');
  });

  it('reads a filter by a custom field from the address, and drops it when another project is picked', async () => {
    renderApp('/tasks?project=web&field.customer_facing=true');
    await waitFor(() => expect(rowIds(document.body).sort()).toEqual(['web-b2r6', 'web-k3m9.2']));
    expect(screen.getByRole('button', { name: 'Clear Customer facing: Yes' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Filter, 2 set' }));
    fireEvent.change(await screen.findByRole('combobox', { name: 'Area' }), { target: { value: 'docs' } });
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Clear Customer facing: Yes' })).toBeNull());
    expect(screen.getByRole('button', { name: 'Clear Area: Example docs' })).toBeTruthy();
    expect(screen.queryByRole('combobox', { name: 'Customer facing' })).toBeNull();
  });

  it('keeps an approval with the task it is part of on a board filtered by a value only the task holds', async () => {
    const api = createFixtureTasksApi();
    // The approval web-g7p2 holds no field value; the task it is part of does.
    api.state.tasks.find((task) => task.id === 'web-k3m9.3')!.fields = { area: 'Sign-in' };
    renderApp('/tasks?project=web&field.area=Sign-in', api);
    const waiting = await group('Waiting for you');
    expect(rowIds(waiting)).toEqual(['web-g7p2']);
    const approval = waiting.querySelector<HTMLElement>('[data-inbox-row="web-g7p2"]')!;
    expect(
      within(approval).getByRole('link', { name: 'Send the new sign-in page to every visitor' }).getAttribute('href'),
    ).toBe('/tasks/web-k3m9.3');
    // The pair is that one row: no other group lists the task.
    expect([...document.querySelectorAll('[data-group]:not([data-group="waiting"])')]).toEqual([]);
  });

  it('leaves out an approval and its task on a board filtered by a value the task does not hold', async () => {
    const api = createFixtureTasksApi();
    api.state.tasks.find((task) => task.id === 'web-k3m9.3')!.fields = { area: 'Sign-in' };
    renderApp('/tasks?project=web&field.area=Email', api);
    await waitFor(() => expect(rowIds(document.body)).toEqual(['web-b2r6']));
    expect(document.querySelector('[data-inbox-row="web-g7p2"]')).toBeNull();
  });

  it('offers no custom field to filter by while several projects are in view', async () => {
    renderApp('/tasks?field.area=Email');
    await group('Open');
    fireEvent.click(screen.getByRole('button', { name: 'Filter' }));
    await screen.findByRole('combobox', { name: 'Priority' });
    expect(screen.queryByRole('combobox', { name: 'Product area' })).toBeNull();
    // A filter by one project's field does not narrow a board of several projects.
    expect(screen.queryByRole('button', { name: /Clear Product area/ })).toBeNull();
    expect(rowIds(await group('Open'))).toContain('docs-m2v7');
  });

  it('searches by title or id', async () => {
    renderApp('/tasks');
    await group('Open');
    fireEvent.change(screen.getAllByRole('searchbox', { name: 'Search tasks' })[0] as HTMLElement, {
      target: { value: 'reset link' },
    });
    await waitFor(() => expect(rowIds(document.body)).toEqual(['web-b2r6']));
  });

  it('claims a task from its row', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks', api);
    await group('Open');
    const row = document.querySelector('[data-task-row="web-t5w3"]') as HTMLElement;
    fireEvent.click(await enabledButton('Claim', row));
    expect(await screen.findByText('Claimed web-t5w3')).toBeTruthy();
    const task = api.state.tasks.find((entry) => entry.id === 'web-t5w3');
    expect(task?.assignee).toBe(FIXTURE_ACTOR);
    expect(task?.status).toBe('in_progress');
  });

  describe('the action keys on the row that holds focus', () => {
    /** Puts focus on a row's title, as Tab does, and presses `key` there. */
    async function press(key: string, id = 'web-t5w3'): Promise<HTMLElement> {
      await group('Open');
      const row = document.querySelector(`[data-task-row="${id}"]`) as HTMLElement;
      // The keys wait for the sign-in's permissions, as the row's buttons do.
      await enabledButton('Claim', row);
      const title = within(row).getByRole('link');
      title.focus();
      fireEvent.keyDown(title, { key });
      return row;
    }
    const task = (api: ReturnType<typeof createFixtureTasksApi>, id = 'web-t5w3') =>
      api.state.tasks.find((entry) => entry.id === id);

    it('M claims the task', async () => {
      const api = createFixtureTasksApi();
      renderApp('/tasks', api);
      await press('m');
      await waitFor(() => expect(task(api)?.assignee).toBe(FIXTURE_ACTOR));
    });

    it('A gives the task to someone picked from the people on the board', async () => {
      const api = createFixtureTasksApi();
      renderApp('/tasks', api);
      await press('a');
      const menu = await screen.findByRole('menu', { name: 'Assign web-t5w3 to' });
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Codex' }));
      await waitFor(() => expect(task(api)?.assignee).toBe('agent:codex'));
    });

    it('A offers the people holding work the filters hide', async () => {
      renderApp('/tasks?status=open');
      // Codex holds web-k3m9.2, which is in progress.
      await press('a', 'web-b2r6');
      const menu = await screen.findByRole('menu', { name: 'Assign web-b2r6 to' });
      expect(within(menu).getByRole('menuitemradio', { name: 'Codex' })).toBeTruthy();
    });

    it('P sets its priority', async () => {
      const api = createFixtureTasksApi();
      renderApp('/tasks', api);
      await press('p');
      const menu = await screen.findByRole('menu', { name: 'Priority of web-t5w3' });
      fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Top' }));
      await waitFor(() => expect(task(api)?.priority).toBe(0));
    });

    it('Z opens the form that parks it', async () => {
      const api = createFixtureTasksApi();
      renderApp('/tasks', api);
      await press('z');
      fireEvent.change(await screen.findByLabelText(/Park until/), { target: { value: '2030-01-15' } });
      fireEvent.click(screen.getByRole('button', { name: 'Park' }));
      await waitFor(() => expect(task(api)?.deferUntil).toContain('2030-01-15'));
    });

    it('leaves a key typed into the row menu to the menu', async () => {
      const api = createFixtureTasksApi();
      renderApp('/tasks', api);
      await press('p');
      // The menu renders outside the row, but React passes its keys up to the row.
      const menu = await screen.findByRole('menu', { name: 'Priority of web-t5w3' });
      fireEvent.keyDown(within(menu).getByRole('menuitem', { name: 'Back' }), { key: 'm' });
      expect(task(api)?.assignee).toBeNull();
    });

    it('puts focus on the row’s menu button when the menu a key opened closes', async () => {
      renderApp('/tasks');
      const row = await press('a');
      await screen.findByRole('menu', { name: 'Assign web-t5w3 to' });
      fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
      await waitFor(() =>
        expect(document.activeElement).toBe(within(row).getByRole('button', { name: 'Actions for web-t5w3' })),
      );
    });

    it('undoes a priority picked from the row’s menu, and says so, after the menu has closed', async () => {
      const api = createFixtureTasksApi();
      renderApp('/tasks', api);
      await press('p');
      fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Top' }));
      await waitFor(() => expect(task(api)?.priority).toBe(0));
      expect(screen.queryByRole('menu')).toBeNull();
      const saved = (await screen.findByText('Saved the priority')).closest('li') as HTMLElement;
      fireEvent.click(within(saved).getByRole('button', { name: 'Undo' }));
      await waitFor(() => expect(task(api)?.priority).toBe(3));
      expect(await screen.findByText('Reverted the priority')).toBeTruthy();
    });
  });

  it('parks a task from its menu, until the date given', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks', api);
    await group('Open');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for web-t5w3' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Park/ }));
    fireEvent.change(await screen.findByLabelText(/Park until/), { target: { value: '2030-01-15' } });
    fireEvent.click(screen.getByRole('button', { name: 'Park' }));
    expect(await screen.findByText('Parked web-t5w3 until 2030-01-15')).toBeTruthy();
    expect(api.state.tasks.find((entry) => entry.id === 'web-t5w3')?.deferUntil).toContain('2030-01-15');
  });

  it('closes a task as done from its menu, with its evidence', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks', api);
    await group('Open');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for web-t5w3' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Close as/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Done' }));
    fireEvent.change(await screen.findByLabelText(/Evidence/), { target: { value: 'Renamed in 4d5e6f7.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close task' }));
    expect(await screen.findByText('Closed web-t5w3')).toBeTruthy();
    expect(api.state.tasks.find((entry) => entry.id === 'web-t5w3')?.status).toBe('closed');
  });

  it("copies a task's id from its menu, and says when it could not", async () => {
    renderApp('/tasks');
    await group('Open');
    const copy = async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Actions for web-t5w3' }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /Copy id/ }));
    };
    // jsdom has no clipboard, as a page served without HTTPS has none.
    await copy();
    expect(await screen.findByText('Could not copy web-t5w3')).toBeTruthy();
    const writeText = vi.fn().mockRejectedValueOnce(new Error('Denied')).mockResolvedValueOnce(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    try {
      await copy();
      await waitFor(() => expect(screen.getAllByText('Could not copy web-t5w3')).toHaveLength(2));
      await copy();
      expect(await screen.findByText('Copied web-t5w3')).toBeTruthy();
      expect(writeText).toHaveBeenLastCalledWith('web-t5w3');
    } finally {
      Reflect.deleteProperty(navigator, 'clipboard');
    }
  });

  it('says which project could not be read, and counts only what it could', async () => {
    const api = createFixtureTasksApi();
    const failing = {
      ...api,
      board: async (project: string, signal?: AbortSignal) => {
        if (project === 'docs') throw new Error('The task list: the server answered 503.');
        return api.board(project, signal);
      },
    };
    renderApp('/tasks', failing);
    expect(await screen.findByText(/1 Area could not be read/)).toBeTruthy();
    expect(rowIds(await group('Waiting for you'))).toEqual(['web-g7p2', 'web-d4x1', 'web-q8n5']);
  });

  it('reads the board again after a write, not when the window regains focus', async () => {
    const api = createFixtureTasksApi();
    let reads = 0;
    const counted = {
      ...api,
      board: (project: string, signal?: AbortSignal) => {
        reads += 1;
        return api.board(project, signal);
      },
    };
    // The app's own defaults, under which a read refetches when the window regains focus.
    const queryClient = newQueryClient();
    queryClient.setDefaultOptions({ queries: { ...queryClient.getDefaultOptions().queries, retry: false } });
    renderApp('/tasks', counted, queryClient);
    await group('Waiting for you');
    const first = reads;
    // The sidebar and the board share one read of each project.
    expect(first).toBe(2);
    // Older than the board's stale time, then the window loses and regains focus.
    queryClient
      .getQueryCache()
      .findAll({ queryKey: ['tasks'] })
      .forEach((query) => query.setState({ dataUpdatedAt: 0 }));
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads).toBe(first);
    focusManager.setFocused(undefined);
    // A write reads the boards again.
    const row = document.querySelector('[data-task-row="web-t5w3"]') as HTMLElement;
    fireEvent.click(await enabledButton('Claim', row));
    await waitFor(() => expect(reads).toBeGreaterThan(first));
  });

  it('counts a project whose latest read failed as not read, even with an earlier read in hand', async () => {
    const api = createFixtureTasksApi();
    const areas = await areaCalls(api).areas();
    const reads = new Map([
      ['web', { data: await api.board('web'), error: null }],
      ['docs', { data: await api.board('docs'), error: new Error('The task list: the server answered 503.') }],
    ]);
    const read = readBoard(areas, reads, NO_FILTERS);
    expect(read.complete).toBe(false);
    expect(read.broken.map((project) => project.key)).toEqual(['docs']);
    expect(read.allTasks.some((task) => task.project === 'docs')).toBe(false);
  });

  it('offers the sign-in page when nobody is signed in', async () => {
    const api = createFixtureTasksApi();
    const signedOut = {
      ...api,
      capabilities: () => Promise.reject(new ApiError('Sign in to see your tasks.', 401, 'sign_in_required')),
      projects: () => Promise.reject(new ApiError('Sign in to see your tasks.', 401, 'sign_in_required')),
    };
    for (const path of ['/tasks', '/tasks/web-b2r6', '/tasks/focus']) {
      const { unmount } = renderApp(path, signedOut);
      expect(await screen.findByText('Sign in to see your tasks')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(
        `/sign-in?return=${encodeURIComponent(path)}`,
      );
      unmount();
    }
  });

  it('offers the sign-in page when the project list reads but a board read is refused', async () => {
    const api = createFixtureTasksApi();
    const expired = {
      ...api,
      board: async (project: string) => {
        if (project === 'docs') throw new ApiError('Sign in to see your tasks.', 401, 'sign_in_required');
        return api.board(project);
      },
    };
    for (const path of ['/tasks', '/tasks/focus']) {
      const { unmount } = renderApp(path, expired);
      expect(await screen.findByText('Sign in to see your tasks')).toBeTruthy();
      expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe(
        `/sign-in?return=${encodeURIComponent(path)}`,
      );
      expect(screen.queryByText(/could not be read/)).toBeNull();
      unmount();
    }
  });

  it('links to its source code on every page', async () => {
    for (const path of ['/tasks', '/tasks/web-b2r6', '/tasks/focus', '/tasks/nowhere/else']) {
      const { unmount } = renderApp(path);
      expect((await screen.findByRole('link', { name: 'Source code' })).getAttribute('href')).toBe(SOURCE_URL);
      unmount();
    }
  });
});

describe("the board's search", () => {
  const search = (text: string) =>
    fireEvent.change(screen.getAllByRole('searchbox', { name: 'Search tasks' })[0] as HTMLElement, {
      target: { value: text },
    });

  /** The fixture API with the docs project's board never answering, as a large board still on its way. */
  function docsUnread(api = createFixtureTasksApi()) {
    return {
      ...api,
      board: (project: string, signal?: AbortSignal) =>
        project === 'docs' ? new Promise<never>(() => {}) : api.board(project, signal),
    };
  }

  it('finds and opens a task by its id in a project whose board has not been read', async () => {
    renderApp('/tasks', docsUnread());
    await group('Open');
    expect(document.querySelector('[data-task-row="docs-m2v7"]')).toBeNull();
    search('docs-m2v7');
    const row = await waitFor(() => {
      const found = document.querySelector('[data-task-row="docs-m2v7"]');
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    fireEvent.click(within(row).getByRole('link', { name: /Write the guide to claiming a task/ }));
    expect(await screen.findByRole('heading', { name: 'Write the guide to claiming a task' })).toBeTruthy();
  });

  it('finds words in the description of a task in a project whose board has not been read', async () => {
    renderApp('/tasks', docsUnread());
    await group('Open');
    search('hand back');
    await waitFor(() => expect(rowIds(document.body)).toEqual(['docs-m2v7']));
  });

  it('lists the best match first in each group, unless the address names a sort', async () => {
    const api = createFixtureTasksApi();
    const open = api.state.tasks.find((task) => task.id === 'web-b2r6')!;
    const base = { ...open, status: 'open', labels: [], dependencies: [], parent: null, assignee: null, ready: true };
    api.state.tasks.push(
      { ...base, id: 'web-q1', title: 'Check the sitemap', description: 'Lists each quokka page.', priority: 0 },
      { ...base, id: 'web-q2', title: 'Draw the quokka', description: '', priority: 3 },
      { ...base, id: 'web-q3', title: 'Feed it', description: 'Quokka food.', labels: ['ntasks:next'], priority: 0 },
      { ...base, id: 'web-q4', title: 'Name the quokka', description: '', labels: ['ntasks:next'], priority: 3 },
    );
    const { unmount } = renderApp('/tasks', api);
    await group('Open');
    search('quokka');
    await waitFor(async () => expect(rowIds(await group('Open'))).toEqual(['web-q2', 'web-q1']));
    expect(rowIds(await group('Next'))).toEqual(['web-q4', 'web-q3']);
    unmount();

    renderApp('/tasks?q=quokka&sort=priority', api);
    await waitFor(async () => expect(rowIds(await group('Open'))).toEqual(['web-q1', 'web-q2']));
  });

  it('finds by its id a task closed before the board’s week, and opens Done to show it', async () => {
    const api = createFixtureTasksApi();
    const closed = api.state.tasks.find((task) => task.id === 'web-h1z8')!;
    const longAgo = new Date(Date.now() - 90 * 86_400_000).toISOString();
    api.state.tasks.push({ ...closed, id: 'web-a0b1', title: 'Retire the old pricing page', closedAt: longAgo });
    renderApp('/tasks', api);
    await group('Open');
    search('web-a0b1');
    await waitFor(async () => expect(rowIds(await group('Done'))).toEqual(['web-a0b1']));
  });

  it('says it is searching until the server answers, and when it could not search', async () => {
    const api = createFixtureTasksApi();
    const pending: (() => void)[] = [];
    let failing = false;
    renderApp('/tasks', {
      ...api,
      search: (text: string, signal?: AbortSignal) =>
        failing
          ? Promise.reject(new Error('The search: the server answered 503.'))
          : new Promise((resolve) => pending.push(() => resolve(api.search(text, signal)))),
    });
    await group('Open');
    search('nothing like this');
    expect(await screen.findByText('Searching…')).toBeTruthy();
    expect(screen.queryByText('No tasks match this search')).toBeNull();
    await waitFor(() => expect(pending).toHaveLength(1));
    act(() => pending[0]!());
    expect(await screen.findByText('No tasks match this search')).toBeTruthy();

    failing = true;
    search('nothing like that');
    const failed = (await screen.findByText("Couldn't search every Area")).closest('[role="alert"]') as HTMLElement;
    failing = false;
    fireEvent.click(within(failed).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(pending).toHaveLength(2));
    act(() => pending[1]!());
    await waitFor(() => expect(screen.queryByText("Couldn't search every Area")).toBeNull());
  });
});

describe('the sidebar', () => {
  it('keeps inventory, Activity and Area destinations in navigation', async () => {
    renderApp('/tasks?project=web');
    await group('Waiting for you');
    const sidebar = within(screen.getByRole('navigation', { name: 'Ntasks' }));
    expect(sidebar.getByRole('link', { name: /Waiting for you/ }).getAttribute('href')).toBe('/tasks?view=waiting');
    expect(sidebar.getByRole('link', { name: 'All tasks' }).getAttribute('href')).toBe('/tasks?view=all');
    const activity = within(sidebar.getByRole('region', { name: 'Activity' }));
    expect(activity.getByRole('link', { name: 'Live' }).getAttribute('href')).toBe('/tasks/live');
    expect(activity.getByRole('link', { name: 'Recent activity' }).getAttribute('href')).toBe('/tasks/activity/recent');
    expect(activity.queryByRole('link', { name: 'Productivity' })).toBeNull();
    const area = sidebar.getByRole('link', { name: 'Example web app' });
    expect(area.getAttribute('href')).toBe('/areas/web');
    expect(area.getAttribute('aria-current')).toBe('page');
    expect(sidebar.queryByRole('link', { name: 'Codex' })).toBeNull();
  });

  it('opens the waiting view, which shows only what waits for you', async () => {
    renderApp('/tasks');
    await group('Waiting for you');
    const sidebar = screen.getByRole('navigation', { name: 'Ntasks' });
    fireEvent.click(within(sidebar).getByRole('link', { name: /Waiting for you/ }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Open' })).toBeNull());
    const queue = await group('Waiting for you');
    expect(rowIds(queue)).toHaveLength(4);
    const approval = within(queue).getByRole('link', { name: /Review release/ });
    expect(within(approval).getByText(/turns on auto-merge for example\/web#57/)).toBeTruthy();
    expect(within(approval).getByText(/Still open.*Check the sign-in form with a screen reader/)).toBeTruthy();
    expect(within(queue).getAllByText('Compare options')).toHaveLength(2);
    expect(within(queue).getByText('Answer question')).toBeTruthy();
    expect(within(queue).getByText(/Recommended.*Email link only/)).toBeTruthy();
    expect(screen.getByRole('link', { name: /Review one at a time/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'New task' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Active' })).toBeNull();
    expect(
      within(sidebar)
        .getByRole('link', { name: /Waiting for you/ })
        .getAttribute('aria-current'),
    ).toBe('page');
  });
});

describe('the keys', () => {
  function press(key: string) {
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key }));
    });
  }

  it('opens the composer on C', async () => {
    renderApp('/tasks');
    await group('Waiting for you');
    press('c');
    expect(await screen.findByRole('dialog', { name: 'File a task' })).toBeTruthy();
  });

  it('puts the cursor in the search field on /, from any page', async () => {
    renderApp('/tasks/web-b2r6');
    await screen.findByRole('heading', { level: 1, name: 'Fix the broken reset link in the welcome email' });
    press('/');
    await waitFor(() => expect(document.activeElement?.getAttribute('aria-label')).toBe('Search tasks'));
  });

  it('opens the search field on a phone and puts the cursor in it', async () => {
    const media = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      ...media(query),
      matches: query === '(width < 40rem)',
    })) as typeof media;
    try {
      renderApp('/tasks');
      await group('Waiting for you');
      press('/');
      await waitFor(() => expect(document.activeElement?.closest('[data-phone-search]')).not.toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'Search', expanded: true }));
      fireEvent.click(screen.getByRole('button', { name: 'Search', expanded: false }));
      await waitFor(() => expect(document.activeElement?.closest('[data-phone-search]')).not.toBeNull());
    } finally {
      window.matchMedia = media;
    }
  });

  it('opens Focus on F', async () => {
    renderApp('/tasks');
    await group('Waiting for you');
    press('f');
    expect(await screen.findByText('1 of 4')).toBeTruthy();
  });

  it('leaves F alone on Focus, which keeps its own address', async () => {
    renderApp('/tasks/focus?project=docs');
    expect(await screen.findByText('1 of 1')).toBeTruthy();
    press('f');
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText('1 of 1')).toBeTruthy();
  });
});

describe('a row waiting for you that this sign-in cannot answer', () => {
  it('says why on each control it disables', async () => {
    const api = createFixtureTasksApi();
    const limited = {
      ...api,
      capabilities: async () => ({ live: true, writable: true, operations: ['close', 'update'], reason: null }),
    };
    renderApp('/tasks', limited);
    const waiting = await group('Waiting for you');
    const reasonOf = (control: HTMLElement) =>
      (control.getAttribute('aria-describedby') ?? '')
        .split(' ')
        .map((id) => document.getElementById(id)?.textContent ?? '')
        .join(' ')
        .trim();
    const row = (id: string) => waiting.querySelector(`[data-task-row="${id}"]`) as HTMLElement;
    await waitFor(() =>
      expect((within(row('web-g7p2')).getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(
        true,
      ),
    );
    const controls = [
      within(row('web-g7p2')).getByRole('button', { name: 'Approve' }),
      within(row('web-g7p2')).getByRole('button', { name: 'Did it myself' }),
      ...within(row('web-d4x1')).getAllByRole('button', { name: /^\([abc]\)/ }),
      within(row('web-q8n5')).getByRole('button', { name: 'Answer' }),
    ];
    // Approve's description goes on to the pull request whose auto-merge it turns on; the reason comes first.
    for (const control of controls) {
      expect((control as HTMLButtonElement).disabled).toBe(true);
      expect(reasonOf(control).startsWith('This sign-in cannot answer it.')).toBe(true);
    }
  });
});

describe('a row waiting for you', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("sends each row's answer through a person's decision route, with the proposal version the row showed", async () => {
    const api = createFixtureTasksApi();
    const calls: unknown[][] = [];
    const spied = {
      ...api,
      board: async (...args: Parameters<typeof api.board>) => {
        const board = await api.board(...args);
        return { ...board, tasks: board.tasks.map((task) => ({ ...task, proposalVersion: `${task.id}-shown` })) };
      },
      resolveGate: (...args: Parameters<typeof api.resolveGate>) => {
        calls.push(['resolveGate', args[0], args[1], args[2], args[3]?.proposalVersion]);
        return api.resolveGate(...args);
      },
      choose: (...args: Parameters<typeof api.choose>) => {
        calls.push(['choose', args[0], args[1], args[2], args[3], args[4]?.proposalVersion]);
        return api.choose(...args);
      },
      respond: (...args: Parameters<typeof api.respond>) => {
        calls.push(['respond', args[0], args[1], args[2], args[3]?.proposalVersion]);
        return api.respond(...args);
      },
      dismiss: (...args: Parameters<typeof api.dismiss>) => {
        calls.push(['dismiss', args[0], args[1], args[2], args[3]?.resolution, args[3]?.proposalVersion]);
        return api.dismiss(...args);
      },
    };
    renderApp('/tasks', spied);
    const waiting = await group('Waiting for you');
    const row = (id: string) => waiting.querySelector(`[data-task-row="${id}"]`) as HTMLElement;
    fireEvent.click(await enabledButton('Approve', row('web-g7p2')));
    fireEvent.click(await enabledButton('(b) Email link and password', row('web-d4x1')));
    fireEvent.click(await enabledButton('Answer', row('web-q8n5')));
    const box = screen.getByRole('textbox', { name: 'Your answer to web-q8n5' });
    fireEvent.change(box, { target: { value: 'support@example.com' } });
    fireEvent.keyDown(box, { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'Actions for docs-r4s9' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Close as/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: "Won't do" }));
    fireEvent.change(await screen.findByRole('textbox', { name: 'Note' }), { target: { value: 'The docs stay put.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close task' }));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    await waitFor(() => expect(calls).toHaveLength(4));
    expect(calls).toEqual(
      expect.arrayContaining([
        ['resolveGate', 'web-g7p2', 'web', undefined, 'web-g7p2-shown'],
        ['choose', 'web-d4x1', 'web', 'b', undefined, 'web-d4x1-shown'],
        ['respond', 'web-q8n5', 'web', 'support@example.com', 'web-q8n5-shown'],
        ['dismiss', 'docs-r4s9', 'docs', 'The docs stay put.', 'wont-do', 'docs-r4s9-shown'],
      ]),
    );
  });

  it("shows a refusal of a sign-in that is not a person in the server's words", async () => {
    const api = createFixtureTasksApi();
    const agent = {
      ...api,
      resolveGate: () =>
        Promise.reject(
          new ApiError('Only a person signed in to the web app can approve web-g7p2.', 403, 'insufficient_scope'),
        ),
    };
    renderApp('/tasks', agent);
    const waiting = await group('Waiting for you');
    fireEvent.click(await enabledButton('Approve', waiting.querySelector('[data-task-row="web-g7p2"]') as HTMLElement));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    expect(await screen.findByText('Only a person signed in to the web app can approve web-g7p2.')).toBeTruthy();
  });

  it('fills one button at a time: the box open under a row, else the first approval, else New task', async () => {
    const api = createFixtureTasksApi();
    const gate = api.state.tasks.find((task) => task.id === 'web-g7p2')!;
    api.state.tasks.push({ ...gate, id: 'web-v5n8', title: 'Approve sending the welcome email again' });
    renderApp('/tasks', api);
    const waiting = await group('Waiting for you');
    const row = (id: string) => waiting.querySelector(`[data-task-row="${id}"]`) as HTMLElement;
    const filled = () =>
      [...document.querySelectorAll('main .bg-accent:is(a, button)')].map(
        (button) => button.closest('[data-task-row]')?.getAttribute('data-task-row') ?? button.textContent,
      );
    const first = await enabledButton('Approve', row('web-g7p2'));
    expect(await enabledButton('Approve', row('web-v5n8'))).toBeTruthy();
    expect(await enabledButton('New task')).toBeTruthy();
    expect(filled()).toEqual(['web-g7p2']);

    // The note sends from its own button, whichever row it is under.
    fireEvent.click(within(row('web-v5n8')).getByRole('button', { name: 'Did it myself' }));
    expect(filled()).toEqual(['Send']);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(filled()).toEqual(['web-g7p2']);

    // The answered approval leaves the group, and the next one takes its place.
    fireEvent.click(first);
    await waitFor(() => expect(row('web-g7p2')).toBeNull());
    expect(filled()).toEqual(['web-v5n8']);
    fireEvent.click(await enabledButton('Approve', row('web-v5n8')));
    await waitFor(() => expect(row('web-v5n8')).toBeNull());
    expect(filled()).toEqual([screen.getByRole('button', { name: 'New task' }).textContent]);
  });

  it('lets a person decline an approval after the Undo window', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks', api);
    const row = (await group('Waiting for you')).querySelector('[data-task-row="web-g7p2"]') as HTMLElement;
    fireEvent.click(await enabledButton('Decline', row));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    await waitFor(() =>
      expect(api.state.tasks.find((entry) => entry.id === 'web-g7p2')).toMatchObject({
        status: 'closed',
        resolution: 'wont-do',
        answer: { option: 'decline', relayed: false },
      }),
    );
    expect(api.state.comments.get('web-k3m9.3')).toContainEqual(
      expect.objectContaining({ text: expect.stringContaining('The action requires a new approval.') }),
    );
  });

  it('refuses stale approval declines and records a retried decline only once', async () => {
    const api = createFixtureTasksApi();
    const gate = api.state.tasks.find((entry) => entry.id === 'web-g7p2')!;
    gate.proposalVersion = 'current-proposal';
    const waiting = api.state.tasks.find((entry) => entry.id === 'web-k3m9.3')!;
    waiting.labels = ['human', 'release'];
    waiting.status = 'blocked';
    waiting.assignee = 'agent:Example';
    waiting.work = { next: 'Check the release' };
    const decline = (proposalVersion: string) =>
      api.declineGate!('web-g7p2', 'web', { idempotencyKey: 'decline-once', proposalVersion });
    await expect(decline('old-proposal')).rejects.toMatchObject({ status: 409, field: 'proposalVersion' });
    expect(gate.status).toBe('open');
    await decline('current-proposal');
    expect(waiting).toMatchObject({ status: 'open', assignee: null, labels: ['release'], work: {} });
    await decline('current-proposal');
    await expect(decline('other-proposal')).rejects.toMatchObject({ status: 409, code: 'idempotency_conflict' });
    expect(api.state.comments.get('web-k3m9.3')).toHaveLength(1);
  });

  it('refuses an approval or a pick for a proposal that changed, and answers a retried one once', async () => {
    const api = createFixtureTasksApi();
    const [stale, current, other] = ['1', '2', '3'].map((digit) => digit.repeat(32)) as [string, string, string];
    const cases = [
      {
        id: 'web-g7p2',
        answer: (proposalVersion: string, idempotencyKey: string) =>
          api.resolveGate('web-g7p2', 'web', undefined, { idempotencyKey, proposalVersion }),
        answered: { status: 'closed', answer: { option: 'approve', proposalVersion: current } },
      },
      {
        id: 'docs-r4s9',
        answer: (proposalVersion: string, idempotencyKey: string) =>
          api.choose('docs-r4s9', 'docs', 'a', undefined, { idempotencyKey, proposalVersion }),
        answered: { status: 'closed', choice: { option: 'a' } },
      },
    ];
    for (const { id, answer, answered } of cases) {
      const task = api.state.tasks.find((entry) => entry.id === id)!;
      task.proposalVersion = current;
      const before = structuredClone(task);
      const comments = structuredClone(api.state.comments.get(id) ?? []);

      await expect(answer(stale, `${id}-stale`), id).rejects.toMatchObject({ status: 409, field: 'proposalVersion' });
      expect(task, id).toEqual(before);
      expect(api.state.comments.get(id) ?? [], id).toEqual(comments);

      await answer(current, `${id}-once`);
      expect(task, id).toMatchObject(answered);
      const once = structuredClone(task);
      const commented = structuredClone(api.state.comments.get(id) ?? []);
      await answer(current, `${id}-once`);
      expect(task, `${id} after the retry`).toEqual(once);
      expect(api.state.comments.get(id) ?? [], `${id} after the retry`).toEqual(commented);
      await expect(answer(other, `${id}-once`), id).rejects.toMatchObject({
        status: 409,
        code: 'idempotency_conflict',
      });
      expect(task, `${id} after the reused key`).toEqual(once);
    }
  });

  it('closes an approval whose action the person did themselves, with their note, after the Undo window', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks', api);
    const row = (await group('Waiting for you')).querySelector('[data-task-row="web-g7p2"]') as HTMLElement;
    fireEvent.click(await enabledButton('Did it myself', row));
    const form = (await screen.findByRole('form', { name: 'Did it myself: web-g7p2' })) as HTMLElement;
    fireEvent.change(within(form).getByRole('textbox', { name: 'Note' }), {
      target: { value: 'Turned it on from the console.' },
    });
    fireEvent.click(within(form).getByRole('button', { name: 'Send' }));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    await waitFor(() =>
      expect(api.state.tasks.find((entry) => entry.id === 'web-g7p2')).toMatchObject({
        status: 'closed',
        resolution: 'done',
        closeReason: 'Did it myself: Turned it on from the console.',
        answer: { option: 'done', quote: 'Turned it on from the console.', relayed: false },
      }),
    );
  });

  it('answers a decision with one press of an option, sent after the Undo window', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks', api);
    const row = (await group('Waiting for you')).querySelector('[data-task-row="docs-r4s9"]') as HTMLElement;
    fireEvent.click(await enabledButton("(a) In the repository's docs folder, recommended", row));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    await waitFor(() =>
      expect(api.state.tasks.find((entry) => entry.id === 'docs-r4s9')?.choice).toMatchObject({ option: 'a' }),
    );
  });
});

describe('a row someone is typing in, when a reload fails', () => {
  const down = new ApiError('The store did not answer.', 503, 'unavailable');
  const signedOut = new ApiError('Sign in to see your tasks.', 401, 'sign_in_required');
  const WORDS = 'support@example.com';

  /** The board at `path`, where each read named in `failing` fails as it says, and the reload the page makes by itself. */
  function openBoard(path: string) {
    const failing: Partial<Record<'projects' | 'web' | 'docs', Error>> = {};
    const base = createFixtureTasksApi();
    const { queryClient } = renderApp(path, {
      ...base,
      projects: async (...args) => {
        if (failing.projects) throw failing.projects;
        return base.projects(...args);
      },
      board: async (project, ...rest) => {
        const failure = failing[project as 'web' | 'docs'];
        if (failure) throw failure;
        return base.board(project, ...rest);
      },
    });
    return { base, failing, reload: () => act(() => queryClient.invalidateQueries()) };
  }
  const answerBox = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your answer to web-q8n5' });
  async function typeAnswer() {
    const row = (await group('Waiting for you')).querySelector<HTMLElement>('[data-task-row="web-q8n5"]');
    fireEvent.click(await enabledButton('Answer', row));
    const box = await answerBox();
    fireEvent.change(box, { target: { value: WORDS } });
    return box;
  }
  const note = async (text: string) => (await screen.findByText(text)).closest<HTMLElement>('[role="alert"]')!;
  /** The number a group's heading shows. */
  const counted = (section: HTMLElement) => section.querySelector('[data-group-header] .nums')?.textContent;

  it.each([
    ['the Area list', '/tasks', 'projects', "Couldn't load your Areas"],
    ['the Area list', '/areas/web/tasks', 'projects', "Couldn't load your Areas"],
    ["the Area's tasks", '/tasks', 'web', '1 Area could not be read:'],
    ["the Area's tasks", '/areas/web/tasks', 'web', '1 Area could not be read:'],
  ] as const)('keeps the row and the answer when %s cannot reload, at %s', async (_, path, read, text) => {
    const { failing, reload } = openBoard(path);
    const box = await typeAnswer();
    const before = rowIds(await group('Waiting for you'));

    failing[read] = down;
    await reload();
    const shown = await note(text);
    expect(await answerBox()).toBe(box);
    expect(box.value).toBe(WORDS);

    delete failing[read];
    fireEvent.click(within(shown).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByText(text)).toBeNull());
    expect(await answerBox()).toBe(box);
    expect(box.value).toBe(WORDS);
    expect(rowIds(await group('Waiting for you'))).toEqual(before);
  });

  it('keeps that row alone, outside every count, until its box closes', async () => {
    const { failing, reload } = openBoard('/tasks');
    await typeAnswer();
    failing.web = down;
    await reload();
    expect((await note('1 Area could not be read:')).textContent).toContain('Example web app');
    const waiting = await group('Waiting for you');
    expect(rowIds(waiting)).toEqual(['docs-r4s9', 'web-q8n5']);
    expect(counted(waiting)).toBe('1');

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(rowIds(waiting)).toEqual(['docs-r4s9']));
  });

  it('shows no number on a group that holds only that row', async () => {
    const { failing, reload } = openBoard('/areas/web/tasks');
    await typeAnswer();
    failing.web = down;
    await reload();
    await note('1 Area could not be read:');
    const waiting = await group('Waiting for you');
    expect(rowIds(waiting)).toEqual(['web-q8n5']);
    expect(counted(waiting)).toBeUndefined();
  });

  it('lets the row go once a reload says its question was answered elsewhere', async () => {
    const { base, failing, reload } = openBoard('/tasks');
    await typeAnswer();
    failing.web = down;
    await reload();
    const shown = await note('1 Area could not be read:');
    await base.respond('web-q8n5', 'web', 'Answered in another tab.');
    delete failing.web;
    fireEvent.click(within(shown).getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(document.querySelector('[data-task-row="web-q8n5"]')).toBeNull());
    expect(rowIds(await group('Waiting for you'))).toEqual(['web-g7p2', 'web-d4x1', 'docs-r4s9']);
  });

  it('keeps the answer through a sign-in in another tab', async () => {
    const { failing, reload } = openBoard('/tasks');
    const box = await typeAnswer();
    for (const read of ['projects', 'web', 'docs'] as const) failing[read] = signedOut;
    await reload();
    expect((await screen.findByRole('link', { name: 'Sign in' })).getAttribute('target')).toBe('_blank');
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(await answerBox()).toBe(box);
    expect(box.value).toBe(WORDS);
  });

  it('keeps a note on a close in any other group', async () => {
    const { failing, reload } = openBoard('/tasks');
    await group('Open');
    fireEvent.click(screen.getByRole('button', { name: 'Actions for web-t5w3' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /Close as/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: "Won't do" }));
    const box = await screen.findByRole<HTMLInputElement>('textbox', { name: 'Note' });
    fireEvent.change(box, { target: { value: 'Settings stays.' } });
    failing.web = down;
    await reload();
    await note('1 Area could not be read:');
    expect(await screen.findByRole('textbox', { name: 'Note' })).toBe(box);
    expect(box.value).toBe('Settings stays.');
    expect(rowIds(await group('Open'))).toContain('web-t5w3');
  });
});

describe('a row that relies on a dropped task', () => {
  it('names the dropped task, linked to its page, and a row that relies on none names nothing', async () => {
    renderApp('/tasks');
    const blocked = await group('Blocked');
    const row = blocked.querySelector('[data-task-row="web-k3m9.4"]') as HTMLElement;
    const fact = row.querySelector('[data-row-dropped]') as HTMLElement;
    expect(fact.textContent).toBe('Relies on dropped web-h1z8');
    expect((await group('Open')).querySelector('[data-task-row="web-b2r6"] [data-row-dropped]')).toBeNull();

    fireEvent.click(within(fact).getByRole('link', { name: 'web-h1z8' }));
    await screen.findByRole('heading', { level: 1, name: 'Remove the old landing page' });
  });
});
