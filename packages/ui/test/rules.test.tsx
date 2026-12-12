import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureRule, fixtureSeed } from '@/api/fixture-data';
import { renderApp } from './render';

it('saves a scoped catalog draft from Waiting for you and opens its ordinary review task', async () => {
  const api = createFixtureTasksApi({ rules: true });
  renderApp('/tasks?view=waiting', api);
  fireEvent.click(await screen.findByRole('link', { name: 'Set a rule' }));
  const instruction = await screen.findByRole('textbox', { name: 'Your instruction' });
  expect(document.activeElement).toBe(instruction);
  fireEvent.click(screen.getByText('Choose a common rule'));
  fireEvent.click(screen.getByRole('button', { name: /Outdated CodeRabbit reviews/ }));
  expect((instruction as HTMLTextAreaElement).value).toContain('CodeRabbit');
  expect((instruction as HTMLTextAreaElement).readOnly).toBe(true);
  const save = screen.getByRole<HTMLButtonElement>('button', { name: 'Send for review' });
  expect(save.disabled).toBe(true);
  fireEvent.click(screen.getByRole('checkbox', { name: 'Example docs' }));
  fireEvent.click(screen.getByRole('checkbox', { name: 'Example web app' }));
  expect(save.disabled).toBe(true);
  fireEvent.change(screen.getByRole('textbox', { name: 'GitHub repository' }), { target: { value: 'example/site' } });
  fireEvent.click(save);

  const review = await screen.findByRole('link', { name: /Review task/ });
  const [rule] = await api.rules!();
  expect(rule).toMatchObject({
    status: 'draft',
    action: 'dismiss_stale_review',
    effect: 'allow',
    repository: 'example/site',
    areaIds: ['p-docs', 'p-web'],
  });
  expect(review.getAttribute('href')).toBe(`/tasks/${rule?.taskId}`);
  fireEvent.click(review);
  await waitFor(() =>
    expect(screen.getAllByText(/Review rule: Outdated CodeRabbit reviews/).length).toBeGreaterThan(0),
  );
  fireEvent.click(await screen.findByRole('link', { name: 'Open rule · rule-1' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Edit rule' }));
  fireEvent.click(screen.getByText(/Agents can act · All current Areas/));
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Example docs' }).disabled).toBe(true);
  expect(screen.getByRole<HTMLInputElement>('checkbox', { name: 'Example web app' }).disabled).toBe(false);
});

it('sends a common restriction for review in the current Area without opening any settings', async () => {
  const api = createFixtureTasksApi({ rules: true });
  renderApp('/tasks?view=waiting&area=web', api);
  fireEvent.click(await screen.findByRole('link', { name: 'Set a rule' }));
  fireEvent.click(await screen.findByText('Choose a common rule'));
  fireEvent.click(screen.getByRole('button', { name: /Database migrations/ }));
  expect(screen.getByText('Ask me first · Example web app').closest('details')?.open).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Send for review' }));
  await screen.findByRole('link', { name: /Review task/ });
  expect(await api.rules!()).toMatchObject([
    { areaIds: ['p-web'], status: 'draft', action: 'database_migration', effect: 'ask' },
  ]);
});

it('shows reviewed Area details and keeps a removed rule in activity', async () => {
  const now = Date.now();
  const seed = fixtureSeed(now);
  const reviewed = fixtureRule(now);
  seed.rules = [
    {
      ...reviewed.rule,
      history: [
        {
          kind: 'blocked',
          version: 1,
          actor: 'service:Releases',
          at: new Date(now).toISOString(),
          areaId: reviewed.rule.areaIds[0]!,
          detail: 'Approval required for the subscription change.',
        },
        ...reviewed.rule.history,
      ],
    },
  ];
  seed.tasks.push(reviewed.task);
  renderApp('/tasks/rules/rule-1', createFixtureTasksApi({ seed, rules: true }));
  expect(await screen.findByRole('heading', { name: 'Why' })).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'Example web app' })).toBeTruthy();
  expect(screen.getByText(/Latest report · Example web app/).textContent).toContain('blocked');
  fireEvent.click(await screen.findByRole('button', { name: 'Pause rule' }));
  expect(
    await within(screen.getByRole('article', { name: 'Rule definition' })).findByRole('button', {
      name: 'Send for review again',
    }),
  ).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
  fireEvent.click(screen.getByRole('button', { name: 'Remove rule' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit rule' })).toBeNull());
  fireEvent.click(within(screen.getByRole('main')).getByRole('link', { name: 'Rules' }));
  fireEvent.click(await screen.findByRole('link', { name: 'See rule activity' }));
  expect(await screen.findByRole('heading', { name: 'Rule activity' })).toBeTruthy();
  expect(await screen.findByText('The owner removed this rule.')).toBeTruthy();
});
