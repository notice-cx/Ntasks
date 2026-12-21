// Review later: a person sets a request aside until a time for themselves
// alone. Their board, task page and home page say until when; another
// person's reads, and the task itself, stay as they were. It comes back at
// its time, its due time, or once its proposal changes or its priority
// rises, and an answered request never comes back.
import { type Area, type AreaId, type Task, type TaskEngine } from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { AGENT, clock, newProject, OWNER } from '../engine/helpers.ts';
import { api, get, ORIGIN, send, WRITER, type TestApi } from './helpers.ts';

/** Two people who both review the workspace's requests, in every Area or only those named. */
const person = (name: string, only?: readonly AreaId[]): Principal =>
  Object.freeze({
    kind: 'person',
    id: `person:${name}`,
    name,
    scopes: [SCOPES.read, SCOPES.write, SCOPES.decide],
    areas: only === undefined ? 'all' : new Map(only.map((areaId) => [areaId, 'write'] as const)),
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
    // Both read only an Area of its own, so its four requests are the only ones Home can pick.
    const own = await newProject(engine);
    const mine = api({ principal: person('alex', [own.id]), engine, now: time.now });
    const theirs = api({ principal: person('sam', [own.id]), engine, now: time.now });
    const ids: string[] = [];
    for (const title of ['First', 'Second', 'Third', 'Fourth'])
      ids.push((await engine.createTask(own.id, { title, labels: ['human'] }, OWNER)).task.id);
    const at = new Date(Date.parse(time.now()) + 3_600_000).toISOString();
    const setAside = async (id: string) =>
      expect((await send(mine, 'POST', `/api/tasks/${id}/review-later`, { projectId: own.id, at })).status).toBe(200);
    const shown = async (target: TestApi) => {
      const home = (await get(target, '/api/home')).body as { asks: { taskId: string }[]; moreAsks: boolean };
      return { ids: home.asks.map((ask) => ask.taskId), more: home.moreAsks };
    };
    const top = await shown(mine);
    expect(top).toMatchObject({ more: true });
    expect(top.ids).toHaveLength(3);
    // Home's order, which the clock held still here leaves to the task ids.
    const order = [...top.ids, ...ids.filter((id) => !top.ids.includes(id))];

    for (const id of order.slice(0, 2)) await setAside(id);
    expect(await shown(mine)).toEqual({ ids: order.slice(2), more: false });
    expect(await shown(theirs)).toEqual(top);

    for (const id of order.slice(2)) await setAside(id);
    expect(await shown(mine)).toEqual({ ids: [], more: false });
    expect(await shown(theirs)).toEqual(top);
    time.advance(61);
    expect(await shown(mine)).toEqual(top);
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
    // Once the request is answered, the retry still answers rather than refusing a request that waits on nobody.
    expect(
      (await send(sam, 'POST', `/api/tasks/${asked.id}/respond`, { projectId: project.id, response: 'Blue' })).status,
    ).toBe(200);
    const answered = await post(first);
    expect(answered.status).toBe(200);
    expect(answered.headers.get('idempotent-replayed')).toBe('true');
  });

  it('refuses a request whose proposal changed after the page showed it', async () => {
    const asked = await request({ title: 'Approve the banner' });
    const at = new Date(Date.parse(time.now()) + 3_600_000).toISOString();
    const path = `/api/tasks/${asked.id}/review-later`;
    const stale = await send(alex, 'POST', path, { projectId: project.id, at, proposalVersion: '0'.repeat(32) });
    expect(stale).toMatchObject({ status: 409, body: { field: 'proposalVersion' } });
    const { proposalVersion } = (await get(alex, `/api/tasks/${asked.id}?project=${project.id}`)).body;
    expect((await send(alex, 'POST', path, { projectId: project.id, at, proposalVersion })).body.reviewLater).toBe(at);
  });

  it('saves no time for a request that changed after it was read', async () => {
    const asked = await request({ title: 'Approve the schedule' });
    await engine.writeTask(
      project.id,
      asked.id,
      { expectedVersion: asked.version, set: { title: 'Approve the new schedule' } },
      OWNER,
    );
    const at = new Date(Date.parse(time.now()) + 3_600_000).toISOString();
    await expect(
      engine.setReviewTime(project.id, asked.id, 'person:alex', {
        at,
        proposalVersion: 'a'.repeat(32),
        priority: asked.priority,
        taskVersion: asked.version,
      }),
    ).rejects.toMatchObject({ refusal: 'version_conflict' });
    expect(await engine.reviewTimes('person:alex', [asked.id])).toEqual([]);
  });

  it('keeps a request aside while one of its steps is ticked, and drops the time once it is done', async () => {
    const waiting = await request({ title: 'Ship the site' });
    const { created } = await engine.writeTask(
      project.id,
      waiting.id,
      {
        expectedVersion: waiting.version,
        requestAction: {
          title: 'Update the site',
          context: 'The site runs the old release.',
          steps: [{ text: 'Back up the database.' }, { text: 'Update to the merged commit.' }],
        },
      },
      AGENT,
    );
    const gate = (await engine.getTask(project.id, created[0]!.id))!;
    const at = new Date(Date.parse(time.now()) + 7 * 86_400_000).toISOString();
    expect((await later(alex, gate, at)).body.reviewLater).toBe(at);
    const { proposalVersion } = (await get(sam, `/api/tasks/${gate.id}?project=${project.id}`)).body;
    const tick = (step: number) =>
      send(sam, 'POST', `/api/gates/${gate.id}/steps`, { projectId: project.id, step, done: true, proposalVersion });
    expect((await tick(1)).status).toBe(200);
    expect((await seenBy(alex, gate)).board).toBe(at);
    expect((await tick(2)).status).toBe(200);
    expect(await engine.reviewTimes('person:alex', [gate.id])).toEqual([]);
  });

  it('drops the time of a request handed back, so a later request on the task is not held back', async () => {
    const asked = await request({ title: 'Tell me the budget' });
    const at = new Date(Date.parse(time.now()) + 7 * 86_400_000).toISOString();
    await later(alex, asked, at);
    expect(
      (await send(sam, 'POST', `/api/tasks/${asked.id}/respond`, { projectId: project.id, response: 'About 900' }))
        .status,
    ).toBe(200);
    // Handed back open, without its human label: only that brings it back here.
    expect(await engine.getTask(project.id, asked.id)).toMatchObject({ status: 'open', labels: [] });
    expect(await engine.reviewTimes('person:alex', [asked.id])).toEqual([]);
  });

  it('sets a pull-request approval aside from the board the web app reads, with the version it names', async () => {
    const { task: merge, created } = await engine.createTask(
      project.id,
      {
        title: 'Merge the site',
        requestApproval: { reason: 'It deploys the site.', pullRequest: 'https://github.com/example/site/pull/4' },
      },
      OWNER,
    );
    const gate = created[0]!.id;
    const plan = { url: 'https://docs.example.com/site', title: 'Release plan', kind: 'document' };
    expect(
      (await send(alex, 'PATCH', `/api/tasks/${gate}`, { projectId: project.id, addExternalLinks: [plan] })).status,
    ).toBe(200);
    const read = await get(alex, `/api/tasks?project=${project.id}&externalLinks=none`);
    const rows = read.body.tasks as {
      id: string;
      proposalVersion: string | null;
      externalLinks: { url: string }[];
    }[];
    const shown = rows.find((row) => row.id === gate)!;
    // The approval is part of the task it holds, and the time still belongs to the approval.
    expect((shown as { partOf?: string }).partOf).toBe(merge.id);
    // The board keeps the pull request the approval gates and no other link.
    expect(shown.externalLinks.map((link) => link.url)).toEqual(['https://github.com/example/site/pull/4']);
    // The read of an approval's links for the board names only its pull requests.
    expect(await engine.listExternalLinks([gate], 'pull-request')).toEqual([
      { taskId: gate, externalLinks: [expect.objectContaining({ url: 'https://github.com/example/site/pull/4' })] },
    ]);
    // The store's read without links, which search and list_tasks page through, still reads none.
    const unread = await engine.listBoard(project.id, { statuses: ['open'], withoutExternalLinks: true });
    expect(unread.find((task) => task.id === gate)!.externalLinks).toEqual([]);
    expect(shown.proposalVersion).toBe(
      (await get(alex, `/api/tasks/${gate}?project=${project.id}`)).body.proposalVersion,
    );
    // Only the approval keeps its links on a board read without them.
    expect(rows.filter((row) => row.id !== gate).every((row) => row.externalLinks.length === 0)).toBe(true);

    const at = new Date(Date.parse(time.now()) + 3_600_000).toISOString();
    const set = await send(alex, 'POST', `/api/tasks/${gate}/review-later`, {
      projectId: project.id,
      at,
      proposalVersion: shown.proposalVersion,
    });
    expect(set).toMatchObject({ status: 200, body: { reviewLater: at } });
    const board = await get(alex, `/api/tasks?project=${project.id}&externalLinks=none`);
    expect((board.body.reviewLater as Record<string, string>)[gate]).toBe(at);
    await later(alex, (await engine.getTask(project.id, gate))!, null);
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
    // A person who may only read the Area, such as through an app granted no tasks:write.
    const readOnly: Principal = { ...person('alex'), areas: new Map([[project.id, 'read' as const]]) };
    expect((await later(api({ principal: readOnly, engine, now: time.now }), asked, MORNING)).status).toBe(403);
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
