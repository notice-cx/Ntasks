// An epic is a container with no work of its own (STATE-22): the write that
// leaves every task under it closed closes it too, recorded as Ntasks's
// change, and the write that opens one of them again reopens it.
import {
  NTASKS_ACTOR,
  type AreaId,
  type CreateTaskInput,
  type Task,
  type TaskEngine,
  type TaskResolution,
} from '@ntasks/domain';
import { describe, expect, it } from 'vitest';
import type { Database } from '../../src/engine/database.ts';
import { createEngine } from '../../src/engine/index.ts';
import { storeDatabase } from '../store.ts';
import { AGENT, engine, expectRefusal, newProject, OWNER } from './helpers.ts';

async function make(tasks: TaskEngine, projectId: AreaId, input: CreateTaskInput): Promise<Task> {
  return (await tasks.createTask(projectId, input, AGENT)).task;
}

async function read(tasks: TaskEngine, projectId: AreaId, taskId: string): Promise<Task> {
  return (await tasks.getTask(projectId, taskId))!;
}

async function close(tasks: TaskEngine, projectId: AreaId, taskId: string, resolution: TaskResolution = 'done') {
  const current = await read(tasks, projectId, taskId);
  return tasks.writeTask(
    projectId,
    taskId,
    { expectedVersion: current.version, close: { reason: 'Finished', resolution } },
    AGENT,
  );
}

async function reopen(tasks: TaskEngine, projectId: AreaId, taskId: string) {
  const current = await read(tasks, projectId, taskId);
  return tasks.writeTask(projectId, taskId, { expectedVersion: current.version, reopen: true }, AGENT);
}

/** An engine whose next batch first runs the hook a test sets, as another write landing between a write's read and its batch. */
function racedEngine() {
  const inner = storeDatabase();
  const race: { before: (() => Promise<unknown>) | null } = { before: null };
  const db: Database = {
    prepare: (sql) => inner.prepare(sql),
    keep: (key, value) => inner.keep(key, value),
    async batch(statements) {
      const hook = race.before;
      race.before = null;
      if (hook) await hook();
      return inner.batch(statements);
    },
  };
  return { tasks: createEngine(db), inner, race };
}

/** An epic with `count` tasks under it. */
async function epicWith(tasks: TaskEngine, projectId: AreaId, count: number, epic: Partial<CreateTaskInput> = {}) {
  const made = await make(tasks, projectId, { title: 'Launch', type: 'epic', ...epic });
  const children: Task[] = [];
  for (let index = 1; index <= count; index += 1)
    children.push(await make(tasks, projectId, { title: `Part ${index}`, parentId: made.id }));
  return { epic: made, children };
}

describe('an epic closes when its last open task does', () => {
  it('closes as done in the same write, by Ntasks, naming the task that closed last, and clears its holder’s work', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 2);
    await tasks.writeTask(
      project.id,
      epic.id,
      { expectedVersion: 1, set: { assignee: AGENT.name, status: 'in_progress', work: { next: 'Ship both parts' } } },
      AGENT,
    );
    await close(tasks, project.id, children[0]!.id);
    expect((await read(tasks, project.id, epic.id)).status).toBe('in_progress');

    const result = await close(tasks, project.id, children[1]!.id);

    const closed = await read(tasks, project.id, epic.id);
    expect(closed).toMatchObject({ status: 'closed', work: {}, assigneeFor: null });
    expect(closed.close).toMatchObject({ resolution: 'done', by: NTASKS_ACTOR, model: null });
    expect(closed.close?.reason).toContain(children[1]!.id);
    expect(result.epics?.map((task) => [task.id, task.status])).toEqual([[epic.id, 'closed']]);
    const [event] = await tasks.listHistory(project.id, epic.id, { limit: 1 });
    expect(event).toMatchObject({ kind: 'closed', actor: NTASKS_ACTOR, version: closed.version });
  });

  it('closes as done when any task under it closed as done, and as no longer needed when none shipped', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const mixed = await epicWith(tasks, project.id, 2);
    const dropped = await epicWith(tasks, project.id, 2);

    await close(tasks, project.id, mixed.children[0]!.id, 'wont-do');
    await close(tasks, project.id, mixed.children[1]!.id, 'done');
    await close(tasks, project.id, dropped.children[0]!.id, 'wont-do');
    await close(tasks, project.id, dropped.children[1]!.id, 'no-longer-needed');

    expect((await read(tasks, project.id, mixed.epic.id)).close?.resolution).toBe('done');
    expect((await read(tasks, project.id, dropped.epic.id)).close?.resolution).toBe('no-longer-needed');
  });

  it('settles an epic commented on beside the close, while leaving an edited epic to the write', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const commented = await epicWith(tasks, project.id, 1);
    const edited = await epicWith(tasks, project.id, 1);
    for (const { epic, children } of [commented, edited]) {
      const child = children[0]!;
      await tasks.writeTask(
        project.id,
        child.id,
        {
          expectedVersion: child.version,
          close: { reason: 'Finished', resolution: 'done' },
          others: [
            {
              taskId: epic.id,
              expectedVersion: epic.version,
              comment: 'The last task finished.',
              ...(epic.id === edited.epic.id ? { set: { title: 'Changed plan' } } : {}),
            },
          ],
        },
        AGENT,
      );
      expect(await tasks.listComments(project.id, epic.id)).toMatchObject([{ text: 'The last task finished.' }]);
    }
    expect(await read(tasks, project.id, commented.epic.id)).toMatchObject({ status: 'closed' });
    expect(await read(tasks, project.id, edited.epic.id)).toMatchObject({ status: 'open', title: 'Changed plan' });
  });

  it('closes a nested epic, then the epic above it when that was its last open task', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const outer = await make(tasks, project.id, { title: 'Release', type: 'epic' });
    const inner = await make(tasks, project.id, { title: 'Docs', type: 'epic', parentId: outer.id });
    const page = await make(tasks, project.id, { title: 'Write the page', parentId: inner.id });

    const result = await close(tasks, project.id, page.id, 'wont-do');

    expect(result.epics?.map((task) => task.id)).toEqual([inner.id, outer.id]);
    const above = await read(tasks, project.id, outer.id);
    expect(above.close).toMatchObject({ resolution: 'no-longer-needed', by: NTASKS_ACTOR });
    expect(above.close?.reason).toContain(inner.id);
  });

  it('keeps an epic and its parent open until the epic’s own criteria are verified', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const outer = await make(tasks, project.id, { title: 'Release', type: 'epic' });
    const { epic, children } = await epicWith(tasks, project.id, 1, {
      parentId: outer.id,
      acceptance: '## Launch\n- [x] The check passes.\n- [ ] The owner can open the dashboard.',
    });

    const result = await close(tasks, project.id, children[0]!.id);

    expect(result.epics).toBeUndefined();
    expect(await read(tasks, project.id, epic.id)).toMatchObject({ status: 'open', ready: true, close: null });
    expect(await read(tasks, project.id, outer.id)).toMatchObject({ status: 'open', close: null });

    const current = await read(tasks, project.id, epic.id);
    const verified = await tasks.writeTask(
      project.id,
      epic.id,
      {
        expectedVersion: current.version,
        close: { reason: 'Verified the dashboard opens using the owner fixture.', resolution: 'done' },
      },
      AGENT,
    );
    expect(verified.epics?.map((task) => [task.id, task.status])).toEqual([[outer.id, 'closed']]);
  });

  it('keeps an epic open when a discovery arrives as its last child closes', async () => {
    const { tasks, race } = racedEngine();
    const project = await newProject(tasks);
    const outer = await make(tasks, project.id, { title: 'Release', type: 'epic' });
    const { epic, children } = await epicWith(tasks, project.id, 1, { parentId: outer.id });
    const child = children[0]!;
    race.before = () =>
      make(tasks, project.id, {
        title: 'Review an issue we found',
        links: [{ direction: 'depends-on', taskId: epic.id, type: 'discovered-from' }],
      });

    await expectRefusal(close(tasks, project.id, child.id), 'version_conflict');
    const [finding] = await tasks.unclassifiedDiscoveryIds(project.id, epic.id, 5);
    expect(finding).toBeDefined();
    const settled = await close(tasks, project.id, child.id);
    expect(settled.epics).toBeUndefined();
    expect(await read(tasks, project.id, epic.id)).toMatchObject({ status: 'open' });
    expect(await read(tasks, project.id, outer.id)).toMatchObject({ status: 'open' });
    await expect(close(tasks, project.id, epic.id)).rejects.toMatchObject({
      refusal: 'unclassified_discoveries',
      message: expect.stringContaining(finding!),
    });

    const discovery = await read(tasks, project.id, finding!);
    await tasks.writeTask(
      project.id,
      discovery.id,
      { expectedVersion: discovery.version, addLabels: ['independent'] },
      AGENT,
    );
    const result = await close(tasks, project.id, epic.id);
    expect(result.epics?.map((task) => task.id)).toEqual([outer.id]);
    expect(await read(tasks, project.id, discovery.id)).toMatchObject({ status: 'open' });
  });

  it('closes an epic in the write that takes its keep-open label off', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 1, {
      labels: ['keep-open'],
      acceptance: '- [ ] Verify the dashboard.',
    });
    await close(tasks, project.id, children[0]!.id);

    const result = await tasks.writeTask(
      project.id,
      epic.id,
      {
        expectedVersion: (await read(tasks, project.id, epic.id)).version,
        removeLabels: ['keep-open'],
        set: { acceptance: '- [x] Verify the dashboard.' },
      },
      AGENT,
    );

    expect(result.epics?.map((task) => task.id)).toEqual([epic.id]);
    expect(await read(tasks, project.id, epic.id)).toMatchObject({
      status: 'closed',
      labels: [],
      close: { by: NTASKS_ACTOR, resolution: 'done' },
    });
  });

  it.each([
    ['open', '- [ ] Verify the dashboard.'],
    ['closed', '- [x] Verify the dashboard.'],
  ])('leaves a former Project %s when nesting it and removing keep-open together', async (status, acceptance) => {
    const tasks = engine();
    const area = await newProject(tasks);
    const outer = await make(tasks, area.id, { title: 'Release', type: 'epic' });
    const { epic, children } = await epicWith(tasks, area.id, 1, { labels: ['keep-open'], acceptance });
    const { task: project } = await tasks.createBoundedProject(area.id, { epicId: epic.id }, OWNER);
    await close(tasks, area.id, children[0]!.id);

    const result = await tasks.writeTask(
      area.id,
      project.id,
      { expectedVersion: project.version, removeLabels: ['keep-open'], set: { parentId: outer.id } },
      AGENT,
    );

    expect(result.task).toMatchObject({ parentId: outer.id, status, labels: [] });
    expect(await read(tasks, area.id, outer.id)).toMatchObject({ status });
  });

  it('decides again when another task under the epic closes between its read and its batch', async () => {
    const { tasks, race } = racedEngine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 2);
    // The other task closes after this write read it as open.
    race.before = () => close(tasks, project.id, children[1]!.id);

    const before = await read(tasks, project.id, children[0]!.id);
    await expectRefusal(close(tasks, project.id, children[0]!.id), 'version_conflict');
    // The refused batch wrote nothing: not the task's close, nor the epic's.
    expect(await read(tasks, project.id, children[0]!.id)).toMatchObject({ status: 'open', version: before.version });
    expect((await read(tasks, project.id, epic.id)).status).toBe('open');
    const [latest] = await tasks.listHistory(project.id, epic.id, { limit: 1 });
    expect(latest?.kind).not.toBe('closed');

    await close(tasks, project.id, children[0]!.id);
    expect((await read(tasks, project.id, epic.id)).status).toBe('closed');
  });

  it('decides again when how another task under the epic closed changes between its read and its batch', async () => {
    const { tasks, inner, race } = racedEngine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 2);
    await close(tasks, project.id, children[0]!.id, 'wont-do');
    // Read as won't do, the other task is done by the batch: the epic is done, not no longer needed.
    race.before = () =>
      inner
        .prepare("UPDATE tasks SET resolution = 'done', version = version + 1 WHERE id = ?1")
        .bind(children[0]!.id)
        .run();

    await expectRefusal(close(tasks, project.id, children[1]!.id, 'wont-do'), 'version_conflict');
    await close(tasks, project.id, children[1]!.id, 'wont-do');

    expect((await read(tasks, project.id, epic.id)).close?.resolution).toBe('done');
  });

  it('decides again when the epic’s criteria change between its read and its batch', async () => {
    const { tasks, race } = racedEngine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 1, { acceptance: '- [x] Existing check passes.' });
    race.before = () =>
      tasks.writeTask(
        project.id,
        epic.id,
        { expectedVersion: epic.version, set: { acceptance: '- [ ] Verify keyboard access.' } },
        AGENT,
      );

    await expectRefusal(close(tasks, project.id, children[0]!.id), 'version_conflict');
    const result = await close(tasks, project.id, children[0]!.id);

    expect(result.epics).toBeUndefined();
    expect(await read(tasks, project.id, epic.id)).toMatchObject({ status: 'open', close: null });
  });

  it('closes the epics above the 70 tasks one write closes together', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const outer = await make(tasks, project.id, { title: 'Release', type: 'epic' });
    const { epic, children } = await epicWith(tasks, project.id, 70, { parentId: outer.id });
    const [first, ...rest] = children;

    await tasks.writeTask(
      project.id,
      first!.id,
      {
        expectedVersion: 1,
        close: { reason: 'Finished', resolution: 'done' },
        others: rest.map((child) => ({
          taskId: child.id,
          expectedVersion: 1,
          close: { reason: 'Finished', resolution: 'done' },
        })),
      },
      AGENT,
    );

    for (const id of [epic.id, outer.id]) expect((await read(tasks, project.id, id)).status).toBe('closed');
  });

  it('closes an epic, naming the closed task that moved into it', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 1);
    await close(tasks, project.id, children[0]!.id);
    await tasks.writeTask(
      project.id,
      epic.id,
      { expectedVersion: (await read(tasks, project.id, epic.id)).version, reopen: true },
      OWNER,
    );
    const finished = await make(tasks, project.id, { title: 'Written elsewhere' });
    await close(tasks, project.id, finished.id);

    await tasks.writeTask(project.id, finished.id, { expectedVersion: 2, set: { parentId: epic.id } }, AGENT);

    const closed = await read(tasks, project.id, epic.id);
    expect(closed.close).toMatchObject({ by: NTASKS_ACTOR, resolution: 'done' });
    expect(closed.close?.reason).toMatch(new RegExp(`${finished.id}, already closed, moved into it`, 'u'));
  });

  it('closes an epic whose last open task moves out of it', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 2);
    const other = await make(tasks, project.id, { title: 'Next quarter', type: 'epic' });
    await close(tasks, project.id, children[0]!.id);

    await tasks.writeTask(project.id, children[1]!.id, { expectedVersion: 1, set: { parentId: other.id } }, AGENT);

    expect(await read(tasks, project.id, epic.id)).toMatchObject({ status: 'closed', close: { by: NTASKS_ACTOR } });
    expect((await read(tasks, project.id, other.id)).status).toBe('open');
  });
});

describe('an epic that stays open', () => {
  it('rechecks concurrent work before a Project and a child can both change', async () => {
    const { tasks, race } = racedEngine();
    const area = await newProject(tasks);
    const { task: root } = await tasks.createBoundedProject(area.id, { title: 'Publish the guide' }, OWNER);
    race.before = () => close(tasks, area.id, root.id);
    const child = await make(tasks, area.id, { title: 'Check the links', parentId: root.id });
    expect((await read(tasks, area.id, root.id)).status).toBe('open');

    await close(tasks, area.id, child.id);
    race.before = () => reopen(tasks, area.id, child.id);
    await expectRefusal(close(tasks, area.id, root.id), 'version_conflict');
    expect((await read(tasks, area.id, root.id)).status).toBe('open');
  });

  it('settles a Project around reopened work under a manually closed phase', async () => {
    const tasks = engine();
    const area = await newProject(tasks);
    const { task: project } = await tasks.createBoundedProject(
      area.id,
      { title: 'Release', acceptance: '- [ ] Returning users can sign in.' },
      OWNER,
    );
    const phase = await make(tasks, area.id, { title: 'Improve sign-in', type: 'epic', parentId: project.id });
    const nested = await make(tasks, area.id, { title: 'Label the form', parentId: phase.id });
    const sibling = await make(tasks, area.id, { title: 'Update the release notes', parentId: project.id });

    await close(tasks, area.id, nested.id);
    await close(tasks, area.id, phase.id);
    await reopen(tasks, area.id, nested.id);
    await close(tasks, area.id, sibling.id);

    expect(await read(tasks, area.id, project.id)).toMatchObject({ status: 'open' });
    const result = await close(tasks, area.id, nested.id);
    expect(result.epics?.map(({ id, status }) => [id, status])).toEqual([[project.id, 'closed']]);
    expect(await read(tasks, area.id, phase.id)).toMatchObject({ status: 'closed', close: { by: AGENT.name } });

    await reopen(tasks, area.id, nested.id);
    expect(await read(tasks, area.id, project.id)).toMatchObject({ status: 'open' });
    await close(tasks, area.id, nested.id);
    await close(tasks, area.id, project.id);
    await reopen(tasks, area.id, nested.id);

    expect(await read(tasks, area.id, project.id)).toMatchObject({ status: 'open', close: null });
    expect(await read(tasks, area.id, phase.id)).toMatchObject({ status: 'closed', close: { by: AGENT.name } });
  });

  it('with no task under it, even once its only task moves out', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 1);

    await tasks.writeTask(project.id, children[0]!.id, { expectedVersion: 1, set: { parentId: null } }, AGENT);

    expect((await read(tasks, project.id, epic.id)).status).toBe('open');
  });

  it('labelled keep-open', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 1, { labels: ['keep-open'] });

    const result = await close(tasks, project.id, children[0]!.id);

    expect(result.epics).toBeUndefined();
    expect((await read(tasks, project.id, epic.id)).status).toBe('open');
  });
});

/** Parks `taskId` until `deferUntil`, or with no date. */
async function park(tasks: TaskEngine, areaId: AreaId, taskId: string, deferUntil: string | null = null) {
  const current = await read(tasks, areaId, taskId);
  return tasks.writeTask(
    areaId,
    taskId,
    { expectedVersion: current.version, set: { status: 'deferred', deferUntil } },
    AGENT,
  );
}

describe('a Project with parked work', () => {
  it('closes when its last unfinished task is parked, and keeps the parked task under it', async () => {
    const tasks = engine();
    const area = await newProject(tasks);
    const { task: project } = await tasks.createBoundedProject(area.id, { title: 'Close the company' }, OWNER);
    const filed = await make(tasks, area.id, { title: 'File the dissolution form', parentId: project.id });
    const later = await make(tasks, area.id, { title: 'Ask a tax advisor', parentId: project.id });
    await close(tasks, area.id, filed.id);
    expect((await read(tasks, area.id, project.id)).status).toBe('open');

    const result = await park(tasks, area.id, later.id, '2027-02-01T00:00:00.000Z');

    expect(result.epics?.map(({ id, status }) => [id, status])).toEqual([[project.id, 'closed']]);
    const closed = await read(tasks, area.id, project.id);
    expect(closed.close).toMatchObject({ resolution: 'done', by: NTASKS_ACTOR });
    expect(closed.close?.reason).toBe(`Every task under this epic is closed or parked; ${later.id} was parked last.`);
    expect(await read(tasks, area.id, later.id)).toMatchObject({ status: 'deferred', parentId: project.id });
  });

  it('closes when its last unfinished task closes and the rest are parked, through a phase', async () => {
    const tasks = engine();
    const area = await newProject(tasks);
    const { task: project } = await tasks.createBoundedProject(area.id, { title: 'Release' }, OWNER);
    const phase = await make(tasks, area.id, { title: 'Docs', type: 'epic', parentId: project.id });
    const page = await make(tasks, area.id, { title: 'Write the page', parentId: phase.id });
    const video = await make(tasks, area.id, { title: 'Record a video', parentId: phase.id });
    await park(tasks, area.id, video.id);

    const result = await close(tasks, area.id, page.id);

    expect(result.epics?.map(({ id, status }) => [id, status])).toEqual([
      [phase.id, 'closed'],
      [project.id, 'closed'],
    ]);
    expect((await read(tasks, area.id, phase.id)).close?.reason).toBe(
      `Every task under this epic is closed or parked; ${page.id} closed last.`,
    );
  });

  it('stays open while nothing under it is closed, even with everything parked', async () => {
    const tasks = engine();
    const area = await newProject(tasks);
    const { task: project } = await tasks.createBoundedProject(area.id, { title: 'Plan the move' }, OWNER);
    const only = await make(tasks, area.id, { title: 'Find a flat', parentId: project.id });

    const result = await park(tasks, area.id, only.id);

    expect(result.epics).toBeUndefined();
    expect((await read(tasks, area.id, project.id)).status).toBe('open');
  });

  it('reopens, as Ntasks, when a parked task under it is opened again by hand', async () => {
    const tasks = engine();
    const area = await newProject(tasks);
    const { task: project } = await tasks.createBoundedProject(area.id, { title: 'Close the company' }, OWNER);
    const phase = await make(tasks, area.id, { title: 'Paperwork', type: 'epic', parentId: project.id });
    const filed = await make(tasks, area.id, { title: 'File the form', parentId: phase.id });
    const later = await make(tasks, area.id, { title: 'Ask a tax advisor', parentId: phase.id });
    await park(tasks, area.id, later.id);
    await close(tasks, area.id, filed.id);
    expect((await read(tasks, area.id, project.id)).status).toBe('closed');

    const current = await read(tasks, area.id, later.id);
    const result = await tasks.writeTask(
      area.id,
      later.id,
      { expectedVersion: current.version, set: { status: 'open' } },
      AGENT,
    );

    expect(result.epics?.map(({ id, status }) => [id, status])).toEqual([
      [phase.id, 'open'],
      [project.id, 'open'],
    ]);
    const [event] = await tasks.listHistory(area.id, project.id, { limit: 1 });
    expect(event).toMatchObject({ kind: 'reopened', actor: NTASKS_ACTOR });
  });

  it('leaves an ordinary epic open while a task under it is parked', async () => {
    const tasks = engine();
    const area = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, area.id, 2);
    await park(tasks, area.id, children[0]!.id, '2027-02-01T00:00:00.000Z');

    const result = await close(tasks, area.id, children[1]!.id);

    expect(result.epics).toBeUndefined();
    expect((await read(tasks, area.id, epic.id)).status).toBe('open');
  });
});

describe('an epic Ntasks closed', () => {
  it('reopens, with the epic above it, when a task under it reopens', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const outer = await make(tasks, project.id, { title: 'Release', type: 'epic' });
    const inner = await make(tasks, project.id, { title: 'Docs', type: 'epic', parentId: outer.id });
    const page = await make(tasks, project.id, { title: 'Write the page', parentId: inner.id });
    await close(tasks, project.id, page.id);

    const result = await reopen(tasks, project.id, page.id);

    expect(result.epics?.map((task) => [task.id, task.status])).toEqual([
      [inner.id, 'open'],
      [outer.id, 'open'],
    ]);
    expect((await read(tasks, project.id, inner.id)).close).toBeNull();
    const [event] = await tasks.listHistory(project.id, outer.id, { limit: 1 });
    expect(event).toMatchObject({ kind: 'reopened', actor: NTASKS_ACTOR });
  });

  it('reopens when an open task is filed under it', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 1);
    await close(tasks, project.id, children[0]!.id);

    const { epics } = await tasks.createTask(project.id, { title: 'One more part', parentId: epic.id }, AGENT);

    expect(epics?.map((task) => task.id)).toEqual([epic.id]);
    expect((await read(tasks, project.id, epic.id)).status).toBe('open');
  });

  it('closes the epic above when a close by a person replaces its own close of an epic under it', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const outer = await make(tasks, project.id, { title: 'Release', type: 'epic' });
    const inner = await make(tasks, project.id, { title: 'Docs', type: 'epic', parentId: outer.id });
    const page = await make(tasks, project.id, { title: 'Write the page', parentId: inner.id });
    await close(tasks, project.id, page.id);
    await tasks.writeTask(
      project.id,
      outer.id,
      { expectedVersion: (await read(tasks, project.id, outer.id)).version, reopen: true },
      OWNER,
    );

    await tasks.writeTask(
      project.id,
      inner.id,
      {
        expectedVersion: (await read(tasks, project.id, inner.id)).version,
        close: { reason: 'The docs shipped', resolution: 'done' },
      },
      OWNER,
    );

    expect(await read(tasks, project.id, outer.id)).toMatchObject({ status: 'closed', close: { by: NTASKS_ACTOR } });
  });

  it('takes a close by an agent in place of its own, which a reopened task then leaves closed', async () => {
    const tasks = engine();
    const project = await newProject(tasks);
    const { epic, children } = await epicWith(tasks, project.id, 1);
    await close(tasks, project.id, children[0]!.id);
    const closed = await read(tasks, project.id, epic.id);

    await tasks.writeTask(
      project.id,
      epic.id,
      { expectedVersion: closed.version, close: { reason: 'Shipped in the 2.0 release', resolution: 'done' } },
      OWNER,
    );
    await reopen(tasks, project.id, children[0]!.id);

    expect(await read(tasks, project.id, epic.id)).toMatchObject({
      status: 'closed',
      close: { by: OWNER.name, reason: 'Shipped in the 2.0 release' },
    });
  });
});
