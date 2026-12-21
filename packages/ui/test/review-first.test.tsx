import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import { App } from '@/App';
import { createFixtureTasksApi } from '@/api/fixture';
import type { DecisionsMode } from '@/lib/decisions';
import { appPaths } from '@/lib/paths';

function renderBoard(path: string, decisions?: DecisionsMode) {
  const api = createFixtureTasksApi();
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <div data-ntasks="">
            <App api={api} paths={appPaths('/tasks', '/areas')} atSiteRoot decisions={decisions} />
          </div>
        ),
      },
    ],
    { initialEntries: [path] },
  );
  render(<RouterProvider router={router} />);
  return { api, router };
}

function onPhone(): () => void {
  const media = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    ...media(query),
    matches: query === '(width < 40rem)',
  })) as typeof media;
  return () => {
    window.matchMedia = media;
  };
}

const SIGN_IN = /Which sign-in methods should the page offer/;

describe('a review-first board', () => {
  it.each([
    { width: 'desktop', setUp: () => () => {} },
    { width: 'phone', setUp: onPhone },
  ])('names the Area and question of each request on a $width and offers no answer on the row', async ({ setUp }) => {
    const restore = setUp();
    try {
      renderBoard('/tasks', 'review');
      const queue = await screen.findByRole('region', { name: 'Waiting for you' });
      const row = within(queue).getByRole('link', { name: SIGN_IN });
      expect(row.closest('[data-inbox-row]')?.getAttribute('data-inbox-row')).toBe('web-d4x1');
      expect(row.getAttribute('aria-describedby')).toBeTruthy();
      expect(within(row).getByText(/Example web app/)).toBeTruthy();
      expect(within(queue).queryByRole('button', { name: 'Approve' })).toBeNull();
      expect(within(queue).queryByRole('button', { name: /^\(a\)/ })).toBeNull();
      expect(within(queue).getByRole('link', { name: /Review decisions/ })).toBeTruthy();
    } finally {
      restore();
    }
  });

  it.each([
    { board: 'a review-first board on a desktop', mode: 'review' as const, setUp: () => () => {} },
    { board: 'a quick-answer board on a phone', mode: undefined, setUp: onPhone },
  ])(
    'opens a request from $board with its evidence and choices, writes nothing, and returns to the same row of the filtered list',
    async ({ mode, setUp }) => {
      const restore = setUp();
      try {
        const { api, router } = renderBoard('/tasks?area=web&priority=high', mode);
        const before = JSON.stringify(api.state.tasks);
        const queue = await screen.findByRole('region', { name: 'Waiting for you' });
        fireEvent.click(within(queue).getByRole('link', { name: SIGN_IN }));

        expect(
          await screen.findByRole('heading', { name: 'Which sign-in methods should the page offer?' }),
        ).toBeTruthy();
        expect(router.state.location.pathname).toBe('/tasks/focus');
        expect(screen.getByRole('radio', { name: /Email link and password/ })).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Answer' })).toBeTruthy();
        expect(JSON.stringify(api.state.tasks)).toBe(before);

        fireEvent.click(screen.getByRole('link', { name: /^Back/ }));
        const returned = await screen.findByRole('region', { name: 'Waiting for you' });
        expect(router.state.location.pathname).toBe('/tasks');
        expect(new URLSearchParams(router.state.location.search).get('priority')).toBe('high');
        expect(new URLSearchParams(router.state.location.search).get('area')).toBe('web');
        await waitFor(() =>
          expect(document.activeElement?.closest('[data-inbox-row]')?.getAttribute('data-inbox-row')).toBe('web-d4x1'),
        );
        expect(returned.contains(document.activeElement)).toBe(true);
        expect(JSON.stringify(api.state.tasks)).toBe(before);
      } finally {
        restore();
      }
    },
  );

  it('names the way into Focus Review decisions in the Waiting for you view', async () => {
    renderBoard('/tasks?view=waiting', 'review');
    await screen.findByRole('region', { name: 'Waiting for you' });
    expect(screen.getByRole('link', { name: /Review decisions/ })).toBeTruthy();
    expect(screen.queryByRole('link', { name: /Review one at a time/ })).toBeNull();
  });
});

describe('a quick-answer board', () => {
  it.each([undefined, 'quick' as const])(
    'keeps the answers on each row on a desktop when decisions is %s',
    async (mode) => {
      renderBoard('/tasks', mode);
      const queue = await screen.findByRole('region', { name: 'Waiting for you' });
      const approval = queue.querySelector('[data-task-row="web-g7p2"]') as HTMLElement;
      expect(within(approval).getByRole('button', { name: 'Approve' })).toBeTruthy();
      expect(within(queue).getByRole('link', { name: /Focus/ })).toBeTruthy();
      expect(within(queue).queryByRole('link', { name: /Review decisions/ })).toBeNull();
    },
  );
});
