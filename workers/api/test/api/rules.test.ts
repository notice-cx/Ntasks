import type { Rule } from '@ntasks/domain';
import { expect, it } from 'vitest';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { newProject } from '../engine/helpers.ts';
import { api, get, granted, read, refusal, send, WRITER } from './helpers.ts';

const OWNER: Principal = {
  ...WRITER,
  kind: 'person',
  id: 'person:owner',
  name: 'Owner',
  scopes: [...WRITER.scopes, SCOPES.manage],
};

it('requires a browser owner for management and an authenticated agent with access to every Area to review', async () => {
  let tick = 0;
  const owner = api({ principal: OWNER, now: () => new Date(++tick * 1000).toISOString() });
  const first = await owner.engine.createArea({
    id: 'ops:legacy',
    key: 'ops.example.com',
    prefix: 'ops',
    name: 'Operations',
  });
  const second = await newProject(owner.engine);
  const draft = {
    instruction: 'Ask before applying a database migration in either Area.',
    action: 'database_migration',
    effect: 'ask',
    areaIds: [first.id, second.id],
  };
  const member = api({ principal: { ...OWNER, scopes: WRITER.scopes }, engine: owner.engine });
  expect((await send(member, 'POST', '/api/rules', draft)).status).toBe(403);
  const created = await send(owner, 'POST', '/api/rules', draft);
  expect(created.status).toBe(201);
  const rule = created.body.rule as Rule;
  const path = `/api/rules/${rule.id}`;
  const fields = {
    version: rule.version,
    summary:
      '## Why\nMigrations can affect stored work.\n## Purpose\nCheck migration plans.\n## Scope\nBoth selected Areas.\n## Execution\nAsk the owner before the migration.',
    evidence: 'The current draft explicitly requires owner approval in both Areas.',
    adaptations: [
      { areaId: first.id, details: 'Attach the SQLite migration plan to the approval task.' },
      { areaId: second.id, details: 'Identify the D1 recovery and verification steps in the approval task.' },
    ],
  };
  const service = api({
    principal: { ...WRITER, kind: 'service', name: 'agent:Example' },
    engine: owner.engine,
  });
  expect((await send(service, 'POST', `${path}/review`, fields)).status).toBe(403);
  expect((await send(owner, 'POST', `${path}/review`, fields)).status).toBe(403);

  const agent: Principal = { ...granted({ [first.id]: 'write' }), kind: 'agent', name: 'agent:Reviewer' };
  const limited = api({ principal: agent, engine: owner.engine });
  expect((await get(limited, path)).status).toBe(404);
  expect(await read(limited, 'list_rules')).toEqual({ rules: [] });
  expect(await read(limited, 'list_rules', { include_catalog: true })).toMatchObject({
    rules: [],
    catalog: expect.arrayContaining([expect.objectContaining({ action: 'database_migration' })]),
  });
  const partial = api({
    principal: {
      ...agent,
      areas: new Map([
        [first.id, 'write'],
        [second.id, 'read'],
      ]),
    },
    engine: owner.engine,
  });
  expect(await read(partial, 'get_rule', { rule: rule.id })).toMatchObject({ canReview: false });
  const reviewTask = (await owner.engine.getTask(first.id, rule.taskId))!;
  await owner.engine.writeTask(
    first.id,
    rule.taskId,
    { expectedVersion: reviewTask.version, metadata: { ruleId: null } },
    OWNER,
  );
  await refusal(limited, 'claim_task', { task: rule.taskId });
  await refusal(limited, 'review_rule', { rule: rule.id, ...fields });
  expect((await get(owner, path)).body.rule).toMatchObject({ status: 'draft', version: rule.version });

  for (const ruleId of [rule.id, 'rule-999999999999999']) {
    const { task } = await owner.engine.createTask(
      first.id,
      { title: 'Imported task with a rule reference', metadata: { ruleId } },
      OWNER,
    );
    await read(limited, 'claim_task', { task: task.id });
  }

  const reviewer = api({ principal: { ...agent, areas: 'all' }, engine: owner.engine });
  expect(await read(reviewer, 'get_rule', { rule: rule.id })).toMatchObject({ canReview: true });
  expect(
    await refusal(reviewer, 'update_task', { task: rule.taskId, status: 'in_progress', assignee: agent.name }),
  ).toContain('claim_task');
  await read(reviewer, 'claim_task', { task: rule.taskId });
  const successor: Principal = { ...agent, id: 'agent:successor', name: 'agent:Successor', areas: 'all' };
  const nextReviewer = api({ principal: successor, engine: owner.engine });
  expect(await refusal(reviewer, 'update_task', { task: rule.taskId, assignee: successor.name })).toContain(
    'claim_task',
  );
  expect(await owner.engine.getTask(first.id, rule.taskId)).toMatchObject({
    status: 'in_progress',
    assignee: agent.name,
  });
  await read(reviewer, 'update_task', { task: rule.taskId, assignee: '' });
  await read(nextReviewer, 'claim_task', { task: rule.taskId });
  await refusal(nextReviewer, 'review_rule', {
    rule: rule.id,
    ...fields,
    summary: '## Why\n## Purpose\n## Scope\n## Execution',
  });
  await refusal(nextReviewer, 'review_rule', { rule: rule.id, ...fields, adaptations: fields.adaptations.slice(0, 1) });
  expect(await read(nextReviewer, 'review_rule', { rule: rule.id, ...fields })).toMatchObject({
    rule: { status: 'active', adaptations: fields.adaptations },
  });
  const matching = await read(limited, 'check_rules', { area: first.id, action: 'database_migration' });
  expect(matching).toMatchObject({
    outcome: 'ask',
    matches: [{ id: rule.id, details: fields.adaptations[0]!.details }],
  });
  expect(JSON.stringify(matching)).not.toContain(fields.adaptations[1]!.details);
  expect(await get(limited, '/api/rules/activity')).toEqual({ status: 200, body: { events: [] } });
  expect(await get(owner, '/api/rules/activity?limit=1')).toMatchObject({
    status: 200,
    body: { events: [{ ruleId: rule.id, event: { kind: 'activated' } }] },
  });

  const pickup = await read<{ id: string }>(limited, 'create_task', {
    area: first.id,
    title: 'Prepare the report',
    claim: true,
  });
  const custom = { ...draft, action: 'guidance', instruction: 'Ask before publishing reports for either team.' };
  const next = (await send(owner, 'POST', '/api/rules', custom)).body.rule as Rule;
  await read(reviewer, 'claim_task', { task: next.taskId });
  await read(reviewer, 'review_rule', {
    rule: next.id,
    version: next.version,
    summary:
      '## Why\nReports contain private data.\n## Purpose\nControl publication.\n## Scope\nTeam reports.\n## Execution\nAsk before publishing.',
    evidence: 'Both teams publish from separate dashboards.',
    adaptations: [
      { areaId: first.id, details: 'Ask before sharing the weekly web report.' },
      { areaId: second.id, details: 'Ask before sharing the monthly finance report.' },
    ],
  });
  const refreshed = await read(limited, 'comment_on_task', { task: pickup.id, text: 'Preparing report.' });
  expect(refreshed.continuation).toMatchObject({
    rules: expect.arrayContaining([
      expect.objectContaining({
        id: next.id,
        changed: true,
        instruction: expect.stringContaining('weekly web report'),
      }),
    ]),
  });
  expect(JSON.stringify(refreshed)).not.toContain('finance');
  const check = { area: first.id, action: 'guidance' };
  expect(await read(reviewer, 'check_rules', check)).toMatchObject({
    outcome: 'guidance',
    matches: [{ summary: custom.instruction, effect: 'ask' }],
  });
  const local = await read(limited, 'check_rules', check);
  expect(local).toMatchObject({
    outcome: 'guidance',
    matches: [{ summary: 'Custom instruction', details: 'Ask before sharing the weekly web report.' }],
  });
  expect(JSON.stringify(local)).not.toContain('finance');

  // Narrowing scope must not expose the previous joint brief or lift its restriction mid-review.
  const edited = await send(owner, 'PATCH', path, {
    version: rule.version,
    operation: 'edit',
    draft: { ...draft, instruction: 'Ask before changing the schema.', areaIds: [first.id] },
  });
  expect(edited.status).toBe(200);
  const localDraft = (await get(limited, path)).body.rule as Rule;
  expect(localDraft).not.toHaveProperty('previous');
  expect(localDraft.history.some((event) => event.definition !== undefined)).toBe(false);
  expect(await read(reviewer, 'check_rules', { area: second.id, action: draft.action })).toMatchObject({
    outcome: 'ask',
    matches: [{ version: rule.version, details: fields.adaptations[1]!.details }],
  });
  expect((await get(owner, '/api/rules/activity?limit=51')).status).toBe(400);
});

it('refuses unknown, duplicated and unsupported request fields before saving a draft', async () => {
  const owner = api({ principal: OWNER });
  const area = await newProject(owner.engine);
  const before = await get(owner, '/api/rules');
  const input = {
    instruction: 'Ask before publishing.',
    action: 'guidance',
    effect: 'ask',
    areaIds: [area.id],
  };
  for (const body of [
    { ...input, trusted: true },
    { ...input, areaIds: [area.id, area.id] },
    { ...input, action: 'unsupported' },
    `{"effect":"allow",${JSON.stringify(input).slice(1)}`,
  ])
    expect((await send(owner, 'POST', '/api/rules', body)).status).toBe(400);
  expect((await send(owner, 'POST', '/api/rules', input, { 'idempotency-key': 'example-key' })).status).toBe(400);
  expect(await get(owner, '/api/rules')).toEqual(before);
});

it('accepts reports only from services with task write access and validates the report fields', async () => {
  const owner = api({ principal: OWNER });
  const area = await newProject(owner.engine);
  const path = '/api/rules/rule-123/report';
  const report = { version: 1, areaId: area.id, outcome: 'blocked', detail: 'The latest check failed.' };
  const agent = api({
    engine: owner.engine,
    principal: { ...WRITER, kind: 'agent', name: 'service:Review checks' },
  });
  expect((await send(owner, 'POST', path, report)).status).toBe(403);
  expect((await send(agent, 'POST', path, report)).status).toBe(403);
  const service: Principal = {
    ...granted({ [area.id]: 'write' }),
    kind: 'service',
    name: 'service:Review checks',
  };
  const readOnly = api({ engine: owner.engine, principal: { ...service, scopes: [SCOPES.read] } });
  expect((await send(readOnly, 'POST', path, report)).status).toBe(403);

  const reporter = api({ engine: owner.engine, principal: service });
  for (const body of [
    { ...report, outcome: 'allow' },
    { ...report, detail: ' ' },
    { ...report, taskId: 'example-1' },
    { ...report, version: 0 },
  ])
    expect((await send(reporter, 'POST', path, body)).status).toBe(400);
  expect((await send(reporter, 'POST', path, report)).status).toBe(404);
  expect((await send(agent, 'POST', '/api/rules/dismiss', report)).status).toBe(404);
});
