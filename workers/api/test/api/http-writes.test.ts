// The HTTP writes the web app uses: filing, changing, commenting on and
// closing a task, in the shapes NoticeOS's Tasks API took, with who may make
// them, how a retry is answered and what each refusal answers.
import { NEXT_LABEL, type Area, type Goal, type Task, type TaskEngine } from '@ntasks/domain';
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPES } from '../../src/auth.ts';
import { AGENT, clock, newProject, OWNER } from '../engine/helpers.ts';
import { api, callTool, get, granted, ORIGIN, read, READER, send, worker, WRITER, type TestApi } from './helpers.ts';

const time = clock('2026-11-06T12:00:00.000Z');
let target: TestApi;
let engine: TaskEngine;
let project: Area;

beforeAll(async () => {
  target = api({ principal: WRITER, now: time.now });
  engine = target.engine;
  project = await newProject(engine);
});

const key = () => `key-${crypto.randomUUID()}`;

async function task(input: Parameters<TaskEngine['createTask']>[1] = { title: 'A task' }): Promise<Task> {
  return (await engine.createTask(project.id, input, OWNER)).task;
}

async function current(id: string): Promise<Task> {
  return (await engine.getTask(project.id, id))!;
}

describe('GET /api/tasks/capabilities', () => {
  it('offers the writes to a sender who may change some project', async () => {
    const writes = {
      writable: true,
      operations: ['create', 'update', 'comment', 'close', 'move', 'deliver', 'next'],
      editableFields: [
        'status',
        'promoteToEpic',
        'priority',
        'title',
        'description',
        'claim',
        'assignee',
        'parent',
        'defer',
        'acceptance',
        'notes',
        'design',
        'estimateMinutes',
        'dueAt',
        'addLabels',
        'removeLabels',
        'addExternalLinks',
        'removeExternalLinks',
        'addLinks',
        'removeLinks',
        'fields',
        'card',
        'changeClass',
      ],
    };
    expect((await get(target, '/api/tasks/capabilities')).body).toMatchObject(writes);
    expect(
      (await get(api({ principal: granted({ [project.id]: 'write' }), engine }), '/api/tasks/capabilities')).body,
    ).toMatchObject(writes);
    const none = {
      writable: false,
      operations: [],
      editableFields: [],
    };
    expect(
      (await get(api({ principal: granted({ [project.id]: 'read' }), engine }), '/api/tasks/capabilities')).body,
    ).toMatchObject(none);
    expect((await get(api({ principal: READER, engine }), '/api/tasks/capabilities')).body).toMatchObject(none);
  });
});

describe('Next', () => {
  it('reopens closed work with its note in one replayable change', async () => {
    const work = await task({ title: 'Verify the keyboard flow', claim: true });
    await engine.writeTask(
      project.id,
      work.id,
      { expectedVersion: work.version, close: { reason: 'Verified.', resolution: 'done' } },
      OWNER,
    );
    const path = `/api/tasks/${work.id}`;
    const next = { queued: true, reopen: true, note: 'Reverify with a screen reader.' };
    const edit = { projectId: project.id, next };
    const headers = { 'idempotency-key': key() };
    expect((await send(target, 'PATCH', path, { ...edit, next: { ...next, reopen: false } })).status).toBe(409);
    expect(await current(work.id)).toMatchObject({ status: 'closed', labels: [], commentCount: 0 });
    expect(await send(target, 'PATCH', path, edit, headers)).toMatchObject({
      status: 200,
      body: { task: { status: 'open', assignee: null, labels: [NEXT_LABEL] } },
    });
    expect((await send(target, 'PATCH', path, edit, headers)).status).toBe(200);
    expect(await read(target, 'get_task', { task: work.id })).toMatchObject({
      comments: [expect.objectContaining({ text: next.note })],
    });
    expect(await current(work.id)).toMatchObject({ version: work.version + 2, status: 'open', ready: true });
    await read(target, 'claim_task', { task: work.id });
    expect(await current(work.id)).toMatchObject({ status: 'in_progress', labels: [] });
    expect(await engine.listComments(project.id, work.id)).toHaveLength(1);
  });

  it('puts unassigned ready Next work first before paging and keeps blocked work out', async () => {
    const urgent = await task({ title: 'An urgent task', priority: 0 });
    const queued = await task({ title: 'A task for Next', priority: 4 });
    const blocked = await task({
      title: 'A blocked task for Next',
      priority: 0,
      links: [{ direction: 'depends-on', taskId: urgent.id, type: 'blocks' }],
    });
    const human = await task({ title: 'A question for a person', priority: 0, labels: ['human'] });
    const next = { projectId: project.id, next: { queued: true } };
    for (const work of [queued, blocked])
      expect((await send(target, 'PATCH', `/api/tasks/${work.id}`, next)).status).toBe(200);
    expect((await send(target, 'PATCH', `/api/tasks/${human.id}`, next)).status).toBe(409);

    for (const scope of [{ project: project.key }, {}])
      expect(await read(target, 'list_tasks', { ...scope, ready: true, limit: 1 })).toMatchObject({
        tasks: [{ id: queued.id }],
      });
    expect(await read(target, 'list_tasks', { ready: true, labels: [NEXT_LABEL] })).toMatchObject({
      tasks: [{ id: queued.id }],
      total: 1,
    });
    expect(await read(target, 'list_tasks', { ready: true, sort: 'priority', limit: 1 })).toMatchObject({
      tasks: [{ priority: 0 }],
    });
    expect((await send(target, 'PATCH', `/api/tasks/${queued.id}`, { ...next, next: { queued: false } })).status).toBe(
      200,
    );
    expect((await current(queued.id)).labels).toEqual([]);
    await engine.writeTask(
      project.id,
      blocked.id,
      { expectedVersion: (await current(blocked.id)).version, close: { reason: 'Dropped.', resolution: 'wont-do' } },
      OWNER,
    );
    expect((await current(blocked.id)).labels).toEqual([]);
  });

  it('shows when a place in Next ends and the plan that set it, on the task page and in the agent tools', async () => {
    const work = await task({ title: 'Investigate the signup drop' });
    const path = `/api/tasks/${work.id}`;
    const placed = { queued: true, until: '2026-11-13', source: 'Weekly review 2026-W46' };
    const answer = await send(target, 'PATCH', path, { projectId: project.id, next: placed });
    const place = { until: '2026-11-13T00:00:00.000Z', source: placed.source, by: expect.any(String), at: time.now() };
    expect(answer).toMatchObject({ status: 200, body: { task: { labels: [NEXT_LABEL], nextPlace: place } } });
    expect((answer.body as { task: { metadata: object } }).task.metadata).toEqual({});
    expect(await read(target, 'get_task', { task: work.id })).toMatchObject({ task: { nextPlace: place } });
    expect(await read(target, 'list_tasks', { ready: true, labels: [NEXT_LABEL] })).toMatchObject({
      tasks: [{ id: work.id, nextUntil: place.until }],
    });
    // History keeps where the place came from and when it ends.
    const history = await read<{ changes: { fields: Record<string, { new: unknown }> }[] }>(
      target,
      'get_task_history',
      { task: work.id },
    );
    expect(history.changes[0]!.fields.metadata!.new).toMatchObject({ ntasks_next: place });

    // An open-ended place shows none, and claiming the task ends any place.
    const open = await task({ title: 'An open-ended place' });
    await send(target, 'PATCH', `/api/tasks/${open.id}`, { projectId: project.id, next: { queued: true } });
    expect(await read(target, 'get_task', { task: open.id })).not.toHaveProperty('task.nextPlace');
    expect((await get(target, `/api/tasks/${open.id}?project=${project.id}`)).body).toMatchObject({
      task: { labels: [NEXT_LABEL], nextPlace: null },
    });
    await read(target, 'claim_task', { task: work.id });
    expect(await current(work.id)).toMatchObject({ labels: [], metadata: {} });
  });

  it('refuses an end that is not after now, and an end or note on taking a task out', async () => {
    const work = await task({ title: 'A task with a past end' });
    const path = `/api/tasks/${work.id}`;
    for (const next of [
      { queued: true, until: time.now() },
      { queued: true, until: '2026-11-01' },
      { queued: true, until: 'next week' },
      { queued: false, until: '2026-12-01' },
      { queued: true, source: 'A\nB' },
    ])
      expect((await send(target, 'PATCH', path, { projectId: project.id, next })).status).toBe(400);
    expect((await current(work.id)).labels).toEqual([]);
  });

  it('lets a plan change only its own places, and a person change any', async () => {
    const work = await task({ title: 'Fix the importer' });
    const path = `/api/tasks/${work.id}`;
    const patch = (next: Record<string, unknown>) => send(target, 'PATCH', path, { projectId: project.id, next });
    const old = 'Weekly review 2026-W46';
    const revised = 'Weekly review 2026-W46, revised';

    // A person's place: no plan takes it or replaces it.
    expect((await patch({ queued: true })).status).toBe(200);
    expect(await patch({ queued: false, source: old })).toMatchObject({ status: 409 });
    expect((await patch({ queued: true, until: '2026-11-20', source: old })).status).toBe(409);
    expect(await current(work.id)).toMatchObject({ labels: [NEXT_LABEL], metadata: {} });

    // A plan's place: a newer revision or a replayed old change cannot end another source's.
    expect((await patch({ queued: false })).status).toBe(200);
    expect((await patch({ queued: true, until: '2026-11-20', source: revised })).status).toBe(200);
    const refusal = await patch({ queued: false, source: old });
    expect(refusal).toMatchObject({ status: 409 });
    expect(JSON.stringify(refusal.body)).toContain(`${revised} put ${work.id} in Next`);
    expect((await patch({ queued: true, until: '2026-11-13', source: old })).status).toBe(409);
    expect((await current(work.id)).metadata).toMatchObject({
      ntasks_next: { source: revised, until: '2026-11-20T00:00:00.000Z' },
    });

    // The source that set it may move its end or end it; a person may replace it.
    expect((await patch({ queued: true, until: '2026-11-27', source: revised })).status).toBe(200);
    expect((await current(work.id)).metadata).toMatchObject({ ntasks_next: { until: '2026-11-27T00:00:00.000Z' } });
    expect((await patch({ queued: true })).status).toBe(200);
    expect(await current(work.id)).toMatchObject({
      labels: [NEXT_LABEL],
      metadata: { ntasks_next: { until: null, source: null } },
    });
    // It keeps the record for the check above, and shows as open-ended.
    expect((await get(target, `/api/tasks/${work.id}?project=${project.id}`)).body).toMatchObject({
      task: { nextPlace: null },
    });
    expect((await patch({ queued: true, until: '2026-11-20', source: old })).status).toBe(409);
    expect((await patch({ queued: false })).status).toBe(200);
    expect(await current(work.id)).toMatchObject({ labels: [], metadata: {} });
  });
});

describe('routes and methods', () => {
  it('serves each write at its path and method, naming the methods a path takes', async () => {
    const { id } = await task();
    const cases: [string, string, string][] = [
      ['DELETE', `/api/tasks/${id}`, 'GET, HEAD, PATCH'],
      ['GET', `/api/tasks/${id}/close`, 'POST'],
      ['GET', `/api/tasks/${id}/comments`, 'POST'],
      ['PATCH', '/api/tasks', 'GET, HEAD, POST'],
      ['POST', `/api/tasks/${id}/history`, 'GET, HEAD'],
    ];
    for (const [method, path, allow] of cases) {
      const response = await target.fetch(new Request(`${ORIGIN}${path}`, { method }));
      expect(response.status, `${method} ${path}`).toBe(405);
      expect(response.headers.get('allow'), `${method} ${path}`).toBe(allow);
    }
  });

  it('answers the sign-in challenge on a write path, not 404, when nobody is signed in', async () => {
    for (const path of ['/api/tasks/p-a1/close', '/api/tasks/p-a1/comments']) {
      const response = await worker(null).fetch(new Request(`${ORIGIN}${path}`, { method: 'POST' }), env);
      expect(response.status, path).toBe(401);
    }
  });

  it('refuses a sender without the write scope', async () => {
    expect(
      await send(api({ principal: READER, engine }), 'POST', '/api/tasks', { projectId: project.id, title: 'T' }),
    ).toEqual({
      status: 403,
      body: { error: 'insufficient_scope', detail: 'this route needs tasks:write' },
    });
  });

  it("refuses a write from another site's page", async () => {
    const response = await send(
      target,
      'POST',
      '/api/tasks',
      { projectId: project.id, title: 'T' },
      { origin: 'https://other.test' },
    );
    expect(response).toEqual({ status: 403, body: { error: 'forbidden', detail: 'origin refused' } });
  });

  it('refuses a body that is not one JSON object, a query, and a malformed retry key', async () => {
    const invalid = (detail: string) => ({ status: 400, body: { error: 'invalid_request', detail } });
    const body = 'the body must be one JSON object of at most 32 KB, sent as application/json';
    expect(await send(target, 'POST', '/api/tasks', '{"title":"a","title":"b"}')).toEqual(invalid(body));
    expect(
      await send(target, 'POST', '/api/tasks', { projectId: project.id }, { 'content-type': 'text/plain' }),
    ).toEqual(invalid(body));
    expect(await send(target, 'POST', '/api/tasks', [1])).toEqual(invalid('the body must be one JSON object'));
    const large = { projectId: project.id, title: 'T', description: 'd'.repeat(33 * 1024) };
    expect(await send(target, 'POST', '/api/tasks', large)).toEqual(invalid(body));
    expect(
      await send(target, 'POST', `/api/tasks?project=${project.id}`, { projectId: project.id, title: 'T' }),
    ).toEqual(invalid('unknown parameter project; this route takes none'));
    expect(
      await send(target, 'POST', '/api/tasks', { projectId: project.id, title: 'T' }, { 'idempotency-key': 'short' }),
    ).toEqual(
      invalid('the idempotency-key header must be 8 to 128 letters, digits, dots, underscores, colons or hyphens'),
    );
  });
});

it('returns HTTP 503 when every attempt loses to a concurrent write', async () => {
  const before = await task();
  const attemptedVersions: number[] = [];
  const racing = api({
    principal: WRITER,
    engine,
    wrap: (inner) => ({
      ...inner,
      async writeTask(...args) {
        const expectedVersion = args[2].expectedVersion;
        attemptedVersions.push(expectedVersion);
        await inner.writeTask(
          args[0],
          args[1],
          { expectedVersion, set: { description: `Other writer at version ${expectedVersion}.` } },
          OWNER,
        );
        return inner.writeTask(...args);
      },
    }),
  });
  const path = `/api/tasks/${before.id}`;
  const change = { projectId: project.id, title: 'The requested edit' };
  const headers = { 'idempotency-key': key() };
  expect(await send(racing, 'PATCH', path, change, headers)).toEqual({
    status: 503,
    body: { error: 'unavailable', detail: 'The task changed while this change was being made. Try again.' },
  });
  expect(attemptedVersions).toEqual([before.version, before.version + 1, before.version + 2]);
  expect(await current(before.id)).toMatchObject({
    title: before.title,
    version: before.version + 3,
    description: `Other writer at version ${before.version + 2}.`,
  });
  expect(await send(target, 'PATCH', path, change, headers)).toMatchObject({
    status: 200,
    body: { task: { title: change.title } },
  });
});

describe('POST /api/tasks', () => {
  it('files a task and answers its id and project, once per retry key', async () => {
    const body = {
      projectId: project.id,
      title: 'Write the about page',
      description: 'WHAT: the page.',
      type: 'feature',
      priority: 1,
      labels: ['copy'],
      acceptance: 'It is live.',
      metadata: { noticeos_panel_asset: 'example.com' },
      changeClass: 'copy',
    };
    const headers = { 'idempotency-key': key() };
    const first = await send(target, 'POST', '/api/tasks', body, headers);
    expect(first).toEqual({ status: 200, body: { id: expect.any(String), project: project.key } });
    const filed = await current(first.body.id as string);
    expect(filed).toMatchObject({
      title: 'Write the about page',
      type: 'feature',
      filedBy: WRITER.name,
      metadata: { noticeos_panel_asset: 'example.com', noticeos_change_class: 'copy' },
    });

    const { projectId, ...fields } = body;
    expect(await send(target, 'POST', '/api/tasks', { areaId: projectId, ...fields }, headers)).toEqual(first);
    expect(await send(target, 'POST', '/api/tasks', { ...body, areaId: 'another' }, headers)).toMatchObject({
      status: 400,
    });
    expect(await send(target, 'POST', '/api/tasks', { ...body, title: 'Another' }, headers)).toEqual({
      status: 409,
      body: {
        error: 'idempotency_conflict',
        detail:
          'This Idempotency-Key was first used for a different change. Send that change again unchanged, or use a new key.',
      },
    });
  });

  it('refuses fields that break their rules, a project it cannot reach and one it may only read', async () => {
    const other = await newProject(engine);
    const invalid = (detail: string) => ({ status: 400, body: { error: 'invalid_request', detail } });
    expect(await send(target, 'POST', '/api/tasks', { projectId: project.id })).toEqual(invalid('title (required)'));
    expect(await send(target, 'POST', '/api/tasks', { projectId: project.id, title: 'T', colour: 'red' })).toEqual(
      invalid('unknown colour'),
    );
    // The advice names the HTTP route that lists projects, and says only MCP asks for an approval.
    const { id } = await task();
    for (const [method, path, body] of [
      ['POST', '/api/tasks', { title: 'T' }],
      ['PATCH', `/api/tasks/${id}`, { projectId: 'not a project', title: 'T' }],
      ['POST', `/api/tasks/${id}/comments`, { text: 'Hi.' }],
      ['POST', `/api/tasks/${id}/close`, { projectId: '', reason: 'Done.' }],
    ] as const) {
      expect(await send(target, method, path, body), `${method} ${path}`).toEqual(
        invalid('projectId (a projectId from /api/tasks/projects)'),
      );
    }
    expect(await send(target, 'POST', '/api/tasks', { projectId: project.id, title: 'T', type: 'gate' })).toEqual(
      invalid(
        'type (a gate holds another task until a person approves it, and only the MCP endpoint asks for an approval: request_human_approval, or create_task with approval)',
      ),
    );
    expect(
      await send(target, 'POST', '/api/tasks', { projectId: project.id, title: 'T', metadata: { noticeos_card: 'x' } }),
    ).toEqual(
      invalid(
        'metadata (only noticeos_source, noticeos_asset, noticeos_kind, noticeos_rule, noticeos_key, noticeos_panel_asset, noticeos_panel_date, noticeos_panel_version, noticeos_task_map_asset, each text of at most 2048 characters)',
      ),
    );
    expect(await send(target, 'POST', '/api/tasks', { projectId: 'missing', title: 'T' })).toEqual({
      status: 404,
      body: { error: 'not_found', detail: 'no accessible Area matches missing; /api/areas lists them' },
    });
    const sender = api({ principal: granted({ [project.id]: 'read' }), engine });
    expect(await send(sender, 'POST', '/api/tasks', { projectId: other.id, title: 'T' })).toEqual({
      status: 404,
      body: { error: 'not_found', detail: `no accessible Area matches ${other.id}; /api/areas lists them` },
    });
    expect(await send(sender, 'POST', '/api/tasks', { projectId: project.id, title: 'T' })).toEqual({
      status: 403,
      body: { error: 'forbidden', detail: `This sign-in may read ${project.name} but not change its tasks.` },
    });
  });
});

describe('PATCH /api/tasks/:id', () => {
  it('changes the fields the body names, and answers the task', async () => {
    const { id } = await task({ title: 'Old', labels: ['old'] });
    const response = await send(target, 'PATCH', `/api/tasks/${id}`, {
      projectId: project.id,
      title: 'New',
      priority: 0,
      addLabels: ['new'],
      removeLabels: ['old'],
      defer: '2027-03-01',
      card: { valuePerMonth: 3, likelihood: 0.5, reviewMinutes: 2, daysToSignal: 10, measurability: 'cohort' },
      changeClass: 'template',
    });
    expect(response.status).toBe(200);
    expect(response.body.task).toMatchObject({
      id,
      title: 'New',
      priority: 0,
      labels: ['new'],
      deferUntil: '2027-03-01T00:00:00.000Z',
      changeClass: 'template',
      card: { measurability: 'cohort', by: WRITER.name },
    });
  });

  it('promotes an existing task through HTTP and MCP and keeps its work in place', async () => {
    const related = await task({ title: 'Record the current behavior', close: { reason: 'Recorded.' } });
    const acceptance = '- [x] The current behavior is documented.';
    const work = await task({
      title: 'Extend the keyboard flow',
      type: 'feature',
      acceptance,
      claim: true,
      links: [{ direction: 'depends-on', type: 'related', taskId: related.id }],
    });
    const child = await task({ title: 'Cover the search field', parentId: work.id });
    const evidence = { command: 'pnpm test', result: 'passed', passed: 3 } as const;
    await engine.addComment(
      project.id,
      work.id,
      'Checked the existing keyboard flow.',
      OWNER,
      undefined,
      undefined,
      evidence,
    );
    const path = `/api/tasks/${work.id}`;
    const body = { projectId: project.id, promoteToEpic: true };
    const headers = { 'idempotency-key': key() };
    expect(await send(target, 'PATCH', path, { ...body, addLabels: ['human'] })).toMatchObject({ status: 409 });
    expect(await send(target, 'PATCH', `/api/tasks/${related.id}`, { ...body, status: 'open' })).toMatchObject({
      status: 409,
    });
    expect(await send(target, 'PATCH', path, body, headers)).toMatchObject({
      status: 200,
      body: { task: { id: work.id, issueType: 'epic', acceptance, status: 'in_progress', assignee: OWNER.name } },
    });
    expect(await send(target, 'PATCH', path, body, headers)).toMatchObject({ status: 200 });
    expect(await current(work.id)).toMatchObject({
      version: work.version + 1,
      dependencies: [{ taskId: related.id, type: 'related' }],
      labels: [],
    });
    expect(await current(child.id)).toMatchObject({ parentId: work.id });
    expect(await engine.listComments(project.id, work.id)).toMatchObject([{ test: evidence }]);
    expect((await get(target, `${path}/history?project=${project.id}`)).body.changes).toMatchObject([
      { fields: { type: { old: 'feature', new: 'epic' } } },
      { fields: { test: { new: evidence } } },
      { fields: { type: { new: 'feature' } } },
    ]);
    const args = { task: child.id, promote_to_epic: true, idempotency_key: key() };
    expect(await read(target, 'update_task', args)).toMatchObject({ id: child.id, type: 'epic', replayed: false });
    expect(await read(target, 'update_task', args)).toMatchObject({ id: child.id, type: 'epic', replayed: true });
    expect(await current(child.id)).toMatchObject({ parentId: work.id, version: child.version + 1 });
  });

  it("files, changes and takes off a task's notes, design and estimate, and records each in its history", async () => {
    const filed = await send(target, 'POST', '/api/tasks', {
      projectId: project.id,
      title: 'Move the blog',
      notes: 'Old posts keep their dates.',
      design: 'Copy, then redirect.',
      estimateMinutes: 45,
    });
    expect(filed.status).toBe(200);
    const id = filed.body.id as string;
    const page = await get(target, `/api/tasks/${id}?project=${project.id}`);
    expect(page.body.task).toMatchObject({
      notes: 'Old posts keep their dates.',
      design: 'Copy, then redirect.',
      estimateMinutes: 45,
    });
    const patched = await send(target, 'PATCH', `/api/tasks/${id}`, {
      projectId: project.id,
      notes: 'Redirects in place.',
      estimateMinutes: null,
    });
    expect(patched.body.task).toMatchObject({
      notes: 'Redirects in place.',
      design: 'Copy, then redirect.',
      estimateMinutes: null,
    });
    const history = await get(target, `/api/tasks/${id}/history?project=${project.id}`);
    expect((history.body.changes as { fields: unknown }[])[0]!.fields).toEqual({
      notes: { old: 'Old posts keep their dates.', new: 'Redirects in place.' },
      estimateMinutes: { old: 45, new: null },
    });
    expect(
      await send(target, 'POST', '/api/tasks', { projectId: project.id, title: 'T', estimateMinutes: 2.5 }),
    ).toEqual({ status: 400, body: { error: 'invalid_request', detail: 'estimateMinutes (whole minutes, 0–525600)' } });
  });

  it('files a task with a due date, changes it and clears it, and refuses one beside a kill date', async () => {
    const filed = await send(target, 'POST', '/api/tasks', {
      projectId: project.id,
      title: 'Review the panel',
      dueAt: '2027-02-01',
    });
    expect(filed.status).toBe(200);
    const id = filed.body.id as string;
    expect((await current(id)).dueAt).toBe('2027-02-01T00:00:00.000Z');
    expect((await get(target, `/api/tasks/${id}?project=${project.id}`)).body.task).toMatchObject({
      dueAt: '2027-02-01T00:00:00.000Z',
    });
    const moved = await send(target, 'PATCH', `/api/tasks/${id}`, {
      projectId: project.id,
      dueAt: '2027-03-01T09:30:00+02:00',
    });
    expect(moved.body.task).toMatchObject({ dueAt: '2027-03-01T07:30:00.000Z' });
    const cleared = await send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, dueAt: null });
    expect(cleared.body.task).toMatchObject({ dueAt: null });
    expect((await current(id)).dueAt).toBeNull();

    const invalid = (detail: string) => ({ status: 400, body: { error: 'invalid_request', detail } });
    expect(await send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, dueAt: '2027-02-31' })).toEqual(
      invalid('dueAt (YYYY-MM-DD or an ISO time)'),
    );
    const card = {
      valuePerMonth: 3,
      likelihood: 0.5,
      reviewMinutes: 2,
      daysToSignal: 10,
      measurability: 'cohort',
      kill: { state: 'No lift', date: '2027-04-01' },
    };
    expect(
      await send(target, 'POST', '/api/tasks', { projectId: project.id, title: 'T', dueAt: '2027-02-01', card }),
    ).toEqual(invalid("dueAt (a card's kill date is the due date; send one of them)"));
    expect(
      await send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, dueAt: '2027-02-01', card }),
    ).toEqual(invalid("dueAt (a card's kill date is the due date; send one of them)"));
    expect((await current(id)).dueAt).toBeNull();

    // After the card sets it, the due date changes on its own and the card stays as it was.
    const carded = await send(target, 'POST', '/api/tasks', { projectId: project.id, title: 'Carded', card });
    const cardedId = carded.body.id as string;
    expect((await current(cardedId)).dueAt).toBe('2027-04-01T00:00:00.000Z');
    const later = await send(target, 'PATCH', `/api/tasks/${cardedId}`, { projectId: project.id, dueAt: '2027-05-01' });
    expect(later.body.task).toMatchObject({
      dueAt: '2027-05-01T00:00:00.000Z',
      card: { kill: { state: 'No lift', date: '2027-04-01' } },
    });
  });

  it('files a task with external links, adds and takes them off, and refuses a URL that is not http or https', async () => {
    const pr = { url: 'https://example.com/acme/web/pull/7', title: 'Move the blog', kind: 'pull-request' };
    const filed = await send(target, 'POST', '/api/tasks', {
      projectId: project.id,
      title: 'Move the blog',
      externalLinks: [pr],
    });
    expect(filed.status).toBe(200);
    const id = filed.body.id as string;
    expect((await get(target, `/api/tasks/${id}?project=${project.id}`)).body.task).toMatchObject({
      externalLinks: [pr],
    });
    const doc = { url: 'https://docs.example.com/blog', title: 'Blog plan', kind: 'document' };
    const added = await send(target, 'PATCH', `/api/tasks/${id}`, {
      projectId: project.id,
      addExternalLinks: [doc],
      removeExternalLinks: [pr.url],
    });
    expect(added.body.task).toMatchObject({ externalLinks: [doc] });
    const history = await get(target, `/api/tasks/${id}/history?project=${project.id}`);
    expect((history.body.changes as { fields: unknown }[])[0]!.fields).toEqual({
      externalLinks: { old: [pr], new: [doc] },
    });
    expect(
      await send(target, 'PATCH', `/api/tasks/${id}`, {
        projectId: project.id,
        addExternalLinks: [{ url: 'file:///etc/hosts', title: 'Hosts' }],
      }),
    ).toEqual({
      status: 400,
      body: {
        error: 'invalid_request',
        detail: 'addExternalLinks[0].url (an http or https URL of at most 2048 characters)',
      },
    });
    expect((await current(id)).externalLinks).toEqual([doc]);
  });

  it('links a task as a duplicate and as replacing another, across projects too, and removes both', async () => {
    const [later, first] = [await task({ title: 'Move the blog again' }), await task({ title: 'Move the blog' })];
    const elsewhere = (await engine.createTask((await newProject(engine)).id, { title: 'Old blog' }, OWNER)).task;
    const patch = (body: Record<string, unknown>) =>
      send(target, 'PATCH', `/api/tasks/${later.id}`, { projectId: project.id, ...body });
    // The task's links, ordered by their task ids, which are random here.
    const links = (answer: { body: Record<string, unknown> }) =>
      (answer.body.task as { dependencies: { id: string; type: string }[] }).dependencies
        .map(({ id, type }) => [id, type])
        .sort(([a], [b]) => a!.localeCompare(b!));
    const sorted = (pairs: string[][]) => pairs.sort(([a], [b]) => a!.localeCompare(b!));

    const added = await patch({
      addLinks: [
        { taskId: first.id, type: 'duplicates' },
        { taskId: elsewhere.id, type: 'supersedes' },
      ],
    });
    expect(added.status).toBe(200);
    expect(links(added)).toEqual(
      sorted([
        [first.id, 'duplicates'],
        [elsewhere.id, 'supersedes'],
      ]),
    );
    // Two tasks hold one link: a new type replaces the one they had.
    expect(links(await patch({ addLinks: [{ taskId: first.id, type: 'related' }] }))).toEqual(
      sorted([
        [first.id, 'related'],
        [elsewhere.id, 'supersedes'],
      ]),
    );
    expect(links(await patch({ removeLinks: [first.id, elsewhere.id] }))).toEqual([]);
    expect((await current(later.id)).dependencies).toEqual([]);
    // Removing a link the pair no longer has changes nothing.
    expect((await patch({ removeLinks: [first.id] })).status).toBe(200);
  });

  it('refuses a link that breaks a rule of link_tasks, and a malformed one, writing nothing', async () => {
    const [waiting, other, third] = [
      await task({ title: 'Ship the post' }),
      await task({ title: 'Write the post' }),
      await task({ title: 'Pick the photos' }),
    ];
    const decision = await task({ title: 'Choose the headline', labels: ['human'] });
    const elsewhere = (await engine.createTask((await newProject(engine)).id, { title: 'Elsewhere' }, OWNER)).task;
    const patch = (id: string, body: Record<string, unknown>) =>
      send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, ...body });
    expect((await patch(waiting.id, { addLinks: [{ taskId: other.id, type: 'blocks' }] })).status).toBe(200);
    expect((await patch(other.id, { addLinks: [{ taskId: third.id, type: 'blocks' }] })).status).toBe(200);
    expect((await patch(waiting.id, { addLinks: [{ taskId: decision.id, type: 'related' }] })).status).toBe(200);
    const before = await current(waiting.id);

    // Tasks that wait on each other in a loop would wait forever.
    expect(await patch(third.id, { addLinks: [{ taskId: waiting.id, type: 'blocks' }] })).toEqual({
      status: 409,
      body: {
        error: 'task_refused',
        detail: `${waiting.id} already waits on ${third.id}, so ${third.id} cannot wait on it.`,
      },
    });
    // Waiting on a task stays inside the project; related, duplicates and supersedes may reach across.
    expect(await patch(waiting.id, { addLinks: [{ taskId: elsewhere.id, type: 'blocks' }] })).toMatchObject({
      status: 404,
      body: { error: 'not_found' },
    });
    // A link to a person's decision stays until they decide.
    for (const body of [{ removeLinks: [decision.id] }, { addLinks: [{ taskId: decision.id, type: 'duplicates' }] }])
      expect(await patch(waiting.id, body)).toEqual({
        status: 409,
        body: { error: 'task_refused', detail: `${decision.id} is a person's decision.` },
      });
    expect(await patch(waiting.id, { addLinks: [{ taskId: waiting.id, type: 'related' }] })).toEqual({
      status: 400,
      body: { error: 'invalid_request', detail: 'addLinks and removeLinks (another task than this one)' },
    });
    expect(
      await patch(waiting.id, { addLinks: [{ taskId: other.id, type: 'related' }], removeLinks: [other.id] }),
    ).toEqual({
      status: 400,
      body: {
        error: 'invalid_request',
        detail: 'addLinks and removeLinks (a task both linked and unlinked; send one)',
      },
    });
    expect(await patch(waiting.id, { addLinks: [{ taskId: other.id, type: 'waits-on' }] })).toEqual({
      status: 400,
      body: {
        error: 'invalid_request',
        detail: 'addLinks[0].type (one of blocks, related, discovered-from, duplicates, supersedes, merges-after)',
      },
    });
    expect(await patch(waiting.id, { addLinks: [{ taskId: other.id, type: 'related' }], priority: 0 })).toEqual({
      status: 400,
      body: { error: 'invalid_request', detail: 'unknown priority' },
    });
    expect(await current(waiting.id)).toEqual(before);
  });

  it('takes a task with claim, and refuses one someone else holds', async () => {
    const { id } = await task();
    expect(
      (await send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, claim: true })).body.task,
    ).toMatchObject({
      assignee: WRITER.name,
      status: 'in_progress',
    });
    const held = await task();
    await engine.writeTask(
      project.id,
      held.id,
      { expectedVersion: 1, set: { assignee: AGENT.name, status: 'in_progress' } },
      AGENT,
    );
    expect(await send(target, 'PATCH', `/api/tasks/${held.id}`, { projectId: project.id, claim: true })).toEqual({
      status: 409,
      body: { error: 'task_refused', detail: `${held.id} is held by ${AGENT.name}.` },
    });
  });

  it('takes the helper and work details with a claim, which the task view shows', async () => {
    const { id } = await task();
    const work = { branch: 'agent/fix', pr: 'https://example.com/pulls/9', next: 'Wait for review' };
    const claimed = await send(target, 'PATCH', `/api/tasks/${id}`, {
      projectId: project.id,
      claim: true,
      for: 'fix-helper',
      work,
    });
    const shown = { assignee: WRITER.name, for: 'fix-helper', work, lastActivityAt: time.now() };
    expect(claimed.body.task).toMatchObject(shown);
    expect((await get(target, `/api/tasks/${id}?project=${project.id}`)).body.task).toMatchObject(shown);
    // They describe a claim, so a change without one is refused and changes nothing.
    const { version } = await current(id);
    expect(
      (await send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, work: { next: 'Other' } })).status,
    ).toBe(400);
    expect(await current(id)).toMatchObject({ version, work });
  });

  it('requires a holder for in-progress status and opens the task when its holder releases it', async () => {
    const { id } = await task();
    const patch = (body: Record<string, unknown>) =>
      send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, ...body });
    const refusal = {
      status: 409,
      body: {
        error: 'task_refused',
        detail: `${id} needs a holder to be in progress. Claim it or set an assignee with the status.`,
      },
    };
    expect(await patch({ status: 'in_progress' })).toEqual(refusal);
    expect(await current(id)).toMatchObject({ status: 'open', assignee: null, version: 1 });

    const assigned = await patch({ status: 'in_progress', assignee: WRITER.name });
    expect(assigned.status).toBe(200);
    expect(assigned.body.task).toMatchObject({ status: 'in_progress', assignee: WRITER.name });
    expect(await patch({ status: 'in_progress', assignee: '' })).toEqual(refusal);

    const released = await patch({ assignee: '' });
    expect(released.status).toBe(200);
    expect(released.body.task).toMatchObject({ status: 'open', assignee: null, ready: true });
  });

  it('refuses a claim whose work is not an object, writing nothing', async () => {
    const { id } = await task();
    const before = await current(id);
    expect(
      (await send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, claim: true, work: null })).status,
    ).toBe(400);
    expect(await current(id)).toEqual(before);
  });

  it('refuses a claim with other changes, a close by status, an assignee with spaces around it, and a human label taken off', async () => {
    const { id } = await task({ title: 'Human', labels: ['human'] });
    const patch = (body: Record<string, unknown>) =>
      send(target, 'PATCH', `/api/tasks/${id}`, { projectId: project.id, ...body });
    expect(await patch({ claim: true, status: 'open' })).toEqual({
      status: 400,
      body: { error: 'invalid_request', detail: 'claim (on its own, without status)' },
    });
    expect(await patch({ status: 'closed' })).toEqual({
      status: 400,
      body: { error: 'invalid_request', detail: 'status (one of open, in_progress, blocked, deferred)' },
    });
    expect(await patch({})).toEqual({
      status: 400,
      body: { error: 'invalid_request', detail: 'name at least one field to change' },
    });
    expect(await patch({ assignee: 'agent-c ' })).toEqual({
      status: 400,
      body: { error: 'invalid_request', detail: 'assignee (a name on one line, or "" to release the task)' },
    });
    expect(await patch({ removeLabels: ['human'] })).toEqual({
      status: 409,
      body: { error: 'task_refused', detail: `${id} is a person's decision.` },
    });
    expect(
      await send(target, 'PATCH', `/api/tasks/${project.prefix}-none`, { projectId: project.id, title: 'X' }),
    ).toEqual({
      status: 404,
      body: { error: 'not_found', detail: `${project.prefix}-none is not a task in ${project.name}.` },
    });
  });

  it('answers a retried change once, and refuses its key for the same change to another task', async () => {
    const [first, second] = [await task(), await task()];
    const headers = { 'idempotency-key': key() };
    const body = { projectId: project.id, priority: 0 };
    const changed = await send(target, 'PATCH', `/api/tasks/${first.id}`, body, headers);
    expect(changed.status).toBe(200);
    expect(await send(target, 'PATCH', `/api/tasks/${first.id}`, body, headers)).toEqual(changed);
    expect((await current(first.id)).version).toBe(2);
    expect(await send(target, 'PATCH', `/api/tasks/${second.id}`, body, headers)).toMatchObject({
      status: 409,
      body: { error: 'idempotency_conflict' },
    });
    expect((await current(second.id)).priority).toBe(2);
  });

  it('refuses an edit made from an older copy of the task, naming the current version and changing nothing', async () => {
    const { id } = await task({ title: 'A brief', description: 'As both writers read it.' });
    const path = `/api/tasks/${id}`;
    const shown = (await get(target, `${path}?project=${project.id}`)).body.task as { version: number };
    const seen = shown.version;
    const first = { projectId: project.id, description: 'The newer brief.', expectedVersion: seen };
    const headers = { 'idempotency-key': key() };
    const saved = await send(target, 'PATCH', path, first, headers);
    expect(saved).toMatchObject({
      status: 200,
      body: { task: { version: seen + 1, description: 'The newer brief.' } },
    });

    const before = await current(id);
    for (const edit of [
      { description: 'Written from the older copy.' },
      { title: 'An older title' },
      // Also when it would change nothing: the sender's copy is still the older one.
      { description: before.description },
    ])
      expect(await send(target, 'PATCH', path, { projectId: project.id, ...edit, expectedVersion: seen })).toEqual({
        status: 409,
        body: {
          error: 'version_conflict',
          detail: `${id} changed since you read it: your edit was made from version ${seen}, and it is at version ${seen + 1} now. Nothing was saved.`,
          field: 'expectedVersion',
          version: seen + 1,
        },
      });
    expect(await current(id)).toEqual(before);

    // The edit is saved from the current version, and one that names none is saved as before.
    const second = { projectId: project.id, title: 'The next title', expectedVersion: seen + 1 };
    expect((await send(target, 'PATCH', path, second)).body.task).toMatchObject({ version: seen + 2 });
    expect((await send(target, 'PATCH', path, { projectId: project.id, notes: 'No version.' })).status).toBe(200);

    // A retry of the first edit answers its result, though the task has moved on.
    expect((await send(target, 'PATCH', path, first, headers)).status).toBe(200);
    expect(await current(id)).toMatchObject({
      title: 'The next title',
      description: 'The newer brief.',
      notes: 'No version.',
      version: seen + 3,
    });
  });

  it('refuses an edit that names a version when another write lands first, rather than planning it again', async () => {
    const before = await task({ title: 'Raced', description: 'As read.' });
    const racing = api({
      principal: WRITER,
      engine,
      wrap: (inner) => ({
        ...inner,
        async writeTask(...args) {
          await inner.writeTask(
            args[0],
            args[1],
            { expectedVersion: args[2].expectedVersion, set: { description: 'The other writer.' } },
            OWNER,
          );
          return inner.writeTask(...args);
        },
      }),
    });
    const edit = { projectId: project.id, description: 'Mine.', expectedVersion: before.version };
    expect(await send(racing, 'PATCH', `/api/tasks/${before.id}`, edit)).toMatchObject({
      status: 409,
      body: { error: 'version_conflict', version: before.version + 1 },
    });
    expect(await current(before.id)).toMatchObject({ description: 'The other writer.', version: before.version + 1 });
  });

  it('refuses a malformed version, and one with no field to change or beside a change to Next or its links', async () => {
    const [work, other] = [await task(), await task()];
    const path = `/api/tasks/${work.id}`;
    for (const body of [
      { title: 'New', expectedVersion: 0 },
      { title: 'New', expectedVersion: '1' },
      { title: 'New', expectedVersion: null },
      { expectedVersion: work.version },
      { next: { queued: true }, expectedVersion: work.version },
      { addLinks: [{ taskId: other.id, type: 'related' }], expectedVersion: work.version },
    ])
      expect(await send(target, 'PATCH', path, { projectId: project.id, ...body }), JSON.stringify(body)).toMatchObject(
        {
          status: 400,
          body: { error: 'invalid_request' },
        },
      );
    expect(await current(work.id)).toEqual(work);
  });
});

describe('POST /api/tasks/:id/comments', () => {
  it('adds a comment once per retry key and marks the replayed response', async () => {
    const { id } = await task();
    const headers = { 'idempotency-key': key(), 'content-type': 'application/json' };
    const post = () =>
      target.fetch(
        new Request(`${ORIGIN}/api/tasks/${id}/comments`, {
          method: 'POST',
          headers,
          body: JSON.stringify({ projectId: project.id, text: 'Noted.' }),
        }),
      );
    const first = await post();
    expect(first.status).toBe(200);
    expect(first.headers.get('idempotent-replayed')).toBeNull();
    const body = await first.json();
    expect(body).toEqual({
      comment: {
        id: expect.any(String),
        author: WRITER.name,
        text: 'Noted.',
        createdAt: time.now(),
        pinned: false,
        test: null,
      },
    });
    const replay = await post();
    expect(replay.status).toBe(200);
    expect(replay.headers.get('idempotent-replayed')).toBe('true');
    expect(await replay.json()).toEqual(body);
    expect(await engine.listComments(project.id, id)).toHaveLength(1);
  });
});

describe('PATCH /api/tasks/:id acceptance evidence', () => {
  it('keeps interactive checkbox edits and requires evidence from API callers', async () => {
    const criterion = 'The link opens the guide.';
    const before = await task({ title: 'Show the guide', acceptance: `- [ ] ${criterion}` });
    const patch = { projectId: project.id, acceptance: `- [x] ${criterion}` };
    const path = `/api/tasks/${before.id}`;
    const person = {
      ...WRITER,
      id: 'writer-person',
      name: 'Alex',
      person: 'Alex',
      scopes: [...WRITER.scopes, SCOPES.decide],
    };
    const browser = api({ principal: person, engine });
    const app = api({ principal: { ...person, app: 'connected-app' }, engine });
    for (const caller of [target, app]) {
      expect(await send(caller, 'PATCH', path, patch)).toMatchObject({
        status: 409,
        body: { detail: expect.stringContaining(criterion) },
      });
    }
    expect(await send(browser, 'PATCH', path, patch)).toMatchObject({ status: 200 });
    expect(await send(browser, 'PATCH', path, { ...patch, acceptance: before.acceptance })).toMatchObject({
      status: 200,
    });
    expect(await engine.listComments(project.id, before.id)).toHaveLength(0);

    expect(
      await send(target, 'PATCH', path, {
        ...patch,
        checks: [{ criterion, evidence: 'Opened the link and saw the guide.' }],
      }),
    ).toMatchObject({ status: 200, body: { task: { acceptance: patch.acceptance } } });
    expect(await engine.listComments(project.id, before.id)).toMatchObject([
      { text: expect.stringContaining('Revised acceptance criteria') },
    ]);
  });
});

describe('POST /api/tasks/:id/close', () => {
  it('refuses each kind of delivery proof when the close is not done', async () => {
    const before = await task({ title: 'Show the guide', acceptance: 'The link opens the guide.' });
    const path = `/api/tasks/${before.id}/close`;
    const drop = { projectId: project.id, reason: 'Dropped.', resolution: 'wont-do' };
    for (const proof of [
      { commit: 'a1b2c3d' },
      { pullRequest: 'https://github.com/example/example/pull/1' },
      { link: 'https://example.com/evidence' },
      { checks: [{ criterion: 'The link opens the guide.', evidence: 'Opened the link.' }] },
    ]) {
      expect(await send(target, 'POST', path, { ...drop, ...proof })).toMatchObject({
        status: 400,
        body: { error: 'invalid_request' },
      });
    }
    expect(await current(before.id)).toEqual(before);
    expect(await send(target, 'POST', path, drop)).toMatchObject({
      status: 200,
      body: { task: { status: 'closed', resolution: 'wont-do' } },
    });
  });

  it('closes a task once per retry key, and refuses a second close', async () => {
    const { id } = await task({ title: 'Show the guide', acceptance: 'The link opens the guide.' });
    const headers = { 'idempotency-key': key() };
    const body = {
      projectId: project.id,
      reason: 'Done in a1b2c3d.',
      checks: [{ criterion: 'The link opens the guide.', evidence: 'Opened the link and saw the guide.' }],
    };
    const first = await send(target, 'POST', `/api/tasks/${id}/close`, body, headers);
    expect(first.status).toBe(200);
    expect(first.body.task).toMatchObject({
      id,
      status: 'closed',
      closeReason: 'Done in a1b2c3d.',
      resolution: 'done',
      proof: 'none',
      assignee: null,
    });
    expect(await send(target, 'POST', `/api/tasks/${id}/close`, body, headers)).toEqual(first);
    expect(await send(target, 'POST', `/api/tasks/${id}/close`, body)).toEqual({
      status: 409,
      body: { error: 'task_refused', detail: `${id} is already closed.` },
    });
  });

  it('records a link that shows the work as its proof', async () => {
    const { id } = await task();
    const link = 'https://docs.example.com/runbook';
    const closed = await send(target, 'POST', `/api/tasks/${id}/close`, {
      projectId: project.id,
      reason: 'Done.',
      link,
    });
    expect(closed.body.task).toMatchObject({ closeLink: link, proof: null });
  });

  it('closes a duplicate, and refuses a close the task state forbids', async () => {
    const original = await task({ title: 'Original' });
    const { id } = await task({ title: 'Copy' });
    const close = (taskId: string, body: Record<string, unknown>) =>
      send(target, 'POST', `/api/tasks/${taskId}/close`, { projectId: project.id, reason: 'Same.', ...body });
    expect(await close(id, { resolution: 'duplicate' })).toEqual({
      status: 400,
      body: {
        error: 'invalid_request',
        detail: 'duplicateOf (required with resolution duplicate: the task this one duplicates)',
      },
    });
    expect((await close(id, { resolution: 'duplicate', duplicateOf: original.id })).body.task).toMatchObject({
      resolution: 'duplicate',
      duplicateOf: original.id,
    });

    const held = await task();
    await engine.writeTask(
      project.id,
      held.id,
      { expectedVersion: 1, set: { assignee: AGENT.name, status: 'in_progress' } },
      AGENT,
    );
    expect(await close(held.id, {})).toEqual({
      status: 409,
      body: { error: 'task_refused', detail: `${held.id} is held by ${AGENT.name}, and only its holder closes it.` },
    });
    const gated = await task();
    const { created } = await engine.writeTask(
      project.id,
      gated.id,
      { expectedVersion: 1, requestApproval: { reason: 'Approve.' } },
      OWNER,
    );
    expect(await close(gated.id, {})).toEqual({
      status: 409,
      body: { error: 'task_refused', detail: `${gated.id} waits on approval ${created[0]!.id}. Approve it first.` },
    });
  });
});

it('assesses a Goal from sourced results for the agreed population and preserves earlier criteria', async () => {
  const path = `/api/areas/${project.id}/goals`;
  const criterion = {
    measure: 'Median repeat-meal logging time',
    population: 'Pilot participants',
    unit: 'seconds',
    comparison: 'lt',
    target: 30,
  };
  const body = { title: 'Make repeat meals faster to log', criterion };
  const created = await send(target, 'POST', path, body);
  expect(created.status).toBe(201);
  const { goal } = created.body as { goal: Goal };
  expect(goal).toMatchObject({ version: 1, criterionVersion: 1, attainment: 'unassessed', latestObservation: null });
  const detail = `${path}/${goal.id}`;
  const reviewArea = { area: project.id };
  const observations = `${detail}/observations`;
  const measured = {
    criterionVersion: 1,
    population: criterion.population,
    unit: criterion.unit,
    source: 'https://example.com/pilot/results',
    observedAt: '2026-11-05T12:00:00.000Z',
  };

  const first = { ...measured, version: 1, value: 34 };
  const headers = { 'idempotency-key': 'goal-observation-one' };
  const simultaneous = await Promise.all([
    send(target, 'POST', observations, first, headers),
    send(target, 'POST', observations, first, headers),
  ]);
  for (const result of simultaneous) {
    expect(result).toMatchObject({
      status: 201,
      body: { goal: { version: 2, attainment: 'missed', latestObservation: { value: 34, actor: WRITER.name } } },
    });
  }
  expect((await send(target, 'POST', observations, { ...first, value: 28 })).status).toBe(409);
  expect(
    (await send(target, 'POST', observations, { ...first, version: 2, population: 'Different participants' })).status,
  ).toBe(400);
  expect((await send(target, 'POST', observations, { ...first, value: 28 }, headers)).status).toBe(409);

  const delivered = await task({ title: 'Finish implementation' });
  await engine.writeTask(
    project.id,
    delivered.id,
    { expectedVersion: delivered.version, close: { reason: 'Done.', resolution: 'done' } },
    OWNER,
  );
  expect((await get(target, detail)).body).toMatchObject({ goal: { attainment: 'missed' } });

  const newer = '2026-11-06T11:00:00.000Z';
  await read(target, 'observe_goal', {
    area: project.id,
    goal: goal.id,
    version: 2,
    criterion_version: 1,
    value: 26,
    population: criterion.population,
    unit: criterion.unit,
    source: 'https://example.com/pilot/follow-up',
    observed_at: newer,
  });
  expect((await get(target, detail)).body).toMatchObject({
    goal: { version: 3, attainment: 'met', latestObservation: { value: 26 } },
  });
  expect((await send(target, 'POST', observations, first, headers)).body).toMatchObject({
    goal: { version: 2, attainment: 'missed' },
  });

  expect(await read(target, 'list_maintenance_reviews', reviewArea)).toEqual({ reviews: [], next: null });
  const goalRevision = { version: 3, criterion: { ...criterion, target: 25 } };
  const revisionHeaders = { 'idempotency-key': 'change-criterion-once' };
  expect((await send(target, 'PATCH', detail, goalRevision, revisionHeaders)).body).toMatchObject({
    goal: { version: 4, criterionVersion: 2, attainment: 'unassessed', latestObservation: null },
  });
  expect((await send(target, 'PATCH', detail, goalRevision, revisionHeaders)).status).toBe(200);
  const beforeReconnect = await read<{ reviews: { id: number }[] }>(target, 'list_maintenance_reviews', reviewArea);
  expect(beforeReconnect).toMatchObject({
    reviews: [{ kind: 'goal', goalId: goal.id, by: WRITER.name, revision: 4, criterionVersion: 2 }],
    next: null,
  });
  const history = await read(target, 'get_goal', { area: project.id, goal: goal.id, history: true, limit: 3 });
  expect(history).toMatchObject({
    history: [
      { kind: 'criterion', criterionVersion: 2, criterion: { target: 25 } },
      { kind: 'observation', observation: { value: 26, criterionVersion: 1, population: 'Pilot participants' } },
      { kind: 'observation', observation: { value: 34, criterionVersion: 1 } },
    ],
    next: 2,
  });
  expect((await get(target, `${detail}?before=2`)).body).toMatchObject({
    history: [{ kind: 'criterion', criterionVersion: 1, criterion: { target: 30 } }],
  });

  const outside = api({ principal: granted({}), engine });
  expect((await get(outside, detail)).status).toBe(404);
  const reader = api({ principal: granted({ [project.id]: 'read' }), engine });
  expect((await send(reader, 'PATCH', detail, { version: 4, title: 'No write grant' })).status).toBe(403);

  expect((await send(target, 'PATCH', detail, { version: 4, criterion: { ...criterion, target: 24 } })).status).toBe(
    200,
  );
  const newerReview = await read<{ reviews: { id: number }[] }>(target, 'list_maintenance_reviews', reviewArea);
  const followUp = await read<{ taskId: string }>(target, 'resolve_maintenance_review', {
    ...reviewArea,
    review: newerReview.reviews[0]!.id,
    outcome: 'follow_up',
    reason: 'Review the revised pilot plan.',
  });
  expect(await current(followUp.taskId)).toMatchObject({ ready: true, assignee: null });
  await engine.writeTask(
    project.id,
    followUp.taskId,
    { expectedVersion: (await current(followUp.taskId)).version, set: { assignee: WRITER.name } },
    OWNER,
  );
  await read(target, 'comment_on_task', { task: followUp.taskId, text: 'The pilot still uses the same cohort.' });

  const beforeRevision = await engine.latestChange();
  expect((await send(target, 'PATCH', detail, { version: 5, criterion: { ...criterion, target: 23 } })).status).toBe(
    200,
  );
  const reconnected = api({ principal: WRITER, now: time.now, engine });
  expect((await reconnected.engine.listChanges({ after: beforeRevision, limit: 10 })).events).toMatchObject([
    { taskId: followUp.taskId, kind: 'updated', changes: { ready: false } },
  ]);
  expect(await read(reconnected, 'list_maintenance_reviews', reviewArea)).toMatchObject({
    reviews: [{ kind: 'goal', goalId: goal.id, by: WRITER.name, revision: 6, criterionVersion: 4 }],
    next: null,
  });
  expect(
    (
      await callTool(reconnected, 'resolve_maintenance_review', {
        ...reviewArea,
        review: beforeReconnect.reviews[0]!.id,
        outcome: 'follow_up',
        reason: 'Review the superseded target.',
      })
    ).refused,
  ).toContain('no current maintenance review');
  expect(
    (await reconnected.engine.listBoard(project.id, { statuses: ['open'], ready: true })).some(
      (row) => row.id === followUp.taskId,
    ),
  ).toBe(false);
  expect((await callTool(reconnected, 'claim_task', { task: followUp.taskId })).refused).toContain('was replaced');
  expect(await current(followUp.taskId)).toMatchObject({ ready: false, status: 'open', assignee: WRITER.name });
  expect(await engine.listComments(project.id, followUp.taskId)).toMatchObject([
    { text: 'The pilot still uses the same cohort.' },
  ]);
});
