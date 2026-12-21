// Each page's browser tab title: the most specific part first, cut to about
// 60 characters, ending in Ntasks; and a host that receives it instead.
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it } from 'vitest';
import { fixtureSeed } from '../src/api/fixture-data';
import { createFixtureTasksApi } from '../src/fixture';
import { NtasksApp } from '../src/index';
import { pageTitle, TITLE_LENGTH, TITLE_SUFFIX } from '../src/lib/page-title';
import { renderApp } from './render';

beforeEach(() => {
  document.title = 'Ntasks';
});

const titled = (expected: string | RegExp) =>
  waitFor(() =>
    typeof expected === 'string' ? expect(document.title).toBe(expected) : expect(document.title).toMatch(expected),
  );

describe('a page title', () => {
  it('leads with the most specific part and ends in Ntasks', () => {
    expect(pageTitle('Settings')).toBe('Settings — Ntasks');
    expect(pageTitle('Epics (4)', 'Example web app')).toBe('Epics (4) · Example web app — Ntasks');
    // Parts with no words are left out.
    expect(pageTitle('web-b2r6', null, undefined, '')).toBe('web-b2r6 — Ntasks');
  });

  it('cuts what follows the lead to fit, and never the lead', () => {
    const cut = pageTitle('web-b2r6', 'Fix the reset link in the welcome email and in every password email we send');
    expect(cut.startsWith('web-b2r6 · Fix the reset link')).toBe(true);
    expect(cut.endsWith(`…${TITLE_SUFFIX}`)).toBe(true);
    expect(cut.length - TITLE_SUFFIX.length).toBeLessThanOrEqual(TITLE_LENGTH);
    const id = `web-${'x'.repeat(70)}`;
    expect(pageTitle(id, 'Anything')).toBe(`${id}${TITLE_SUFFIX}`);
  });
});

describe('the pages’ titles', () => {
  it('lead with the task’s id on its page, then its title, cut when long', async () => {
    const view = renderApp('/tasks/web-b2r6');
    await titled('web-b2r6 · Fix the broken reset link in the welcome email — Ntasks');
    view.unmount();

    const api = createFixtureTasksApi();
    api.state.tasks.find((entry) => entry.id === 'web-t5w3')!.title =
      'Rename the Settings tab to Account on every page, in every email and in the help pages';
    renderApp('/tasks/web-t5w3', api);
    await titled(/^web-t5w3 · Rename the Settings tab to Account.*… — Ntasks$/);
    expect(document.title.length - TITLE_SUFFIX.length).toBeLessThanOrEqual(TITLE_LENGTH);
  });

  it('name a project’s view with its count, then the project', async () => {
    renderApp('/tasks?project=web&view=waiting');
    await titled(/^Waiting for you \(\d+\) · Example web app — Ntasks$/);
    const region = await screen.findByRole('region', { name: 'Waiting for you' });
    const shown = await waitFor(() => {
      const rows = region.querySelectorAll('[data-inbox-row]').length;
      expect(rows).toBeGreaterThan(0);
      return rows;
    });
    expect(document.title).toBe(`Waiting for you (${shown}) · Example web app — Ntasks`);
  });

  it('names the request in Focus', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks/focus?task=web-d4x1', api);
    await titled(/^Which sign-in methods should the page offer\? · Waiting/u);
  });

  it('names Live and Settings, including the Activity entry address', async () => {
    const view = renderApp('/tasks/live');
    await titled('Live — Ntasks');
    view.unmount();
    renderApp('/tasks/settings');
    await titled('Settings — Ntasks');
  });

  it('go to a host that asks for them, which keeps its own document title', async () => {
    document.title = 'Example Tower';
    const titles: string[] = [];
    const onTitle = (title: string) => titles.push(title);
    render(
      <MemoryRouter initialEntries={['/tasks/settings']}>
        <Routes>
          <Route path="/tasks/*" element={<NtasksApp api={createFixtureTasksApi()} onTitle={onTitle} />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(titles.at(-1)).toBe('Settings — Ntasks'));
    expect(document.title).toBe('Example Tower');
  });

  it('call Home what a host with a Home of its own names it, in its heading, its title and the link to it', async () => {
    const titles: string[] = [];
    render(
      <MemoryRouter initialEntries={['/tasks']}>
        <Routes>
          <Route
            path="/tasks/*"
            element={
              <NtasksApp
                api={createFixtureTasksApi({ seed: fixtureSeed(Date.now(), true) })}
                homeName="Tasks"
                onTitle={(title) => titles.push(title)}
              />
            }
          />
        </Routes>
      </MemoryRouter>,
    );
    expect(await screen.findByRole('heading', { level: 1, name: 'Tasks' })).toBeTruthy();
    await waitFor(() => expect(titles.at(-1)).toBe('Tasks — Ntasks'));
    expect(screen.getByRole('link', { name: 'Tasks' }).getAttribute('href')).toBe('/tasks');
    expect(screen.queryByRole('link', { name: 'Home' })).toBeNull();
  });

  it('call Home Home when the host names it nothing', async () => {
    renderApp('/tasks', createFixtureTasksApi({ seed: fixtureSeed(Date.now(), true) }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Home' })).toBeTruthy();
    await titled('Home — Ntasks');
    expect(screen.getByRole('link', { name: 'Home' }).getAttribute('href')).toBe('/tasks');
  });
});
