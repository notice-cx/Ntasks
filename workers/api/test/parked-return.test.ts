// A task parked until a date comes back on that date (STATE-2): the task
// store's alarm sets it to open as Ntasks's own recorded change, and a
// Project it closed with parked work reopens (STATE-22). Each test has a
// store of its own, so no other test's parks share its alarm.
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { NTASKS_ACTOR, TaskRefused, waitsOnPerson, type AreaId, type TaskEngine } from '@ntasks/domain';
import { describe, expect, it } from 'vitest';
import { returnParked } from '../src/parked.ts';
import type { TaskStore } from '../src/store/index.ts';
import { AGENT, newProject, OWNER } from './engine/helpers.ts';
import { store } from './store.ts';

const PAST = '2026-01-05T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';

async function park(tasks: TaskEngine, areaId: AreaId, taskId: string, deferUntil: string | null) {
  const current = (await tasks.getTask(areaId, taskId))!;
  return tasks.writeTask(
    areaId,
    taskId,
    { expectedVersion: current.version, set: { status: 'deferred', deferUntil } },
    AGENT,
  );
}

describe('a task parked until a date', () => {
  it('returns to open once the date passes, in its history and the change feed, ready and waiting for its person', async () => {
    const stub = store(crypto.randomUUID());
    const { areaId, taskId, seq } = await runInDurableObject(stub, async (instance: TaskStore, state) => {
      const area = await newProject(instance.tasks);
      const { task } = await instance.tasks.createTask(area.id, { title: 'Send the pitch', labels: ['human'] }, AGENT);
      await park(instance.tasks, area.id, task.id, PAST);
      // A date already past sets the alarm for now.
      expect(await state.storage.getAlarm()).not.toBeNull();
      return { areaId: area.id, taskId: task.id, seq: await instance.tasks.latestChange() };
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    await runInDurableObject(stub, async (instance: TaskStore, state) => {
      const task = (await instance.tasks.getTask(areaId, taskId))!;
      expect(task).toMatchObject({ status: 'open', ready: true });
      expect(waitsOnPerson(task)).toBe(true);
      expect((await instance.tasks.home([areaId])).asks.map((ask) => [ask.taskId, ask.kind])).toEqual([
        [taskId, 'done'],
      ]);
      const history = await instance.tasks.listHistory(areaId, taskId, { limit: 5 });
      expect(history.find((event) => event.changes.status === 'open')).toMatchObject({ actor: NTASKS_ACTOR });
      const { events } = await instance.tasks.listChanges({ after: seq, limit: 10 });
      expect(events.some((event) => event.taskId === taskId && event.actor === NTASKS_ACTOR)).toBe(true);
      const comments = await instance.tasks.listComments(areaId, taskId);
      expect(comments.at(-1)).toMatchObject({
        author: NTASKS_ACTOR,
        text: 'Back from parked: the date it was parked until, 2026-01-05, has passed.',
      });
      // Nothing else waits for a date, so no alarm is left.
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it('comes back once when the platform runs its alarm late and then again', async () => {
    const stub = store(crypto.randomUUID());
    await runInDurableObject(stub, async (instance: TaskStore) => {
      const area = await newProject(instance.tasks);
      const { task } = await instance.tasks.createTask(area.id, { title: 'Renew the lease' }, AGENT);
      await park(instance.tasks, area.id, task.id, PAST);
      const record = async () => ({
        task: await instance.tasks.getTask(area.id, task.id),
        history: await instance.tasks.listHistory(area.id, task.id, { limit: 10 }),
        comments: await instance.tasks.listComments(area.id, task.id),
      });
      await instance.alarm();
      const returned = await record();
      expect(returned.task).toMatchObject({ status: 'open' });
      expect(returned.comments).toHaveLength(1);
      await instance.alarm();
      expect(await record()).toEqual(returned);
    });
  });

  it('waits for a date still ahead, and leaves a task parked with no date parked', async () => {
    const stub = store(crypto.randomUUID());
    const { areaId, ahead, undated, due } = await runInDurableObject(stub, async (instance: TaskStore, state) => {
      const area = await newProject(instance.tasks);
      const make = async (title: string) => (await instance.tasks.createTask(area.id, { title }, AGENT)).task.id;
      const ids = { ahead: await make('Renew the domain'), undated: await make('Someday'), due: await make('Pay') };
      await park(instance.tasks, area.id, ids.ahead, FUTURE);
      await park(instance.tasks, area.id, ids.undated, null);
      expect(await state.storage.getAlarm()).toBe(Date.parse(FUTURE));
      await park(instance.tasks, area.id, ids.due, PAST);
      return { areaId: area.id, ...ids };
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    await runInDurableObject(stub, async (instance: TaskStore, state) => {
      const status = async (id: string) => (await instance.tasks.getTask(areaId, id))!.status;
      expect([await status(due), await status(ahead), await status(undated)]).toEqual(['open', 'deferred', 'deferred']);
      const ready = await instance.tasks.readyTaskPage(areaId, { limit: 10, offset: 0 });
      expect(ready.tasks.map((task) => task.id)).toEqual([due]);
      expect(await state.storage.getAlarm()).toBe(Date.parse(FUTURE));
    });
  });

  it('comes back after a restart that found it overdue with no alarm set', async () => {
    const workspaceId = crypto.randomUUID();
    const { areaId, taskId } = await runInDurableObject(store(workspaceId), async (instance: TaskStore, state) => {
      const area = await newProject(instance.tasks);
      const { task } = await instance.tasks.createTask(area.id, { title: 'Book the venue' }, AGENT);
      await park(instance.tasks, area.id, task.id, PAST);
      // As a park made before the store set alarms for parks.
      await state.storage.deleteAlarm();
      return { areaId: area.id, taskId: task.id };
    });
    await expect(
      runInDurableObject(store(workspaceId), (_instance: TaskStore, state) => state.abort('restart')),
    ).rejects.toThrow('restart');
    // An aborted object's stub stays broken, so each call after it takes a new one.
    expect(await runDurableObjectAlarm(store(workspaceId))).toBe(true);

    const task = await runInDurableObject(store(workspaceId), (instance: TaskStore) =>
      instance.tasks.getTask(areaId, taskId),
    );
    expect(task).toMatchObject({ status: 'open' });
  });

  it('reopens the Project it was parked in, which closed with only parked work left', async () => {
    const stub = store(crypto.randomUUID());
    const { areaId, projectId } = await runInDurableObject(stub, async (instance: TaskStore) => {
      const area = await newProject(instance.tasks);
      const { task: project } = await instance.tasks.createBoundedProject(
        area.id,
        { title: 'Close the company' },
        OWNER,
      );
      const make = async (title: string) =>
        (await instance.tasks.createTask(area.id, { title, parentId: project.id }, AGENT)).task;
      const filed = await make('File the form');
      const later = await make('Send the final return');
      await park(instance.tasks, area.id, later.id, PAST);
      await instance.tasks.writeTask(
        area.id,
        filed.id,
        { expectedVersion: filed.version, close: { reason: 'Filed.', resolution: 'done' } },
        AGENT,
      );
      return { areaId: area.id, projectId: project.id };
    });
    expect(
      await runInDurableObject(
        stub,
        async (instance: TaskStore) => (await instance.tasks.getTask(areaId, projectId))!.status,
      ),
    ).toBe('closed');

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    await runInDurableObject(stub, async (instance: TaskStore) => {
      expect(await instance.tasks.getTask(areaId, projectId)).toMatchObject({ status: 'open', close: null });
      const [event] = await instance.tasks.listHistory(areaId, projectId, { limit: 1 });
      expect(event).toMatchObject({ kind: 'reopened', actor: NTASKS_ACTOR });
    });
  });
});

describe('returning parked tasks', () => {
  const due = { areaId: 'area' as AreaId, version: 3, deferUntil: PAST };

  it('lists a refused return, which the store tries again later, and returns the rest', async () => {
    const written: string[] = [];
    const result = await returnParked(
      {
        dueParks: async () => [
          { ...due, id: 't-1' },
          { ...due, id: 't-2' },
        ],
        writeTask: async (_areaId, taskId) => {
          if (taskId === 't-1') throw new TaskRefused('version_conflict', 'The task changed.');
          written.push(taskId);
          return undefined as never;
        },
      },
      FUTURE,
    );

    expect(result).toEqual({ returned: ['t-2'], refused: ['t-1'] });
    expect(written).toEqual(['t-2']);
  });

  it('throws an error that is not a refusal, so the alarm reports it', async () => {
    await expect(
      returnParked(
        {
          dueParks: async () => [{ ...due, id: 't-1' }],
          writeTask: async () => {
            throw new Error('storage failed');
          },
        },
        FUTURE,
      ),
    ).rejects.toThrow('storage failed');
  });
});
