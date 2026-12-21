// The HTTP routes of a person's decisions, in the shapes NoticeOS's Tasks API
// took: answering, picking, dismissing, approving, ticking the steps of a
// request to do steps, accepting a task as done, and disputing, who may send
// them, how a retry is answered, and what each refusal says. The rules of a
// pick and an answer are ported from NoticeOS's
// scripts/hosted-task-command.test.mjs (choiceSteps and answerSteps).
import {
  TASK_LIMITS,
  WORK_DETAILS,
  WORK_LIMITS,
  type Area,
  type CreateTaskInput,
  type Goal,
  type Task,
  type TaskEngine,
  type TaskEvent,
  type MaintenanceInbox,
  type MaintenanceReceipt,
} from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { createEngine } from '../../src/engine/index.ts';
import { MAINTENANCE } from '../../src/owner-answers.ts';
import { cachedReads } from '../../src/store/cache.ts';
import { newMeter } from '../../src/store/sqlite.ts';
import { AGENT, clock, newProject, OTHER, OWNER } from '../engine/helpers.ts';
import { storeDatabase } from '../store.ts';
import { api, callTool, get, granted, read, send, WRITER, type TestApi } from './helpers.ts';

/** The owner, signed in to the web app. */
const PERSON: Principal = Object.freeze({
  id: 'person:owner',
  name: 'Person',
  scopes: [SCOPES.read, SCOPES.write, SCOPES.backup, SCOPES.decide],
  areas: 'all',
  person: 'Person',
});

const time = clock('2026-11-06T12:00:00.000Z');
let target: TestApi;
let engine: TaskEngine;
let project: Area;

beforeAll(async () => {
  target = api({ principal: PERSON, now: time.now });
  engine = target.engine;
  project = await newProject(engine);
});

const CHOICES = {
  question: 'What happens to the old page?',
  options: [
    { key: 'a', label: 'Keep the old page', recommended: true },
    { key: 'b', label: 'Redirect to the new page' },
    { key: 'c', label: 'Delete it' },
  ],
} as const;

async function task(input: Partial<Parameters<TaskEngine['createTask']>[1]> = {}) {
  return engine.createTask(project.id, { title: 'Asks a person', labels: ['human', 'ui'], ...input }, OWNER);
}

const STEPS = [
  { text: 'Back up the database.', command: 'pnpm backup' },
  { text: 'Update to the merged commit.', command: './update.sh --commit a1b2c3d4' },
  { text: 'Open the site and sign in.' },
] as const;

/** A task labelled human that waits on a request that a person do STEPS. */
async function doRequest(): Promise<{ readonly waiting: Task; readonly gate: string }> {
  const { task: waiting } = await task();
  const { created } = await engine.writeTask(
    project.id,
    waiting.id,
    {
      expectedVersion: waiting.version,
      requestAction: { title: 'Update the site', context: 'The site runs the old release.', steps: STEPS },
    },
    AGENT,
  );
  return { waiting: await current(waiting.id), gate: created[0]!.id };
}

async function current(id: string): Promise<Task> {
  return (await engine.getTask(project.id, id))!;
}

async function texts(id: string): Promise<string[]> {
  return (await engine.listComments(project.id, id)).map((comment) => comment.text);
}

const post = (path: string, body: Record<string, unknown>, headers: Record<string, string> = {}, as = target) =>
  send(as, 'POST', path, { projectId: project.id, ...body }, headers);

describe('who may decide', () => {
  it('only a person signed in to the web app, whatever an agent or a service was granted', async () => {
    const { task: asked } = await task({ choices: CHOICES });
    const { created } = await task({ requestApproval: { reason: 'Deploy once' } });
    const gate = created[0]!;
    const steps = (await doRequest()).gate;
    const { task: work } = await engine.createTask(project.id, { title: 'Ship it', acceptance: '- Shipped.' }, OWNER);
    const shown = '0123456789abcdef0123456789abcdef';
    const service: Principal = { ...WRITER, id: 'service:x/tower', name: 'service:noticeos/tower' };
    for (const sender of [WRITER, service]) {
      const as = api({ principal: sender, now: time.now, engine });
      for (const [path, body] of [
        [`/api/tasks/${asked.id}/respond`, { response: 'A' }],
        [`/api/tasks/${asked.id}/choose`, { option: 'a' }],
        [`/api/tasks/${asked.id}/dismiss`, {}],
        [`/api/tasks/${gate.id}/dispute`, {}],
        [`/api/gates/${gate.id}/resolve`, {}],
        [`/api/gates/${gate.id}/performed`, {}],
        [`/api/gates/${steps}/performed`, {}],
        [`/api/gates/${steps}/steps`, { step: 1, done: true }],
        [`/api/gates/${steps}/steps`, { step: 2, stuck: 'Stopped here.' }],
        [`/api/tasks/${work.id}/accept`, { met: [], proposalVersion: shown }],
        [`/api/tasks/${work.id}/release`, {}],
      ] as const) {
        expect(await post(path, body, {}, as), path).toEqual({
          status: 403,
          body: {
            error: 'insufficient_scope',
            detail:
              'Only a person signed in to Ntasks answers a decision, approves an approval, ticks a step, accepts a task as done, frees a task or asks its holder to pause on their own call, or disputes an answer relayed for them. Answer it in the Ntasks web app.',
          },
        });
      }
    }
    expect(await current(work.id)).toMatchObject({ status: 'open', close: null, version: 1 });
    expect(await current(asked.id)).toMatchObject({ status: 'open', choice: null, version: 1 });
    expect((await current(gate.id)).status).toBe('open');
    expect(await current(steps)).toMatchObject({ status: 'open', version: 1 });
    expect((await current(steps)).steps!.every((step) => step.done === null && step.stuck === null)).toBe(true);
  });

  it('are offered in the capabilities of a person, and of nobody else', async () => {
    expect((await get(target, '/api/tasks/capabilities')).body.operations).toEqual([
      'create',
      'update',
      'comment',
      'close',
      'move',
      'deliver',
      'next',
      'respond',
      'dismiss',
      'resolve',
      'decline',
      'performed',
      'choose',
      'dispute',
      'step',
      'accept',
      'release',
      'pause',
      'reviewLater',
    ]);
    const writer = api({ principal: WRITER, now: time.now, engine });
    expect((await get(writer, '/api/tasks/capabilities')).body.operations).toEqual([
      'create',
      'update',
      'comment',
      'close',
      'move',
      'deliver',
      'next',
    ]);
  });
});

describe('answers while an agent is disconnected', () => {
  it('keeps the different human answers even when both release work in the same way', async () => {
    const scenarios = [
      { title: 'Confirm the pilot schedule', answer: 'Keep the existing five-person pilot and schedule it Friday.' },
      {
        title: 'Confirm the pilot schedule',
        answer: 'Start Friday with individual testers only. Move the household pilot into a separate phase.',
      },
    ];
    const prepared = await Promise.all(
      scenarios.map(async ({ title, answer }) => {
        const { task: decision } = await task({ title, type: 'decision' });
        const { task: waiting } = await task({
          title: 'Schedule the pilot sessions',
          labels: [],
          description: 'The pilot includes three individual testers and two household-sharing testers.',
          links: [{ direction: 'depends-on', taskId: decision.id, type: 'blocks' }],
        });
        return { decision, waiting, answer };
      }),
    );
    const lastSeen = await engine.latestChange();

    for (const { decision, answer } of prepared) {
      const path = `/api/tasks/${decision.id}/respond`;
      const body = { response: answer };
      const headers = { 'idempotency-key': `pilot-${decision.id}` };
      const recorded = await post(path, body, headers);
      expect(recorded).toMatchObject({ status: 200, body: { task: { status: 'closed', closedBy: 'Person' } } });
      expect(await post(path, body, headers)).toEqual(recorded);
    }

    const returning = api({ principal: WRITER, now: time.now });
    const feed = await get(returning, `/api/changes?after=${lastSeen}&project=${project.id}`);
    const events = feed.body.events as TaskEvent[];
    expect(events.filter((event) => event.kind === 'closed').map((event) => event.taskId)).toEqual(
      prepared.map(({ decision }) => decision.id),
    );
    for (const { decision, waiting, answer } of prepared) {
      expect(events.find((event) => event.taskId === decision.id && event.kind === 'closed')).toMatchObject({
        actor: 'Person',
        changes: {
          status: 'closed',
          metadata: { [MAINTENANCE]: { action: 'answer', response: answer, permission: 'none' } },
        },
      });
      const linked = await read<{ task: { dependents: { id: string; type: string }[] } }>(returning, 'get_task', {
        task: decision.id,
      });
      expect(linked.task.dependents).toEqual([expect.objectContaining({ id: waiting.id, type: 'blocks' })]);
      expect(await returning.engine.getTask(project.id, waiting.id)).toMatchObject({ ready: true });
    }
    const area = project.id;
    const first = await read<MaintenanceInbox>(returning, 'list_maintenance_reviews', { area, limit: 1 });
    const next = await read<MaintenanceInbox>(returning, 'list_maintenance_reviews', { area, after: first.next });
    const [routine, changed] = [...first.reviews, ...next.reviews];
    expect(routine).toMatchObject({ kind: 'decision', taskId: prepared[0]!.decision.id, answer: prepared[0]!.answer });
    expect(changed).toMatchObject({ kind: 'decision', taskId: prepared[1]!.decision.id, answer: prepared[1]!.answer });
    expect(next.next).toBeNull();

    const denied = api({ principal: granted({}), now: time.now });
    expect((await callTool(denied, 'list_maintenance_reviews', { area })).refused).toContain('no Area');
    expect(
      (
        await callTool(denied, 'resolve_maintenance_review', {
          area,
          review: changed!.id,
          outcome: 'follow_up',
          reason: 'Try to inspect an Area without a grant.',
        })
      ).refused,
    ).toContain('no Area');

    const routineReceipt = await read<MaintenanceReceipt>(returning, 'resolve_maintenance_review', {
      area,
      review: routine!.id,
      outcome: 'routine',
      reason: 'The answer keeps the pilot cohort and schedules the existing work.',
    });
    expect(routineReceipt).toMatchObject({ outcome: 'routine', taskId: null });
    const handoff = {
      area,
      review: changed!.id,
      outcome: 'follow_up',
      reason: 'Review invitations and update the linked schedule for the separate household phase.',
    };
    const later = api({
      principal: { ...WRITER, id: 'agent-reconnected', name: 'agent:pilot-reviewer' },
      now: time.now,
    });
    const [review, concurrent] = await Promise.all([
      read<MaintenanceReceipt>(returning, 'resolve_maintenance_review', handoff),
      read<MaintenanceReceipt>(later, 'resolve_maintenance_review', handoff),
    ]);
    expect(concurrent).toEqual(review);
    expect(await read(later, 'resolve_maintenance_review', handoff)).toEqual(review);
    expect(await read(later, 'list_maintenance_reviews', { area })).toEqual({ reviews: [], next: null });

    const followUp = (await later.engine.listBoard(area, { ready: true, statuses: ['open'] })).filter((work) =>
      work.title.startsWith('Review work after decision'),
    );
    expect(followUp).toEqual([
      expect.objectContaining({
        id: review.taskId,
        assignee: null,
        dependencies: [expect.objectContaining({ taskId: prepared[1]!.decision.id, type: 'related' })],
      }),
    ]);
    const otherArea = await newProject(engine);
    const otherAgent = api({ principal: granted({ [otherArea.id]: 'write' }), now: time.now });
    expect(await read(otherAgent, 'list_maintenance_reviews', { area: otherArea.id })).toEqual({
      reviews: [],
      next: null,
    });
    expect(
      (await callTool(otherAgent, 'resolve_maintenance_review', { ...handoff, area: otherArea.id })).refused,
    ).toContain('no current maintenance review');
    await read(later, 'claim_task', { task: review.taskId });
    const scheduling = prepared[1]!.waiting.id;
    await read(later, 'update_task', {
      task: scheduling,
      description: 'Schedule the three individual testers Friday. Household sessions follow separately.',
    });
    const history = await read<{ changes: unknown[] }>(later, 'get_task_history', { task: scheduling });
    expect(history.changes[0]).toMatchObject({
      actor: 'agent:pilot-reviewer',
      fields: {
        description: { new: 'Schedule the three individual testers Friday. Household sessions follow separately.' },
      },
    });
    await read(later, 'close_task', {
      task: review.taskId,
      reason: `Updated ${scheduling} for the separate household phase.`,
      checks: [
        {
          criterion: followUp[0]!.acceptance,
          evidence: `Confirmed the recorded choice and verified the change to ${scheduling} in its history.`,
        },
      ],
      link: `https://example.test/tasks/${scheduling}`,
    });
    expect(await later.engine.getTask(area, review.taskId!)).toMatchObject({
      status: 'closed',
      close: { by: 'agent:pilot-reviewer' },
    });
  });

  it('keeps the human choice on a normal task that returns to ready work', async () => {
    const author = api({ principal: WRITER, now: time.now });
    const { id } = await read<{ id: string }>(author, 'create_task', {
      area: project.id,
      title: 'Pick the headline',
      labels: ['human'],
      choices: {
        question: 'Which headline?',
        options: [
          { key: 'a', label: 'Launch day', recommended: true },
          { key: 'b', label: 'It is here' },
        ],
      },
    });
    const path = `/api/tasks/${id}/choose`;
    const choice = { option: 'a', note: 'Shorter. Hold back the household launch.' };
    const headers = { 'idempotency-key': 'pick-the-headline' };
    const recorded = await post(path, choice, headers);
    expect(recorded).toMatchObject({ status: 200, body: { task: { status: 'open', issueType: 'task', ready: true } } });
    expect(await post(path, choice, headers)).toEqual(recorded);

    const area = project.id;
    const returning = api({ principal: WRITER, now: time.now });
    const inbox = await read<MaintenanceInbox>(returning, 'list_maintenance_reviews', { area });
    expect(inbox).toEqual({
      reviews: [
        expect.objectContaining({
          kind: 'decision',
          taskId: id,
          by: PERSON.name,
          owner: PERSON.name,
          recordedBy: PERSON.name,
          relayed: false,
          source: null,
          proposalVersion: expect.stringMatching(/^[0-9a-f]{32}$/u),
          question: 'Which headline?',
          choice: { option: 'a', label: 'Launch day' },
          answer: choice.note,
        }),
      ],
      next: null,
    });
    const handoff = {
      area,
      review: inbox.reviews[0]!.id,
      outcome: 'follow_up',
      reason: 'Find launch material that still promises household access and update it.',
    };
    const outsider = api({ principal: granted({}), now: time.now });
    expect((await callTool(outsider, 'list_maintenance_reviews', { area })).refused).toContain('no Area');
    expect((await callTool(outsider, 'resolve_maintenance_review', handoff)).refused).toContain('no Area');
    const receipt = await read<MaintenanceReceipt>(returning, 'resolve_maintenance_review', handoff);
    expect(await read(returning, 'resolve_maintenance_review', handoff)).toEqual(receipt);
    expect(await returning.engine.getTask(area, receipt.taskId!)).toMatchObject({
      dependencies: [expect.objectContaining({ taskId: id, type: 'related' })],
    });
    expect(await read(returning, 'list_maintenance_reviews', { area })).toEqual({ reviews: [], next: null });
  });

  it('pages through actionable workspace reviews and keeps read-only Areas available by name', async () => {
    const [earlierArea, privateArea, laterArea] = await Promise.all([
      newProject(engine),
      newProject(engine),
      newProject(engine),
    ]);
    const criterion = {
      measure: 'Median onboarding time',
      population: 'Example pilot participants',
      unit: 'seconds',
      comparison: 'lt' as const,
      target: 40,
    };
    const create = async (area: Area) =>
      (await engine.createGoal(area.id, { title: 'Quicker onboarding', criterion }, OWNER)).goal;
    const change = async (goal: Goal, target: number) =>
      (
        await engine.updateGoal(
          goal.areaId,
          goal.id,
          { version: goal.version, criterion: { ...goal.criterion, target } },
          OWNER,
        )
      ).goal;
    const stale = await change(await create(earlierArea), 35);
    await change(await create(privateArea), 34);
    const firstGoal = await change(await create(laterArea), 33);
    const secondGoal = await change(stale, 30);

    // The first page may consist entirely of protected history. Its cursor
    // must still reach a conflict in another writable Area beside pending Goals.
    const ordered = [earlierArea, laterArea].sort((a, b) => a.prefix.localeCompare(b.prefix));
    const retired = async (area: Area, protectedHistory = false) => {
      const { created } = await engine.createTask(
        area.id,
        { title: 'Check the report', requestApproval: { reason: 'Read the original report once.' } },
        OWNER,
      );
      const gate = created[0]!;
      await engine.writeTask(
        area.id,
        gate.id,
        {
          expectedVersion: gate.version,
          metadata: {
            [MAINTENANCE]: {
              action: 'obsolete',
              permission: 'none',
              events: protectedHistory ? [{ action: 'declined' }] : [],
            },
          },
          close: { resolution: 'wont-do', reason: 'Imported retirement' },
        },
        OWNER,
      );
      return gate.id;
    };
    const protectedId = await retired(ordered[0]!, true);
    const conflict = await retired(ordered[1]!);
    await retired(privateArea);

    const returning = api({
      engine,
      principal: granted({ [earlierArea.id]: 'write', [laterArea.id]: 'write', [privateArea.id]: 'read' }),
    });
    const observed = await read<MaintenanceInbox>(returning, 'list_maintenance_reviews', { area: privateArea.id });
    expect(observed.reviews).toHaveLength(1);
    const first = await read<MaintenanceInbox>(returning, 'list_maintenance_reviews', { limit: 1 });
    expect(first.approvalConflicts).toBeUndefined();
    expect(first.nextApproval).toBe(protectedId);
    expect(await read(returning, 'list_maintenance_reviews', { after_approval: first.nextApproval })).toEqual({
      reviews: [],
      next: null,
      approvalConflicts: [{ taskId: conflict, areaId: ordered[1]!.id, reviewReason: expect.any(String) }],
    });
    expect(first.reviews).toEqual([
      expect.objectContaining({
        areaId: laterArea.id,
        goalId: firstGoal.id,
        criterionVersion: firstGoal.criterionVersion,
      }),
    ]);
    expect(first.next).toBe(first.reviews[0]?.id);
    const second = await read<MaintenanceInbox>(returning, 'list_maintenance_reviews', { after: first.next, limit: 1 });
    expect(second.reviews).toEqual([
      expect.objectContaining({
        areaId: earlierArea.id,
        goalId: secondGoal.id,
        criterionVersion: secondGoal.criterionVersion,
      }),
    ]);
    expect(second.next).toBeNull();

    const scoped = await read<MaintenanceInbox>(returning, 'list_maintenance_reviews', { area: earlierArea.prefix });
    const { areaId, ...review } = second.reviews[0]!;
    expect(areaId).toBe(earlierArea.id);
    expect(scoped.reviews).toEqual([review]);
    expect(scoped.next).toBeNull();
    expect(await read(returning, 'list_maintenance_reviews', { after: review.id })).toEqual({
      reviews: [],
      next: null,
    });
  });

  it('suggests a closed source with multiple unresolved findings within writable active Areas', async () => {
    const [area, readOnly, archived] = await Promise.all([newProject(engine), newProject(engine), newProject(engine)]);
    const add = async (where: Area, input: CreateTaskInput) => (await engine.createTask(where.id, input, OWNER)).task;
    const closedSource = (where: Area) => add(where, { title: 'Shipped the pilot', close: { reason: 'Shipped.' } });
    const finding = (where: Area, source: Task, input?: Partial<CreateTaskInput>) =>
      add(where, {
        title: 'A finding from the pilot',
        links: [{ direction: 'depends-on', taskId: source.id, type: 'discovered-from' }],
        ...input,
      });
    const [source, privateSource, archivedSource] = await Promise.all([
      closedSource(area),
      closedSource(readOnly),
      closedSource(archived),
    ]);
    const parent = await add(area, { title: 'Pilot improvements', type: 'epic' });
    const [first] = await Promise.all([
      finding(area, source),
      finding(area, source, { deferUntil: '2027-01-01T12:00:00.000Z' }),
      finding(area, source, { parentId: parent.id }),
      finding(area, source, { labels: ['independent'] }),
      finding(area, source, { close: { reason: 'Already addressed.' } }),
      finding(readOnly, source),
      finding(readOnly, privateSource),
      finding(readOnly, privateSource),
      finding(archived, archivedSource),
      finding(archived, archivedSource),
    ]);
    await engine.updateArea(archived.id, { disabled: true });

    const principal = granted({ [area.id]: 'write', [readOnly.id]: 'read', [archived.id]: 'write' });
    const agent = api({ engine, now: time.now, principal });
    const inbox = (args: Record<string, unknown> = {}) =>
      read<MaintenanceInbox>(agent, 'list_maintenance_reviews', args);
    const suggestion = { taskId: source.id, areaId: area.id, count: 2 };
    expect(await inbox()).toEqual({ reviews: [], next: null, unclassifiedDiscoveries: suggestion });
    expect((await inbox({ area: area.id })).unclassifiedDiscoveries).toEqual(suggestion);
    expect((await inbox({ area: readOnly.id })).unclassifiedDiscoveries).toBeUndefined();
    expect((await inbox({ after_approval: source.id })).unclassifiedDiscoveries).toBeUndefined();

    await engine.writeTask(area.id, first.id, { expectedVersion: first.version, addLabels: ['independent'] }, AGENT);
    expect(await inbox()).toEqual({ reviews: [], next: null });
  });

  it('suggests an old-task recheck only after pending reviews are handled', async () => {
    const localTime = clock('2026-09-01T12:00:00.000Z');
    const local = createEngine(storeDatabase(), { now: localTime.now });
    const [area, archived, privateArea] = await Promise.all([newProject(local), newProject(local), newProject(local)]);
    const { task: recent } = await local.createTask(area.id, { title: 'Recently discussed work' }, OWNER);
    const { task: candidate } = await local.createTask(
      area.id,
      { title: 'Recheck an old task', dueAt: '2026-09-15T12:00:00.000Z' },
      OWNER,
    );
    await local.createTask(area.id, { title: 'A person must do this', labels: ['human'] }, OWNER);
    await local.createTask(area.id, { title: 'Already claimed', claim: true }, AGENT);
    await local.createTask(area.id, { title: 'Scheduled work', dueAt: '2026-12-01T12:00:00.000Z' }, OWNER);
    const { task: waitingParent } = await local.createTask(
      area.id,
      { title: 'Waiting on a gate', requestApproval: { reason: 'Approve a separate action.' } },
      OWNER,
    );
    await local.createTask(area.id, { title: 'Waits through the parent', parentId: waitingParent.id }, OWNER);
    await local.createTask(archived.id, { title: 'Work in an archived Area' }, OWNER);
    await local.createTask(privateArea.id, { title: 'Work outside this grant' }, OWNER);

    const principal = granted({ [privateArea.id]: 'read', [area.id]: 'write', [archived.id]: 'write' });
    const writer = api({ engine: local, now: localTime.now, principal });
    const evidence = { task: candidate.id, text: 'Recorded the latest design check.' };
    localTime.advance(24 * 60);
    const evidenceAt = localTime.now();
    const firstComment = await read<{ commentId: string }>(writer, 'comment_on_task', evidence);
    localTime.advance(45 * 24 * 60);
    await local.addComment(area.id, recent.id, 'Confirmed this work is still needed today.', AGENT);
    await local.updateArea(archived.id, { disabled: true });
    const { task: decision } = await local.createTask(
      area.id,
      { title: 'Choose the new direction', type: 'decision', labels: ['human'], choices: CHOICES },
      OWNER,
    );
    const owner = api({ engine: local, principal: PERSON, now: localTime.now });
    expect(
      (await send(owner, 'POST', `/api/tasks/${decision.id}/choose`, { projectId: area.id, option: 'a' })).status,
    ).toBe(200);
    const meter = newMeter();
    const agent = api({ meter, now: localTime.now, principal });
    const waiting = await read<MaintenanceInbox>(agent, 'list_maintenance_reviews', {});
    expect(waiting.reviews).toEqual([expect.objectContaining({ taskId: decision.id })]);
    expect(waiting).not.toHaveProperty('recheck');
    expect(meter.rowsWritten).toBe(0);
    // One page of decisions plus the two independent historical suggestions.
    expect(meter.statements).toBe(3);
    await local.resolveMaintenance(
      area.id,
      waiting.reviews[0]!.id,
      {
        outcome: 'routine',
        reason: 'The current plan already covers the answer.',
      },
      AGENT,
    );

    Object.assign(meter, newMeter());
    const fallback = await read<MaintenanceInbox>(agent, 'list_maintenance_reviews', {});
    expect(fallback).toEqual({
      reviews: [],
      next: null,
      recheck: { taskId: candidate.id, areaId: area.id, title: candidate.title, lastActivityAt: evidenceAt },
    });
    expect(meter.rowsWritten).toBe(0);
    expect(meter.statements).toBe(4);
    Object.assign(meter, newMeter());
    expect(await read(agent, 'list_maintenance_reviews', { after: waiting.reviews[0]!.id })).toEqual({
      reviews: [],
      next: null,
    });
    expect(meter).toMatchObject({ statements: 1, rowsWritten: 0 });

    const recheckComment = await read<{ commentId: string; replayed: boolean }>(writer, 'comment_on_task', evidence);
    expect(recheckComment).toMatchObject({ replayed: false });
    expect(recheckComment.commentId).not.toBe(firstComment.commentId);
    expect(await read(writer, 'comment_on_task', evidence)).toMatchObject({
      commentId: recheckComment.commentId,
      replayed: true,
    });
    Object.assign(meter, newMeter());
    expect(await read(agent, 'list_maintenance_reviews', {})).toEqual({ reviews: [], next: null });
    expect(meter).toMatchObject({ statements: 4, rowsWritten: 0 });
  });
});

describe('POST /api/tasks/:id/choose', () => {
  it('records the pick, comments it and hands any task but a decision back to ready work', async () => {
    const { task: asked } = await task({ choices: CHOICES });
    await engine.writeTask(
      project.id,
      asked.id,
      { expectedVersion: 1, set: { assignee: AGENT.name, status: 'in_progress' } },
      AGENT,
    );

    const picked = await post(`/api/tasks/${asked.id}/choose`, { option: 'b', note: 'Ship it Friday' });

    expect(picked.status).toBe(200);
    expect(picked.body.task).toMatchObject({
      id: asked.id,
      status: 'open',
      assignee: null,
      labels: ['ui'],
      choice: { option: 'b', label: 'Redirect to the new page', by: 'Person', at: time.now(), note: 'Ship it Friday' },
    });
    expect(await texts(asked.id)).toEqual(['Chose (b) Redirect to the new page. Ship it Friday']);
    // The pick, its comment and the hand-back are one change.
    expect((await current(asked.id)).version).toBe(3);
  });

  it('closes a decision on the pick, past an open blocker and another holder', async () => {
    const { task: blocker } = await engine.createTask(project.id, { title: 'Blocker' }, OWNER);
    const { task: decision } = await task({
      type: 'decision',
      choices: CHOICES,
      links: [{ direction: 'depends-on', taskId: blocker.id, type: 'blocks' }],
    });
    await engine.writeTask(project.id, decision.id, { expectedVersion: 1, set: { assignee: AGENT.name } }, AGENT);

    const picked = await post(`/api/tasks/${decision.id}/choose`, { option: 'a' });

    expect(picked.body.task).toMatchObject({
      status: 'closed',
      closeReason: 'Chose (a) Keep the old page',
      resolution: 'done',
      closedBy: 'Person',
    });
  });

  it('previews which direct waiters become ready, then reports readiness after the pick', async () => {
    const { task: decision } = await task({ type: 'decision', choices: CHOICES });
    const waits = { direction: 'depends-on', taskId: decision.id, type: 'blocks' } as const;
    const { task: scheduling } = await task({ title: 'Schedule the pilot sessions', labels: [], links: [waits] });
    const { task: timing } = await task({ title: 'Test the timing setup', labels: [] });
    const { task: parent } = await task({
      title: 'Prepare the pilot',
      labels: [],
      links: [{ ...waits, taskId: timing.id }],
    });
    const { task: pilotBrief } = await task({
      title: 'Update the pilot brief',
      labels: [],
      parentId: parent.id,
      links: [waits],
    });
    const hiddenProject = await newProject(engine);
    const { task: hidden } = await engine.createTask(hiddenProject.id, { title: 'Hidden work' }, OWNER);
    // Exercise the read's project scope even if a legacy store holds a cross-project blocker.
    await storeDatabase()
      .prepare("INSERT INTO task_edges (task_id, depends_on_id, type, created_at) VALUES (?1, ?2, 'blocks', ?3)")
      .bind(hidden.id, decision.id, time.now())
      .run();
    const scoped = api({ principal: granted({ [project.id]: 'read' }), now: time.now, engine });
    const path = `/api/tasks/${decision.id}/decision-impact?project=${project.id}`;
    const first = await get(scoped, `${path}&limit=1`);
    const next = await get(scoped, `${path}&after=${String(first.body.next)}`);
    const expected = [
      { id: scheduling.id, title: scheduling.title, ready: true },
      { id: pilotBrief.id, title: pilotBrief.title, ready: false },
    ].sort((a, b) => a.id.localeCompare(b.id));
    expect(first).toMatchObject({ status: 200, body: { tasks: expected.slice(0, 1), next: expected[0]!.id } });
    expect(next).toMatchObject({ status: 200, body: { tasks: expected.slice(1), next: null } });
    expect(await read(scoped, 'get_decision_impact', { task: decision.id, limit: 1 })).toEqual(first.body);
    expect(
      await read(scoped, 'get_decision_impact', { task: decision.id, area: project.key, after: first.body.next }),
    ).toEqual(next.body);
    const hiddenReader = api({ principal: granted({ [hiddenProject.id]: 'read' }), now: time.now, engine });
    expect((await callTool(hiddenReader, 'get_decision_impact', { task: decision.id })).refusal).toMatchObject({
      text: expect.stringContaining('no accessible Area'),
    });
    expect(await current(scheduling.id)).toMatchObject({ ready: false });
    expect(await current(decision.id)).toMatchObject({ status: 'open', choice: null });

    const picked = await post(`/api/tasks/${decision.id}/choose`, { option: 'b' });
    expect(picked.body.task).toMatchObject({ status: 'closed', choice: { by: 'Person', option: 'b' } });
    expect(await get(scoped, `${path}&answered=true`)).toMatchObject({
      status: 200,
      body: { tasks: expected, next: null },
    });
    expect(await read(scoped, 'get_decision_impact', { task: decision.id, answered: true })).toEqual({
      review: null,
      tasks: expected,
      next: null,
    });
    expect(await current(scheduling.id)).toMatchObject({ ready: true });
    expect(await current(pilotBrief.id)).toMatchObject({ ready: false });
  });

  it('names why it refuses: no options, an option not offered, a closed task, open children or an approval', async () => {
    const refused = async (id: string, option: string) => {
      const answer = await post(`/api/tasks/${id}/choose`, { option });
      expect(answer.status, JSON.stringify(answer.body)).toBe(409);
      expect(answer.body.error).toBe('task_refused');
      return answer.body.detail;
    };
    const { task: plain } = await task();
    expect(await refused(plain.id, 'b')).toBe(`${plain.id} offers no options to choose from.`);
    const { task: asked } = await task({ choices: CHOICES });
    expect(await refused(asked.id, 'e')).toBe(`${asked.id} offers (a), (b) and (c), not (e).`);
    const { task: closed } = await task({ choices: CHOICES });
    await engine.writeTask(
      project.id,
      closed.id,
      { expectedVersion: 1, close: { reason: 'Gone', resolution: 'wont-do' } },
      OWNER,
    );
    expect(await refused(closed.id, 'b')).toBe(`${closed.id} is already closed.`);
    const { task: parent } = await task({ type: 'decision', choices: CHOICES });
    const { task: child } = await engine.createTask(project.id, { title: 'Child', parentId: parent.id }, OWNER);
    expect(await refused(parent.id, 'b')).toBe(`${parent.id} has open tasks under it: ${child.id}.`);
    const { task: gated, created } = await task({
      type: 'decision',
      choices: CHOICES,
      requestApproval: { reason: 'Spend once' },
    });
    expect(await refused(gated.id, 'b')).toBe(`${gated.id} waits on approval ${created[0]!.id}. Approve it first.`);
    expect(await refused(created[0]!.id, 'a')).toBe(`${created[0]!.id} is an approval: approve it instead.`);
  });

  it('refuses a second pick, and finishes an interrupted one for the same person and option', async () => {
    const { task: asked } = await task({ choices: CHOICES });
    // Recorded but not commented, as a pick NoticeOS interrupted after its first step leaves it.
    const earlier = { option: 'b', label: 'Redirect to the new page', by: 'Person', at: '2026-10-16T12:00:00.000Z' };
    await engine.writeTask(project.id, asked.id, { expectedVersion: 1, set: { choice: earlier } }, OWNER);

    const other = await post(`/api/tasks/${asked.id}/choose`, { option: 'a' });
    expect(other).toEqual({
      status: 409,
      body: { error: 'task_refused', detail: `${asked.id} already has a choice: (b) Redirect to the new page.` },
    });
    const someoneElse = api({
      principal: { ...PERSON, id: 'person:other', name: 'Other Person' },
      now: time.now,
      engine,
    });
    expect((await post(`/api/tasks/${asked.id}/choose`, { option: 'b' }, {}, someoneElse)).status).toBe(409);

    const finished = await post(`/api/tasks/${asked.id}/choose`, { option: 'b' });
    expect(finished.status).toBe(200);
    expect(finished.body.task).toMatchObject({ status: 'open', labels: ['ui'], choice: earlier });
    expect(await texts(asked.id)).toEqual(['Chose (b) Redirect to the new page.']);
    // Commented and handed back: the pick is done, and a third is refused.
    expect((await post(`/api/tasks/${asked.id}/choose`, { option: 'b' })).status).toBe(409);
  });
});

describe('POST /api/tasks/:id/respond', () => {
  it('hands a task that is not a decision back to ready work with the answer as a comment', async () => {
    const { task: asked } = await task();
    await engine.writeTask(project.id, asked.id, { expectedVersion: 1, set: { assignee: AGENT.name } }, AGENT);

    const answered = await post(`/api/tasks/${asked.id}/respond`, { response: 'Use OAuth2' });

    expect(answered.body.task).toMatchObject({ status: 'open', assignee: null, labels: ['ui'], ready: true });
    expect(await texts(asked.id)).toEqual(['Answered: Use OAuth2']);
  });

  it('closes a decision on a free answer with the response, as Beads responded', async () => {
    const { task: decision } = await task({ type: 'decision' });
    const answered = await post(`/api/tasks/${decision.id}/respond`, { response: 'Use OAuth2' });
    expect(answered.body.task).toMatchObject({ status: 'closed', closeReason: 'Responded', closedBy: 'Person' });
    expect(await texts(decision.id)).toEqual(['Response: Use OAuth2']);
  });

  it('records a reply as given, never reading it as a pick of an option', async () => {
    for (const response of ['yes, your recommendation', 'Maybe the first?']) {
      const { task: decision } = await task({ type: 'decision', choices: CHOICES });
      const answered = await post(`/api/tasks/${decision.id}/respond`, { response });
      expect(answered.body.task, response).toMatchObject({
        status: 'closed',
        closeReason: 'Responded',
        choice: null,
        answer: { option: null, quote: response, recordedBy: 'Person', relayed: false },
      });
    }
  });

  it('refuses a task that waits on nobody, an approval and a reply too long for a comment', async () => {
    const { task: asked } = await task({ choices: CHOICES });
    const { task: plain } = await engine.createTask(project.id, { title: 'Nobody asked' }, OWNER);
    expect((await post(`/api/tasks/${plain.id}/respond`, { response: 'Yes' })).body).toEqual({
      error: 'task_refused',
      detail: `${plain.id} does not wait on a person's answer.`,
    });
    const long = await post(`/api/tasks/${asked.id}/respond`, { response: 'x'.repeat(4096 - 'Answered: '.length + 1) });
    expect(long.status).toBe(400);
    expect((await post(`/api/tasks/${asked.id}/respond`, { response: 'Yes', extra: 1 })).status).toBe(400);
    expect(await current(asked.id)).toMatchObject({ version: 1, commentCount: 0 });
  });

  it('answers a retry with the same Idempotency-Key once, and refuses the key for another answer', async () => {
    const { task: asked } = await task();
    const headers = { 'idempotency-key': `respond-${crypto.randomUUID()}` };
    const first = await post(`/api/tasks/${asked.id}/respond`, { response: 'Use OAuth2' }, headers);
    const again = await post(`/api/tasks/${asked.id}/respond`, { response: 'Use OAuth2' }, headers);
    expect(again).toEqual(first);
    expect(await texts(asked.id)).toEqual(['Answered: Use OAuth2']);
    expect(await post(`/api/tasks/${asked.id}/respond`, { response: 'Use SAML' }, headers)).toMatchObject({
      status: 409,
      body: { error: 'idempotency_conflict' },
    });
  });
});

describe('POST /api/tasks/:id/dismiss', () => {
  it('closes the ask as wont-do, with the reason the person gave', async () => {
    const { task: asked } = await task();
    const dismissed = await post(`/api/tasks/${asked.id}/dismiss`, { reason: 'Not this quarter' });
    expect(dismissed.body.task).toMatchObject({
      status: 'closed',
      resolution: 'wont-do',
      closeReason: 'Dismissed: Not this quarter',
      closedBy: 'Person',
    });
    const { task: plain } = await task();
    expect((await post(`/api/tasks/${plain.id}/dismiss`, {})).body.task).toMatchObject({ closeReason: 'Dismissed' });
  });

  it('takes a reason only as long as the close reason holds after "Dismissed: "', async () => {
    const most = 2048 - 'Dismissed: '.length;
    const { task: asked } = await task();
    expect(await post(`/api/tasks/${asked.id}/dismiss`, { reason: 'x'.repeat(most + 1) })).toEqual({
      status: 400,
      body: { error: 'invalid_request', detail: `reason (at most ${most} characters; this one has ${most + 1})` },
    });
    const dismissed = await post(`/api/tasks/${asked.id}/dismiss`, { reason: 'x'.repeat(most) });
    expect((dismissed.body.task as { closeReason: string }).closeReason).toHaveLength(2048);
  });

  it('closes a duplicate ask linked to the task it duplicates, and never as done', async () => {
    const { task: first } = await engine.createTask(project.id, { title: 'First ask' }, OWNER);
    const { task: again } = await task();
    const dismissed = await post(`/api/tasks/${again.id}/dismiss`, { resolution: 'duplicate', duplicateOf: first.id });
    expect(dismissed.body.task).toMatchObject({ resolution: 'duplicate', duplicateOf: first.id });
    expect((await current(again.id)).dependencies).toMatchObject([{ taskId: first.id, type: 'related' }]);
    const { task: other } = await task();
    expect((await post(`/api/tasks/${other.id}/dismiss`, { resolution: 'done' })).status).toBe(400);
    expect((await post(`/api/tasks/${other.id}/dismiss`, { duplicateOf: first.id })).status).toBe(400);
    expect(
      (await post(`/api/tasks/${other.id}/dismiss`, { resolution: 'duplicate', duplicateOf: `${project.prefix}-none` }))
        .status,
    ).toBe(404);
    expect((await current(other.id)).status).toBe('open');
  });
});

describe('POST /api/gates/:id/resolve', () => {
  it('approves the approval, recording the person, and frees the task waiting on it', async () => {
    const { task: waiting, created } = await task({ requestApproval: { reason: 'Deploy once' } });
    const gate = created[0]!;
    expect((await current(waiting.id)).ready).toBe(false);

    const approved = await post(`/api/gates/${gate.id}/resolve`, { reason: 'Go ahead' });

    expect(approved.body.task).toMatchObject({
      id: gate.id,
      status: 'closed',
      resolution: 'done',
      closeReason: 'Go ahead',
      closedBy: 'Person',
    });
    expect((await current(waiting.id)).ready).toBe(true);
    const history = await get(target, `/api/tasks/${gate.id}/history?project=${project.id}`);
    expect((history.body.changes as { actor: string; at: string }[])[0]).toMatchObject({
      actor: 'Person',
      at: time.now(),
    });
  });

  it('hands back a waiting task labelled human, as an approval an agent relays does, and leaves a decision as it is', async () => {
    const { task: waiting, created } = await task({ requestApproval: { reason: 'Upload the photos once' } });
    const gate = created[0]!;
    await engine.writeTask(
      project.id,
      waiting.id,
      { expectedVersion: 1, set: { assignee: AGENT.name, status: 'blocked' } },
      AGENT,
    );
    const { task: decision } = await task({
      type: 'decision',
      choices: CHOICES,
      links: [{ direction: 'depends-on', taskId: gate.id, type: 'blocks' }],
    });

    expect((await post(`/api/gates/${gate.id}/resolve`, {})).status).toBe(200);

    expect(await current(waiting.id)).toMatchObject({ status: 'open', assignee: null, labels: ['ui'], ready: true });
    expect(await texts(waiting.id)).toEqual([
      `Owner approval recorded on ${gate.id}. Continue only within that recorded scope; other approvals are unchanged.`,
    ]);
    expect(await current(decision.id)).toMatchObject({ labels: ['human', 'ui'], commentCount: 0 });
  });

  it('refuses a task that is not an approval and an approval already closed', async () => {
    const { task: plain } = await task();
    expect((await post(`/api/gates/${plain.id}/resolve`, {})).body).toEqual({
      error: 'task_refused',
      detail: `${plain.id} is not an approval.`,
    });
    const { created } = await task({ requestApproval: { reason: 'Spend once' } });
    expect((await post(`/api/gates/${created[0]!.id}/resolve`, {})).body.task).toMatchObject({
      closeReason: 'Approved',
    });
    expect((await post(`/api/gates/${created[0]!.id}/resolve`, {})).body).toEqual({
      error: 'task_refused',
      detail: `${created[0]!.id} is already closed.`,
    });
  });
});

describe('POST /api/gates/:id/decline', () => {
  it('records a direct decline with no permission and tells the waiting work', async () => {
    const { task: waiting, created } = await task({ requestApproval: { reason: 'Publish the update' } });
    const gate = created[0]!;
    const path = `/api/gates/${gate.id}/decline`;
    for (const principal of [WRITER, { ...WRITER, name: 'service:example' }]) {
      expect((await send(api({ principal, engine }), 'POST', path, { projectId: project.id })).status).toBe(403);
    }
    expect(await current(gate.id)).toMatchObject({ status: 'open' });
    const declined = await post(path, {});
    expect(declined.status).toBe(200);
    expect(declined.body.task).toMatchObject({
      status: 'closed',
      resolution: 'wont-do',
      answer: { option: 'decline', relayed: false, recordedBy: 'Person' },
    });
    expect((await current(gate.id)).metadata[MAINTENANCE]).toMatchObject({ approved: false, permission: 'none' });
    expect(await current(waiting.id)).toMatchObject({ status: 'open', labels: ['ui'], ready: true });
    expect(await texts(waiting.id)).toEqual([
      expect.stringContaining('The action must not happen without a new action-specific owner approval.'),
    ]);
  });

  it('declines an approval whose description is too long to quote in a comment', async () => {
    const { task: waiting, created } = await task({ requestApproval: { reason: 'Publish the update' } });
    const gate = created[0]!;
    await engine.writeTask(
      project.id,
      gate.id,
      { expectedVersion: gate.version, set: { description: 'x'.repeat(TASK_LIMITS.comment) } },
      OWNER,
    );
    expect(await post(`/api/gates/${gate.id}/decline`, {})).toMatchObject({
      status: 200,
      body: { task: { resolution: 'wont-do' } },
    });
    expect(await texts(waiting.id)).toEqual([expect.stringContaining(`Excluded action: see ${gate.id}.`)]);
  });
});

describe('POST /api/gates/:id/performed', () => {
  it('closes the approval as done by the person, read as done and not approved, and tells the waiting task no agent does it', async () => {
    const { task: waiting, created } = await task({
      requestApproval: { reason: 'Update the server to the merged commit' },
    });
    const gate = created[0]!;

    const reported = await post(`/api/gates/${gate.id}/performed`, { note: 'Updated it from my laptop.' });

    expect(reported.body.task).toMatchObject({
      id: gate.id,
      status: 'closed',
      resolution: 'done',
      closeReason: 'Did it myself: Updated it from my laptop.',
      closedBy: 'Person',
      proof: null,
      answer: { option: 'done', quote: 'Updated it from my laptop.', recordedBy: 'Person', relayed: false },
    });
    expect((await current(gate.id)).metadata[MAINTENANCE]).toMatchObject({
      action: 'owner_performed',
      performedBy: 'Person',
      verification: 'person',
      permission: 'none',
    });
    expect(await current(waiting.id)).toMatchObject({ status: 'open', labels: ['ui'], ready: true });
    expect(await texts(waiting.id)).toEqual([
      `Person did the action of ${gate.id} themselves, so no agent does it. Check the result yourself before continuing.`,
    ]);
  });

  it('closes without a note, and refuses a task that is not an approval and a closed approval, writing nothing', async () => {
    const { created } = await task({ requestApproval: { reason: 'Rotate the key once' } });
    expect((await post(`/api/gates/${created[0]!.id}/performed`, {})).body.task).toMatchObject({
      closeReason: 'Did it myself',
      answer: { option: 'done', quote: null },
    });
    const { task: plain } = await task();
    const before = await Promise.all([plain.id, created[0]!.id].map(current));
    expect((await post(`/api/gates/${plain.id}/performed`, {})).body).toEqual({
      error: 'task_refused',
      detail: `${plain.id} is not an approval.`,
    });
    expect((await post(`/api/gates/${created[0]!.id}/performed`, {})).body).toEqual({
      error: 'task_refused',
      detail: `${created[0]!.id} is already closed.`,
    });
    expect(await Promise.all([plain.id, created[0]!.id].map(current))).toEqual(before);
  });

  it('completes an equivalent outcome without changing ticks, notes or stuck marks, and tells waiting work to check it', async () => {
    const { waiting, gate } = await doRequest();
    await post(`/api/gates/${gate}/steps`, { step: 1, done: true });
    await post(`/api/gates/${gate}/steps`, {
      step: 2,
      note: 'Used the installer.',
      stuck: 'The script was unavailable.',
    });
    const steps = (await current(gate)).steps;
    const { proposalVersion } = (await get(target, `/api/tasks/${gate}?project=${project.id}`)).body;
    const reported = await post(`/api/gates/${gate}/performed`, {
      note: 'Updated through the installer instead.',
      proposalVersion,
    });

    expect(reported.body.task).toMatchObject({
      status: 'closed',
      resolution: 'done',
      closedBy: 'Person',
      closeReason: 'Did it myself: Updated through the installer instead.',
      steps,
      answer: { option: 'done', quote: 'Updated through the installer instead.', relayed: false, proposalVersion },
    });
    expect((await current(gate)).steps).toEqual(steps);
    expect((await current(gate)).metadata[MAINTENANCE]).toMatchObject({
      action: 'owner_performed',
      performedBy: 'Person',
      permission: 'none',
      verification: 'person',
    });
    expect(await current(waiting.id)).toMatchObject({ status: 'open', assignee: null, labels: ['ui'], ready: true });
    expect(await texts(waiting.id)).toContain(
      `Person did the action of ${gate} themselves, so no agent does it. Check the result yourself before continuing.`,
    );
  });

  it('completes an unticked request without a note, replays its retry once, and refuses a later completion', async () => {
    const { waiting, gate } = await doRequest();
    const headers = { 'Idempotency-Key': crypto.randomUUID() };
    const first = await post(`/api/gates/${gate}/performed`, {}, headers);
    expect(first.body.task).toMatchObject({
      status: 'closed',
      closeReason: 'Did it myself',
      answer: { option: 'done', quote: null },
    });
    expect((await current(gate)).steps!.every((step) => step.done === null)).toBe(true);
    const before = await texts(waiting.id);
    expect((await post(`/api/gates/${gate}/performed`, {}, headers)).body).toEqual(first.body);
    expect(await texts(waiting.id)).toEqual(before);
    expect((await post(`/api/gates/${gate}/performed`, {})).status).toBe(409);
  });

  it('refuses an old proposal without closing the request or unblocking its waiting work', async () => {
    const { waiting, gate } = await doRequest();
    const { proposalVersion } = (await get(target, `/api/tasks/${gate}?project=${project.id}`)).body;
    const before = await current(gate);
    await engine.writeTask(
      project.id,
      gate,
      { expectedVersion: before.version, set: { title: 'Update to another release' } },
      OWNER,
    );
    const unchanged = await current(gate);
    const result = await post(`/api/gates/${gate}/performed`, { proposalVersion });
    expect(result).toMatchObject({ status: 409, body: { error: 'task_refused', field: 'proposalVersion' } });
    expect(await current(gate)).toEqual(unchanged);
    expect((await current(waiting.id)).ready).toBe(false);
  });
});

describe('POST /api/gates/:id/steps', () => {
  type Step = NonNullable<Task['steps']>[number];
  const tick = (gate: string, body: Record<string, unknown>) => post(`/api/gates/${gate}/steps`, body);
  const stepsOf = (answer: { body: Record<string, unknown> }) => (answer.body.task as { steps: Step[] }).steps;

  it('records each tick with the person and the time, in any order, and frees the waiting task on the last', async () => {
    const { waiting, gate } = await doRequest();
    const { proposalVersion } = (await get(target, `/api/tasks/${gate}?project=${project.id}`)).body;
    expect(waiting.ready).toBe(false);

    const third = await tick(gate, { step: 3, done: true, proposalVersion });
    expect(third.body.task).toMatchObject({ status: 'open' });
    expect(stepsOf(third).map((step) => step.done)).toEqual([null, null, { by: 'Person', at: time.now() }]);
    time.advance(5);
    await tick(gate, { step: 1, done: true, proposalVersion });
    expect(await current(waiting.id)).toMatchObject({ ready: false, labels: ['human', 'ui'] });
    time.advance(5);
    const last = await tick(gate, { step: 2, done: true, proposalVersion });

    expect(last.body.task).toMatchObject({
      status: 'closed',
      resolution: 'done',
      closedBy: 'Person',
      closedAt: time.now(),
    });
    expect(stepsOf(last).map((step) => step.done?.at)).toEqual([
      '2026-11-06T12:05:00.000Z',
      time.now(),
      '2026-11-06T12:00:00.000Z',
    ]);
    expect(stepsOf(last).map(({ text, command }) => ({ text, command }))).toEqual(
      STEPS.map((step) => ({ text: step.text, command: 'command' in step ? step.command : null })),
    );
    expect(await current(waiting.id)).toMatchObject({ status: 'open', assignee: null, ready: true, labels: ['ui'] });
    expect(await texts(waiting.id)).toEqual([expect.stringContaining(gate)]);
    const history = (await get(target, `/api/tasks/${gate}/history?project=${project.id}`)).body.changes as {
      actor: string;
      fields: Record<string, unknown>;
    }[];
    // Newest first: the three ticks, then the agent's filing of the steps.
    expect(history.filter((change) => 'steps' in change.fields).map((change) => change.actor)).toEqual([
      'Person',
      'Person',
      'Person',
      AGENT.name,
    ]);
  });

  it('marks where the person is stuck and why, tells the waiting task, and clears the mark on a tick', async () => {
    const { waiting, gate } = await doRequest();
    await tick(gate, { step: 1, done: true });

    const stuck = await tick(gate, { step: 2, stuck: 'The host asks for a password.' });

    expect(stuck.body.task).toMatchObject({ status: 'open' });
    expect(stepsOf(stuck)[1]).toMatchObject({
      done: null,
      stuck: { reason: 'The host asks for a password.', by: 'Person', at: time.now() },
    });
    expect(await current(waiting.id)).toMatchObject({ ready: false });
    expect(await texts(waiting.id)).toEqual([expect.stringContaining('The host asks for a password.')]);
    const version = (await current(gate)).version;
    await tick(gate, { step: 2, stuck: 'The host asks for a password.' });
    expect((await current(gate)).version).toBe(version);

    const ticked = await tick(gate, { step: 2, done: true });
    expect(stepsOf(ticked)[1]).toMatchObject({ done: { by: 'Person' }, stuck: null });
    const again = await tick(gate, { step: 1, stuck: 'The backup failed after all.' });
    expect(stepsOf(again)[0]).toMatchObject({ done: null, stuck: { reason: 'The backup failed after all.' } });
    expect(again.body.task).toMatchObject({ status: 'open' });
  });

  it('keeps a note on a step with who left it, takes it off, and unticks a step', async () => {
    const { gate } = await doRequest();
    const noted = await tick(gate, { step: 3, done: true, note: 'Signed in as the demo visitor.' });
    expect(stepsOf(noted)[2]).toMatchObject({
      done: { by: 'Person' },
      note: { text: 'Signed in as the demo visitor.', by: 'Person', at: time.now() },
    });
    const cleared = await tick(gate, { step: 3, done: false, note: null });
    expect(stepsOf(cleared)[2]).toMatchObject({ done: null, note: null });
    expect(cleared.body.task).toMatchObject({ status: 'open' });
  });

  it('refuses an approval of the request, a step it does not have and a closed request, writing nothing', async () => {
    const { gate } = await doRequest();
    expect(await post(`/api/gates/${gate}/resolve`, {})).toMatchObject({
      status: 409,
      body: { error: 'task_refused' },
    });
    expect(await tick(gate, { step: 4, done: true })).toMatchObject({ status: 400, body: { field: 'step' } });
    expect((await tick(gate, { step: 1 })).status).toBe(400);
    expect((await tick(gate, { step: 1, done: true, stuck: 'Both.' })).status).toBe(400);
    expect(await current(gate)).toMatchObject({ status: 'open', version: 1 });

    const { created } = await task({ requestApproval: { reason: 'Deploy once' } });
    expect(await tick(created[0]!.id, { step: 1, done: true })).toMatchObject({ status: 409 });
    for (const step of [1, 2, 3]) await tick(gate, { step, done: true });
    expect(await tick(gate, { step: 1, done: false })).toEqual({
      status: 409,
      body: { error: 'task_refused', detail: `${gate} is already closed.` },
    });
  });
});

describe('POST /api/tasks/:id/accept', () => {
  const CRITERIA =
    '- Contributions are live.\n- An accountant confirms the tax\n  treatment.\n- The docs say how to give.';
  const shownOn = async (id: string) =>
    (await get(target, `/api/tasks/${id}?project=${project.id}`)).body.proposalVersion as string;
  const accept = async (id: string, body: Record<string, unknown>) =>
    post(`/api/tasks/${id}/accept`, { proposalVersion: await shownOn(id), ...body });

  it('keeps a Project open when work reopens beneath a manually closed phase', async () => {
    const criterion = 'Returning users can sign in with a screen reader.';
    const { task: launch } = await engine.createBoundedProject(
      project.id,
      { title: 'Improve sign-in accessibility', acceptance: criterion },
      OWNER,
    );
    const { task: phase } = await task({
      title: 'Improve the sign-in form',
      type: 'epic',
      parentId: launch.id,
      labels: [],
    });
    const { task: leaf } = await task({ title: 'Label the sign-in form', parentId: phase.id, labels: [] });
    const { task: finished } = await engine.writeTask(
      project.id,
      leaf.id,
      { expectedVersion: leaf.version, close: { resolution: 'done', reason: 'Added a form label.' } },
      OWNER,
    );
    expect((await post(`/api/tasks/${phase.id}/close`, { reason: 'Verified the form has a label.' })).status).toBe(200);
    const { task: reopened } = await engine.writeTask(
      project.id,
      leaf.id,
      { expectedVersion: finished.version, reopen: true },
      OWNER,
    );
    expect((await current(phase.id)).status).toBe('closed');

    const refused = { status: 409, body: { error: 'task_refused', detail: expect.stringContaining(leaf.id) } };
    expect(await accept(launch.id, { met: [1] })).toMatchObject(refused);
    const proof = {
      reason: 'Checked the sign-in outcome.',
      checks: [{ criterion, evidence: 'Signed in with a screen reader using the fixture.' }],
    };
    expect(await post(`/api/tasks/${launch.id}/close`, proof)).toMatchObject(refused);
    const agent = api({ engine, principal: WRITER, now: time.now });
    expect((await callTool(agent, 'close_task', { task: launch.id, ...proof })).refused).toContain(leaf.id);
    expect((await current(launch.id)).status).toBe('open');

    await engine.writeTask(
      project.id,
      leaf.id,
      { expectedVersion: reopened.version, close: { resolution: 'done', reason: 'Fixed the accessible label.' } },
      OWNER,
    );
    expect(await post(`/api/tasks/${launch.id}/close`, proof)).toMatchObject({
      status: 200,
      body: { task: { status: 'closed' } },
    });
  });

  it('closes the task as done by the person, whoever holds it, each criterion met or waived, with their reason', async () => {
    const { task: work } = await engine.createTask(
      project.id,
      { title: 'Take contributions', acceptance: CRITERIA, claim: true },
      AGENT,
    );

    const accepted = await accept(work.id, { met: [3, 1], reason: 'I accept the tax risk.' });

    expect(accepted.status).toBe(200);
    expect(accepted.body.task).toMatchObject({
      status: 'closed',
      resolution: 'done',
      closedBy: 'Person',
      closeReason: 'I accept the tax risk.',
      proof: null,
      closeAcceptance: {
        by: 'Person',
        criteria: [
          { text: 'Contributions are live.', met: true },
          { text: 'An accountant confirms the tax treatment.', met: false },
          { text: 'The docs say how to give.', met: true },
        ],
      },
    });
    const { closeAcceptance } = accepted.body.task as { closeAcceptance: Record<string, unknown> };
    expect(closeAcceptance).not.toHaveProperty('relayed');
    const [closed] = await engine.listHistory(project.id, work.id, { limit: 1 });
    expect(closed).toMatchObject({
      kind: 'closed',
      actor: 'Person',
      changes: { close: { resolution: 'done', acceptance: closeAcceptance } },
    });
  });

  it('closes with its own reason when the person gives none, and with no criteria on a task that has none', async () => {
    const { task: work } = await engine.createTask(project.id, { title: 'Tidy the page' }, OWNER);
    const accepted = await accept(work.id, { met: [] });
    expect(accepted.body.task).toMatchObject({
      closeReason: 'Accepted as done',
      closeAcceptance: { by: 'Person', criteria: [] },
    });
  });

  it('is cleared by a reopen, whose history keeps it', async () => {
    const { task: work } = await engine.createTask(project.id, { title: 'Ship it', acceptance: '- Shipped.' }, OWNER);
    await accept(work.id, { met: [] });
    const reopened = await send(target, 'PATCH', `/api/tasks/${work.id}`, { projectId: project.id, status: 'open' });
    expect(reopened.body.task).toMatchObject({ status: 'open', closeAcceptance: null, resolution: null });
    const history = await engine.listHistory(project.id, work.id, { limit: 2 });
    expect(history.map((event) => event.kind)).toEqual(['reopened', 'closed']);
    expect(history[1]!.changes.close).toMatchObject({ acceptance: { criteria: [{ text: 'Shipped.', met: false }] } });
  });

  it('refuses a criterion the task lacks, an unread or stale proposal, a closed task, a request and a task waiting on one, writing nothing', async () => {
    const { task: work } = await engine.createTask(project.id, { title: 'Ship it', acceptance: CRITERIA }, OWNER);
    const shown = await shownOn(work.id);
    expect(await accept(work.id, { met: [4] })).toMatchObject({
      status: 400,
      body: { error: 'invalid_request', field: 'met' },
    });
    for (const met of [[0], [1, 1], '1'])
      expect(await accept(work.id, { met }), JSON.stringify(met)).toMatchObject({ status: 400 });
    expect(await post(`/api/tasks/${work.id}/accept`, { met: [] })).toMatchObject({
      status: 400,
      body: { field: 'proposalVersion' },
    });
    await engine.writeTask(
      project.id,
      work.id,
      { expectedVersion: 1, set: { acceptance: '- Something else.' } },
      OWNER,
    );
    expect(await post(`/api/tasks/${work.id}/accept`, { met: [], proposalVersion: shown })).toMatchObject({
      status: 409,
      body: { field: 'proposalVersion' },
    });
    expect(await current(work.id)).toMatchObject({ status: 'open', close: null, version: 2 });

    const { task: done } = await engine.createTask(project.id, { title: 'Done', close: { reason: 'Shipped' } }, OWNER);
    const { task: waiting, created } = await task({ requestApproval: { reason: 'Deploy once' } });
    for (const id of [done.id, created[0]!.id, waiting.id])
      expect(await accept(id, { met: [] }), id).toMatchObject({ status: 409, body: { error: 'task_refused' } });
    expect(await current(waiting.id)).toMatchObject({ status: 'open', close: null });
    expect(await current(created[0]!.id)).toMatchObject({ status: 'open', close: null });
  });
});

describe('POST /api/tasks/:id/release', () => {
  /** A task AGENT claimed, with work details and a comment, then left. */
  async function left(status: 'in_progress' | 'blocked' = 'in_progress') {
    const { task: made } = await engine.createTask(project.id, { title: 'Rebuild the home page' }, OWNER);
    await engine.writeTask(
      project.id,
      made.id,
      {
        expectedVersion: 1,
        set: {
          assignee: AGENT.name,
          status,
          assigneeFor: 'page-rebuild-2',
          work: { branch: 'agent-a/home', pr: 'https://example.com/pull/7', next: 'Write the hero copy' },
        },
      },
      AGENT,
    );
    await engine.addComment(project.id, made.id, 'Found the old layout\nin the theme.', AGENT);
    return current(made.id);
  }

  it('frees a task on the person’s call, keeping who held it and where the work stopped in a comment', async () => {
    const held = await left();
    time.advance(5);

    const freed = await post(`/api/tasks/${held.id}/release`, { holder: AGENT.name });

    expect(freed.status).toBe(200);
    expect(await current(held.id)).toMatchObject({ status: 'open', assignee: null, assigneeFor: null, work: {} });
    const comment = (await texts(held.id)).find((text) =>
      text.startsWith(`Person freed ${held.id} on their own call.`),
    );
    expect(comment).toBeDefined();
    for (const line of [
      `- Held by: ${AGENT.name} for page-rebuild-2`,
      `- Last activity: ${held.lastActivityAt}`,
      '- Next step: Write the hero copy',
      '- Branch: agent-a/home',
      '- Pull request: https://example.com/pull/7',
      'Found the old layout in the theme.',
    ])
      expect(comment).toContain(line);
    const [event] = (await engine.listHistory(project.id, held.id, { limit: 5 })).filter(
      (entry) => entry.kind !== 'commented',
    );
    expect(event).toMatchObject({ actor: 'Person', changes: { assignee: null, status: 'open' } });
  });

  it('refuses a free naming the holder the page showed once another agent holds the task, writing nothing', async () => {
    const shown = await left();
    await engine.writeTask(
      project.id,
      shown.id,
      { expectedVersion: shown.version, set: { assignee: null, status: 'open' } },
      AGENT,
    );
    const taken = await engine.writeTask(
      project.id,
      shown.id,
      { expectedVersion: shown.version + 1, set: { assignee: OTHER.name, status: 'in_progress' } },
      OTHER,
    );

    expect(await post(`/api/tasks/${shown.id}/release`, { holder: AGENT.name })).toMatchObject({
      status: 409,
      body: { error: 'task_refused' },
    });
    expect(await current(shown.id)).toMatchObject({
      status: 'in_progress',
      assignee: OTHER.name,
      version: taken.task.version,
    });
  });

  it('frees a task whose holder left work details as long as they may be, cutting each to fit one comment', async () => {
    const { task: made } = await engine.createTask(project.id, { title: 'Rebuild the pricing page' }, OWNER);
    const long = (detail: keyof typeof WORK_LIMITS) =>
      detail === 'pr' ? `https://example.com/${'p'.repeat(WORK_LIMITS.pr - 20)}` : 'w'.repeat(WORK_LIMITS[detail]);
    await engine.writeTask(
      project.id,
      made.id,
      {
        expectedVersion: 1,
        set: {
          assignee: AGENT.name,
          status: 'in_progress',
          work: Object.fromEntries(WORK_DETAILS.map((detail) => [detail, long(detail)])),
        },
      },
      AGENT,
    );

    const freed = await post(`/api/tasks/${made.id}/release`, {});

    expect(freed.status).toBe(200);
    const comment = (await texts(made.id)).find((text) => text.includes('on their own call'))!;
    expect(comment.length).toBeLessThanOrEqual(TASK_LIMITS.comment);
    expect(comment).toContain(`- Pull request: https://example.com/`);
    // The task's history keeps each detail whole.
    const history = await engine.listHistory(project.id, made.id, { limit: 10 });
    expect(JSON.stringify(history)).toContain(long('session'));
  });

  it('keeps a blocked task’s status, and refuses a task nobody holds and a closed one, writing nothing', async () => {
    const blocked = await left('blocked');
    await post(`/api/tasks/${blocked.id}/release`, {});
    expect(await current(blocked.id)).toMatchObject({ status: 'blocked', assignee: null });

    const { task: free } = await engine.createTask(project.id, { title: 'Nobody holds this' }, OWNER);
    const { task: done } = await engine.createTask(project.id, { title: 'Done', close: { reason: 'Shipped' } }, OWNER);
    for (const id of [free.id, done.id]) {
      expect(await post(`/api/tasks/${id}/release`, {}), id).toMatchObject({
        status: 409,
        body: { error: 'task_refused' },
      });
      expect((await current(id)).version, id).toBe(1);
    }
  });
});

describe('POST /api/tasks/:id/dispute', () => {
  it('needs an approval or an acceptance an agent recorded', async () => {
    const { task: work } = await engine.createTask(project.id, { title: 'Ship it' }, OWNER);
    const shown = (await get(target, `/api/tasks/${work.id}?project=${project.id}`)).body.proposalVersion as string;
    await post(`/api/tasks/${work.id}/accept`, { met: [], proposalVersion: shown });
    expect(await post(`/api/tasks/${work.id}/dispute`, {})).toMatchObject({
      status: 409,
      body: { error: 'task_refused' },
    });
    expect((await current(work.id)).status).toBe('closed');
  });

  it('needs an approval an agent recorded', async () => {
    const { created } = await task({ requestApproval: { reason: 'Deploy once' } });
    await post(`/api/gates/${created[0]!.id}/resolve`, {});
    expect(await post(`/api/tasks/${created[0]!.id}/dispute`, {})).toMatchObject({
      status: 409,
      body: { error: 'task_refused' },
    });
    expect((await current(created[0]!.id)).status).toBe('closed');
  });
});

describe('the proposal version a person answers', () => {
  const detail = async (id: string) => (await get(target, `/api/tasks/${id}?project=${project.id}`)).body;

  it('is on the task read, and on a board task while it waits on a person', async () => {
    const { task: asked } = await task({ choices: CHOICES });
    const { task: plain } = await engine.createTask(project.id, { title: 'Nobody asked' }, OWNER);
    const read = await detail(asked.id);
    expect(read.proposalVersion).toMatch(/^[0-9a-f]{32}$/u);
    expect((await detail(plain.id)).proposalVersion).toMatch(/^[0-9a-f]{32}$/u);
    const board = (await get(target, `/api/tasks?project=${project.id}`)).body.tasks as {
      id: string;
      proposalVersion: string | null;
    }[];
    expect(board.find((row) => row.id === asked.id)?.proposalVersion).toBe(read.proposalVersion);
    expect(board.find((row) => row.id === plain.id)?.proposalVersion).toBeNull();
  });

  it('records an answer with the version its page showed, and refuses one whose proposal changed since, writing nothing', async () => {
    const { task: asked } = await task({ choices: CHOICES });
    const shown = (await detail(asked.id)).proposalVersion as string;
    await engine.writeTask(project.id, asked.id, { expectedVersion: 1, set: { title: 'Asks a person again' } }, OWNER);
    const before = await current(asked.id);

    const stale = await post(`/api/tasks/${asked.id}/choose`, { option: 'b', proposalVersion: shown });

    expect(stale).toMatchObject({ status: 409, body: { error: 'task_refused', field: 'proposalVersion' } });
    expect(await current(asked.id)).toEqual(before);
    const fresh = (await detail(asked.id)).proposalVersion as string;
    const picked = await post(`/api/tasks/${asked.id}/choose`, { option: 'b', proposalVersion: fresh });
    expect(picked.body.task).toMatchObject({
      choice: { option: 'b' },
      answer: { option: 'b', quote: null, source: null, recordedBy: 'Person', relayed: false, proposalVersion: fresh },
    });
  });

  it('refuses a version that is not 32 hexadecimal characters, such as one of 12, writing nothing', async () => {
    const { task: asked } = await task();
    const shown = (await detail(asked.id)).proposalVersion as string;
    for (const proposalVersion of ['x', shown.slice(0, 12)]) {
      const refused = await post(`/api/tasks/${asked.id}/respond`, { response: 'Yes', proposalVersion });
      expect(refused, proposalVersion).toMatchObject({
        status: 400,
        body: { error: 'invalid_request', field: 'proposalVersion' },
      });
    }
    expect(await current(asked.id)).toMatchObject({ version: 1, commentCount: 0 });
  });

  it('records an approval with the version its page showed', async () => {
    const { created } = await task({ requestApproval: { reason: 'Deploy once' } });
    const gate = created[0]!;
    const shown = (await detail(gate.id)).proposalVersion as string;
    const approved = await post(`/api/gates/${gate.id}/resolve`, { proposalVersion: shown });
    expect(approved.body.task).toMatchObject({
      status: 'closed',
      answer: { option: 'approve', relayed: false, proposalVersion: shown },
    });
  });
});

describe('the read cache', () => {
  it('forgets a board once a decision changes a task on it', async () => {
    const db = storeDatabase();
    const cached = api({
      principal: PERSON,
      now: time.now,
      engine: cachedReads(createEngine(db, { now: time.now }), time.now),
    });
    const fresh = await newProject(cached.engine);
    const { task: asked } = await cached.engine.createTask(fresh.id, { title: 'Asks', labels: ['human'] }, OWNER);
    const board = async () =>
      ((await get(cached, `/api/tasks?project=${fresh.id}`)).body.tasks as { id: string; labels: string[] }[]).find(
        (entry) => entry.id === asked.id,
      );
    expect((await board())?.labels).toEqual(['human']);
    await send(cached, 'POST', `/api/tasks/${asked.id}/respond`, { projectId: fresh.id, response: 'Use OAuth2' });
    expect((await board())?.labels).toEqual([]);
  });
});
