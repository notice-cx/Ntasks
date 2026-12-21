// Pausing and taking over an agent's work. Two sessions of one account claim a
// task in turn under the same name: whatever the first one sends late, or a
// person's page that still shows it, never changes the second one's claim. A
// person asks the holder to pause; the holder finds the request through the
// task tools and replies, and only its own reply to that request counts.
import { type Area, type Task, type TaskEngine } from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { taskInstructions } from '../../src/mcp/guide.ts';
import { MCP_TOOLS } from '../../src/mcp/server.ts';
import { OTHER, clock, newProject } from '../engine/helpers.ts';
import { storeDatabase } from '../store.ts';
import { api, callTool, get, read, refusal, send, WORKSPACE, WRITER, write, type TestApi } from './helpers.ts';

/** The owner, signed in to the web app. */
const PERSON: Principal = Object.freeze({
  id: 'person:owner',
  name: 'Person',
  scopes: [SCOPES.read, SCOPES.write, SCOPES.decide],
  areas: 'all',
  person: 'Person',
});

const time = clock('2026-12-20T09:00:00.000Z');
let engine: TaskEngine;
let person: TestApi;
/** Both sessions sign in as the same account, so they share its name. */
let agent: TestApi;
let project: Area;

beforeAll(async () => {
  person = api({ principal: PERSON, now: time.now });
  engine = person.engine;
  agent = api({ principal: WRITER, now: time.now, engine });
  project = await newProject(engine);
});

const current = async (id: string): Promise<Task> => (await engine.getTask(project.id, id))!;
const post = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
  send(person, 'POST', path, { projectId: project.id, ...body }, headers);
const taskRead = async (id: string) =>
  (await read<{ task: Record<string, unknown> }>(agent, 'get_task', { task: id })).task;

/**
 * A task the account claimed in session A, which a person freed, then claimed
 * again in session B with its own next step: the assignment each claim
 * returned, and the task as session B left it.
 */
async function takenOver(title = 'Rebuild the pricing page') {
  const { task } = await engine.createTask(project.id, { title }, { name: 'owner' });
  const first = await write<{ assignment: number }>(agent, 'claim_task', {
    task: task.id,
    session: 'session-a',
    next: 'Draft the plans table',
  });
  time.advance(60);
  expect((await post(`/api/tasks/${task.id}/release`, { assignment: first.assignment })).status).toBe(200);
  time.advance(60);
  const second = await write<{ assignment: number }>(agent, 'claim_task', {
    task: task.id,
    session: 'session-b',
    branch: 'agent/pricing-b',
    next: 'Ship the new plans table',
  });
  return { id: task.id, first: first.assignment, second: second.assignment, held: await current(task.id) };
}

describe('a new assignment under the same name', () => {
  it('gives each claim its own assignment, which ordinary activity leaves as it is', async () => {
    const { id, first, second, held } = await takenOver();
    expect(second).toBeGreaterThan(first);
    expect(held).toMatchObject({ assignee: WRITER.name, assignment: second, work: { session: 'session-b' } });
    await engine.addComment(project.id, id, 'Looks good so far.', OTHER);
    await write(agent, 'comment_on_task', { task: id, text: 'Table drafted.', commit: 'abc1234', assignment: second });
    const after = await current(id);
    expect(after.version).toBeGreaterThan(held.version);
    expect(after.assignment).toBe(second);
    expect(await taskRead(id)).toMatchObject({ assignment: second });
    expect((await get(person, `/api/tasks/${id}?area=${project.id}`)).body.task).toMatchObject({ assignment: second });
  });

  it('refuses an old release or handoff, keeping the new claim, its evidence and its next step', async () => {
    const { id, first, held } = await takenOver();

    // The person's page still shows the first claim: the same holder, an earlier assignment.
    const freed = await post(`/api/tasks/${id}/release`, { holder: WRITER.name, assignment: first });
    expect(freed).toMatchObject({ status: 409, body: { error: 'task_refused' } });
    // Another agent checked the first session's inactivity.
    const check = {
      task: id,
      action: 'release',
      proposal_version: (await read<{ proposalVersion: string }>(agent, 'get_task', { task: id })).proposalVersion,
      explanation: 'The first session went quiet.',
      evidence: 'No activity from session-a for an hour.',
      holder: WRITER.name,
      assignment: first,
      inactive: true,
      activity_check: 'session-a stopped answering.',
      progress: 'Plans table drafted.',
    };
    const groomer = api({ principal: { ...WRITER, id: 'principal-groomer', name: 'agent-groomer' }, engine });
    expect(await refusal(groomer, 'reconcile_task', { workspace: WORKSPACE.id, ...check })).toMatch(
      /The assignment changed/u,
    );
    // The first session hands the task on, frees it or closes it late.
    for (const [tool, args] of [
      ['update_task', { assignee: OTHER.name, assignment: first }],
      ['update_task', { assignee: '', assignment: first }],
      ['close_task', { reason: 'Done in session A.', commit: 'abc1234', assignment: first }],
      ['claim_task', { session: 'session-a', assignment: first }],
    ] as const) {
      expect(await refusal(agent, tool, { workspace: WORKSPACE.id, task: id, ...args }), tool).toMatch(
        new RegExp(`assignment ${first} of ${id} has ended`, 'u'),
      );
    }

    expect(await current(id)).toEqual(held);
  });

  it('frees a stopped holder’s task for another agent only when its release names the current assignment', async () => {
    const { id, second, held } = await takenOver();
    const groomer = api({ principal: { ...WRITER, id: 'principal-groomer', name: 'agent-groomer' }, engine });
    const release = {
      workspace: WORKSPACE.id,
      task: id,
      action: 'release',
      proposal_version: (await read<{ proposalVersion: string }>(agent, 'get_task', { task: id })).proposalVersion,
      explanation: 'The second session went quiet.',
      evidence: 'No activity from session-b for an hour.',
      holder: WRITER.name,
      inactive: true,
      activity_check: 'session-b stopped answering.',
      progress: 'Plans table shipped.',
    };
    // The holder's name alone also matches a newer claim under that name.
    expect(await refusal(groomer, 'reconcile_task', release)).toMatch(/assignment \(required for action release/u);
    // Null names a hold with no recorded assignment, which this one is not.
    expect(await refusal(groomer, 'reconcile_task', { ...release, assignment: null })).toMatch(
      /The assignment changed/u,
    );
    expect(await current(id)).toEqual(held);

    await write(groomer, 'reconcile_task', { ...release, assignment: second });
    expect(await current(id)).toMatchObject({ status: 'open', assignee: null, assignment: null });
  });

  it('frees a hold with no recorded assignment when the release names null', async () => {
    const { task } = await engine.createTask(project.id, { title: 'Imported held work' }, { name: 'owner' });
    // A hold no change in the history records, as an import can leave, reads no assignment.
    await storeDatabase()
      .prepare("UPDATE tasks SET assignee = ?1, status = 'in_progress', version = version + 1 WHERE id = ?2")
      .bind('old-agent', task.id)
      .run();
    const held = await current(task.id);
    expect(held).toMatchObject({ assignee: 'old-agent', assignment: null });
    const groomer = api({ principal: { ...WRITER, id: 'principal-groomer', name: 'agent-groomer' }, engine });
    const release = {
      workspace: WORKSPACE.id,
      task: task.id,
      action: 'release',
      proposal_version: (await read<{ proposalVersion: string }>(groomer, 'get_task', { task: task.id }))
        .proposalVersion,
      explanation: 'The importing agent stopped.',
      evidence: 'Its session closed a week ago.',
      holder: 'old-agent',
      inactive: true,
      activity_check: 'old-agent has no live session.',
      progress: 'Nothing was committed.',
    };
    expect(await refusal(groomer, 'reconcile_task', release)).toMatch(/assignment \(required for action release/u);
    expect(await current(task.id)).toEqual(held);

    await write(groomer, 'reconcile_task', { ...release, assignment: null });
    expect(await current(task.id)).toMatchObject({ status: 'open', assignee: null, assignment: null });
  });

  it('keeps a late report from the earlier session from becoming the new claim’s evidence', async () => {
    const { id, first, second, held } = await takenOver();
    for (const late of [
      { session: 'session-a', commit: 'abc1234', next: 'Merge it' },
      { assignment: first, pr: 'https://example.com/pull/9' },
      { assignment: first, test: { command: 'pnpm test', result: 'passed' } },
    ])
      expect(
        await refusal(agent, 'comment_on_task', { workspace: WORKSPACE.id, task: id, text: 'Tests pass.', ...late }),
      ).toMatch(/comes from outside the current assignment/u);
    expect(await current(id)).toEqual(held);

    // Its words alone are kept, attributed to the session that sent them.
    const kept = await write<{ outsideHold?: string }>(agent, 'comment_on_task', {
      task: id,
      text: 'Session A stopped here.',
      session: 'session-a',
    });
    expect(kept.outsideHold).toMatch(/kept as words alone/u);
    const [event] = await engine.listHistory(project.id, id, { limit: 1 });
    expect(event).toMatchObject({ kind: 'commented', actor: WRITER.name, session: 'session-a' });
    expect(await current(id)).toMatchObject({ work: held.work, assignment: second, version: held.version });

    // The new session's own report is recorded as before.
    await write(agent, 'comment_on_task', {
      task: id,
      text: 'Plans table merged.',
      commit: 'def5678',
      session: 'session-b',
      assignment: second,
    });
    expect((await current(id)).work).toMatchObject({ session: 'session-b', commit: 'def5678' });
  });

  it('lets a current request through after unrelated activity, safely repeated, and a reconnect resume', async () => {
    const { id, second } = await takenOver();
    await engine.addComment(project.id, id, 'Unrelated note.', OTHER);
    await write(agent, 'comment_on_task', { task: id, text: 'Halfway.', next: 'Write the copy' });

    // Reconnecting in the same session resumes the same assignment.
    const resumed = await write<{ assignment: number }>(agent, 'claim_task', {
      task: id,
      session: 'session-b',
      assignment: second,
    });
    expect(resumed.assignment).toBe(second);

    const headers = { 'idempotency-key': `free-${id}` };
    const freed = await post(`/api/tasks/${id}/release`, { holder: WRITER.name, assignment: second }, headers);
    expect(freed).toMatchObject({ status: 200, body: { task: { assignee: null, assignment: null } } });
    expect(await post(`/api/tasks/${id}/release`, { holder: WRITER.name, assignment: second }, headers)).toEqual(freed);
    // Sent again without its key, it frees nothing: nobody holds the task.
    expect(await post(`/api/tasks/${id}/release`, { holder: WRITER.name, assignment: second })).toMatchObject({
      status: 409,
    });
  });

  it('opens a task held before assignments were shown with the claim its history records', async () => {
    const { task } = await engine.createTask(
      project.id,
      { title: 'Held from before', claim: true },
      { name: WRITER.name },
    );
    expect(await current(task.id)).toMatchObject({ assignee: WRITER.name, assignment: 1 });
    expect(await taskRead(task.id)).toMatchObject({ assignment: 1 });
  });
});

describe('a pause request', () => {
  /** A task the account holds in a session, with a pause request the person sent. */
  async function asked(title = 'Rebuild the home page') {
    const { task } = await engine.createTask(project.id, { title }, { name: 'owner' });
    const claim = await write<{ assignment: number }>(agent, 'claim_task', {
      task: task.id,
      session: 'session-b',
      next: 'Write the hero copy',
    });
    time.advance(60);
    const answer = await post(`/api/tasks/${task.id}/pause`, { holder: WRITER.name, assignment: claim.assignment });
    expect(answer.status).toBe(200);
    const pause = (answer.body.task as { pause: { code: string } }).pause;
    return { id: task.id, assignment: claim.assignment, code: pause.code };
  }

  it('lets a person ask the holder to pause, which the holder finds through the task tools', async () => {
    const { id, assignment, code } = await asked();
    const shown = {
      state: 'requested',
      code,
      requestedBy: 'Person',
      requestedAt: time.now(),
      holder: WRITER.name,
      assignment,
      reply: null,
    };
    expect((await get(person, `/api/tasks/${id}?area=${project.id}`)).body.task).toMatchObject({ pause: shown });
    expect(await taskRead(id)).toMatchObject({
      pause: { ...shown, replyWith: { paused: `Paused ${code}`, cannot_pause: `Cannot pause ${code}` } },
    });
    const { tasks } = await read<{ tasks: Record<string, unknown>[] }>(agent, 'list_tasks', { assignee: 'me' });
    expect(tasks.find((task) => task.id === id)).toMatchObject({ pause: 'requested' });
    // Its progress reports and a resumed claim answer with it too.
    expect(await write(agent, 'comment_on_task', { task: id, text: 'Still on the hero.' })).toMatchObject({
      pause: { state: 'requested', code },
    });
    expect(await write(agent, 'claim_task', { task: id, session: 'session-b' })).toMatchObject({
      pause: { state: 'requested', code },
    });
    // A session's instructions name it among the tasks the agent holds.
    const held = await engine.listHeld(WRITER.name);
    expect(held.find((task) => task.id === id)).toMatchObject({ pauseRequested: true });
    const instructions = taskInstructions(
      MCP_TOOLS.map((tool) => tool.name),
      held.filter((task) => task.id === id).map((task) => ({ ...task, workspaceId: WORKSPACE.id })),
    );
    expect(instructions).toContain(`- ${id} Rebuild the home page · next: Write the hero copy · pause requested`);
    // It is a request, and the comment says how to reply.
    const comments = await engine.listComments(project.id, id);
    expect(comments.find((comment) => comment.text.startsWith('Person asked'))?.text).toContain(
      `reply with a comment that starts "Paused ${code}"`,
    );
  });

  it('records only the holder’s reply naming the request: paused and cannot pause read apart', async () => {
    const { id, code } = await asked();
    const before = await current(id);
    const another = code === 'aaaaa' ? 'bbbbb' : 'aaaaa';
    for (const words of ['OK, pausing now.', `Paused ${another}`, `Pausing ${code}`]) {
      await write(agent, 'comment_on_task', { task: id, text: words });
      expect((await taskRead(id)).pause, words).toMatchObject({ state: 'requested', reply: null });
    }
    await write(api({ principal: { ...WRITER, id: 'p2', name: 'agent-other' }, engine }), 'comment_on_task', {
      task: id,
      text: `Paused ${code}`,
    });
    expect((await taskRead(id)).pause).toMatchObject({ state: 'requested' });

    time.advance(30);
    await write(agent, 'comment_on_task', { task: id, text: `Cannot pause ${code}: the migration is half applied.` });
    expect((await taskRead(id)).pause).toMatchObject({
      state: 'cannot_pause',
      reply: {
        state: 'cannot_pause',
        by: WRITER.name,
        session: 'session-b',
        at: time.now(),
        note: 'the migration is half applied.',
      },
    });
    time.advance(30);
    // A client that can only post a message replies with the words alone.
    const posted = await send(agent, 'POST', `/api/tasks/${id}/comments`, {
      projectId: project.id,
      text: `paused ${code.toUpperCase()}. Branch pushed.`,
    });
    expect(posted.status).toBe(200);
    expect((await taskRead(id)).pause).toMatchObject({ state: 'paused', reply: { note: 'Branch pushed.' } });
    // A reply frees nothing.
    expect(await current(id)).toMatchObject({ status: 'in_progress', assignee: WRITER.name, work: before.work });
  });

  it('refuses a second request while one waits, and lets the person withdraw it', async () => {
    const { id, code } = await asked();
    const again = await post(`/api/tasks/${id}/pause`, {});
    expect(again).toMatchObject({ status: 409, body: { error: 'task_refused' } });
    expect((await taskRead(id)).pause).toMatchObject({ code });
    time.advance(30);
    const withdrawn = await post(`/api/tasks/${id}/pause`, { withdraw: true });
    expect(withdrawn).toMatchObject({ status: 200, body: { task: { pause: null } } });
    expect((await engine.listComments(project.id, id)).at(-1)!.text).toBe(
      `Person withdrew pause request ${code} on ${id}. ${WRITER.name} may continue the work.`,
    );
    expect(await post(`/api/tasks/${id}/pause`, { withdraw: true })).toMatchObject({ status: 409 });
  });

  it('never lets a late reply from an earlier assignment answer a newer request', async () => {
    const { id, assignment, code: earlier } = await asked();
    // The first session never answers; the person frees the task and the account claims it again.
    expect((await post(`/api/tasks/${id}/release`, { assignment })).status).toBe(200);
    expect(await current(id)).toMatchObject({ metadata: {} });
    const second = await write<{ assignment: number }>(agent, 'claim_task', { task: id, session: 'session-c' });
    const newer = await post(`/api/tasks/${id}/pause`, { assignment: second.assignment });
    const code = (newer.body.task as { pause: { code: string } }).pause.code;
    expect(code).not.toBe(earlier);

    await write(agent, 'comment_on_task', { task: id, text: `Paused ${earlier}` });
    await write(agent, 'comment_on_task', { task: id, text: `Paused ${code}`, session: 'session-a' });
    await write(agent, 'comment_on_task', { task: id, text: `Paused ${code}`, assignment });
    expect((await taskRead(id)).pause).toMatchObject({ state: 'requested', code, assignment: second.assignment });
  });

  it('refuses a request for a hold other than the one the page showed, and from anyone but a person', async () => {
    const { task } = await engine.createTask(project.id, { title: 'Nobody holds this' }, { name: 'owner' });
    expect(await post(`/api/tasks/${task.id}/pause`, {})).toMatchObject({ status: 409 });
    const { id, assignment } = await asked();
    await post(`/api/tasks/${id}/pause`, { withdraw: true });
    expect(await post(`/api/tasks/${id}/pause`, { assignment: assignment + 1 })).toMatchObject({ status: 409 });
    const byAgent = await send(agent, 'POST', `/api/tasks/${id}/pause`, { projectId: project.id });
    expect(byAgent.status).toBe(403);
    expect((await taskRead(id)).pause).toBeUndefined();
  });

  it('ends with the hold: a release or close drops it, and the history keeps the request and reply', async () => {
    const { id, code } = await asked();
    await write(agent, 'comment_on_task', { task: id, text: `Paused ${code}` });
    await write(agent, 'close_task', { task: id, reason: 'Shipped before the pause.', commit: 'abc1234' });
    const closed = await current(id);
    expect(closed.metadata).toEqual({});
    expect((await callTool(agent, 'get_task', { workspace: WORKSPACE.id, task: id })).value).not.toHaveProperty(
      'task.pause',
    );
    const texts = (await engine.listComments(project.id, id)).map((comment) => comment.text);
    expect(texts.some((text) => text.startsWith(`Person asked ${WRITER.name} to pause ${id}`))).toBe(true);
    expect(texts).toContain(`Paused ${code}`);
  });
});
