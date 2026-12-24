import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { Shell } from '../src/shell';

function Where() {
  const { pathname, search, hash } = useLocation();
  return <output data-where="">{`${pathname}${search}${hash}`}</output>;
}

/** Where the web app lands after opening `address`. */
function open(address: string) {
  cleanup();
  const view = render(
    <MemoryRouter initialEntries={[address]}>
      <Shell />
      <Where />
    </MemoryRouter>,
  );
  return view.container.querySelector('[data-where]')?.textContent;
}

beforeEach(() => {
  // Nobody is signed in, so the app shows its Sign in step and reads nothing more.
  vi.stubGlobal('fetch', async () => Response.json({ error: 'sign_in_required' }, { status: 401 }));
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('the web app', () => {
  it.each([
    { hasHome: true, initial: '/nowhere' },
    { hasHome: false, initial: '/' },
  ])('opens the workspace at the site root ($hasHome Home support)', async ({ hasHome, initial }) => {
    vi.stubGlobal('fetch', async (path: string) => {
      switch (path) {
        case '/api/workspaces':
          return Response.json({ workspaces: [{ workspaceId: 'example', name: 'Example', role: 'owner' }] });
        case '/api/access/me':
          return Response.json({ name: 'Example Operator', timeZone: 'UTC' });
        case '/api/tasks/capabilities':
          return Response.json({ live: true, writable: true });
        case '/api/home':
          if (!hasHome) return Response.json({ error: 'not_found' }, { status: 404 });
          return Response.json({
            canDecide: true,
            canManageAreas: true,
            asks: [],
            moreAsks: false,
            areas: [],
            outcomes: [],
          });
        case '/api/tasks/projects':
          return Response.json({ projects: [] });
        default:
          throw new Error(`Unexpected request: ${path}`);
      }
    });
    expect(open(initial)).toBe('/');
    if (hasHome) {
      expect(await screen.findByRole('heading', { name: 'Home' })).toBeTruthy();
      expect(await screen.findByText('Nothing needs your response.')).toBeTruthy();
    } else {
      await waitFor(
        () => {
          expect(document.querySelector('[data-where]')?.textContent).toBe('/tasks?view=all');
          expect(screen.queryByRole('link', { name: 'Home' })).toBeNull();
        },
        { timeout: 4_000 },
      );
    }
  });

  it.each([
    '/tasks',
    '/tasks?view=waiting&project=example.test#top',
    '/tasks/activity?view=list#top',
    '/tasks/activity/recent?area=example.test#top',
    '/tasks/live?view=list#top',
    '/tasks/productivity?project=example.test#top',
    '/tasks/focus?task=web-a1',
  ])('keeps %s as an explicit page', (address) => {
    expect(open(address)).toBe(address);
  });

  it('opens a page at its old address outside /tasks, keeping the query and the fragment', () => {
    expect(open('/live?stalled=1d#top')).toBe('/tasks/live?stalled=1d#top');
    expect(open('/projects')).toBe('/tasks/settings/areas');
    for (const page of ['members', 'settings']) expect(open(`/${page}`)).toBe(`/tasks/${page}`);
  });

  it('opens a task at its id alone, and Home at any other unknown address', () => {
    expect(open('/web-a1b2?from=mail#request')).toBe('/tasks/web-a1b2?from=mail#request');
    expect(open('/web-a1b2.3')).toBe('/tasks/web-a1b2.3');
    for (const address of ['/nowhere', '/web-a1b2/more', '/Web-A1B2']) expect(open(address)).toBe('/');
  });

  it('signs in with the Worker’s own sign-in page, which returns to the page that was opened', async () => {
    for (const [address, signIn] of [
      ['/', '/sign-in'],
      ['/tasks/web-a1b2#request', '/sign-in?return=%2Ftasks%2Fweb-a1b2%23request'],
    ] as const) {
      open(address);
      expect((await screen.findByRole('link', { name: 'Sign in' })).getAttribute('href')).toBe(signIn);
    }
  });

  it('redirects an old Area link and carries its query and fragment', () => {
    expect(open('/projects/example.test/tasks?view=waiting#top')).toBe('/areas/example.test/tasks?view=waiting#top');
  });

  it.each(['/areas/example.test', '/areas/example.test/tasks?view=waiting'])(
    'serves the app directly at %s',
    async (address) => {
      expect(open(address)).toBe(address);
      expect(await screen.findByRole('link', { name: 'Sign in' })).toBeTruthy();
    },
  );
});
