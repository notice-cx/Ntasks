import { focusManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProjectId } from '@ntasks/domain';
import { App } from '@/App';
import { ApiError, type TasksApi } from '@/api/client';
import { createFixtureTasksApi } from '@/api/fixture';
import { HIDE_AFTER_SEND_MS, UNDO_WINDOW_MS } from '@/lib/answer-queue';
import { appPaths } from '@/lib/paths';
import { enabledButton, renderApp } from './render';

function task(api: ReturnType<typeof createFixtureTasksApi>, id: string) {
  return api.state.tasks.find((entry) => entry.id === id);
}

function current(): string | null {
  return document.querySelector('[data-focus-decision]')?.getAttribute('data-focus-decision') ?? null;
}

describe('focus', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
    focusManager.setFocused(undefined);
  });

  it('takes the decisions one at a time, with keys for each answer', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks/focus', api);
    expect(await screen.findByText('1 of 4')).toBeTruthy();
    expect(current()).toBe('web-g7p2');
    const approve = await enabledButton('Approve');

    fireEvent.keyDown(window, { key: 'Enter' });
    expect(current()).toBe('web-g7p2');
    fireEvent.click(approve);
    await waitFor(() => expect(current()).toBe('web-d4x1'));
    expect(screen.getByText('2 of 4')).toBeTruthy();

    // → passes over a decision without answering it.
    fireEvent.keyDown(window, { key: 'ArrowRight' });
    await waitFor(() => expect(current()).toBe('docs-r4s9'));

    // An option's letter selects it, and Enter answers with it.
    fireEvent.keyDown(window, { key: 'b' });
    expect(screen.getByRole('radio', { name: /In a separate docs project/ }).getAttribute('aria-checked')).toBe('true');
    expect(current()).toBe('docs-r4s9');
    fireEvent.keyDown(window, { key: 'Enter' });
    await waitFor(() => expect(current()).toBe('web-q8n5'));

    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    await waitFor(() => expect(task(api, 'web-g7p2')?.status).toBe('closed'));
    await waitFor(() => expect(task(api, 'docs-r4s9')?.choice?.option).toBe('b'));
    expect(task(api, 'web-d4x1')?.status).toBe('open');
  });

  it('shows shared impact before Answer and current readiness after the write', async () => {
    const api = createFixtureTasksApi();
    const decision = task(api, 'web-d4x1')!;
    const edge = { id: decision.id, type: 'blocks', title: null, status: null } as const;
    const scheduling = {
      ...task(api, 'web-k3m9.3')!,
      id: 'web-pilot1',
      title: 'Schedule the pilot sessions',
      dependencies: [edge],
    };
    const brief = {
      ...task(api, 'web-k3m9.3')!,
      id: 'web-pilot2',
      title: 'Update the pilot brief',
      dependencies: [edge, { ...edge, id: 'web-k3m9.2' }],
    };
    api.state.tasks.push(scheduling, brief);

    renderApp(`/tasks/focus?task=${decision.id}`, api);
    const preview = await screen.findByRole('region', { name: 'Work directly waiting on this decision' });
    expect(
      within(preview).getByRole('heading', { name: 'Ready after answering' }).parentElement?.textContent,
    ).toContain(scheduling.title);
    expect(within(preview).getByRole('heading', { name: 'Still waiting' }).parentElement?.textContent).toContain(
      brief.title,
    );
    const send = screen.getByRole('button', { name: 'Answer' });
    expect(preview.compareDocumentPosition(send) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(screen.getByRole('radio', { name: /Email link and password/ }));
    fireEvent.click(send);
    expect(screen.queryByRole('region', { name: 'Decision result' })).toBeNull();

    // The remaining prerequisite can finish while the answer has an Undo window.
    await api.closeTask('web-k3m9.2', 'web', 'Checked the form with a screen reader.');
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    const confirmed = await screen.findByRole('region', { name: 'Decision result' });
    const readyNow = await within(confirmed).findByRole('heading', { name: 'Ready now' });
    expect(readyNow.parentElement?.textContent).toContain(scheduling.title);
    expect(readyNow.parentElement?.textContent).toContain(brief.title);
    expect(within(confirmed).queryByRole('heading', { name: 'Still waiting' })).toBeNull();
  });

  it('still answers against a server without the impact read', async () => {
    const api = createFixtureTasksApi();
    const impactRead = vi.fn(api.decisionImpact!);
    renderApp('/tasks/focus/?project=docs', {
      ...api,
      capabilities: async () => ({ live: true, writable: true, reason: null }),
      decisionImpact: impactRead,
    });
    const choice = await screen.findByRole('radio', { name: /In a separate docs project/ });
    await waitFor(() => expect((choice as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(choice);
    fireEvent.click(await enabledButton('Answer'));
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    await waitFor(() => expect(task(api, 'docs-r4s9')?.choice?.option).toBe('b'));
    expect(impactRead).not.toHaveBeenCalled();
  });

  it('ends by counting the decisions passed with Not now, and starts over on them', async () => {
    renderApp('/tasks/focus?project=docs');
    expect(await screen.findByText('1 of 1')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    expect(await screen.findByText('1 task skipped')).toBeTruthy();
    expect(screen.queryByText('Nothing is waiting for you')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start over' }));
    expect(current()).toBe('docs-r4s9');
  });

  it('ends on nothing waiting once every decision is answered', async () => {
    renderApp('/tasks/focus?project=docs');
    expect(await screen.findByText('1 of 1')).toBeTruthy();
    await waitFor(() =>
      expect((screen.getByRole('radio', { name: /In a separate docs project/ }) as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(screen.getByRole('radio', { name: /In a separate docs project/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Answer' }));
    expect(await screen.findByText('Nothing is waiting for you')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();
  });

  it('starts at the decision the address names', async () => {
    renderApp('/tasks/focus?task=web-q8n5');
    await waitFor(() => expect(current()).toBe('web-q8n5'));
    const answer = screen.getByRole('textbox', { name: 'Your answer to web-q8n5' });
    // A key typed in a field is text, not a command.
    fireEvent.keyDown(answer, { key: 'ArrowRight' });
    expect(current()).toBe('web-q8n5');
  });

  it('leads with the question and returns focus to the same row in the filtered queue', async () => {
    renderApp('/tasks?view=waiting&area=docs');
    const question = 'Where should the API reference live?';
    const queue = await screen.findByRole('region', { name: 'Waiting for you' });
    const request = within(queue).getByRole('link', { name: /Where should the API reference live/ });
    fireEvent.click(request);
    expect(document.activeElement).toBe(await screen.findByRole('heading', { name: question }));
    expect(current()).toBe('docs-r4s9');
    const back = screen.getByRole('link', { name: 'Back' });
    expect(back.getAttribute('href')).toBe('/tasks?view=waiting&area=docs');
    fireEvent.click(back);
    const returned = await screen.findByRole('region', { name: 'Waiting for you' });
    expect(document.activeElement).toBe(
      within(returned).getByRole('link', { name: /Where should the API reference live/ }),
    );
  });

  it('focuses a direct request after search and returns to the same filtered Area queue', async () => {
    const api = createFixtureTasksApi();
    let release = () => {};
    const search = new Promise<void>((resolve) => {
      release = resolve;
    });
    const id = 'web-d4x1';
    const { queryClient } = renderApp(`/tasks/focus?area=p-web&task=${id}&q=${id}`, {
      ...api,
      search: async (...args) => {
        await search;
        return api.search(...args);
      },
    });
    // Focus has found the request in the local board while the server search still holds the page.
    await waitFor(() => expect(queryClient.getQueryData(['task', 'web', id])).toBeDefined());
    expect(current()).toBeNull();
    release();
    const heading = await screen.findByRole('heading', { name: 'Which sign-in methods should the page offer?' });
    expect(document.activeElement).toBe(heading);
    fireEvent.click(screen.getByRole('link', { name: 'Back to queue' }));
    const queue = await screen.findByRole('region', { name: 'Waiting for you' });
    expect(document.activeElement).toBe(
      within(queue).getByRole('link', { name: /Which sign-in methods should the page offer/ }),
    );
  });

  it('reviews adjacent eligible requests in the same filtered list and returns to a neighbor after answering', async () => {
    renderApp('/tasks?view=waiting&area=web&priority=high');
    const queue = await screen.findByRole('region', { name: 'Waiting for you' });
    fireEvent.click(within(queue).getByRole('link', { name: /Which sign-in methods should the page offer/ }));
    expect(await screen.findByRole('heading', { name: 'Which sign-in methods should the page offer?' })).toBeTruthy();
    const navigation = screen.getByRole('navigation', { name: 'Review requests' });
    expect(within(navigation).queryByRole('link', { name: /Next request/ })).toBeNull();
    const previous = within(navigation).getByRole('link', { name: /Previous request/ });
    expect(previous.getAttribute('href')).toContain('priority=high');
    fireEvent.click(previous);
    await waitFor(() => expect(current()).toBe('web-g7p2'));
    fireEvent.click(screen.getByRole('link', { name: /Next request: Which sign-in methods should the page offer/ }));
    await waitFor(() => expect(current()).toBe('web-d4x1'));
    fireEvent.click(screen.getByRole('radio', { name: /Email link and password/ }));
    fireEvent.click(await enabledButton('Answer'));
    fireEvent.click(screen.getByRole('link', { name: 'Back' }));
    const returned = await screen.findByRole('region', { name: 'Waiting for you' });
    expect(document.activeElement?.closest('[data-inbox-row]')?.getAttribute('data-inbox-row')).toBe('web-g7p2');
    expect(returned.querySelector('[data-inbox-row="web-d4x1"]')).toBeNull();
  });

  it('keeps the next waiting request when browser Back revisits an earlier answer', async () => {
    const api = createFixtureTasksApi();
    const router = createMemoryRouter(
      [
        {
          path: '*',
          element: (
            <div data-ntasks="">
              <App api={api} paths={appPaths('/tasks', '/areas')} atSiteRoot />
            </div>
          ),
        },
      ],
      { initialEntries: ['/tasks/focus?area=web&task=web-g7p2'] },
    );
    render(<RouterProvider router={router} />);

    fireEvent.click(await enabledButton('Approve'));
    fireEvent.click(screen.getByRole('link', { name: /Next request: Which sign-in methods/ }));
    fireEvent.click(await screen.findByRole('radio', { name: /Email link and password/ }));
    fireEvent.click(await enabledButton('Answer'));
    expect(screen.getByText('Answer pending')).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
    });
    const latest = await screen.findByRole('region', { name: 'Decision result' });
    expect(latest.textContent).toContain(task(api, 'web-d4x1')!.title);
    await act(() => router.navigate(-1));

    expect(router.state.location.search).toContain('task=web-g7p2');
    const earlier = await screen.findByRole('region', { name: 'Decision result' });
    expect(earlier.textContent).toContain(task(api, 'web-g7p2')!.title);
    expect(screen.queryByText('Answer pending')).toBeNull();
    expect(screen.getByRole('link', { name: /Next request: Confirm the support address/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('link', { name: 'Back to queue' }));
    await screen.findByRole('region', { name: 'Waiting for you' });
    expect(document.activeElement?.closest('[data-inbox-row]')?.getAttribute('data-inbox-row')).toBe('web-q8n5');
  });

  it.each([
    { bounded: true, title: 'Launch the new sign-in', href: '/areas/web/projects/web-k3m9' },
    { bounded: false, title: 'Draw the sign-in form', href: '/tasks/web-k3m9.1' },
  ])('links an uncached nested request to $title', async ({ bounded, title, href }) => {
    const api = createFixtureTasksApi();
    task(api, 'web-d4x1')!.parent = 'web-k3m9.1';
    const read = vi.fn(async (...args: Parameters<typeof api.task>) => ({
      ...(await api.task(...args)),
      planning: bounded
        ? { project: { id: 'web-k3m9' as ProjectId, title: 'Launch the new sign-in' }, goal: null }
        : { project: null, goal: null, rootEpic: { id: 'web-k3m9', title: 'Ship the new sign-in page' } },
    }));
    renderApp('/tasks/focus?area=web&task=web-d4x1', { ...api, task: read });
    const context = await screen.findByRole('link', { name: title });
    expect(context.getAttribute('href')).toBe(href);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.slice(0, 2)).toEqual(['web-d4x1', 'web']);
  });

  it('does not replace an unavailable direct request with an unrelated approval', async () => {
    renderApp('/tasks/focus?task=web-missing');
    expect(await screen.findByText('This request is no longer waiting')).toBeTruthy();
    expect(current()).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  describe('a read that fails', () => {
    const FAILED = "Couldn't refresh this page";
    const down = new ApiError('The store did not answer.', 503, 'unavailable');
    const signedOut = new ApiError('Sign in to see your tasks.', 401, 'sign_in_required');

    /** Focus at `address`, where each read named in `failing` fails as it says, and the reload the page makes by itself. */
    function openFocus(
      address: string,
      failing: Partial<Record<'projects' | 'web' | 'docs' | 'search' | 'impact', Error>> = {},
    ) {
      const base = createFixtureTasksApi();
      const api: TasksApi = {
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
        search: async (...args) => {
          if (failing.search) throw failing.search;
          return base.search(...args);
        },
        decisionImpact: async (...args) => {
          if (failing.impact) throw failing.impact;
          return base.decisionImpact!(...args);
        },
      };
      const { queryClient, unmount } = renderApp(`/tasks/focus${address}`, api);
      return {
        base,
        failing,
        reload: () => act(() => queryClient.invalidateQueries()),
        /** Opens the page again over what this browser already read. */
        reopen: () => {
          unmount();
          renderApp(`/tasks/focus${address}`, api, queryClient);
        },
      };
    }
    const answerBox = () => screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Your answer to web-q8n5' });
    async function typeAnswer() {
      const box = await answerBox();
      await waitFor(() => expect(box.disabled).toBe(false));
      fireEvent.change(box, { target: { value: 'Ship it on Monday.' } });
      return box;
    }
    const note = async () => (await screen.findByText(FAILED)).closest<HTMLElement>('[role="alert"]')!;

    it.each([
      ['the Area list', '?task=web-q8n5', 'projects'],
      ["the Area's tasks", '?task=web-q8n5', 'web'],
      ['the search', '?task=web-q8n5&q=web-q8n5', 'search'],
    ] as const)('keeps the request and the typed answer when %s cannot reload', async (_, address, read) => {
      const { failing, reload } = openFocus(address);
      const box = await typeAnswer();

      failing[read] = down;
      await reload();
      const shown = await note();
      expect(await answerBox()).toBe(box);
      expect(box.value).toBe('Ship it on Monday.');
      expect(box.disabled).toBe(false);

      delete failing[read];
      fireEvent.click(within(shown).getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull());
      expect(await answerBox()).toBe(box);
      expect(box.value).toBe('Ship it on Monday.');
    });

    it('keeps the typed answer through a sign-in in another tab', async () => {
      const { failing, reload } = openFocus('?task=web-q8n5');
      const box = await typeAnswer();
      const ended = ['projects', 'web', 'docs', 'impact'] as const;
      for (const read of ended) failing[read] = signedOut;
      await reload();
      await note();
      // The note's, and the one in place of the affected tasks beside the answer.
      const links = screen.getAllByRole('link', { name: 'Sign in' });
      expect(links.map((link) => link.getAttribute('target'))).toEqual(['_blank', '_blank']);
      expect(await answerBox()).toBe(box);
      expect(box.value).toBe('Ship it on Monday.');

      focusManager.setFocused(false);
      for (const read of ended) delete failing[read];
      act(() => focusManager.setFocused(true));
      await waitFor(() => expect(screen.queryByRole('link', { name: 'Sign in' })).toBeNull());
      expect(screen.queryByText(FAILED)).toBeNull();
      expect(await answerBox()).toBe(box);
      expect(box.value).toBe('Ship it on Monday.');
    });

    it('does not ask again for an answer the server took while the lists cannot reload', async () => {
      const { base, failing } = openFocus('');
      const approve = await enabledButton('Approve');
      expect(current()).toBe('web-g7p2');
      failing.web = down;
      fireEvent.click(approve);
      await act(async () => {
        vi.advanceTimersByTime(UNDO_WINDOW_MS + 10);
      });
      await waitFor(() => expect(task(base, 'web-g7p2')?.status).toBe('closed'));
      await note();
      await act(async () => {
        vi.advanceTimersByTime(HIDE_AFTER_SEND_MS + 1_000);
      });
      // Not now draws the page again, after the time a sent answer hides its request for.
      fireEvent.keyDown(window, { key: 'ArrowRight' });
      await waitFor(() => expect(current()).not.toBe('web-d4x1'));
      expect(current()).not.toBe('web-g7p2');
      expect(screen.queryByText('Nothing is waiting for you')).toBeNull();
      // Nor after leaving the page and coming back.
      fireEvent.click(screen.getByRole('link', { name: 'Back to queue' }));
      await waitFor(() => expect(document.querySelector('[data-tasks-focus]')).toBeNull());
      fireEvent.keyDown(window, { key: 'f' });
      await note();
      expect(current()).toBe('web-d4x1');
    });

    it('keeps the typed answer when the page opened on an earlier read and the next one fails too', async () => {
      const { failing, reload, reopen } = openFocus('?task=web-q8n5');
      await answerBox();
      failing.web = down;
      await reload();
      reopen();
      const box = await typeAnswer();
      await note();
      failing.projects = down;
      await reload();
      await note();
      expect(await answerBox()).toBe(box);
      expect(box.value).toBe('Ship it on Monday.');
    });

    it('offers Retry for an Area that never loaded', async () => {
      const { failing } = openFocus('?project=docs', { docs: down });
      expect(await screen.findByText('Nothing waiting in the Areas that could be read')).toBeTruthy();
      const shown = screen.getByText("Couldn't load every Area").closest<HTMLElement>('[role="alert"]')!;
      delete failing.docs;
      fireEvent.click(within(shown).getByRole('button', { name: 'Retry' }));
      await waitFor(() => expect(current()).toBe('docs-r4s9'));
      expect(screen.queryByText("Couldn't load every Area")).toBeNull();
    });

    it.each([
      ['the Area list', '?task=web-q8n5', 'projects', "Couldn't load your Areas"],
      ['the search', '?task=web-q8n5&q=web-q8n5', 'search', "Couldn't search this queue"],
    ] as const)('shows the error with Retry when %s never loaded', async (_, address, read, title) => {
      const { failing } = openFocus(address, { [read]: down });
      expect(await screen.findByText(title)).toBeTruthy();
      expect(current()).toBeNull();
      expect(screen.queryByText(FAILED)).toBeNull();
      delete failing[read];
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
      expect(await answerBox()).toBeTruthy();
    });
  });

  it('lets a read-only sign-in see the request without approving it', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks/focus?task=web-g7p2', {
      ...api,
      capabilities: async () => ({ live: true, writable: false, reason: null }),
    });
    expect(await screen.findByText('Read-only: tasks cannot be changed here.')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Approve' }) as HTMLButtonElement).disabled).toBe(true);
    expect(task(api, 'web-g7p2')?.status).not.toBe('closed');
  });

  it('opens a task to complete and shows its Mark done action', async () => {
    const api = createFixtureTasksApi();
    task(api, 'web-q8n5')!.issueType = 'task';
    renderApp('/tasks/focus?task=web-q8n5', api);
    fireEvent.click(await screen.findByRole('link', { name: 'Review task' }));
    expect(await enabledButton('Mark done')).toBeTruthy();
  });
});
