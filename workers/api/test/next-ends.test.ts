// A place in Next that ends: the task store's alarm takes the task out of
// Next once the place's end passes, as Ntasks's own recorded change, and
// changes nothing else about the task. Each test has a store of its own, so
// no other test's places share its alarm.
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { NEXT_LABEL, NEXT_METADATA, NTASKS_ACTOR, TaskRefused, type AreaId, type TaskEngine } from '@ntasks/domain';
import { describe, expect, it } from 'vitest';
import { endNextPlaces } from '../src/next-ends.ts';
import type { TaskStore } from '../src/store/index.ts';
import { AGENT, newProject, OWNER } from './engine/helpers.ts';
import { store } from './store.ts';

const PAST = '2026-01-05T00:00:00.000Z';
const FUTURE = '2099-01-01T00:00:00.000Z';

/** Puts a task in Next until `until`, as a plan named `source` would. */
async function place(tasks: TaskEngine, areaId: AreaId, taskId: string, until: string, source: string | null) {
  const current = (await tasks.getTask(areaId, taskId))!;
  return tasks.writeTask(
    areaId,
    taskId,
    {
      expectedVersion: current.version,
      addLabels: [NEXT_LABEL],
      metadata: { [NEXT_METADATA]: { until, source, by: AGENT.name, at: PAST } },
    },
    AGENT,
  );
}

describe('a place in Next that ends', () => {
  it('takes a blocked task out of Next once it ends, leaving its status, priority, links, evidence and claim', async () => {
    const stub = store(crypto.randomUUID());
    const { areaId, ids, seq } = await runInDurableObject(stub, async (instance: TaskStore, state) => {
      const area = await newProject(instance.tasks);
      const blocker = (await instance.tasks.createTask(area.id, { title: 'Get the logs' }, AGENT)).task;
      const blocked = (
        await instance.tasks.createTask(
          area.id,
          {
            title: 'Investigate the signup drop',
            priority: 1,
            acceptance: '- [ ] The cause is named',
            links: [{ direction: 'depends-on', taskId: blocker.id, type: 'blocks' }],
          },
          AGENT,
        )
      ).task;
      const held = (await instance.tasks.createTask(area.id, { title: 'Held work', claim: true }, AGENT)).task;
      await place(instance.tasks, area.id, blocked.id, PAST, 'Weekly review 2026-W02');
      // A label added to work someone holds, as update_task can.
      await place(instance.tasks, area.id, held.id, PAST, null);
      // An end already past sets the alarm for now.
      expect(await state.storage.getAlarm()).not.toBeNull();
      return {
        areaId: area.id,
        ids: { blocker: blocker.id, blocked: blocked.id, held: held.id },
        seq: await instance.tasks.latestChange(),
      };
    });
    const before = await runInDurableObject(stub, async (instance: TaskStore) => ({
      blocked: (await instance.tasks.getTask(areaId, ids.blocked))!,
      held: (await instance.tasks.getTask(areaId, ids.held))!,
    }));

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    await runInDurableObject(stub, async (instance: TaskStore, state) => {
      const blocked = (await instance.tasks.getTask(areaId, ids.blocked))!;
      const held = (await instance.tasks.getTask(areaId, ids.held))!;
      for (const [after, was] of [
        [blocked, before.blocked],
        [held, before.held],
      ] as const) {
        expect(after.labels).toEqual([]);
        expect(after.metadata).toEqual({});
        expect(after).toMatchObject({
          status: was.status,
          priority: was.priority,
          assignee: was.assignee,
          assignment: was.assignment,
          dependencies: was.dependencies,
          acceptance: was.acceptance,
          close: null,
        });
      }
      expect(held).toMatchObject({ status: 'in_progress', assignee: AGENT.name });
      const [event] = await instance.tasks.listHistory(areaId, ids.blocked, { limit: 1 });
      expect(event).toMatchObject({ actor: NTASKS_ACTOR });
      expect(Object.keys(event!.changes).sort()).toEqual(['labels', 'metadata']);
      const { events } = await instance.tasks.listChanges({ after: seq, limit: 10 });
      const changed = new Set(events.filter((change) => change.actor === NTASKS_ACTOR).map((change) => change.taskId));
      expect([...changed].sort()).toEqual([ids.blocked, ids.held].sort());
      expect((await instance.tasks.listComments(areaId, ids.blocked)).at(-1)).toMatchObject({
        author: NTASKS_ACTOR,
        text: `Out of Next: its place there, set by Weekly review 2026-W02, ended at ${PAST}. Its priority, links and any claim are unchanged.`,
      });

      // Once its blocker closes, it is ready in its usual order, behind work in Next.
      const blocker = (await instance.tasks.getTask(areaId, ids.blocker))!;
      await instance.tasks.writeTask(
        areaId,
        ids.blocker,
        { expectedVersion: blocker.version, close: { reason: 'Got them.', resolution: 'done' } },
        AGENT,
      );
      const other = (await instance.tasks.createTask(areaId, { title: 'Queued work', priority: 4 }, AGENT)).task;
      await instance.tasks.writeTask(
        areaId,
        other.id,
        { expectedVersion: other.version, addLabels: [NEXT_LABEL] },
        OWNER,
      );
      const ready = await instance.tasks.readyTaskPage(areaId, { limit: 10, offset: 0 });
      expect(ready.tasks.map((task) => task.id)).toEqual([other.id, ids.blocked]);
      expect(await state.storage.getAlarm()).toBeNull();
    });
  });

  it('waits for an end still ahead, and leaves an open-ended place alone', async () => {
    const stub = store(crypto.randomUUID());
    const { areaId, ahead, open, due } = await runInDurableObject(stub, async (instance: TaskStore, state) => {
      const area = await newProject(instance.tasks);
      const make = async (title: string) => (await instance.tasks.createTask(area.id, { title }, AGENT)).task.id;
      const ids = { ahead: await make('Plan the launch'), open: await make('Fix the build'), due: await make('Pay') };
      await place(instance.tasks, area.id, ids.ahead, FUTURE, 'Quarterly plan');
      const openTask = (await instance.tasks.getTask(area.id, ids.open))!;
      await instance.tasks.writeTask(
        area.id,
        ids.open,
        { expectedVersion: openTask.version, addLabels: [NEXT_LABEL] },
        OWNER,
      );
      expect(await state.storage.getAlarm()).toBe(Date.parse(FUTURE));
      await place(instance.tasks, area.id, ids.due, PAST, null);
      return { areaId: area.id, ...ids };
    });

    expect(await runDurableObjectAlarm(stub)).toBe(true);

    await runInDurableObject(stub, async (instance: TaskStore, state) => {
      const labels = async (id: string) => (await instance.tasks.getTask(areaId, id))!.labels;
      expect([await labels(due), await labels(ahead), await labels(open)]).toEqual([[], [NEXT_LABEL], [NEXT_LABEL]]);
      expect((await instance.tasks.listComments(areaId, due)).at(-1)).toMatchObject({
        text: `Out of Next: its place there ended at ${PAST}. Its priority, links and any claim are unchanged.`,
      });
      expect(await state.storage.getAlarm()).toBe(Date.parse(FUTURE));
    });
  });

  it('ends a place after a restart that found it overdue with no alarm set', async () => {
    const workspaceId = crypto.randomUUID();
    const { areaId, taskId } = await runInDurableObject(store(workspaceId), async (instance: TaskStore, state) => {
      const area = await newProject(instance.tasks);
      const { task } = await instance.tasks.createTask(area.id, { title: 'Book the venue' }, AGENT);
      await place(instance.tasks, area.id, task.id, PAST, null);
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
    expect(task).toMatchObject({ labels: [] });
  });
});

describe('ending places in Next', () => {
  const due = { areaId: 'area' as AreaId, version: 3, until: PAST, source: null };

  it('lists a refused end, which the store tries again later, and ends the rest', async () => {
    const written: string[] = [];
    const result = await endNextPlaces(
      {
        dueNextEnds: async () => [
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

    expect(result).toEqual({ ended: ['t-2'], refused: ['t-1'] });
    expect(written).toEqual(['t-2']);
  });

  it('throws an error that is not a refusal, so the alarm reports it', async () => {
    await expect(
      endNextPlaces(
        {
          dueNextEnds: async () => [{ ...due, id: 't-1' }],
          writeTask: async () => {
            throw new Error('storage failed');
          },
        },
        FUTURE,
      ),
    ).rejects.toThrow('storage failed');
  });
});
