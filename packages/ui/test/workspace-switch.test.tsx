// What a person answered, edited or wrote stays in the workspace they did it in when they open another one right after,
// by the workspace menu or by the button on a linked task's page, or when they close the page.
import { onlineManager, QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { App, newQueryClient } from '@/App';
import { ApiError, type TasksApi } from '@/api/client';
import { connect, sessionCookie } from '@/api/connection';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureWorkspaces, type FixtureWorkspace } from '@/api/fixture-data';
import { UNDO_WINDOW_MS } from '@/lib/answer-queue';
import { KEEP_ANSWER_MS } from '@/lib/kept-answers';
import { appPaths } from '@/lib/paths';
import { enabledButton } from './render';

/** The sample's two workspaces. A write starts at once in the workspace it is made in; `answers` can hold its answer. */
function sample(answers: Partial<TasksApi> | ((api: TasksApi) => Partial<TasksApi>) = {}) {
  const workspaces = fixtureWorkspaces(Date.now()) as [FixtureWorkspace, FixtureWorkspace];
  const api = createFixtureTasksApi({ workspaces });
  const [example, labs] = workspaces;
  let selected: string | null = null;
  const selectWorkspace = (id: string | null) => {
    selected = id;
    api.selectWorkspace(id);
  };
  return {
    api: { ...api, selectWorkspace, ...(typeof answers === 'function' ? answers(api) : answers) },
    labs,
    /** Whether a call that starts now is made in Example Labs. */
    inLabs: () => selected === labs.workspaceId,
    /** The task as Example's server holds it. */
    inExample: (id: string) => example.seed.tasks.find((task) => task.id === id),
  };
}

/** A promise the test settles. */
function held() {
  let resolve = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<void>((done, failed) => {
    resolve = done;
    reject = failed;
  });
  return { promise, resolve, reject };
}

function open(
  path: string,
  api: TasksApi,
  client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } }),
) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Link to="/tasks/lab-r2k8">A task in Example Labs</Link>
      <div data-ntasks="">
        <App api={api} paths={appPaths('/tasks', '/areas')} atSiteRoot queryClient={client} />
      </div>
    </MemoryRouter>,
  );
}

const SWITCHES = [
  {
    by: 'the workspace menu',
    openLabs: async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Example' }));
      fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Example Labs' }));
      await screen.findByRole('button', { name: 'Example Labs' });
    },
  },
  {
    by: 'the button on a linked task',
    openLabs: async () => {
      fireEvent.click(screen.getByRole('link', { name: 'A task in Example Labs' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Open in Example Labs' }));
      await screen.findByRole('heading', { name: 'Compare search ranking on the sample queries' });
    },
  },
];

/** Approves web-g7p2 and picks an option of web-d4x1, one right after the other. */
async function answerTwo() {
  const waiting = await screen.findByRole('region', { name: 'Waiting for you' });
  const row = (id: string) => waiting.querySelector(`[data-task-row="${id}"]`) as HTMLElement;
  const pick = await enabledButton('(b) Email link and password', row('web-d4x1'));
  fireEvent.click(await enabledButton('Approve', row('web-g7p2')));
  fireEvent.click(pick);
}

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

/** The toast that says `words`. */
const toastOf = async (words: string | RegExp) =>
  (await screen.findByText(words)).closest('[data-sonner-toast]') as HTMLElement;

describe.each(SWITCHES)('answers given right before opening another workspace by $by', ({ openLabs }) => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends one that waits for the one before it in its own workspace, and says there that both arrived', async () => {
    const first = held();
    const sent: string[] = [];
    const { api, inExample, inLabs } = sample((api) => ({
      resolveGate: async (...args) => {
        sent.push(args[0]);
        await api.resolveGate(...args);
        await first.promise;
      },
      choose: (...args) => {
        sent.push(args[0]);
        return api.choose(...args);
      },
    }));
    open('/tasks', api);
    await answerTwo();
    await pass(UNDO_WINDOW_MS + 10);
    expect(sent).toEqual(['web-g7p2']);

    await openLabs();
    expect(sent).toEqual(['web-g7p2']);
    first.resolve();
    await waitFor(() => expect(inExample('web-d4x1')?.choice?.option).toBe('b'));
    expect(sent).toEqual(['web-g7p2', 'web-d4x1']);
    // Only that answer went to Example: the pages stay in the workspace the person opened.
    expect(inLabs()).toBe(true);
    expect(inExample('web-g7p2')?.status).toBe('closed');
    expect((await toastOf('Approved in Example')).textContent).toContain(inExample('web-g7p2')!.title);
    expect((await toastOf(/^Chose .+ in Example$/)).textContent).toContain(inExample('web-d4x1')!.title);
  });

  it('sends the ones still in their Undo time in their own workspace, and says there that they arrived', async () => {
    const { api, inExample } = sample();
    open('/tasks', api);
    await answerTwo();
    await openLabs();
    await waitFor(() => expect(inExample('web-g7p2')?.status).toBe('closed'));
    expect(inExample('web-d4x1')?.choice?.option).toBe('b');
    expect(await toastOf('Approved in Example')).toBeTruthy();
    expect(await toastOf(/^Chose .+ in Example$/)).toBeTruthy();
    // Undo is over once the answer has gone.
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
  });

  it('says that the first failed, with a way back to its task, and still sends the second', async () => {
    const first = held();
    const { api, inExample } = sample({ resolveGate: () => first.promise });
    open('/tasks', api);
    await answerTwo();
    await pass(UNDO_WINDOW_MS + 10);
    await openLabs();
    first.reject(new ApiError('The server answered 503.', 503, null));

    const failed = await toastOf('The server answered 503.');
    const title = inExample('web-g7p2')!.title;
    expect(failed.textContent).toContain(title);
    await waitFor(() => expect(inExample('web-d4x1')?.choice?.option).toBe('b'));
    // The second's toast covers it, and goes by itself; this one waits to be read.
    await toastOf(/^Chose .+ in Example$/);
    await pass(10_000);
    expect(screen.queryByText(/^Chose .+ in Example$/)).toBeNull();
    expect(screen.getByText('The server answered 503.')).toBeTruthy();
    fireEvent.click(within(failed).getByRole('button', { name: 'Open in Example' }));
    expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Example' })).toBeTruthy();
    expect(await enabledButton('Approve')).toBeTruthy();
  });

  it.each([
    { when: 'the person can no longer open it', lost: true, says: 'Example is not available any more' },
    { when: 'it cannot be checked', lost: false, says: 'Could not open Example' },
  ])('stays where the person is instead of going back to its workspace when $when', async ({ lost, says }) => {
    const first = held();
    const { api, inExample, inLabs, labs } = sample({ resolveGate: () => first.promise });
    let reads = api.workspaces;
    open('/tasks', { ...api, workspaces: () => reads() });
    await answerTwo();
    await pass(UNDO_WINDOW_MS + 10);
    await openLabs();
    const { workspaceId, name, role } = labs;
    reads = async () => {
      if (!lost) throw new ApiError('The server answered 503.', 503, null);
      return [{ workspaceId, name, role }];
    };
    first.reject(new ApiError('No such workspace.', 404, 'not_found'));
    fireEvent.click(within(await toastOf('No such workspace.')).getByRole('button', { name: 'Open in Example' }));
    expect((await toastOf(says)).textContent).toContain(inExample('web-g7p2')!.title);
    // With one workspace left, the sidebar names it without a menu.
    expect(screen.getAllByText('Example Labs').length).toBeGreaterThan(0);
    expect(inLabs()).toBe(true);
  });

  it('keeps the message that one failed just before', async () => {
    const { api } = sample({ resolveGate: () => Promise.reject(new ApiError('The server answered 503.', 503, null)) });
    open('/tasks', api);
    await answerTwo();
    await pass(UNDO_WINDOW_MS + 10);
    await toastOf('The server answered 503.');
    await openLabs();
    await pass(500);
    fireEvent.click(within(await toastOf('The server answered 503.')).getByRole('button', { name: 'Open' }));
    expect(await screen.findByRole('button', { name: 'Example' })).toBeTruthy();
    expect(await enabledButton('Approve')).toBeTruthy();
  });
});

describe.each(SWITCHES)('edits made right before opening another workspace by $by', ({ openLabs }) => {
  it('saves one that waits for the one before it in its own workspace, and so does its Undo', async () => {
    const first = held();
    let saves = 0;
    const { api, inExample } = sample((api) => ({
      updateTask: async (...args) => {
        saves += 1;
        const { promise } = saves === 1 ? first : { promise: undefined };
        await api.updateTask(...args);
        await promise;
      },
    }));
    const platforms = () => inExample('web-k3m9.2')?.fields?.platforms;
    open('/tasks/web-k3m9.2', api);
    fireEvent.click(await enabledButton('Platforms: Web, iOS'));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Android' }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Web', checked: true }));
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });
    await waitFor(() => expect(platforms()).toEqual(['Web', 'iOS', 'Android']));
    expect(saves).toBe(1);

    await openLabs();
    first.resolve();
    await waitFor(() => expect(platforms()).toEqual(['iOS', 'Android']));
    const undo = await screen.findAllByRole('button', { name: 'Undo' });
    // The newest toast comes first: the second save's.
    fireEvent.click(undo[0]!);
    await waitFor(() => expect(platforms()).toEqual(['Web', 'iOS', 'Android']));
  });
});

describe('answers given right before the page is closed', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Gives two answers over a connection that never answers, past both Undo times, and closes the page. */
  async function closeWithTwoAnswers(answers: Partial<TasksApi> = {}) {
    const lost = held();
    const made = sample();
    const page = open('/tasks', {
      ...made.api,
      resolveGate: () => lost.promise,
      choose: () => lost.promise,
    });
    await answerTwo();
    await pass(UNDO_WINDOW_MS + 10);
    window.dispatchEvent(new Event('pagehide'));
    page.unmount();
    return { ...made, api: { ...made.api, ...answers } };
  }

  /** The API, and the tasks each answer it is asked to send is for. */
  function counted(api: TasksApi) {
    const sent: string[] = [];
    const counting: TasksApi = {
      ...api,
      resolveGate: (...args) => {
        sent.push(args[0]);
        return api.resolveGate(...args);
      },
      choose: (...args) => {
        sent.push(args[0]);
        return api.choose(...args);
      },
    };
    return { api: counting, sent };
  }

  it('sends both, in the order they were given, when the person comes back', async () => {
    const made = await closeWithTwoAnswers();
    const { inExample } = made;
    expect(inExample('web-g7p2')?.status).not.toBe('closed');
    const { api, sent } = counted(made.api);
    const page = open('/tasks', api);
    await waitFor(() => expect(inExample('web-d4x1')?.choice?.option).toBe('b'));
    expect(inExample('web-g7p2')?.status).toBe('closed');
    page.unmount();

    // Sent once: the next visit has none left.
    open('/tasks', api);
    await screen.findByRole('region', { name: 'Waiting for you' });
    await pass(100);
    expect(sent).toEqual(['web-g7p2', 'web-d4x1']);
  });

  it('keeps an answer given before the page knew who is signed in', async () => {
    const lost = held();
    const account = held();
    const made = sample();
    const page = open('/tasks', {
      ...made.api,
      account: () => account.promise.then(() => made.api.account()),
      resolveGate: () => lost.promise,
      choose: () => lost.promise,
    });
    await answerTwo();
    account.resolve();
    await pass(100);
    window.dispatchEvent(new Event('pagehide'));
    page.unmount();

    const { api, sent } = counted(made.api);
    open('/tasks', api);
    await waitFor(() => expect(made.inExample('web-d4x1')?.choice?.option).toBe('b'));
    expect(sent).toEqual(['web-g7p2', 'web-d4x1']);
  });

  it('leaves them for the real app when the page shows sample data', async () => {
    const made = await closeWithTwoAnswers();
    const shown = counted(made.api);
    const page = open('/tasks', { ...shown.api, rememberWorkspace: false });
    await screen.findByRole('region', { name: 'Waiting for you' });
    await pass(100);
    expect(shown.sent).toEqual([]);
    page.unmount();

    const { api, sent } = counted(made.api);
    open('/tasks', api);
    await waitFor(() => expect(sent).toEqual(['web-g7p2', 'web-d4x1']));
  });

  it('says which answer was refused, with a way to its task', async () => {
    const { api, inExample } = await closeWithTwoAnswers();
    open('/tasks', {
      ...api,
      resolveGate: () => Promise.reject(new ApiError('The approval changed.', 409, 'proposal_changed')),
    });
    const failed = await toastOf('The approval changed.');
    const title = inExample('web-g7p2')!.title;
    expect(failed.textContent).toContain(title);
    fireEvent.click(within(failed).getByRole('button', { name: 'Open' }));
    expect(await screen.findByRole('heading', { name: title })).toBeTruthy();
  });

  it('sends neither for another person with the same name, and still sends both for the one who gave them', async () => {
    const { api, inExample } = await closeWithTwoAnswers();
    const account = async () => ({ ...(await api.account()), userId: 'another-person' });
    const page = open('/tasks', { ...api, account });
    await screen.findByRole('region', { name: 'Waiting for you' });
    await pass(100);
    expect(inExample('web-g7p2')?.status).not.toBe('closed');
    page.unmount();

    open('/tasks', api);
    await waitFor(() => expect(inExample('web-d4x1')?.choice?.option).toBe('b'));
    expect(inExample('web-g7p2')?.status).toBe('closed');
  });

  it('removes expired and unscoped answers without showing them to another person', async () => {
    const { api, inExample } = await closeWithTwoAnswers();
    vi.setSystemTime(Date.now() + KEEP_ANSWER_MS + 1000);
    localStorage.setItem('ntasks.answer.legacy', JSON.stringify({ person: 'Sam' }));
    const account = async () => ({ ...(await api.account()), userId: 'another-person' });
    open('/tasks', { ...api, account });
    await screen.findByRole('region', { name: 'Waiting for you' });
    await waitFor(() =>
      expect(Object.keys(localStorage).filter((key) => key.startsWith('ntasks.answer.'))).toEqual([]),
    );
    expect(screen.queryByText('Answer not sent')).toBeNull();
    expect(inExample('web-g7p2')?.status).not.toBe('closed');
  });

  it('says they were not sent once the server may have forgotten them', async () => {
    const { api, inExample } = await closeWithTwoAnswers();
    vi.setSystemTime(Date.now() + KEEP_ANSWER_MS);
    open('/tasks', api);
    await waitFor(() => expect(screen.getAllByText('Answer not sent')).toHaveLength(2));
    expect(inExample('web-g7p2')?.status).not.toBe('closed');
    expect(inExample('web-d4x1')?.choice ?? null).toBeNull();
  });
});

describe('a change made while the browser is offline', () => {
  const OFFLINE = 'Could not reach Ntasks. Check your connection and try again.';
  afterEach(() => onlineManager.setOnline(true));

  it.each([
    {
      change: 'a comment',
      path: '/tasks/web-b2r6',
      fill: async () => {
        const box = await screen.findByRole('textbox', { name: 'Comment' });
        await waitFor(() => expect((box as HTMLTextAreaElement).disabled).toBe(false));
        fireEvent.change(box, { target: { value: 'Seen on staging too.' } });
        const button = await enabledButton('Comment');
        return { field: box, press: () => fireEvent.click(button) };
      },
    },
    {
      change: 'a close',
      path: '/tasks/web-b2r6',
      fill: async () => {
        fireEvent.click(await enabledButton('Close'));
        fireEvent.click(await screen.findByRole('menuitem', { name: 'Done' }));
        const evidence = screen.getByLabelText(/Evidence/);
        fireEvent.change(evidence, { target: { value: 'Landed in 4d5e6f7.' } });
        const button = await enabledButton('Close task');
        return { field: evidence, press: () => fireEvent.click(button) };
      },
    },
    {
      change: 'a new task',
      path: '/tasks',
      fill: async () => {
        fireEvent.click(await enabledButton('New task', await screen.findByRole('main')));
        const dialog = await screen.findByRole('dialog', { name: 'File a task' });
        const title = within(dialog).getByLabelText(/Title/);
        fireEvent.change(title, { target: { value: 'Add a dark logo' } });
        fireEvent.change(within(dialog).getByLabelText(/Area/), { target: { value: 'web' } });
        return { field: title, press: () => fireEvent.keyDown(title, { key: 'Enter' }) };
      },
    },
  ])('says at once that $change was not sent, and never sends it in the workspace opened since', async (row) => {
    const { api } = sample();
    const started: string[] = [];
    const write = (name: string) => () => {
      started.push(name);
      return Promise.reject(new Error(OFFLINE));
    };
    const writes = { comment: write('comment'), closeTask: write('close'), createTask: write('create') };
    open(row.path, { ...api, ...writes }, newQueryClient());
    const { field, press } = await row.fill();
    const written = (field as HTMLInputElement).value;
    onlineManager.setOnline(false);
    press();
    expect(await screen.findByText(OFFLINE)).toBeTruthy();
    // What the person wrote is still there to send again.
    expect((field as HTMLInputElement).value).toBe(written);
    expect(field.isConnected).toBe(true);

    await SWITCHES[0]!.openLabs();
    await act(async () => {
      onlineManager.setOnline(true);
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect(started).toHaveLength(1);
  });

  it('gives a lost connection one name, whatever the browser calls it', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')));
    await expect(connect(undefined, () => sessionCookie()).workspaces()).rejects.toThrow(OFFLINE);
    vi.unstubAllGlobals();
  });
});
