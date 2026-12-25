// The Markdown templates a new task starts from: what HTTP lists is read from
// the same files get_task_template serves, and what a task takes from one is
// the task's own from then on.
import { readTemplate, type TaskTemplate } from '@ntasks/domain';
import { expect, it } from 'vitest';
import bugMarkdown from '../../../../skills/ntasks/templates/bug.md';
import { SCOPES } from '../../src/auth.ts';
import { templatesFor } from '../../src/task-templates.ts';
import { newProject } from '../engine/helpers.ts';
import { api, callTool, get, READER, send, WRITER } from './helpers.ts';

it('lists each template that starts a task, read from the Markdown MCP serves', async () => {
  const reader = api({ principal: READER });
  const { status, body } = await get(reader, '/api/task-templates');
  expect(status).toBe(200);
  const templates = body.templates as TaskTemplate[];
  expect(templates.map(({ name, areas, task }) => [name, areas, task.type, task.labels])).toEqual([
    ['task', null, 'task', []],
    ['bug', null, 'bug', []],
    ['decision', null, 'decision', ['human']],
  ]);
  for (const template of templates) {
    const served = await callTool<{ markdown: string }>(reader, 'get_task_template', { type: template.name });
    expect(readTemplate(template.name, served.value!.markdown)).toEqual(template);
  }
  expect((await get(reader, '/api/tasks/capabilities')).body.taskTemplates).toBe(true);
  expect((await get(api({ principal: { ...READER, scopes: [SCOPES.write] } }), '/api/task-templates')).status).toBe(
    403,
  );
});

it('fills in a new task, whose words its author may change before filing it', async () => {
  const target = api({ principal: WRITER });
  const area = await newProject(target.engine);
  const { templates } = (await get(target, '/api/task-templates')).body as { templates: TaskTemplate[] };
  const { task } = templates.find(({ name }) => name === 'bug')!;
  const description = task.description.replace(/^\[.*\]$/mu, 'The save button does nothing on a phone.');
  const filed = await send(target, 'POST', '/api/tasks', {
    ...task,
    projectId: area.id,
    title: 'Fix the save button on phones',
    description,
  });
  expect(filed.status).toBe(200);
  expect((await get(target, `/api/tasks/${String(filed.body.id)}?area=${area.id}`)).body.task).toMatchObject({
    issueType: 'bug',
    title: 'Fix the save button on phones',
    description: expect.stringMatching(/^The save button does nothing on a phone\.\n\n## Why\n/u) as string,
    acceptance: task.acceptance,
  });
  expect(bugMarkdown).toContain(task.acceptance);
});

it('lists a template for some Areas to those who reach one, and names only the ones they reach', () => {
  const template = (name: string, areas: readonly string[] | null): TaskTemplate => ({
    name,
    areas,
    task: { type: 'chore', title: 'Launch', labels: [], description: '', acceptance: '', fields: {} },
  });
  const all = [template('any', null), template('launch', ['web', 'docs']), template('invoice', ['billing'])];
  expect(templatesFor(new Set(['web', 'support']), all)).toEqual([template('any', null), template('launch', ['web'])]);
});
