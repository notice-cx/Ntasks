// Where a closed task's change is: a close with a commit or a pull request
// starts it at built, and a repository's signal moves it to merged and live,
// over MCP (close_task, report_delivery, list_tasks) and HTTP (POST
// /api/delivery, PATCH /api/tasks/projects).
import type { Area, Task, TaskDelivery, TaskEngine } from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { clock, newProject, OWNER } from '../engine/helpers.ts';
import { api, get, granted, read, refusal, send, write, WRITER, type TestApi } from './helpers.ts';

const time = clock('2026-11-07T12:00:00.000Z');
const OWNER_SENDER: Principal = Object.freeze({
  id: 'principal-owner',
  name: 'owner',
  scopes: [SCOPES.read, SCOPES.write, SCOPES.manage],
  areas: 'all',
});

let target: TestApi;
let engine: TaskEngine;

beforeAll(() => {
  target = api({ principal: WRITER, now: time.now });
  engine = target.engine;
});

const key = () => `key-${crypto.randomUUID()}`;

async function closedWith(project: Area, shipped: Record<string, string | boolean>): Promise<string> {
  const { task } = await engine.createTask(project.id, { title: 'Ship it' }, OWNER);
  await write(target, 'close_task', {
    project: project.id,
    task: task.id,
    reason: 'Shipped.',
    ...shipped,
    idempotency_key: key(),
  });
  return task.id;
}

async function deliveryOf(project: Area, id: string): Promise<TaskDelivery | undefined> {
  const { task } = await read<{ task: { delivery?: TaskDelivery } }>(target, 'get_task', {
    project: project.id,
    task: id,
  });
  return task.delivery;
}

async function signal(sender: TestApi, body: Record<string, unknown>) {
  return send(sender, 'POST', '/api/delivery', body);
}

async function deployingProject(): Promise<Area> {
  const project = await newProject(engine);
  return engine.updateArea(project.id, { deploys: true });
}

describe('a closed task’s delivery', () => {
  it('goes from built to merged with its merge commit, then live, and a repeated signal moves nothing', async () => {
    const project = await deployingProject();
    const id = await closedWith(project, {
      commit: 'ABC1234DEF',
      pr: 'https://github.com/Example/App/pull/12/files#diff',
    });
    expect(await deliveryOf(project, id)).toEqual({
      stage: 'built',
      commit: 'abc1234def',
      pullRequest: 'https://github.com/example/app/pull/12',
      mergeCommit: null,
      repository: null,
      builtAt: time.now(),
      mergedAt: null,
      liveAt: null,
    });

    time.advance(5);
    const merge = 'feedbeef0123456789abcdef0123456789abcdef';
    const merged = { repository: 'example/app', stage: 'merged', pullRequests: ['12'], commits: [merge] };
    expect(await signal(target, merged)).toEqual({ status: 200, body: { moved: [{ id, stage: 'merged' }] } });
    expect(await deliveryOf(project, id)).toMatchObject({
      stage: 'merged',
      mergeCommit: merge,
      repository: 'example/app',
      mergedAt: time.now(),
    });
    const version = (await engine.getTask(project.id, id))!.version;
    expect(await signal(target, merged)).toEqual({ status: 200, body: { moved: [] } });
    expect((await engine.getTask(project.id, id))!.version).toBe(version);

    time.advance(5);
    // A deploy names the merge commit, here by a prefix of it.
    const live = await write(target, 'report_delivery', {
      repository: 'example/app',
      stage: 'live',
      commits: [merge.slice(0, 9)],
    });
    expect(live).toEqual({ moved: [{ id, stage: 'live' }] });
    expect(await deliveryOf(project, id)).toMatchObject({ stage: 'live', liveAt: time.now(), mergeCommit: merge });
    // A merge signal after it goes live never moves it back.
    expect(await signal(target, merged)).toEqual({ status: 200, body: { moved: [] } });
    expect((await deliveryOf(project, id))?.stage).toBe('live');

    const { changes } = await read<{ changes: { fields: { delivery?: { new: { stage: string } } } }[] }>(
      target,
      'get_task_history',
      { project: project.id, task: id },
    );
    expect(changes.flatMap((change) => change.fields.delivery?.new.stage ?? [])).toEqual(['live', 'merged', 'built']);
  });

  it('completes a merge reported without its merge commit once a later merge names one', async () => {
    const project = await deployingProject();
    const id = await closedWith(project, { commit: 'c0ffee1234', pr: 'https://github.com/example/app/pull/21' });
    // An agent reports the merge by its pull request alone, before GitHub's own word.
    time.advance(5);
    const reported = await write(target, 'report_delivery', {
      repository: 'example/app',
      stage: 'merged',
      pull_requests: [21],
    });
    expect(reported).toEqual({ moved: [{ id, stage: 'merged' }] });
    const reportedAt = time.now();
    expect(await deliveryOf(project, id)).toMatchObject({ stage: 'merged', mergeCommit: null, mergedAt: reportedAt });

    time.advance(5);
    const merge = 'abad1dea0123456789abcdef0123456789abcdef';
    const merged = { repository: 'example/app', stage: 'merged', pullRequests: ['21'], commits: [merge] };
    expect(await signal(target, merged)).toEqual({ status: 200, body: { moved: [{ id, stage: 'merged' }] } });
    // It keeps the earlier of the two merge times.
    expect(await deliveryOf(project, id)).toMatchObject({
      stage: 'merged',
      mergeCommit: merge,
      repository: 'example/app',
      mergedAt: reportedAt,
    });
    expect(await signal(target, merged)).toEqual({ status: 200, body: { moved: [] } });

    // The deploy of the merge commit now names the task.
    const live = await signal(target, { repository: 'example/app', stage: 'live', commits: [merge] });
    expect(live.body).toEqual({ moved: [{ id, stage: 'live' }] });
  });

  it('matches a commit the task closed with when the signal names a longer one', async () => {
    const project = await deployingProject();
    const id = await closedWith(project, { commit: '0badc0de' });
    const reply = await signal(target, {
      repository: 'example/app',
      stage: 'live',
      commits: ['0badc0de99887766554433221100ffeeddccbbaa'],
    });
    expect(reply.body).toEqual({ moved: [{ id, stage: 'live' }] });
    // It went live with no merge reported.
    expect(await deliveryOf(project, id)).toMatchObject({ stage: 'live', mergedAt: null, mergeCommit: null });
  });

  it('starts from the commit and pull request its holder recorded when the close names none', async () => {
    const project = await newProject(engine);
    const { task } = await engine.createTask(project.id, { title: 'Ship it' }, OWNER);
    const pr = 'https://github.com/example/app/pull/9';
    await write(target, 'claim_task', {
      project: project.id,
      task: task.id,
      pr,
      commit: 'ABCDEF1',
      idempotency_key: key(),
    });
    const closed = await write(target, 'close_task', {
      project: project.id,
      task: task.id,
      reason: 'Shipped.',
      idempotency_key: key(),
    });
    // The close's answer shows where the change is.
    expect(closed).toMatchObject({ status: 'closed', delivery: { stage: 'built' } });
    expect(await deliveryOf(project, task.id)).toMatchObject({ stage: 'built', commit: 'abcdef1', pullRequest: pr });
  });

  it('stops a task of a project that does not deploy at merged', async () => {
    const project = await newProject(engine);
    const id = await closedWith(project, { pr: 'https://git.example.com/app/merge_requests/3' });
    const live = {
      repository: 'example/app',
      stage: 'live',
      pullRequests: ['https://git.example.com/app/merge_requests/3'],
    };
    expect((await signal(target, live)).body).toEqual({ moved: [{ id, stage: 'merged' }] });
    expect((await signal(target, live)).body).toEqual({ moved: [] });
    expect(await deliveryOf(project, id)).toMatchObject({ stage: 'merged', liveAt: null });
  });

  it('moves nothing in a project the sender may only read', async () => {
    const project = await newProject(engine);
    const id = await closedWith(project, { commit: '1234567' });
    const merged = { repository: 'example/app', stage: 'merged', commits: ['1234567'] };
    const reader = api({ principal: granted({ [project.id]: 'read' }), engine, now: time.now });
    expect(await signal(reader, merged)).toEqual({ status: 200, body: { moved: [] } });
    expect((await deliveryOf(project, id))?.stage).toBe('built');
    const writer = api({ principal: granted({ [project.id]: 'write' }), engine, now: time.now });
    expect((await signal(writer, merged)).body).toEqual({ moved: [{ id, stage: 'merged' }] });
  });

  it('moves tasks named by id, with no repository, when their change went live where no signal reports it', async () => {
    const project = await deployingProject();
    const id = await closedWith(project, { commit: 'c0ffee1' });
    const other = await closedWith(project, { commit: 'c0ffee2' });
    time.advance(5);
    expect(await signal(target, { stage: 'live', tasks: [id] })).toEqual({
      status: 200,
      body: { moved: [{ id, stage: 'live' }] },
    });
    expect(await deliveryOf(project, id)).toMatchObject({ stage: 'live', liveAt: time.now(), commit: 'c0ffee1' });
    expect((await deliveryOf(project, other))?.stage).toBe('built');
    const { changes } = await read<{ changes: { actor: string; fields: { delivery?: unknown } }[] }>(
      target,
      'get_task_history',
      { project: project.id, task: id },
    );
    expect(changes[0]).toMatchObject({ actor: WRITER.name, fields: { delivery: expect.anything() } });

    expect(await write(target, 'report_delivery', { stage: 'live', tasks: [other] })).toEqual({
      moved: [{ id: other, stage: 'live' }],
    });
    // A signal naming commits still needs the repository they are in.
    expect((await signal(target, { stage: 'live', commits: ['c0ffee2'] })).status).toBe(400);

    const readOnly = await deployingProject();
    const kept = await closedWith(readOnly, { commit: 'c0ffee3' });
    const reader = api({ principal: granted({ [readOnly.id]: 'read' }), engine, now: time.now });
    expect((await signal(reader, { stage: 'live', tasks: [kept] })).body).toEqual({ moved: [] });
    expect((await deliveryOf(readOnly, kept))?.stage).toBe('built');
  });

  it('finds a task moved to another project by the id it had before the move', async () => {
    const [from, to] = [await deployingProject(), await deployingProject()];
    const before = await closedWith(from, { commit: 'c0ffee4' });
    const { moved } = await write<{ moved: Record<string, string> }>(target, 'move_tasks', {
      task: before,
      project: to.key,
    });
    const after = moved[before]!;
    expect((await signal(target, { stage: 'live', tasks: [before] })).body).toEqual({
      moved: [{ id: after, stage: 'live' }],
    });
    expect((await deliveryOf(to, after))?.stage).toBe('live');
  });

  it('is cleared by a reopen and kept in history, and a close without a commit or pull request has none', async () => {
    const project = await newProject(engine);
    const id = await closedWith(project, { commit: 'aaaaaaa' });
    await write(target, 'update_task', { project: project.id, task: id, status: 'open', idempotency_key: key() });
    expect(await deliveryOf(project, id)).toBeUndefined();
    const closed = await write(target, 'close_task', {
      project: project.id,
      task: id,
      reason: 'Again.',
      idempotency_key: key(),
    });
    expect(closed).not.toHaveProperty('delivery');
    expect(await deliveryOf(project, id)).toBeUndefined();
    const events = await engine.listHistory(project.id, id, { limit: 10 });
    expect(events.map((event) => event.changes.delivery).filter((delivery) => delivery !== undefined)).toEqual([
      null,
      expect.objectContaining({ stage: 'built', commit: 'aaaaaaa' }),
    ]);
  });
});

describe('a close whose commit is not pushed', () => {
  it('starts at committed, moves on by each later signal, and never back', async () => {
    const project = await deployingProject();
    const commit = 'e000001aaaa';
    const id = await closedWith(project, { commit, pushed: false });
    const unpushed = {
      stage: 'committed',
      commit,
      pullRequest: null,
      mergeCommit: null,
      repository: null,
      builtAt: time.now(),
      mergedAt: null,
      liveAt: null,
    };
    expect(await deliveryOf(project, id)).toEqual(unpushed);

    time.advance(5);
    const pushedAt = time.now();
    const pushed = { repository: 'example/app', stage: 'built', commits: [commit], pull_requests: [51] };
    expect(await write(target, 'report_delivery', pushed)).toEqual({ moved: [{ id, stage: 'built' }] });
    const pullRequest = 'https://github.com/example/app/pull/51';
    const built = { ...unpushed, stage: 'built', pullRequest, builtAt: pushedAt };
    expect(await deliveryOf(project, id)).toEqual(built);
    expect(await write(target, 'report_delivery', pushed)).toEqual({ moved: [] });

    time.advance(5);
    const merge = 'e000002bbbb';
    const merged = { repository: 'example/app', stage: 'merged', pullRequests: [51], commits: [merge] };
    expect((await signal(target, merged)).body).toEqual({ moved: [{ id, stage: 'merged' }] });
    expect(await write(target, 'report_delivery', pushed)).toEqual({ moved: [] });
    expect(await deliveryOf(project, id)).toMatchObject({ stage: 'merged', builtAt: pushedAt, mergeCommit: merge });

    const events = await engine.listHistory(project.id, id, { limit: 10 });
    expect(events.flatMap((event) => (event.changes.delivery as TaskDelivery | undefined)?.stage ?? [])).toEqual([
      'merged',
      'built',
      'committed',
    ]);
  });

  it('goes straight to the stage a signal names, and is found by task id when a rebase renamed the commit', async () => {
    const project = await deployingProject();
    const commit = 'e000003cccc';
    const first = await closedWith(project, { commit, pushed: false });
    const live = { repository: 'example/app', stage: 'live', commits: [commit] };
    expect((await signal(target, live)).body).toEqual({ moved: [{ id: first, stage: 'live' }] });
    const renamed = await closedWith(project, { commit: 'e000004dddd', pushed: false });
    const named = await write(target, 'report_delivery', { stage: 'built', tasks: [renamed] });
    expect(named).toEqual({ moved: [{ id: renamed, stage: 'built' }] });

    // The one commit named beside the task, however often, is what its pull request will show.
    const rebased = await closedWith(project, { commit: 'e00000aaaaa', pushed: false });
    const replaced = {
      repository: 'example/app',
      stage: 'built',
      tasks: [rebased],
      commits: ['e00000bbbbb', 'e00000bbbbb'],
    };
    expect(await write(target, 'report_delivery', replaced)).toEqual({ moved: [{ id: rebased, stage: 'built' }] });
    expect(await deliveryOf(project, rebased)).toMatchObject({ stage: 'built', commit: 'e00000bbbbb' });
  });

  it('takes the commit its holder recorded, without the pull request, and a reopen clears it', async () => {
    const project = await newProject(engine);
    const { task } = await engine.createTask(project.id, { title: 'Follow up' }, OWNER);
    const named = { project: project.id, task: task.id };
    const pr = 'https://github.com/example/app/pull/52';
    await write(target, 'claim_task', { ...named, pr, commit: 'e000005', idempotency_key: key() });
    await write(target, 'close_task', { ...named, reason: 'Done here.', pushed: false, idempotency_key: key() });
    expect(await deliveryOf(project, task.id)).toMatchObject({
      stage: 'committed',
      commit: 'e000005',
      pullRequest: null,
    });
    await write(target, 'update_task', { ...named, status: 'open', idempotency_key: key() });
    expect(await deliveryOf(project, task.id)).toBeUndefined();
  });

  it('is filed so by create_task, and shown as not pushed to work under the same epic', async () => {
    const project = await newProject(engine);
    const { task: epic } = await engine.createTask(project.id, { title: 'Ship pages', type: 'epic' }, OWNER);
    const under = { project: project.id, parent: epic.id };
    const done = { evidence: 'Added it.', commit: 'e000006', pushed: false };
    const filed = await write<{ id: string }>(target, 'create_task', {
      ...under,
      title: 'Add the page',
      done,
      idempotency_key: key(),
    });
    expect(await deliveryOf(project, filed.id)).toMatchObject({ stage: 'committed', commit: 'e000006' });
    const { task: next } = await engine.createTask(project.id, { title: 'Link it', parentId: epic.id }, OWNER);
    const { parent } = await read<{ parent: { closed: unknown[] } }>(target, 'get_task', {
      project: project.id,
      task: next.id,
    });
    expect(JSON.stringify(parent)).toContain('"commit":"e000006","pushed":false');
  });

  it('refuses pushed: false without a commit, with a pull request or on a close that ships nothing', async () => {
    const project = await newProject(engine);
    const { task } = await engine.createTask(project.id, { title: 'Ship it' }, OWNER);
    const close = { project: project.id, task: task.id, reason: 'Done here.', pushed: false };
    for (const [args, why] of [
      [{}, /name it in commit/u],
      [{ commit: 'e000007', pr: 'https://github.com/example/app/pull/53' }, /shows pushed work/u],
      [{ commit: 'e000007', resolution: 'wont-do' }, /go with resolution done/u],
      [{ commit: 'e000007', pushed: 'no' }, /pushed \(false when/u],
    ] as const)
      expect(await refusal(target, 'close_task', { ...close, ...args, idempotency_key: key() })).toMatch(why);
  });
});

describe('list_tasks by stage', () => {
  it('counts the closed tasks at each stage as the tasks it lists', async () => {
    const project = await newProject(engine);
    const built = [await closedWith(project, { commit: 'b000001' }), await closedWith(project, { commit: 'b000002' })];
    const merged = await closedWith(project, { commit: 'c000003' });
    const committed = await closedWith(project, { commit: 'd000004', pushed: false });
    await closedWith(project, {});
    await engine.createTask(project.id, { title: 'Still open' }, OWNER);
    await signal(target, { repository: 'example/app', stage: 'merged', commits: ['c000003'] });

    type Listed = {
      total: number;
      stages: Record<string, number>;
      tasks: { id: string; delivery?: { stage: string } }[];
    };
    const closed = await read<Listed>(target, 'list_tasks', { project: project.id, status: ['closed'] });
    const counted = (stage: string) => closed.tasks.filter((task) => task.delivery?.stage === stage).length;
    const none = { committed: 0, built: 0, merged: 0, live: 0 };
    expect(closed.stages).toEqual({
      committed: counted('committed'),
      built: counted('built'),
      merged: counted('merged'),
      live: counted('live'),
    });
    expect(closed.stages).toEqual({ ...none, committed: 1, built: 2, merged: 1 });

    const waiting = await read<Listed>(target, 'list_tasks', { project: project.id, stage: 'built' });
    expect(waiting.tasks.map((task) => task.id).sort()).toEqual([...built].sort());
    expect(waiting.stages).toEqual({ ...none, built: 2 });
    const unpushed = await read<Listed>(target, 'list_tasks', { project: project.id, stage: 'committed' });
    expect(unpushed.tasks.map((task) => task.id)).toEqual([committed]);
    expect(unpushed.stages).toEqual({ ...none, committed: 1 });
    expect((await read<Listed>(target, 'list_tasks', { stage: 'merged' })).tasks.map((task) => task.id)).toContain(
      merged,
    );
    // The board reads the same tasks over HTTP.
    const board = await get(target, `/api/tasks?project=${project.id}&stage=built`);
    expect((board.body.tasks as Task[]).map((task) => task.id).sort()).toEqual([...built].sort());
    const both = await get(target, `/api/tasks?project=${project.id}&stage=committed,built`);
    expect((both.body.tasks as Task[]).map((task) => task.id).sort()).toEqual([committed, ...built].sort());
  });
});

describe('a project’s deploy setting', () => {
  it('is set by a workspace owner and refused to anyone else', async () => {
    const project = await newProject(engine);
    const body = { projectId: project.id, deploys: true };
    expect((await send(target, 'PATCH', '/api/tasks/projects', body)).status).toBe(403);
    const owner = api({ principal: OWNER_SENDER, engine, now: time.now });
    expect(await send(owner, 'PATCH', '/api/tasks/projects', body)).toMatchObject({
      status: 200,
      body: { project: { projectId: project.id, deploys: true } },
    });
    const { projects } = (await get(target, '/api/tasks/projects')).body as { projects: Record<string, unknown>[] };
    expect(projects.find((listed) => listed.projectId === project.id)).toMatchObject({ deploys: true });
  });
});

describe('a repository whose merges go live', () => {
  /** A repository no other test names. */
  const newRepository = () => `example/tool-${crypto.randomUUID().slice(0, 8)}`;
  const pullIn = (repository: string, number: number) => `https://github.com/${repository}/pull/${number}`;
  const owner = () => api({ principal: OWNER_SENDER, engine, now: time.now });
  const setting = (sender: TestApi, repository: string, mergesLive: boolean) =>
    send(sender, 'PATCH', '/api/tasks/repositories', { repository, mergesLive });

  it('moves a merged pull request there to live in a project that deploys, and one in another repository still waits for its deploy', async () => {
    const project = await deployingProject();
    const [tool, site] = [newRepository(), newRepository()];
    // A first merge shows the repository, whose setting starts off.
    const first = await closedWith(project, { pr: pullIn(tool, 1) });
    expect((await signal(target, { repository: tool, stage: 'merged', pullRequests: ['1'] })).body).toEqual({
      moved: [{ id: first, stage: 'merged' }],
    });
    expect((await setting(owner(), tool, true)).status).toBe(200);

    const fromTool = await closedWith(project, { pr: pullIn(tool, 2) });
    const fromSite = await closedWith(project, { pr: pullIn(site, 3) });
    time.advance(5);
    const toolMerge = '1a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d';
    expect(
      (await signal(target, { repository: tool, stage: 'merged', pullRequests: ['2'], commits: [toolMerge] })).body,
    ).toEqual({ moved: [{ id: fromTool, stage: 'live' }] });
    expect(await deliveryOf(project, fromTool)).toMatchObject({
      stage: 'live',
      mergeCommit: toolMerge,
      repository: tool,
      mergedAt: time.now(),
      liveAt: time.now(),
    });
    expect((await signal(target, { repository: site, stage: 'merged', pullRequests: ['3'] })).body).toEqual({
      moved: [{ id: fromSite, stage: 'merged' }],
    });
    expect(await deliveryOf(project, fromSite)).toMatchObject({ stage: 'merged', liveAt: null });
  });

  it('moves the repository’s tasks at merged to live, at their merge, when an owner turns it on', async () => {
    const project = await deployingProject();
    const [tool, other] = [newRepository(), newRepository()];
    const recorded = await closedWith(project, { pr: pullIn(tool, 1) });
    await signal(target, { repository: tool, stage: 'merged', pullRequests: ['1'] });
    const mergedAt = time.now();
    // A signal that names no repository leaves the task's repository to its pull request.
    const byPullRequest = await closedWith(project, { pr: pullIn(tool, 2) });
    await engine.reportDelivery([project.id], { stage: 'merged', pullRequests: [pullIn(tool, 2)], commits: [] }, OWNER);
    expect(await deliveryOf(project, byPullRequest)).toMatchObject({ stage: 'merged', repository: null });
    const built = await closedWith(project, { pr: pullIn(tool, 3) });
    const elsewhere = await closedWith(project, { pr: pullIn(other, 4) });
    await signal(target, { repository: other, stage: 'merged', pullRequests: ['4'] });
    time.advance(5);

    expect((await setting(target, tool, true)).status).toBe(403);
    expect((await setting(owner(), newRepository(), true)).status).toBe(404);
    const turned = await setting(owner(), tool, true);
    expect(turned.status).toBe(200);
    expect(turned.body.repository).toEqual({ repository: tool, mergesLive: true });
    expect(turned.body.moved).toEqual([recorded, byPullRequest].sort().map((id) => ({ id, stage: 'live' })));
    expect(await deliveryOf(project, recorded)).toMatchObject({ stage: 'live', mergedAt, liveAt: mergedAt });
    expect((await deliveryOf(project, byPullRequest))?.stage).toBe('live');
    expect((await deliveryOf(project, built))?.stage).toBe('built');
    expect((await deliveryOf(project, elsewhere))?.stage).toBe('merged');
    const [moved] = await engine.listHistory(project.id, recorded, { limit: 1 });
    expect(moved).toMatchObject({ actor: 'owner', changes: { delivery: expect.objectContaining({ stage: 'live' }) } });

    const { repositories } = (await get(owner(), '/api/tasks/repositories')).body as {
      repositories: { repository: string; mergesLive: boolean }[];
    };
    expect(repositories.filter((listed) => [tool, other].includes(listed.repository))).toEqual(
      [
        { repository: tool, mergesLive: true },
        { repository: other, mergesLive: false },
      ].sort((a, b) => a.repository.localeCompare(b.repository)),
    );
  });
});

describe('the repositories an Area ships from', () => {
  const pullIn = (repository: string, number: number) => `https://github.com/${repository}/pull/${number}`;
  const reading = (access: readonly Area[]) =>
    api({
      principal: granted(Object.fromEntries(access.map((area) => [area.id, 'read' as const]))),
      engine,
      now: time.now,
    });
  const shippedFrom = (sender: TestApi, area: Area) => get(sender, `/api/areas/${area.id}/repositories`);

  it('are listed once each, by name, to a caller who may only read that Area', async () => {
    const area = await newProject(engine);
    const other = await newProject(engine);
    const merge = async (project: Area, number: number, repository: string) => {
      await closedWith(project, { pr: pullIn(repository, number) });
      await signal(target, { repository, stage: 'merged', pullRequests: [String(number)] });
    };
    await merge(area, 1, 'example/web-shipped');
    await merge(area, 2, 'example/web-shipped');
    await merge(other, 3, 'example/elsewhere');
    // A signal that names no repository leaves it to the pull request; a change not merged yet ships from nowhere.
    await closedWith(area, { pr: pullIn('example/api-shipped', 4) });
    await engine.reportDelivery(
      [area.id],
      { stage: 'merged', pullRequests: [pullIn('example/api-shipped', 4)], commits: [] },
      OWNER,
    );
    await closedWith(area, { pr: pullIn('example/unmerged', 5) });

    expect(await shippedFrom(reading([area]), area)).toMatchObject({
      status: 200,
      body: { repositories: [{ repository: 'example/api-shipped' }, { repository: 'example/web-shipped' }] },
    });
  });

  it('are an empty list for an Area that shipped nothing, and not found for one the caller cannot read', async () => {
    const [area, closed] = [await newProject(engine), await newProject(engine)];
    await closedWith(closed, { pr: pullIn('example/private', 6) });
    await signal(target, { repository: 'example/private', stage: 'merged', pullRequests: ['6'] });
    const reader = reading([area]);
    expect(await shippedFrom(reader, area)).toMatchObject({ status: 200, body: { repositories: [] } });
    const refused = await shippedFrom(reader, closed);
    expect(refused.status).toBe(404);
    expect(JSON.stringify(refused.body)).not.toContain('example/private');
  });
});

describe('a close that ships no code', () => {
  type Built = { tasks: { id: string }[] };
  const waitingIn = async (project: Area) =>
    (await read<Built>(target, 'list_tasks', { project: project.id, stage: 'built' })).tasks.map((task) => task.id);

  it('starts no delivery when it names only a link, whatever its work details name', async () => {
    const project = await deployingProject();
    const { task } = await engine.createTask(project.id, { title: 'Pick a name' }, OWNER);
    await write(target, 'claim_task', {
      project: project.id,
      task: task.id,
      pr: 'https://github.com/example/app/pull/40',
      commit: 'abc1234',
      idempotency_key: key(),
    });
    await write(target, 'close_task', {
      project: project.id,
      task: task.id,
      reason: 'Chosen; the notes say why.',
      link: 'https://example.com/notes/naming',
      idempotency_key: key(),
    });
    expect(await deliveryOf(project, task.id)).toBeUndefined();
    expect(await waitingIn(project)).not.toContain(task.id);
  });

  it('starts no delivery for a decision, and keeps a pull request it names as its link', async () => {
    const project = await deployingProject();
    const { task } = await engine.createTask(project.id, { title: 'Choose the database', type: 'decision' }, OWNER);
    const pr = 'https://github.com/example/app/pull/41';
    await write(target, 'close_task', {
      project: project.id,
      task: task.id,
      reason: 'D1, as the pull request records.',
      pr,
      commit: 'abc1235',
      idempotency_key: key(),
    });
    const { task: closed } = await read<{ task: { delivery?: unknown; closeLink: string | null } }>(
      target,
      'get_task',
      { project: project.id, task: task.id },
    );
    expect(closed.delivery).toBeUndefined();
    expect(closed.closeLink).toBe(pr);
    expect(await waitingIn(project)).not.toContain(task.id);
  });

  it('files a decision as done with no delivery', async () => {
    const project = await deployingProject();
    const filed = await write<{ id: string }>(target, 'create_task', {
      project: project.id,
      title: 'Keep the free plan',
      type: 'decision',
      done: { evidence: 'Decided in review.', commit: 'abc1236' },
      idempotency_key: key(),
    });
    expect(await deliveryOf(project, filed.id)).toBeUndefined();
    expect(await waitingIn(project)).not.toContain(filed.id);
  });
});
