// Review later: a person sets a request aside until a time for themselves
// alone. Their board, task page and home page say until when; another
// person's reads, and the task itself, stay as they were. It comes back at
// its time, its due time, or once its proposal changes or its priority
// rises, and an answered request never comes back.
import { type Area, type Task, type TaskEngine } from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { clock, newProject, OWNER } from '../engine/helpers.ts';
import { api, get, ORIGIN, send, WRITER, type TestApi } from './helpers.ts';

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

/** What each read tells this person about the task: until when the board and the task page say it is set aside,
 * and whether the home page lists it. */
async function seenBy(target: TestApi, task: Task) {
  const board = await get(target, `/api/tasks?project=${project.id}`);
  const page = await get(target, `/api/tasks/${task.id}?project=${project.id}`);
  const home = await get(target, '/api/home');
  return {
    board: (board.body.reviewLater as Record<string, string>)[task.id] ?? null,
    page: page.body.reviewLater,
    home: (home.body.asks as { taskId: string }[]).some((entry) => entry.taskId === task.id),
  };
}

describe('POST /api/tasks/:id/review-later', () => {
  it('sets a request aside for one person until the next morning, leaving the task and the other person alone', async () => {
    const asked = await request();
    const answer = await later(alex, asked, MORNING);
    expect(answer).toMatchObject({ status: 200, body: { reviewLater: MORNING, task: { id: asked.id } } });

    expect(await seenBy(alex, asked)).toEqual({ board: MORNING, page: MORNING, home: false });
    expect(await seenBy(sam, asked)).toEqual({ board: null, page: null, home: true });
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
    expect(await seenBy(alex, asked)).toEqual({ board: null, page: null, home: true });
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
    // Back for good: undoing the change does not set it aside again.
    await edit(raised, { priority: 2 });
    expect((await seenBy(alex, raised)).board).toBeNull();
    await edit(reworded, { title: 'Approve the spend for March' });
    expect((await seenBy(alex, reworded)).board).toBeNull();
    time.advance(24 * 60);
    expect((await seenBy(alex, dated)).board).toBeNull();
  });

  it('brings a request back once its due date changes, even to a later one', async () => {
    const at = new Date(Date.parse(time.now()) + 7 * 86_400_000).toISOString();
    const asked = await request({
      title: 'Book the venue',
      dueAt: new Date(Date.parse(at) + 86_400_000).toISOString(),
    });
    await later(alex, asked, at);
    expect((await seenBy(alex, asked)).board).toBe(at);
    await engine.writeTask(
      project.id,
      asked.id,
      { expectedVersion: asked.version, set: { dueAt: new Date(Date.parse(at) + 2 * 86_400_000).toISOString() } },
      OWNER,
    );
    expect((await seenBy(alex, asked)).board).toBeNull();
  });

  it('leaves the requests a person set aside off their home page before it picks the top three', async () => {
    const own = await newProject(engine);
    const asks: Task[] = [];
    for (const title of ['First', 'Second', 'Third', 'Fourth'])
      asks.push((await engine.createTask(own.id, { title, labels: ['human'], priority: 0 }, OWNER)).task);
    const at = new Date(Date.parse(time.now()) + 3_600_000).toISOString();
    const shown = async (target: TestApi) => {
      const home = (await get(target, '/api/home')).body as { asks: { taskId: string }[]; moreAsks: boolean };
      return {
        ids: home.asks.map((ask) => ask.taskId).filter((id) => asks.some((task) => task.id === id)),
        more: home.moreAsks,
      };
    };
    const before = await shown(alex);
    expect(before.ids).toHaveLength(3);
    for (const id of before.ids) {
      const answer = await send(alex, 'POST', `/api/tasks/${id}/review-later`, { projectId: own.id, at });
      expect(answer.status).toBe(200);
    }
    // The fourth takes their place, and Sam still sees the first three.
    const after = await shown(alex);
    expect(after.ids).toEqual(asks.map((task) => task.id).filter((id) => !before.ids.includes(id)));
    expect(await shown(sam)).toEqual(before);
    time.advance(61);
    expect((await shown(alex)).ids).toEqual(before.ids);
  });

  it('answers a retry with the same key once, and refuses the key for another time', async () => {
    const asked = await request({ title: 'Approve the logo' });
    const first = new Date(Date.parse(time.now()) + 3_600_000).toISOString();
    const second = new Date(Date.parse(time.now()) + 7_200_000).toISOString();
    const post = (at: string) =>
      alex.fetch(
        new Request(`${ORIGIN}/api/tasks/${asked.id}/review-later`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'idempotency-key': 'review-later-logo' },
          body: JSON.stringify({ projectId: project.id, at }),
        }),
      );
    const sent = await post(first);
    expect(sent.status).toBe(200);
    expect(sent.headers.get('idempotent-replayed')).toBeNull();
    // Brought back in between, the retry still changes nothing and answers the request as it stands.
    await later(alex, asked, null);
    const again = await post(first);
    expect(again.status).toBe(200);
    expect(again.headers.get('idempotent-replayed')).toBe('true');
    expect(((await again.json()) as { reviewLater: unknown }).reviewLater).toBeNull();
    expect((await seenBy(alex, asked)).board).toBeNull();
    expect((await post(second)).status).toBe(409);
  });

  it('never brings an answered request back as one waiting', async () => {
    const asked = await request({ title: 'Name the release' });
    const at = new Date(Date.parse(time.now()) + 3_600_000).toISOString();
    await later(alex, asked, at);
    expect(
      (await send(alex, 'POST', `/api/tasks/${asked.id}/respond`, { projectId: project.id, response: 'Lighthouse' }))
        .status,
    ).toBe(200);
    expect(await seenBy(alex, asked)).toEqual({ board: null, page: null, home: false });
    time.advance(2 * 60);
    expect((await seenBy(alex, asked)).home).toBe(false);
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
