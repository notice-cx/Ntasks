// A link to a task opens that task with what the person answers in view,
// whichever form of the link was used. A task in another of the person's
// workspaces is one press away.
import { focusManager, QueryClient } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { Link, MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { App } from '@/App';
import { createHttpTasksApi, WORKSPACE_HEADER } from '@/api/client';
import { signInAddress } from '@/api/connection';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureWorkspaces, type FixtureWorkspace } from '@/api/fixture-data';
import { appPaths } from '@/lib/paths';
import { renderApp } from './render';

const [EXAMPLE, LABS] = fixtureWorkspaces(Date.now()).map((row) => row.workspaceId) as [string, string];

/** The fixture, with web-b2r6 asking a person to do steps. */
function requests() {
  const api = createFixtureTasksApi();
  Object.assign(
    api.state.tasks.find((task) => task.id === 'web-b2r6')!,
    {
      issueType: 'gate',
      awaitType: 'human',
      title: 'Add the mail records',
      steps: [{ text: 'Open the DNS page.', command: null, done: null, note: null, stuck: null }],
    },
  );
  return api;
}

const KINDS = [
  { kind: 'an approval', id: 'web-g7p2', answer: () => screen.findByRole('button', { name: 'Approve' }), below: null },
  {
    kind: 'a choice',
    id: 'web-d4x1',
    answer: () => screen.findByRole('radio', { name: /Email link only/u }),
    below: 'data-task-decision',
  },
  {
    kind: 'steps for a person',
    id: 'web-b2r6',
    answer: () => screen.findByRole('checkbox', { name: 'Step 1' }),
    below: 'data-task-steps',
  },
  { kind: 'a question', id: 'web-q8n5', answer: () => screen.findByRole('button', { name: 'Answer' }), below: null },
];

afterEach(() => vi.restoreAllMocks());

describe('a link to a request', () => {
  it.each(
    KINDS.flatMap((row) => [
      { ...row, address: `/tasks/${row.id}#request`, open: EXAMPLE, where: 'its workspace' },
      { ...row, address: `/tasks/${row.id}#request`, open: LABS, where: 'another workspace' },
      { ...row, address: `/${row.id}#request`, open: LABS, where: 'another workspace, by its id alone' },
    ]),
  )('opens $kind ready to answer, with $where open', async ({ address, open, answer, below }) => {
    window.localStorage.setItem('ntasks.workspace', open);
    const shown: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      shown.push(this);
    });
    renderApp(address, requests());

    if (open === LABS) {
      expect(await screen.findByText('This task is in another workspace')).toBeTruthy();
      expect(window.localStorage.getItem('ntasks.workspace')).toBe(LABS);
      expect(shown).toEqual([]);
      fireEvent.click(screen.getByRole('button', { name: 'Open in Example' }));
    }
    expect(await answer()).toBeTruthy();
    expect(window.localStorage.getItem('ntasks.workspace')).toBe(EXAMPLE);
    // Approve and Answer are at the top of the page already.
    expect(shown.map((element) => below !== null && element.hasAttribute(below))).toEqual(below === null ? [] : [true]);
  });

  it('opens a moved task’s request from a link with its old id', async () => {
    const shown: Element[] = [];
    vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(function (this: Element) {
      shown.push(this);
    });
    const api = requests();
    api.state.aliases = new Map([['web-old1', 'web-d4x1']]);
    renderApp('/tasks/web-old1#request', api);
    expect(await screen.findByRole('radio', { name: /Email link only/u })).toBeTruthy();
    await waitFor(() => expect(shown.some((element) => element.hasAttribute('data-task-decision'))).toBe(true));
  });

  it('opens a task at its top when the link does not ask for the request', async () => {
    const scrolled = vi.spyOn(Element.prototype, 'scrollIntoView');
    renderApp('/tasks/web-d4x1', requests());
    expect(await screen.findByRole('radio', { name: /Email link only/u })).toBeTruthy();
    expect(scrolled).not.toHaveBeenCalled();
  });
});

describe('a task the open workspace does not have', () => {
  const COPY = 'copy';
  const lab = { projectId: 'p-lab', logicalKey: 'lab', displayName: 'Example research', prefix: 'lab' };

  /** The open workspace and two others that both have the Area `lab`; `task` answers every read of one task. */
  function server(task: (workspace: string | null) => Response) {
    const areas: Record<string, unknown[]> = {
      [EXAMPLE]: [{ projectId: 'p-web', logicalKey: 'web', displayName: 'Example web app', prefix: 'web' }],
      [LABS]: [lab],
      [COPY]: [lab],
    };
    return createHttpTasksApi(async (url, init) => {
      const workspace = new Headers(init?.headers).get(WORKSPACE_HEADER);
      const path = url.split('?')[0]!;
      if (path === '/api/workspaces')
        return Response.json({
          workspaces: [
            { workspaceId: EXAMPLE, name: 'Example', role: 'owner' },
            { workspaceId: LABS, name: 'Example Labs', role: 'member' },
            { workspaceId: COPY, name: 'Example copy', role: 'member' },
          ],
        });
      if (path === '/api/tasks/capabilities') return Response.json({ live: true, writable: true });
      if (path === '/api/tasks/projects') return Response.json({ projects: areas[workspace ?? ''] ?? [] });
      if (path === '/api/tasks/lab-a1b2') return task(workspace);
      return Response.json({ error: 'not_found' }, { status: 404 });
    });
  }

  it('is found in the workspace that answers its read, asking only the workspaces given', async () => {
    const asked: (string | null)[] = [];
    const api = server((workspace) => {
      asked.push(workspace);
      return Response.json({ task: { id: 'lab-a1b2' } });
    });
    expect(await api.workspacesOfTask!('lab-a1b2', [LABS])).toEqual([LABS]);
    expect(asked).toEqual([LABS]);
  });

  it('is found although another workspace could not be read', async () => {
    const api = server((workspace) =>
      workspace === COPY
        ? Response.json({ task: { id: 'lab-a1b2' } })
        : Response.json({ error: 'unavailable' }, { status: 503 }),
    );
    expect(await api.workspacesOfTask!('lab-a1b2', [LABS, COPY])).toEqual([COPY]);
    await expect(api.workspacesOfTask!('lab-a1b2', [LABS])).rejects.toMatchObject({ status: 503 });
  });

  it('asks which workspace to open when several have a task with the id, and opens its task', async () => {
    const [example, labs] = fixtureWorkspaces(Date.now()) as [FixtureWorkspace, FixtureWorkspace];
    const copy = { ...structuredClone(labs), workspaceId: COPY, name: 'Example copy' };
    copy.seed.tasks.find((task) => task.id === 'lab-r2k8')!.title = 'Compare search ranking, as restored';
    renderApp('/tasks/lab-r2k8', createFixtureTasksApi({ workspaces: [example, labs, copy] }));
    expect(await screen.findByText('More than one workspace has this task')).toBeTruthy();
    expect(window.localStorage.getItem('ntasks.workspace')).toBe(EXAMPLE);
    expect(screen.getByRole('button', { name: 'Open in Example Labs' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open in Example copy' }));
    expect(await screen.findByRole('heading', { name: 'Compare search ranking, as restored' })).toBeTruthy();
    expect(window.localStorage.getItem('ntasks.workspace')).toBe(COPY);
  });

  /** Example Labs and a restored copy of it, each with its own lab-r2k8, with Example Labs open. */
  function restored() {
    const [example, labs] = fixtureWorkspaces(Date.now()) as [FixtureWorkspace, FixtureWorkspace];
    const copy = { ...structuredClone(labs), workspaceId: COPY, name: 'Example copy' };
    copy.seed.tasks.find((task) => task.id === 'lab-r2k8')!.title = 'Compare search ranking, as restored';
    window.localStorage.setItem('ntasks.workspace', LABS);
    return createFixtureTasksApi({ workspaces: [example, labs, copy] });
  }

  it.each(['/tasks/lab-r2k8', '/lab-r2k8'])(
    'is offered in the workspace its link %s names, although the open one has a task with its id',
    async (path) => {
      renderApp(`${path}?workspace=${COPY}`, restored());
      expect(await screen.findByText('This task is in another workspace')).toBeTruthy();
      expect(screen.queryByRole('heading', { name: 'Compare search ranking on the sample queries' })).toBeNull();
      expect(window.localStorage.getItem('ntasks.workspace')).toBe(LABS);
      fireEvent.click(screen.getByRole('button', { name: 'Open in Example copy' }));
      expect(await screen.findByRole('heading', { name: 'Compare search ranking, as restored' })).toBeTruthy();
    },
  );

  it('opens in the open workspace when the link names none, or that one', async () => {
    const plain = renderApp('/tasks/lab-r2k8', restored());
    expect(await screen.findByRole('heading', { name: 'Compare search ranking on the sample queries' })).toBeTruthy();
    plain.unmount();
    renderApp(`/tasks/lab-r2k8?workspace=${LABS}`, restored());
    expect(await screen.findByRole('heading', { name: 'Compare search ranking on the sample queries' })).toBeTruthy();
  });

  it('opens nothing when the link names a workspace the person cannot open', async () => {
    renderApp('/tasks/lab-r2k8?workspace=ws-gone', restored());
    expect(await screen.findByText('This task is in a workspace you can’t open')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Back to Tasks' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Compare search ranking on the sample queries' })).toBeNull();
  });

  it('is copied as a link that names the open workspace', async () => {
    const writeText = vi.fn(async (_text: string) => {});
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }));
    renderApp('/tasks/lab-r2k8', restored());
    fireEvent.click(await screen.findByRole('button', { name: 'Copy link' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(new URL(writeText.mock.calls[0]![0]).searchParams.get('workspace')).toBe(LABS);
    vi.unstubAllGlobals();
  });

  it('looks again before it says there is no such task when the link is opened again', async () => {
    let answer: (workspaces: string[]) => void = () => {};
    const looked = vi.fn(async (): Promise<readonly string[]> => []);
    render(
      <MemoryRouter initialEntries={['/tasks/lab-r2k8']}>
        <Link to="/tasks/lab-r2k8">The same link</Link>
        <div data-ntasks="">
          <App
            api={{ ...createFixtureTasksApi(), workspacesOfTask: looked }}
            paths={appPaths('/tasks', '/areas')}
            atSiteRoot
            queryClient={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
          />
        </div>
      </MemoryRouter>,
    );
    expect(await screen.findByText('No task with this id')).toBeTruthy();

    // A later look while the page is open leaves its answer there until the new one arrives.
    looked.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    act(() => {
      focusManager.setFocused(false);
      focusManager.setFocused(true);
    });
    await waitFor(() => expect(looked).toHaveBeenCalledTimes(2));
    expect(screen.getByText('No task with this id')).toBeTruthy();
    await act(async () => answer([]));

    fireEvent.click(screen.getByRole('link', { name: 'Back to Tasks' }));
    await waitFor(() => expect(screen.queryByText('No task with this id')).toBeNull());
    fireEvent.click(screen.getByRole('link', { name: 'The same link' }));
    await waitFor(() => expect(looked).toHaveBeenCalledTimes(3));
    expect(screen.queryByText('No task with this id')).toBeNull();
    await act(async () => answer([LABS]));
    expect(await screen.findByRole('button', { name: 'Open in Example Labs' })).toBeTruthy();
  });

  it.each([403, 404])('stays in the open workspace and says so when the others answer %i', async (status) => {
    renderApp(
      '/tasks/lab-a1b2',
      server((workspace) => Response.json({ error: 'refused' }, { status: workspace === LABS ? status : 404 })),
    );
    expect(await screen.findByText('No task with this id')).toBeTruthy();
    expect(window.localStorage.getItem('ntasks.workspace')).toBe(EXAMPLE);
  });

  it('offers a retry when another workspace could not be read', async () => {
    renderApp(
      '/tasks/lab-a1b2',
      server((workspace) =>
        workspace === LABS
          ? Response.json({ error: 'unavailable' }, { status: 503 })
          : Response.json({ error: 'not_found' }, { status: 404 }),
      ),
    );
    const failed = await screen.findByRole('alert');
    expect(within(failed).getByText("Couldn't look in your other workspaces")).toBeTruthy();
    await waitFor(() => expect(within(failed).getByRole('button', { name: 'Retry' })).toBeTruthy());
    expect(screen.queryByText('No task with this id')).toBeNull();
  });
});

describe('the address Sign in opens', () => {
  const here = window.location.origin;

  it.each([
    { from: '/', to: '/sign-in' },
    { from: '/tasks/web-a1b2#request', to: '/sign-in?return=%2Ftasks%2Fweb-a1b2%23request' },
    {
      from: '/tasks/web-a1b2?workspace=ws-1#request',
      to: '/sign-in?return=%2Ftasks%2Fweb-a1b2%3Fworkspace%3Dws-1%23request',
    },
    { from: '/tasks?view=waiting', to: '/sign-in?return=%2Ftasks%3Fview%3Dwaiting' },
  ])('names the page at $from, which opens after signing in', ({ from, to }) => {
    expect(signInAddress('/sign-in', from)).toBe(to);
    expect(signInAddress(`${here}/sign-in`, from)).toBe(`${here}${to}`);
  });

  it.each([
    ['/sign-in#github', '/sign-in?return=%2Ftasks%2Fweb-a1b2#github'],
    ['/sign-in?', '/sign-in?return=%2Ftasks%2Fweb-a1b2'],
  ])('puts the page in the query of %s', (signIn, to) => {
    expect(signInAddress(signIn, '/tasks/web-a1b2')).toBe(to);
  });

  it.each(['https://accounts.example.com/sign-in', '/login', '/sign-in?team=example'])(
    'leaves a host’s own address %s as it is',
    (signIn) => {
      expect(signInAddress(signIn, '/tasks/web-a1b2')).toBe(signIn);
    },
  );
});
