import type { TaskTemplate } from '@ntasks/domain';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { createFixtureTasksApi } from '@/api/fixture';
import { fixtureSeed } from '@/api/fixture-data';
import { acceptanceLines, acceptanceText } from '@/components/TaskComposer';
import { withoutPrompts } from '@/lib/task-template';
import { enabledButton, renderApp } from './render';

describe('the composer', () => {
  it('opens from New task and files a task from its title, project and Enter', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks', api);
    fireEvent.click(await enabledButton('New task', await screen.findByRole('main')));
    const dialog = await screen.findByRole('dialog', { name: 'File a task' });
    const title = within(dialog).getByLabelText(/Title/);
    expect(title.getAttribute('aria-required')).toBe('true');
    fireEvent.change(title, { target: { value: 'Add a dark logo for the docs' } });
    fireEvent.change(within(dialog).getByLabelText(/Area/), { target: { value: 'docs' } });
    fireEvent.keyDown(title, { key: 'Enter' });
    expect(await screen.findByText(/^Filed docs-/)).toBeTruthy();
    await waitFor(() => expect(dialog.isConnected).toBe(false));
    const filed = api.state.tasks.find((entry) => entry.title === 'Add a dark logo for the docs');
    expect(filed).toMatchObject({ project: 'docs', priority: 2, issueType: 'task', status: 'open' });
  });

  it('opens from C on the board', async () => {
    renderApp('/tasks');
    await enabledButton('New task', await screen.findByRole('main'));
    expect(screen.queryByRole('dialog', { name: 'File a task' })).toBeNull();
    fireEvent.keyDown(window, { key: 'c' });
    expect(await screen.findByRole('dialog', { name: 'File a task' })).toBeTruthy();
  });

  it('previews the description as Markdown', async () => {
    renderApp('/tasks?new=1&project=web');
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.change(screen.getByLabelText('Description'), {
      target: { value: 'Errors are **grey** today.\n\n<script>window.injected = true</script>' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const bold = await screen.findByText('grey');
    expect(bold.tagName).toBe('STRONG');
    expect(document.querySelector('[data-markdown] script')).toBeNull();
    expect(document.querySelector('[data-markdown]')?.textContent).not.toContain('injected');
  });

  it("links the preview's task ids to their pages", async () => {
    renderApp('/tasks?new=1&project=web');
    fireEvent.click(await screen.findByRole('button', { name: 'More' }));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Blocked by web-b2r6.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    const dialog = screen.getByRole('dialog', { name: 'File a task' });
    const link = await within(dialog).findByRole('link', { name: 'web-b2r6' });
    expect(link.getAttribute('href')).toBe('/tasks/web-b2r6');
    expect(link.closest('[data-markdown]')).not.toBeNull();
  });

  it('says on each field what is missing, and files nothing', async () => {
    const api = createFixtureTasksApi();
    const before = api.state.tasks.length;
    renderApp('/tasks?new=1', api);
    fireEvent.click(await enabledButton('File task'));
    expect(await screen.findByText('No title.')).toBeTruthy();
    expect(screen.getByText('Choose an Area.')).toBeTruthy();
    expect(api.state.tasks.length).toBe(before);
  });

  it('files the fields under More: type, parent, labels, description and Done when', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks?new=1&project=web', api);
    fireEvent.change(await screen.findByLabelText(/Title/), { target: { value: 'Show the sign-in errors in red' } });
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    fireEvent.change(screen.getByLabelText('Type'), { target: { value: 'bug' } });
    fireEvent.change(screen.getByLabelText('Parent task'), { target: { value: 'docs-m2v7' } });
    fireEvent.click(await enabledButton('File task'));
    // A parent from another project cannot hold the task.
    expect(await screen.findByText('A parent in Example web app starts with web-.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Parent task'), { target: { value: 'web-k3m9' } });
    fireEvent.change(screen.getByLabelText('Labels'), { target: { value: 'copy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add' }));
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Errors are grey today.' } });
    const first = screen.getByLabelText('Done when');
    fireEvent.change(first, { target: { value: 'Every error is red' } });
    fireEvent.keyDown(first, { key: 'Enter' });
    fireEvent.change(screen.getByLabelText('Done when, line 2'), { target: { value: 'A test covers it' } });
    fireEvent.click(screen.getByRole('button', { name: 'File task' }));
    await waitFor(() =>
      expect(api.state.tasks.find((entry) => entry.title === 'Show the sign-in errors in red')).toMatchObject({
        id: 'web-k3m9.5',
        issueType: 'bug',
        parent: 'web-k3m9',
        labels: ['copy'],
        description: 'Errors are grey today.',
        acceptance: '- [ ] Every error is red\n- [ ] A test covers it',
      }),
    );
  });

  it('files one task when Cmd or Ctrl and Enter are pressed in the title', async () => {
    const api = createFixtureTasksApi();
    let calls = 0;
    const counted = {
      ...api,
      createTask: (...args: Parameters<typeof api.createTask>) => {
        calls += 1;
        return api.createTask(...args);
      },
    };
    renderApp('/tasks?new=1&project=docs', counted);
    await enabledButton('File task');
    const title = screen.getByLabelText(/Title/);
    fireEvent.change(title, { target: { value: 'Only once' } });
    fireEvent.keyDown(title, { key: 'Enter', metaKey: true });
    expect(await screen.findByText(/^Filed docs-/)).toBeTruthy();
    expect(calls).toBe(1);
    expect(api.state.tasks.filter((entry) => entry.title === 'Only once')).toHaveLength(1);
  });

  it('retains the retry key for the same private HTTP submission and gives a changed draft a new key', async ({
    onTestFinished,
  }) => {
    vi.stubGlobal('crypto', { getRandomValues: crypto.getRandomValues.bind(crypto) });
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    const api = createFixtureTasksApi();
    const keys: (string | undefined)[] = [];
    const flaky = {
      ...api,
      createTask: async (...args: Parameters<typeof api.createTask>) => {
        keys.push(args[1]?.idempotencyKey);
        if (keys.length === 1) throw new Error('The connection dropped.');
        return api.createTask(...args);
      },
    };
    renderApp('/tasks?new=1&project=docs', flaky);
    const file = await enabledButton('File task');
    fireEvent.change(screen.getByLabelText(/Title/), { target: { value: 'Retry me' } });
    fireEvent.click(file);
    expect(await screen.findByText('The connection dropped.')).toBeTruthy();
    fireEvent.click(await enabledButton('File task'));
    expect(await screen.findByText(/^Filed docs-/)).toBeTruthy();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);

    fireEvent.click(await enabledButton('New task', screen.getByRole('main')));
    fireEvent.change(await screen.findByLabelText(/Title/), { target: { value: 'Another' } });
    fireEvent.change(screen.getByLabelText(/^Area/, { selector: 'select[data-composer-project]' }), {
      target: { value: 'docs' },
    });
    fireEvent.click(await enabledButton('File task'));
    await waitFor(() => expect(keys).toHaveLength(3));
    expect(keys[2]).not.toBe(keys[0]);
  });

  it('picks the only project once the list arrives', async () => {
    const seed = fixtureSeed(Date.now());
    seed.projects = seed.projects.filter((project) => project.logicalKey === 'docs');
    seed.tasks = seed.tasks.filter((task) => task.project === 'docs');
    renderApp('/tasks?new=1', createFixtureTasksApi({ seed }));
    const select = (await screen.findByLabelText(/^Area/, {
      selector: 'select[data-composer-project]',
    })) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe('docs'));
  });

  it('keeps a prefilled project when the project list is already in hand', async () => {
    const seed = fixtureSeed(Date.now());
    const web = seed.projects.find((project) => project.logicalKey === 'web');
    seed.projects = seed.projects.filter((project) => project.logicalKey === 'docs');
    seed.tasks = seed.tasks.filter((task) => task.project === 'docs');
    // The board is narrowed to a project the list does not hold yet, and the composer opens after the list arrived.
    const { queryClient } = renderApp('/tasks?project=web', createFixtureTasksApi({ seed }));
    await screen.findByText('No tasks match these filters');
    fireEvent.click(await enabledButton('New task', screen.getByRole('main')));
    const select = (await screen.findByLabelText(/^Area/, {
      selector: 'select[data-composer-project]',
    })) as HTMLSelectElement;
    // The prefilled project appears in the list later; the composer still holds it and selects it.
    if (web) seed.projects.push(web);
    await queryClient.invalidateQueries({ queryKey: ['task-areas'] });
    await waitFor(() => expect(select.value).toBe('web'));
  });

  /** A form field by its label, with the value it holds. */
  const field = <T extends HTMLElement = HTMLTextAreaElement>(label: string | RegExp) =>
    screen.getByLabelText<T & { value: string }>(label);

  it('fills in a task from a template, and files it without the prompts left as they were', async () => {
    const api = createFixtureTasksApi();
    renderApp('/tasks?new=1&project=web', api);
    const template = await screen.findByLabelText<HTMLSelectElement>('Template');
    expect([...template.options].map((option) => option.text)).toEqual(['None', 'Task', 'Bug']);
    fireEvent.change(template, { target: { value: 'bug' } });
    expect(field('Type').value).toBe('bug');
    expect(field<HTMLInputElement>(/^Title/).placeholder).toBe('Fix [the behavior that fails]');
    expect(field('Done when').value).toMatch(/^\[The reproduction now produces the expected result/);

    const [first = ''] = field('Description').value.split('\n');
    expect(first).toBe('[What fails, who it affects and what should happen instead.]');
    fireEvent.change(field('Description'), {
      target: {
        value: field('Description')
          .value.replace(first, 'Save does nothing on a phone.')
          .replace('[What happens.]', 'The page stays as it was.'),
      },
    });
    fireEvent.change(field(/^Title/), { target: { value: 'Fix Save on phones' } });
    fireEvent.click(await enabledButton('File task'));
    await waitFor(() =>
      expect(api.state.tasks.find((entry) => entry.title === 'Fix Save on phones')).toMatchObject({
        issueType: 'bug',
        description: 'Save does nothing on a phone.\n\n## Steps to Reproduce\n\n**Actual:** The page stays as it was.',
        acceptance: '',
      }),
    );
  });

  it("puts one template in place of another, keeps the person's words, and drops one its new Area does not use", async () => {
    const launch: TaskTemplate = {
      name: 'launch_step',
      areas: ['web'],
      task: {
        type: 'chore',
        title: 'Launch [the feature]',
        labels: ['launch'],
        description: '[What people can do now.]',
        acceptance: '- [ ] The changelog names it',
        fields: { story_points: 2, customer_facing: true },
      },
    };
    const api = createFixtureTasksApi();
    renderApp('/tasks?new=1&project=web', {
      ...api,
      taskTemplates: async () => [...(await api.taskTemplates!()), launch],
    });
    const template = await screen.findByLabelText<HTMLSelectElement>('Template');
    fireEvent.change(template, { target: { value: 'bug' } });
    fireEvent.change(field('Description'), {
      target: { value: `Only on iOS.\n\n${field('Description').value}` },
    });
    fireEvent.change(template, { target: { value: 'launch_step' } });
    expect(field('Description').value).toBe('Only on iOS.');
    expect(field('Done when').value).toBe('The changelog names it');
    expect(field('Type').value).toBe('chore');

    // Its custom fields show with their values, each of which the person may change.
    fireEvent.click(await screen.findByRole('button', { name: 'Customer facing: Yes' }));
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'No' }));
    await screen.findByRole('button', { name: 'Customer facing: No' });
    fireEvent.change(field(/^Title/), { target: { value: 'Launch offline mode' } });
    fireEvent.click(await enabledButton('File task'));
    await waitFor(() =>
      expect(api.state.tasks.find((entry) => entry.title === 'Launch offline mode')).toMatchObject({
        issueType: 'chore',
        labels: ['launch'],
        description: 'Only on iOS.',
        acceptance: '- [ ] The changelog names it',
        fields: { story_points: 2, customer_facing: false },
      }),
    );

    fireEvent.keyDown(window, { key: 'c' });
    fireEvent.change(await screen.findByLabelText('Template'), { target: { value: 'launch_step' } });
    expect(await screen.findByRole('button', { name: 'Points: 2' })).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/^Area/, { selector: 'select[data-composer-project]' }), {
      target: { value: 'docs' },
    });
    expect(field('Template').value).toBe('');
    expect(field('Type').value).toBe('task');
    expect(field('Done when').value).toBe('');
    expect(screen.queryByRole('button', { name: 'Points: 2' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove label launch' })).toBeNull();
  });

  it('drops only the prompts and empty headings of the template', () => {
    const template =
      '[Say what.]\n\n## Why\n\n[Say why.]\n\n## Links\n\n### Docs\n\n- [A page.]\n- See [the guide](/docs)';
    expect(withoutPrompts(template, template)).toBe('## Links\n\n### Docs\n\n- See [the guide](/docs)');
    const own = 'Mine [as typed].\n\n\n- [ ] A box\n\n## My heading';
    expect(withoutPrompts(own, template)).toBe(own);
    expect(withoutPrompts('Mine.\n\n## Why\n\nBecause.\n\n## Links\n\n### Docs\n\n- [A page.]', template)).toBe(
      'Mine.\n\n## Why\n\nBecause.',
    );
  });

  it('reads and writes Done when as a checklist', () => {
    expect(acceptanceLines('- [ ] One\n- [x] Two\n\nThree')).toEqual(['One', 'Two', 'Three']);
    expect(acceptanceText(['One', ' ', 'Two '])).toBe('- [ ] One\n- [ ] Two');
  });
});
