/**
 * The package as a host page outside the Ntasks Worker renders it, through
 * its public entry points only: the board under the host's `/tasks` route,
 * and every read sent to the Ntasks the host names, with the person's token.
 */
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { createFixtureTasksApi } from '../src/fixture';
import { NtasksApp, sessionCookie, type TokenSource } from '../src/index';
import { originOf } from '../src/api/connection';
import { appPaths } from '../src/lib/paths';
import type { HomePage } from '@ntasks/domain';

const NTASKS = 'https://tasks.example.com';
const TOKEN = 'person-token-1';
const TASK = 'Fix the broken reset link in the welcome email';

interface Sent {
  url: string;
  authorization: string | null;
}

/** An Ntasks at `NTASKS` that answers the board's reads from the fixture's invented tasks. */
function ntasks(status = 200, home: HomePage | null = null) {
  const fixture = createFixtureTasksApi();
  const sent: Sent[] = [];
  const keyOf = async (projectId: string | null) =>
    (await fixture.projects()).find((project) => project.projectId === projectId)?.logicalKey ?? '';
  async function answer(url: URL, headers: Headers): Promise<unknown> {
    fixture.selectWorkspace(headers.get('x-ntasks-workspace'));
    const project = url.searchParams.get('project');
    switch (url.pathname) {
      case '/api/home':
        return home;
      case '/api/workspaces':
        return { workspaces: await fixture.workspaces() };
      case '/api/access/me':
        return fixture.account();
      case '/api/tasks/capabilities':
        return fixture.capabilities();
      case '/api/tasks/projects':
        return { projects: await fixture.projects() };
      case '/api/tasks':
        return url.searchParams.has('stage')
          ? fixture.delivery(await keyOf(project))
          : fixture.board(await keyOf(project));
      case '/api/changes':
        return fixture.changes(Number(url.searchParams.get('after')));
      default: {
        const id = /^\/api\/tasks\/([^/]+)$/.exec(url.pathname)?.[1];
        return id ? fixture.task(decodeURIComponent(id), await keyOf(project)) : null;
      }
    }
  }
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    sent.push({ url: input, authorization: headers.get('authorization') });
    if (status !== 200) return Response.json({ error: 'sign_in_required', detail: 'Sign in.' }, { status });
    const body = await answer(new URL(input, window.location.origin), headers);
    return body === null ? Response.json({ error: 'not_found' }, { status: 404 }) : Response.json(body);
  });
  return sent;
}

const person = (signIn: TokenSource['signIn'] = () => {}): TokenSource => ({ token: () => TOKEN, signIn });

afterEach(() => {
  vi.unstubAllGlobals();
  window.history.replaceState(null, '', '/');
});

describe('a host page', () => {
  it('reads the new account before taking any saved answer when the host replaces its custom API', async () => {
    const previous = createFixtureTasksApi();
    const next = createFixtureTasksApi();
    const other = await next.account();
    const origin = 'https://another.test';
    const key = 'ntasks.answer.saved';
    const resolveGate = vi.fn(next.resolveGate);
    const newApi = {
      ...next,
      answerOrigin: origin,
      resolveGate,
      account: async () => ({ ...other, userId: 'new-user' }),
    };
    const page = (api: typeof previous) => (
      <MemoryRouter initialEntries={['/tasks?view=all']}>
        <NtasksApp api={api} />
      </MemoryRouter>
    );
    const host = render(page(previous));
    await screen.findByRole('region', { name: 'Waiting for you' });
    localStorage.setItem(
      key,
      JSON.stringify({
        origin,
        userId: other.userId,
        workspace: (await next.workspaces())[0],
        retryKey: 'saved',
        givenAt: Date.now(),
        answer: { id: 'web-g7p2', title: 'Check first', kind: 'approve', project: 'web' },
      }),
    );
    host.rerender(page(newApi));
    await screen.findByRole('region', { name: 'Waiting for you' });
    expect(localStorage.getItem(key)).not.toBeNull();
    expect(resolveGate).not.toHaveBeenCalled();
    localStorage.removeItem(key);
  });

  it('sends a saved approval only on return to the original server, even with matching account and task ids', async () => {
    const sent = ntasks();
    const visit = (apiOrigin: string) =>
      render(
        <MemoryRouter initialEntries={['/tasks?view=all']}>
          <Routes>
            <Route
              path="/tasks/*"
              element={<NtasksApp apiOrigin={apiOrigin} tokenSource={person()} basePath="/tasks" />}
            />
          </Routes>
        </MemoryRouter>,
      );
    const approvals = () =>
      sent.filter((request) => request.url.includes('/resolve')).map((request) => new URL(request.url).origin);
    const first = visit(NTASKS);
    const waiting = await screen.findByRole('region', { name: 'Waiting for you' });
    const button = await within(waiting).findByRole('button', { name: 'Approve' });
    await waitFor(() => expect(button.hasAttribute('disabled')).toBe(false));
    fireEvent.click(button);
    window.dispatchEvent(new Event('pagehide'));
    first.unmount();
    const second = visit('https://second.test');
    await screen.findByRole('region', { name: 'Waiting for you' });
    expect(approvals()).toEqual([NTASKS]);
    second.unmount();
    visit(NTASKS);
    await waitFor(() => expect(approvals()).toEqual([NTASKS, NTASKS]));
    expect(Object.keys(localStorage).filter((key) => key.startsWith('ntasks.answer.'))).toEqual([]);
  });

  it("renders the board in its own router's /tasks route, links a task at /tasks/<id> and reads the Ntasks it names as the person", async () => {
    const sent = ntasks();
    render(
      <MemoryRouter initialEntries={['/tasks?view=all']}>
        <Routes>
          <Route path="/tasks/*" element={<NtasksApp apiOrigin={NTASKS} tokenSource={person()} basePath="/tasks" />} />
        </Routes>
      </MemoryRouter>,
    );
    const link = await screen.findByRole('link', { name: TASK });
    expect(link.getAttribute('href')).toBe('/tasks/web-b2r6');
    expect(document.querySelector('[data-ntasks]')?.contains(link)).toBe(true);
    const reads = sent.map((request) => new URL(request.url));
    expect(reads.map((url) => url.pathname)).toEqual(
      expect.arrayContaining(['/api/workspaces', '/api/tasks/projects', '/api/tasks']),
    );
    expect(reads.every((url) => url.origin === NTASKS)).toBe(true);
    expect(sent.every((request) => request.authorization === `Bearer ${TOKEN}`)).toBe(true);
  });

  it('opens Home at the host entry and reads no Area boards until All tasks opens', async () => {
    const home: HomePage = {
      asks: ['web-q8n5', 'web-d4x1', 'docs-r4s9'].map((taskId) => ({
        taskId,
        areaKey: 'web',
        areaName: 'Example web app',
        title: `Request ${taskId}`,
        kind: 'answer',
        canDecide: true,
        question: `Question about ${taskId}`,
        context: null,
        recommendation: null,
        impact: [],
        createdAt: '2026-11-09T12:00:00Z',
        project: null,
      })),
      moreAsks: true,
      areas: [],
      outcomes: [],
      canDecide: true,
      canManageAreas: false,
    };
    const sent = ntasks(200, home);
    render(
      <MemoryRouter initialEntries={['/tasks']}>
        <Routes>
          <Route path="/tasks/*" element={<NtasksApp apiOrigin={NTASKS} tokenSource={person()} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeTruthy();
    const nav = within(screen.getByRole('navigation', { name: 'Ntasks' }));
    expect(await nav.findByRole('link', { name: /Waiting for you.*3\+/ })).toBeTruthy();
    const paths = () => sent.map((request) => new URL(request.url).pathname);
    expect(paths()).toContain('/api/home');
    expect(paths()).not.toContain('/api/tasks');
    expect(paths()).not.toContain('/api/changes');
    fireEvent.click(nav.getByRole('link', { name: 'All tasks' }));
    expect(await screen.findByRole('link', { name: TASK })).toBeTruthy();
    await waitFor(() => expect(paths()).toContain('/api/tasks'));
  });

  it("opens a task on its own page with no router of the host's, on the page's history", async () => {
    ntasks();
    window.history.replaceState(null, '', '/tasks');
    render(<NtasksApp apiOrigin={NTASKS} tokenSource={person()} />);
    fireEvent.click(await screen.findByRole('link', { name: TASK }));
    expect(window.location.pathname).toBe('/tasks/web-b2r6');
    expect(await screen.findByRole('heading', { name: TASK })).toBeTruthy();
  });

  it('shows activity relative to the time of an embedded sample', async () => {
    const sampleNow = Date.parse('2025-02-03T14:00:00Z');
    const api = createFixtureTasksApi({ now: () => sampleNow });
    render(
      <MemoryRouter initialEntries={['/tasks?view=all']}>
        <NtasksApp api={{ ...api, sampleNow }} />
      </MemoryRouter>,
    );
    expect(await screen.findByText('Active 12m ago')).toBeTruthy();
  });

  it("opens a project's pages under the host's mount path by default", async () => {
    render(
      <MemoryRouter initialEntries={['/work/tasks']}>
        <Routes>
          <Route path="/work/tasks/*" element={<NtasksApp api={createFixtureTasksApi()} basePath="/work/tasks" />} />
        </Routes>
      </MemoryRouter>,
    );
    const sidebar = await screen.findByRole('navigation', { name: 'Ntasks' });
    const project = await within(sidebar).findByRole('link', { name: /Example web app/ });
    expect(project.getAttribute('href')).toBe('/work/tasks/areas/web');
    fireEvent.click(project);
    const views = await screen.findByRole('navigation', { name: 'Area views' });
    expect(within(views).getByRole('link', { name: 'Tasks' }).getAttribute('href')).toBe('/work/tasks/areas/web/tasks');
  });

  it('keeps its sidebar, with the source-code link, behind the Sidebar button when the host has its own navigation', async () => {
    ntasks();
    render(
      <MemoryRouter initialEntries={['/tasks']}>
        <Routes>
          <Route
            path="/tasks/*"
            element={<NtasksApp apiOrigin={NTASKS} tokenSource={person()} basePath="/tasks" sidebar="sheet" />}
          />
        </Routes>
      </MemoryRouter>,
    );
    await screen.findByRole('link', { name: TASK });
    // The host's page holds the one main landmark.
    expect(screen.queryByRole('main')).toBeNull();
    const nav = screen.getByRole('navigation', { name: 'Ntasks' });
    expect(nav.hasAttribute('data-open')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Sidebar' }));
    expect(nav.hasAttribute('data-open')).toBe(true);
    const source = within(nav).getByRole('link', { name: 'Source code' });
    expect(source.getAttribute('href')).toBe('https://github.com/notice-cx/Ntasks');
    fireEvent.click(within(nav).getByRole('link', { name: /Waiting for you/ }));
    expect(nav.hasAttribute('data-open')).toBe(false);
  });

  it('opens each request before offering its answers when the host asks for a review-first board', async () => {
    render(
      <MemoryRouter initialEntries={['/tasks']}>
        <Routes>
          <Route
            path="/tasks/*"
            element={<NtasksApp api={createFixtureTasksApi()} basePath="/tasks" decisions="review" />}
          />
        </Routes>
      </MemoryRouter>,
    );
    const queue = await screen.findByRole('region', { name: 'Waiting for you' });
    const request = within(queue).getByRole('link', { name: /Which sign-in methods should the page offer/ });
    expect(request.getAttribute('href')).toBe('/tasks/focus?task=web-d4x1');
    expect(within(queue).queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(within(queue).getByRole('link', { name: /Review decisions/ })).toBeTruthy();
  });

  it("calls the host's sign-in when the Ntasks answers that nobody is signed in", async () => {
    ntasks(401);
    const signIn = vi.fn();
    render(
      <MemoryRouter initialEntries={['/tasks']}>
        <Routes>
          <Route path="/tasks/*" element={<NtasksApp apiOrigin={NTASKS} tokenSource={person(signIn)} />} />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByText('Sign in to see your tasks')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(signIn).toHaveBeenCalledOnce();
  });

  it.each([() => null, async () => null])(
    'shows sign-in without a request when the host has no token (%#)',
    async (token) => {
      const fetch = vi.fn();
      vi.stubGlobal('fetch', fetch);
      const signIn = vi.fn();
      window.history.replaceState(null, '', '/tasks');
      render(<NtasksApp apiOrigin={NTASKS} tokenSource={{ token, signIn }} />);

      fireEvent.click(await screen.findByRole('button', { name: 'Sign in' }));
      expect(signIn).toHaveBeenCalledOnce();
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it.each([undefined, sessionCookie()])(
    'opens inventory on an older server with a session cookie (%#)',
    async (tokenSource) => {
      const sent = ntasks();
      window.history.replaceState(null, '', '/tasks');
      render(<NtasksApp tokenSource={tokenSource} />);

      expect(await screen.findByRole('link', { name: TASK })).toBeTruthy();
      const sidebar = within(screen.getByRole('navigation', { name: 'Ntasks' }));
      expect(sidebar.queryByRole('link', { name: 'Home' })).toBeNull();
      expect(sidebar.getByRole('link', { name: 'All tasks' }).getAttribute('aria-current')).toBe('page');
      expect(window.location.search).toBe('?view=all');
      expect(sent).toContainEqual({ url: '/api/home', authorization: null });
      expect(sent).toContainEqual({ url: '/api/workspaces', authorization: null });
    },
  );
});

describe("the app's addresses", () => {
  it('put every page under the base path, however it is written, and never at the site root', () => {
    for (const base of ['/tasks', 'tasks', '/tasks/']) {
      const paths = appPaths(base);
      expect([paths.board, paths.task('web-a1'), paths.focus, paths.settings]).toEqual([
        '/tasks',
        '/tasks/web-a1',
        '/tasks/focus',
        '/tasks/settings',
      ]);
    }
    expect(appPaths('/tasks').isAppPage('/sign-in')).toBe(false);
    for (const root of ['/', '']) expect(() => appPaths(root)).toThrow(/below the root/);
  });
});

describe("the host's apiOrigin", () => {
  it('is read as an origin, and an address that is none is refused by name', () => {
    expect(originOf('https://tasks.example.com/')).toBe('https://tasks.example.com');
    for (const wrong of ['tasks.example.com', 'data:text/plain,x', 'file:///tasks']) {
      expect(() => originOf(wrong), wrong).toThrow(/apiOrigin must be an origin/);
    }
  });
});
