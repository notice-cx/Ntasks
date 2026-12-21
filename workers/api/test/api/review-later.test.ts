// Review later: a person sets a request aside until a time for themselves
// alone. Their board, task page and home page say until when; another
// person's reads, and the task itself, stay as they were. It comes back at
// its time, its due time, or once its proposal changes or its priority
// rises, and an answered request never comes back.
import { type Area, type Task, type TaskEngine } from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { clock, newProject, OWNER } from '../engine/helpers.ts';
import { api, get, send, WRITER, type TestApi } from './helpers.ts';

/** Two people who both review the workspace's requests. */
const person = (name: string): Principal =>
  Object.freeze({
    kind: 'person',
    id: `person:${name}`,
    name,
    scopes: [SCOPES.read, SCOPES.write, SCOPES.decide],
    areas: 'all',
    person: name,
  });

// Late in the evening, so a time the next morning is across a date change.
const time = clock('2026-11-06T22:00:00.000Z');
const MORNING = '2026-11-07T09:00:00.000Z';
let alex: TestApi;
let sam: TestApi;
let engine: TaskEngine;
let project: Area;

beforeAll(async () => {
  alex = api({ principal: person('alex'), now: time.now });
  engine = alex.engine;
  sam = api({ principal: person('sam'), engine, now: time.now });
  project = await newProject(engine);
});

async function request(input: Partial<Parameters<TaskEngine['createTask']>[1]> = {}): Promise<Task> {
  return (await engine.createTask(project.id, { title: 'Approve the spend', labels: ['human'], ...input }, OWNER)).task;
}

const later = (target: TestApi, task: Task, at: string | null) =>
  send(target, 'POST', `/api/tasks/${task.id}/review-later`, { projectId: project.id, at });

/** What each read tells this person about the task: the board's, the task page's and the home page's. */
async function seenBy(target: TestApi, task: Task) {
  const board = await get(target, `/api/tasks?project=${project.id}`);
  const page = await get(target, `/api/tasks/${task.id}?project=${project.id}`);
  const home = await get(target, '/api/home');
  const ask = (home.body.asks as { taskId: string; reviewLater: string | null }[]).find(
    (entry) => entry.taskId === task.id,
  );
  return {
    board: (board.body.reviewLater as Record<string, string>)[task.id] ?? null,
    page: page.body.reviewLater,
    home: ask?.reviewLater ?? null,
    asked: ask !== undefined,
  };
}

describe('POST /api/tasks/:id/review-later', () => {
  it('sets a request aside for one person until the next morning, leaving the task and the other person alone', async () => {
    const asked = await request();
    const answer = await later(alex, asked, MORNING);
    expect(answer).toMatchObject({ status: 200, body: { reviewLater: MORNING, task: { id: asked.id } } });

    expect(await seenBy(alex, asked)).toEqual({ board: MORNING, page: MORNING, home: MORNING, asked: true });
    expect(await seenBy(sam, asked)).toEqual({ board: null, page: null, home: null, asked: true });
    const stored = (await engine.getTask(project.id, asked.id))!;
    expect(stored).toMatchObject({
      version: asked.version,
      priority: asked.priority,
      status: 'open',
      labels: ['human'],
    });
    expect(await engine.listHistory(project.id, asked.id, { limit: 10 })).toHaveLength(1);

    // Still set aside a minute before the time, after midnight; back at the time, and it stays back.
    time.advance(10 * 60 + 59);
    expect((await seenBy(alex, asked)).board).toBe(MORNING);
    time.advance(1);
    expect(await seenBy(alex, asked)).toEqual({ board: null, page: null, home: null, asked: true });
    time.advance(24 * 60);
    expect((await seenBy(alex, asked)).board).toBeNull();
  });

  it('brings a request back early when the person asks, and sets it aside again', async () => {
    const asked = await request({ title: 'Choose the vendor' });
    const at = new Date(Date.parse(time.now()) + 3 * 3_600_000).toISOString();
    expect((await later(alex, asked, at)).body.reviewLater).toBe(at);
    expect(await later(alex, asked, null)).toMatchObject({ status: 200, body: { reviewLater: null } });
    expect((await seenBy(alex, asked)).board).toBeNull();
    expect((await later(alex, asked, at)).body.reviewLater).toBe(at);
    expect((await seenBy(alex, asked)).board).toBe(at);
  });

  it('brings a request back once its proposal changes or its priority rises, and when it falls due', async () => {
    const at = new Date(Date.parse(time.now()) + 7 * 86_400_000).toISOString();
    const reworded = await request({ title: 'Approve the spend for March' });
    const raised = await request({ title: 'Approve the hire', priority: 2 });
    const due = new Date(Date.parse(time.now()) + 86_400_000).toISOString();
    const dated = await request({ title: 'Renew the domain', dueAt: due });
    for (const asked of [reworded, raised, dated]) expect((await later(alex, asked, at)).status).toBe(200);
    expect((await seenBy(alex, dated)).board).toBe(due);

    const edit = async (task: Task, set: Record<string, unknown>) =>
      engine.writeTask(
        project.id,
        task.id,
        { expectedVersion: (await engine.getTask(project.id, task.id))!.version, set },
        OWNER,
      );
    await edit(reworded, { title: 'Approve the spend for April' });
    expect((await seenBy(alex, reworded)).board).toBeNull();
    await edit(raised, { priority: 3 });
    expect((await seenBy(alex, raised)).board).toBe(at);
    await edit(raised, { priority: 1 });
    expect((await seenBy(alex, raised)).board).toBeNull();
    time.advance(24 * 60);
    expect((await seenBy(alex, dated)).board).toBeNull();
  });

  it('never brings an answered request back as one waiting', async () => {
    const asked = await request({ title: 'Name the release' });
    const at = new Date(Date.parse(time.now()) + 3_600_000).toISOString();
    await later(alex, asked, at);
    expect(
      (await send(alex, 'POST', `/api/tasks/${asked.id}/respond`, { projectId: project.id, response: 'Lighthouse' }))
        .status,
    ).toBe(200);
    expect(await seenBy(alex, asked)).toEqual({ board: null, page: null, home: null, asked: false });
    time.advance(2 * 60);
    expect((await seenBy(alex, asked)).asked).toBe(false);
  });

  it('refuses an agent, a task that waits on nobody, and a time that is not ahead or is too far ahead', async () => {
    const asked = await request({ title: 'Approve the copy' });
    expect((await later(api({ principal: WRITER, engine, now: time.now }), asked, MORNING)).status).toBe(403);
    const work = (await engine.createTask(project.id, { title: 'Fix the build' }, OWNER)).task;
    expect(await later(alex, work, new Date(Date.parse(time.now()) + 3_600_000).toISOString())).toMatchObject({
      status: 409,
    });
    for (const at of [time.now(), '2026-01-01T00:00:00.000Z', '2028-01-01T00:00:00.000Z', 'tonight'])
      expect((await later(alex, asked, at)).status, at).toBe(400);
    expect((await send(alex, 'POST', `/api/tasks/${asked.id}/review-later`, { projectId: project.id })).status).toBe(
      400,
    );
    expect((await seenBy(alex, asked)).board).toBeNull();
  });
});
