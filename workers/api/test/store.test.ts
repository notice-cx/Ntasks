// The task store object: the Worker hands it signed-in requests, it applies
// its schema once, and it answers repeated reads from memory until a write or
// a deferred task's time changes them.
import type { TaskEngine } from '@ntasks/domain';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createEngine } from '../src/engine/index.ts';
import { cachedReads } from '../src/store/cache.ts';
import type { TaskStore } from '../src/store/index.ts';
import { migrate, MIGRATIONS } from '../src/store/schema.ts';
import { newMeter } from '../src/store/sqlite.ts';
import { grantedOnly, ORIGIN, READER, worker, WRITER } from './api/helpers.ts';
import { AGENT, clock } from './engine/helpers.ts';
import { store, storeDatabase, TEST_WORKSPACE } from './store.ts';

async function newProject(tasks: TaskEngine) {
  const id = crypto.randomUUID();
  return tasks.createArea({
    id,
    key: `${id.slice(0, 8)}.example.com`,
    name: 'Store project',
    prefix: `s${id.slice(0, 8)}`,
  });
}

describe('the Worker and the store', () => {
  it('hands a signed-in request to the store, which answers it from its own tasks', async () => {
    const project = await runInDurableObject(store(), (instance: TaskStore) => newProject(instance.tasks));

    const response = await worker(READER).fetch(new Request(`${ORIGIN}/api/tasks/projects`), env);

    expect(response.status).toBe(200);
    const { projects } = (await response.json()) as { projects: { projectId: string }[] };
    expect(projects.map((entry) => entry.projectId)).toContain(project.id);
  });

  it('receives the projects a sender may reach along with the request', async () => {
    const [granted] = await runInDurableObject(store(), (instance: TaskStore) =>
      Promise.all([newProject(instance.tasks), newProject(instance.tasks)]),
    );

    const response = await worker(grantedOnly(granted.id)).fetch(new Request(`${ORIGIN}/api/tasks/projects`), env);

    const { projects } = (await response.json()) as { projects: { projectId: string }[] };
    expect(projects.map((entry) => entry.projectId)).toEqual([granted.id]);
  });

  it('hands a signed-in write to the store, whose next read of a board shows it', async () => {
    const project = await runInDurableObject(store(), (instance: TaskStore) => newProject(instance.tasks));
    const board = async () => {
      const response = await worker(WRITER).fetch(new Request(`${ORIGIN}/api/tasks?project=${project.id}`), env);
      return ((await response.json()) as { tasks: { title: string }[] }).tasks.map((task) => task.title);
    };
    expect(await board()).toEqual([]);

    const filed = await worker(WRITER).fetch(
      new Request(`${ORIGIN}/api/tasks`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ projectId: project.id, title: 'Filed through the API' }),
      }),
      env,
    );

    expect(filed.status).toBe(200);
    expect(await board()).toEqual(['Filed through the API']);
  });

  it('lists its projects to the rest of the Worker', async () => {
    const project = await runInDurableObject(store(), (instance: TaskStore) => newProject(instance.tasks));

    const projects = await store().areas();

    expect(projects.map((entry) => entry.id)).toContain(project.id);
  });

  it('keeps a value with the rows of its batch, or not at all', async () => {
    const database = storeDatabase();
    const kept = () =>
      runInDurableObject(store(), (_instance: TaskStore, state) => state.storage.kv.get<{ answer: string }>('kept'));
    const keep = database.keep('kept', { answer: 'approved' });

    await expect(database.batch([keep, database.prepare('SELECT 1 FROM no_such_table')])).rejects.toThrow();
    expect(await kept()).toBeUndefined();

    await database.batch([keep, database.prepare('SELECT 1')]);
    expect(await kept()).toEqual({ answer: 'approved' });
  });

  it('applies each schema file once, in order', async () => {
    const applied = await runInDurableObject(store(), (_instance: TaskStore, state) => {
      migrate(state.storage);
      return state.storage.sql
        .exec<{ name: string }>('SELECT name FROM store_migrations ORDER BY name')
        .toArray()
        .map((row) => row.name);
    });

    expect(applied).toEqual(MIGRATIONS.map((migration) => migration.name));
  });
});

describe('reads from memory', () => {
  it('serves a repeated board from memory, and reads again after a write', async () => {
    await runInDurableObject(store(), async (instance: TaskStore) => {
      const project = await newProject(instance.tasks);
      await instance.tasks.createTask(project.id, { title: 'First' }, AGENT);
      const board = async () => {
        Object.assign(instance.meter, newMeter());
        const response = await instance.serve(new Request(`${ORIGIN}/api/tasks?project=${project.id}`), READER);
        const { tasks } = (await response.json()) as { tasks: { title: string }[] };
        return {
          titles: tasks.map((task) => task.title),
          rowsRead: instance.meter.rowsRead,
          statements: instance.meter.statements,
        };
      };

      const first = await board();
      const again = await board();
      // A lower priority orders it after First even when both are created in the same millisecond.
      await instance.tasks.createTask(project.id, { title: 'Second', priority: 3 }, AGENT);
      const afterWrite = await board();

      expect(first.titles).toEqual(['First']);
      expect(first.rowsRead).toBeGreaterThan(0);
      expect(again).toEqual({ titles: ['First'], rowsRead: 0, statements: 0 });
      expect(afterWrite.titles).toEqual(['First', 'Second']);
      expect(afterWrite.rowsRead).toBeGreaterThan(0);
    });
  });

  it('shows an external link added or taken off on the next board and list it had served from memory', async () => {
    await runInDurableObject(store(), async (instance: TaskStore) => {
      const project = await newProject(instance.tasks);
      const { task } = await instance.tasks.createTask(project.id, { title: 'Linked' }, AGENT);
      const board = async () => {
        const response = await instance.serve(new Request(`${ORIGIN}/api/tasks?project=${project.id}`), READER);
        const { tasks } = (await response.json()) as { tasks: { externalLinks: { url: string }[] }[] };
        return tasks[0]!.externalLinks.map((link) => link.url);
      };
      // list_tasks reads its page's links apart from the board, and both are kept in memory.
      const listed = async () => {
        const answer = await instance.callTool('list_tasks', { project: project.id }, READER, TEST_WORKSPACE);
        if (!answer.ok) throw new Error(answer.refused);
        const { tasks } = answer.value as { tasks: { externalLinks?: { url: string }[] }[] };
        return (tasks[0]!.externalLinks ?? []).map((link) => link.url);
      };
      const links = async () => {
        const both = [await board(), await listed()];
        Object.assign(instance.meter, newMeter());
        const again = [await board(), await listed()];
        expect(again).toEqual(both);
        expect(instance.meter.rowsRead).toBe(0);
        return both;
      };
      const url = 'https://example.com/acme/web/pull/1';

      expect(await links()).toEqual([[], []]);
      await instance.tasks.writeTask(
        project.id,
        task.id,
        { expectedVersion: 1, addExternalLinks: [{ url, title: 'The change' }] },
        AGENT,
      );
      expect(await links()).toEqual([[url], [url]]);
      await instance.tasks.writeTask(project.id, task.id, { expectedVersion: 2, removeExternalLinks: [url] }, AGENT);
      expect(await links()).toEqual([[], []]);
    });
  });

  it("serves a project's fields from memory, and reads them again after one is defined or retired", async () => {
    await runInDurableObject(store(), async (instance: TaskStore) => {
      const project = await newProject(instance.tasks);
      const fields = async () => {
        Object.assign(instance.meter, newMeter());
        const read = await instance.tasks.listFields(project.id);
        return {
          fields: read.map((field) => [field.key, field.retiredAt !== null]),
          statements: instance.meter.statements,
        };
      };
      await fields();
      expect(await fields()).toEqual({ fields: [], statements: 0 });
      await instance.tasks.defineField(project.id, { key: 'size', name: 'Size', type: 'number' }, AGENT);
      expect((await fields()).fields).toEqual([['size', false]]);
      expect(await fields()).toEqual({ fields: [['size', false]], statements: 0 });
      await instance.tasks.retireField(project.id, 'size', AGENT);
      expect((await fields()).fields).toEqual([['size', true]]);
    });
  });

  it("reads again once a deferred task's time comes", async () => {
    const time = clock();
    const meter = newMeter();
    const tasks = cachedReads(createEngine(storeDatabase(meter), { now: time.now }), time.now);
    const project = await newProject(tasks);
    const later = new Date(Date.parse(time.now()) + 60 * 60_000).toISOString();
    const { task } = await tasks.createTask(project.id, { title: 'Later', deferUntil: later }, AGENT);
    const readyNow = async () => {
      Object.assign(meter, newMeter());
      const [found] = await tasks.listBoard(project.id, { statuses: ['open'] });
      return { ready: found?.ready, rowsRead: meter.rowsRead };
    };

    expect((await readyNow()).ready).toBe(false);
    time.advance(30);
    expect(await readyNow()).toEqual({ ready: false, rowsRead: 0 });
    time.advance(31);
    const due = await readyNow();
    expect(due.ready).toBe(true);
    expect(due.rowsRead).toBeGreaterThan(0);
    expect(task.deferUntil).toBe(later);
  });

  it("reads again once a closed parent's deferral ends, which held its children back", async () => {
    // A start no other test's deferral shares: the next deferral is read across the whole store.
    const time = clock('2030-01-01T00:00:00.000Z');
    const meter = newMeter();
    const tasks = cachedReads(createEngine(storeDatabase(meter), { now: time.now }), time.now);
    const project = await newProject(tasks);
    const later = new Date(Date.parse(time.now()) + 60 * 60_000).toISOString();
    const { task: parent } = await tasks.createTask(
      project.id,
      { title: 'Parent', type: 'epic', deferUntil: later },
      AGENT,
    );
    await tasks.createTask(project.id, { title: 'Child', parentId: parent.id }, AGENT);
    await tasks.writeTask(
      project.id,
      parent.id,
      { expectedVersion: 1, close: { reason: 'Done.', resolution: 'done' } },
      AGENT,
    );
    const childReady = async () =>
      (await tasks.listBoard(project.id, { statuses: ['open'] })).find((task) => task.title === 'Child')?.ready;

    expect(await childReady()).toBe(false);
    time.advance(61);
    expect(await childReady()).toBe(true);
  });

  it('reads again at the next deferral after one that refreshed it, with no read between', async () => {
    // A start no other test's deferral shares: the next deferral is read across the whole store.
    const time = clock('2031-01-01T00:00:00.000Z');
    const tasks = cachedReads(createEngine(storeDatabase(), { now: time.now }), time.now);
    const project = await newProject(tasks);
    const at = (minutes: number) => new Date(Date.parse(time.now()) + minutes * 60_000).toISOString();
    await tasks.createTask(project.id, { title: 'First', deferUntil: at(60) }, AGENT);
    await tasks.createTask(project.id, { title: 'Second', deferUntil: at(120) }, AGENT);
    const ready = async () =>
      (await tasks.listBoard(project.id, { statuses: ['open'] }))
        .filter((task) => task.ready)
        .map((task) => task.title)
        .sort();

    expect(await ready()).toEqual([]);
    time.advance(61);
    expect(await ready()).toEqual(['First']);
    time.advance(60);
    expect(await ready()).toEqual(['First', 'Second']);
  });

  it('reads the next deferral again once reading it fails, and keeps no answer it would have expired', async () => {
    const time = clock('2032-01-01T00:00:00.000Z');
    const meter = newMeter();
    const engine = createEngine(storeDatabase(meter), { now: time.now });
    let failures = 0;
    const tasks = cachedReads(
      {
        ...engine,
        nextDeferralAfter: (after) => {
          if (failures === 0) return engine.nextDeferralAfter(after);
          failures -= 1;
          return Promise.reject(new Error('The read failed.'));
        },
      },
      time.now,
    );
    const project = await newProject(tasks);
    await tasks.createTask(
      project.id,
      { title: 'Later', deferUntil: new Date(Date.parse(time.now()) + 3_600_000).toISOString() },
      AGENT,
    );
    const board = async () => {
      Object.assign(meter, newMeter());
      const [found] = await tasks.listBoard(project.id, { statuses: ['open'] });
      return { ready: found?.ready, rowsRead: meter.rowsRead };
    };

    failures = 1;
    await expect(board()).rejects.toThrow('The read failed.');
    expect((await board()).ready).toBe(false);
    expect(await board()).toEqual({ ready: false, rowsRead: 0 });

    // The deferral passes, and reading the next one after it fails: this read is fresh, and the next reads again.
    time.advance(61);
    failures = 1;
    expect((await board()).ready).toBe(true);
    const after = await board();
    expect(after.ready).toBe(true);
    expect(after.rowsRead).toBeGreaterThan(0);
  });

  it('keeps answers within its byte budget, and serves an oversized answer without keeping it', async () => {
    const meter = newMeter();
    const engine = createEngine(storeDatabase(meter));
    const project = await newProject(engine);
    for (const title of ['One', 'Two', 'Three'])
      await engine.createTask(project.id, { title, description: 'd'.repeat(2_000) }, AGENT);
    const readCost = async (tasks: TaskEngine, statuses: ('open' | 'in_progress')[]) => {
      Object.assign(meter, newMeter());
      await tasks.listBoard(project.id, { statuses });
      // Its size is counted once the answer settles.
      await Promise.resolve();
      return meter.rowsRead;
    };

    const tiny = cachedReads(engine, () => new Date().toISOString(), {
      entries: 64,
      bytes: 1_000_000,
      entryBytes: 1_000,
    });
    expect(await readCost(tiny, ['open'])).toBeGreaterThan(0);
    expect(await readCost(tiny, ['open'])).toBeGreaterThan(0);

    const one = cachedReads(engine, () => new Date().toISOString(), { entries: 64, bytes: 20_000, entryBytes: 20_000 });
    await readCost(one, ['open']);
    expect(await readCost(one, ['open'])).toBe(0);
    await readCost(one, ['in_progress']);
    await readCost(one, ['open', 'in_progress']);
    // The newest answers pushed the first one out.
    expect(await readCost(one, ['open'])).toBeGreaterThan(0);
  });

  it('serves repeated agent statistics from memory, and reads them again after a write', async () => {
    const meter = newMeter();
    const tasks = cachedReads(createEngine(storeDatabase(meter)), () => new Date().toISOString());
    const project = await newProject(tasks);
    const { task } = await tasks.createTask(project.id, { title: 'Work' }, AGENT);
    await tasks.writeTask(
      project.id,
      task.id,
      { expectedVersion: 1, set: { assignee: AGENT.name, status: 'in_progress' } },
      AGENT,
    );
    const work = async () => {
      Object.assign(meter, newMeter());
      const items = await tasks.listWork([project.id], '2026-01-01T00:00:00.000Z');
      return { statuses: items.map((item) => item.status), rowsRead: meter.rowsRead };
    };

    expect((await work()).statuses).toEqual(['in_progress']);
    expect(await work()).toEqual({ statuses: ['in_progress'], rowsRead: 0 });
    await tasks.writeTask(
      project.id,
      task.id,
      { expectedVersion: 2, close: { reason: 'Done', resolution: 'done' } },
      AGENT,
    );
    const after = await work();
    expect(after.statuses).toEqual(['closed']);
    expect(after.rowsRead).toBeGreaterThan(0);
  });

  it('serves a repeated label read from memory, keeps each label apart, and reads again after a label changes', async () => {
    const meter = newMeter();
    const tasks = cachedReads(createEngine(storeDatabase(meter)), () => new Date().toISOString());
    const project = await newProject(tasks);
    const { task: first } = await tasks.createTask(project.id, { title: 'Handoff', labels: ['handoff'] }, AGENT);
    await tasks.createTask(project.id, { title: 'Review', labels: ['review'] }, AGENT);
    const labelled = async (label: string) => {
      Object.assign(meter, newMeter());
      const page = await tasks.listLabelled(project.id, { label, limit: 10 });
      return { titles: page.tasks.map((task) => task.title), rowsRead: meter.rowsRead };
    };

    expect((await labelled('handoff')).titles).toEqual(['Handoff']);
    expect(await labelled('handoff')).toEqual({ titles: ['Handoff'], rowsRead: 0 });
    const review = await labelled('review');
    expect(review.titles).toEqual(['Review']);
    expect(review.rowsRead).toBeGreaterThan(0);

    await tasks.writeTask(project.id, first.id, { expectedVersion: 1, removeLabels: ['handoff'] }, AGENT);
    const after = await labelled('handoff');
    expect(after.titles).toEqual([]);
    expect(after.rowsRead).toBeGreaterThan(0);
  });

  it('forgets after a refused write too, and never serves a list another caller could reorder', async () => {
    const tasks = cachedReads(createEngine(storeDatabase()), () => new Date().toISOString());
    const project = await newProject(tasks);
    await tasks.createTask(project.id, { title: 'Only' }, AGENT);

    const listed = await tasks.listBoard(project.id, { statuses: ['open'] });
    expect(Object.isFrozen(listed)).toBe(true);
    await expect(
      tasks.writeTask(project.id, `${project.prefix}-none`, { expectedVersion: 1, set: { title: 'x' } }, AGENT),
    ).rejects.toThrow();
    expect(await tasks.listBoard(project.id, { statuses: ['open'] })).not.toBe(listed);
  });
});
