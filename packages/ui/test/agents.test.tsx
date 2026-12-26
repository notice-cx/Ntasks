import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/api/client';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureWorkspaces } from '@/api/fixture-data';
import { renderApp } from './render';

const NOW = Date.parse('2026-11-20T18:00:00.000Z');
const TAB = '/tasks/settings/agents';

const rowOf = (clientId: string) => document.querySelector<HTMLElement>(`[data-agent-row="${clientId}"]`);

/** The row of the agent with this client id, once it shows. */
async function agentRow(clientId: string): Promise<HTMLElement> {
  await waitFor(() => expect(rowOf(clientId)).not.toBeNull());
  return rowOf(clientId)!;
}

/** Opens the step that says what ending does, and returns it. */
async function askToEnd(name: string): Promise<HTMLElement> {
  fireEvent.click(await screen.findByRole('button', { name: `End access for ${name}` }));
  return screen.findByRole('group', { name: `End access for ${name}` });
}

/** Expects the keyboard to go on from the list, not from the top of the page, once a row that held it is gone. */
async function expectFocusInList(): Promise<void> {
  const list = screen.getByRole('list', { name: 'Agents' }).closest('[tabindex="-1"]');
  expect(list).not.toBeNull();
  await waitFor(() => expect(document.activeElement).toBe(list));
}

const press = (scope: HTMLElement, name: string) => fireEvent.click(within(scope).getByRole('button', { name }));

describe('agents on the Settings page', () => {
  it('shows what each agent may do, in which workspace and Areas, and when it was allowed', async () => {
    renderApp(TAB, { ...createFixtureTasksApi({ now: () => NOW }), sampleNow: NOW }, undefined, 'UTC');

    const claude = await agentRow('c-example-claude');
    expect(claude.textContent).toContain('Allowed Nov 20, 3:00 PM');
    expect(
      within(claude)
        .getAllByRole('listitem')
        .map((line) => line.textContent),
    ).toEqual(['Read and changeEExampleAll Areas']);
    const codex = await agentRow('c-example-codex');
    expect(
      within(codex)
        .getAllByRole('listitem')
        .map((line) => line.textContent),
    ).toEqual([
      expect.stringMatching(/^Read and change.*Example.*Example web app$/),
      expect.stringMatching(/^Read(?! and change).*Example Labs.*All Areas$/),
    ]);
    // Ntasks does not record when an agent last called.
    expect(document.body.textContent).not.toMatch(/last used/iu);
  });

  it('counts Areas it has no name for, and names no workspace when the person has one', async () => {
    const [example] = fixtureWorkspaces(NOW);
    const reach = [
      { workspaceId: example!.workspaceId, access: 'read' as const, areaIds: ['p-docs', 'p-removed', 'p-gone'] },
    ];
    const approvedAt = new Date(NOW).toISOString();
    renderApp(
      TAB,
      createFixtureTasksApi({
        workspaces: [example!],
        agents: [
          { clientId: 'c-counted', name: null, approvedAt, reach },
          { clientId: 'c-none', name: 'Example Idle', approvedAt, reach: [] },
        ],
      }),
    );
    const row = await agentRow('c-counted');
    expect(row.textContent).toContain('Unnamed agent');
    expect(within(row).getByRole('listitem').textContent).toMatch(/^Read.?Example docs2 other Areas$/);
    expect((await agentRow('c-none')).textContent).toContain('No Areas');
  });

  it('names no Area of another workspace, even one with the id of an Area here', async () => {
    const [example, labs] = fixtureWorkspaces(NOW);
    const allowed = { name: 'Codex', approvedAt: new Date(NOW).toISOString() };
    const reach = [{ workspaceId: labs!.workspaceId, access: 'read' as const, areaIds: ['p-docs'] }];
    renderApp(
      TAB,
      createFixtureTasksApi({ workspaces: [example!, labs!], agents: [{ ...allowed, clientId: 'c-restored', reach }] }),
    );
    const line = within(await agentRow('c-restored')).getByRole('listitem').textContent;
    expect(line).toMatch(/Example Labs1 Area$/);
  });

  it('shows and ends an older agent while newer ones keep their access', async () => {
    const fixture = createFixtureTasksApi();
    renderApp(TAB, {
      ...fixture,
      agents: async (_signal, before) => {
        const { agents } = await fixture.agents();
        if (before === 'older') return { agents: agents.slice(2), more: false };
        return { agents: agents.slice(0, 2), more: agents.length > 2, cursor: 'older' };
      },
    });
    const older = await screen.findByRole('button', { name: 'Show older agents' });
    expect(rowOf('c-example-reporter')).toBeNull();
    fireEvent.click(older);
    await agentRow('c-example-reporter');
    expect(screen.queryByRole('button', { name: 'Show older agents' })).toBeNull();
    press(await askToEnd('Example Reporter'), 'End access');
    await waitFor(() => expect(rowOf('c-example-reporter')).toBeNull());
    expect(rowOf('c-example-codex')).toBeTruthy();
    expect(rowOf('c-example-claude')).toBeTruthy();
    expect((await fixture.agents()).agents).toHaveLength(2);
  });

  it('ends one agent after saying what that does, and leaves the others', async () => {
    const { api } = renderApp(TAB);
    const step = await askToEnd('Codex');
    const effect = document.getElementById(step.getAttribute('aria-describedby') ?? '');
    expect(effect?.textContent).toBe('Its next call is refused. To use it again, sign in from the agent and allow it.');
    expect((await api.agents()).agents.length).toBe(3);

    press(step, 'End access');
    await waitFor(() => expect(rowOf('c-example-codex')).toBeNull());
    expect(await screen.findByText('Ended access for Codex')).toBeTruthy();
    expect((await api.agents()).agents.map((agent) => agent.clientId)).toEqual([
      'c-example-claude',
      'c-example-reporter',
    ]);
    expect(rowOf('c-example-claude')).not.toBeNull();
    await expectFocusInList();
  });

  it('starts the step on Cancel, and Escape returns to the button that opened it', async () => {
    const { api } = renderApp(TAB);
    const step = await askToEnd('Codex');
    expect(document.activeElement).toBe(within(step).getByRole('button', { name: 'Cancel' }));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'End access for Codex' })),
    );
    expect((await api.agents()).agents.length).toBe(3);
  });

  it('says that it is ending, then that the agent still works, and ends on the next try', async () => {
    const fixture = createFixtureTasksApi();
    let fail: ((error: Error) => void) | null = null;
    let tries = 0;
    renderApp(TAB, {
      ...fixture,
      revokeAgent: (clientId) => {
        tries += 1;
        if (tries > 1) return fixture.revokeAgent(clientId);
        return new Promise<void>((_, reject) => (fail = reject));
      },
    });
    const step = await askToEnd('Codex');
    press(step, 'End access');
    const ending = await within(step).findByRole('button', { name: 'Ending…' });
    const cancel = within(step).getByRole('button', { name: 'Cancel' });
    for (const button of [ending, cancel]) {
      expect(button.getAttribute('aria-disabled')).toBe('true');
      fireEvent.click(button);
    }
    fireEvent.keyDown(ending, { key: 'Escape' });
    expect(tries).toBe(1);
    expect(step.isConnected).toBe(true);

    fail!(new ApiError('The agent: the server answered 503.', 503, null));
    await waitFor(() =>
      expect(within(step).getByRole('alert').textContent).toBe("Couldn't end access. It still works. Try again."),
    );
    expect(rowOf('c-example-codex')).not.toBeNull();
    press(step, 'End access');
    await waitFor(() => expect(rowOf('c-example-codex')).toBeNull());
  });

  it('says only that an agent is gone from the list when another tab already ended it', async () => {
    const { api } = renderApp(TAB);
    const step = await askToEnd('Codex');
    await api.revokeAgent('c-example-codex');
    press(step, 'End access');
    expect(await screen.findByText('Codex is no longer in your list')).toBeTruthy();
    expect(screen.queryByText('Ended access for Codex')).toBeNull();
    expect(rowOf('c-example-codex')).toBeNull();
    await expectFocusInList();
  });

  it('says only that an agent is gone from the list when the answer was lost', async () => {
    const fixture = createFixtureTasksApi();
    renderApp(TAB, {
      ...fixture,
      revokeAgent: async (clientId) => {
        await fixture.revokeAgent(clientId);
        throw new TypeError('Failed to fetch');
      },
    });
    press(await askToEnd('Codex'), 'End access');
    expect(await screen.findByText('Codex is no longer in your list')).toBeTruthy();
    expect(screen.queryByText('Ended access for Codex')).toBeNull();
    expect(rowOf('c-example-codex')).toBeNull();
    expect(rowOf('c-example-claude')).not.toBeNull();
  });

  it('never says that an agent ended when another person signed in meanwhile', async () => {
    const mine = createFixtureTasksApi();
    const theirs = createFixtureTasksApi({ agents: [] });
    let session = mine;
    renderApp(TAB, {
      ...mine,
      agents: () => session.agents(),
      revokeAgent: (clientId) => session.revokeAgent(clientId),
    });
    const step = await askToEnd('Codex');
    session = theirs;
    press(step, 'End access');
    expect(await screen.findByText('Codex is no longer in your list')).toBeTruthy();
    expect(screen.queryByText('Ended access for Codex')).toBeNull();
    expect((await mine.agents()).agents.map((agent) => agent.clientId)).toContain('c-example-codex');
  });

  it('says that an agent may still have access when neither the answer nor the list arrives', async () => {
    const fixture = createFixtureTasksApi();
    let down = false;
    renderApp(TAB, {
      ...fixture,
      agents: () => (down ? Promise.reject(new TypeError('Failed to fetch')) : fixture.agents()),
      revokeAgent: () => {
        down = true;
        return Promise.reject(new TypeError('Failed to fetch'));
      },
    });
    press(await askToEnd('Codex'), 'End access');
    expect(await screen.findByText('No answer from Ntasks. Codex may still have access.')).toBeTruthy();
    expect(screen.queryByText('Ended access for Codex')).toBeNull();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await agentRow('c-example-codex')).toBeTruthy();
    expect(screen.queryByText(/may still have access/)).toBeNull();
  });

  it('offers the way to connect an agent when none is allowed', async () => {
    renderApp(TAB, createFixtureTasksApi({ agents: [] }));
    expect(await screen.findByText('No agents allowed')).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Connect an agent' }).getAttribute('href')).toMatch(/\/docs\/agents/);
  });

  it('says when the list could not be read, never that there are no agents', async () => {
    const fixture = createFixtureTasksApi();
    let down = true;
    renderApp(TAB, {
      ...fixture,
      agents: () =>
        down ? Promise.reject(new ApiError('The agent list: not found.', 404, 'not_found')) : fixture.agents(),
    });
    expect(await screen.findByText("Couldn't load your agents")).toBeTruthy();
    expect(screen.queryByText('No agents allowed')).toBeNull();
    down = false;
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await agentRow('c-example-codex')).toBeTruthy();
  });
});
