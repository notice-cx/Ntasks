// Word search as a person and an agent use it: list_tasks with `query` and
// GET /api/tasks/search. Both read the task_search index, so these tests
// cover what the index holds, that it follows every write, the order it
// answers in, and that it tells a sender nothing of a task they may not read.
import type { Area, CreateTaskInput, Task, TaskEngine } from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { newMeter } from '../../src/store/sqlite.ts';
import { AGENT, clock, newProject, OWNER } from '../engine/helpers.ts';
import { indexDrift } from '../search-index.ts';
import { storeDatabase } from '../store.ts';
import { api, get, granted, grantedOnly, read, write, WRITER, type TestApi } from './helpers.ts';

interface Listed {
  readonly total: number;
  readonly nextOffset: number | null;
  readonly tasks: readonly { readonly id: string }[];
}

const time = clock();
const meter = newMeter();
let target: TestApi;
let engine: TaskEngine;

beforeAll(() => {
  target = api({ principal: WRITER, now: time.now, meter });
  engine = target.engine;
});

/** Files a task a minute after the last one, so tasks as urgent as each other keep this order. */
async function file(area: Area, input: CreateTaskInput): Promise<Task> {
  time.advance(1);
  return (await engine.createTask(area.id, input, AGENT)).task;
}

const idsOf = (list: { readonly tasks: readonly { readonly id: string }[] }) => list.tasks.map((task) => task.id);

/** The ids list_tasks finds in this Area. */
async function found(area: Area, query: string, args: Record<string, unknown> = {}): Promise<string[]> {
  return idsOf(await read<Listed>(target, 'list_tasks', { area: area.id, query, ...args }));
}

/** The ids and total the web app's search finds. */
async function searched(as: TestApi, query: string, more = ''): Promise<{ ids: string[]; total: unknown }> {
  const { status, body } = await get(as, `/api/tasks/search?q=${encodeURIComponent(query)}${more}`);
  expect(status).toBe(200);
  return { ids: idsOf(body as unknown as Listed), total: body.total };
}

describe('the order of a search', () => {
  it('puts a word in the title above one in the description, and that above one in a comment', async () => {
    const area = await newProject(engine);
    // Filed and ranked against the order expected, so neither age nor priority explains it.
    const commented = await file(area, { title: 'Publish the notes', priority: 0 });
    await engine.addComment(area.id, commented.id, 'The heron page still loads slowly.', AGENT);
    const described = await file(area, { title: 'Publish the guide', description: 'Covers the heron.', priority: 1 });
    const labelled = await file(area, { title: 'Publish the index', labels: ['heron'], priority: 2 });
    const titled = await file(area, { title: 'Publish the heron page', priority: 4 });

    const best = [titled.id, labelled.id, described.id, commented.id];
    expect(await found(area, 'heron')).toEqual(best);
    expect((await searched(target, 'heron', `&area=${area.id}`)).ids).toEqual(best);
    // Ready work is ranked the same way, and an order the call names still wins.
    expect(await found(area, 'heron', { ready: true })).toEqual(best);
    expect(await found(area, 'heron', { sort: 'priority' })).toEqual([...best].reverse());
  });

  it('puts the word itself above a longer word that starts with it, and equal matches most urgent first', async () => {
    const area = await newProject(engine);
    const longer = await file(area, { title: 'Review the exporter', priority: 0 });
    const later = await file(area, { title: 'Review the export', priority: 3 });
    const urgent = await file(area, { title: 'Repair the export', priority: 1 });
    expect(await found(area, 'export')).toEqual([urgent.id, later.id, longer.id]);
    expect(await found(area, 'exporter')).toEqual([longer.id]);
  });

  it('pages in that order, with the total of every match', async () => {
    const area = await newProject(engine);
    const ids: string[] = [];
    for (const priority of [0, 1, 2, 3, 4] as const)
      ids.push((await file(area, { title: 'Count the plovers', priority })).id);
    await file(area, { title: 'Count the gulls' });

    const page = (args: Record<string, unknown>) =>
      read<Listed>(target, 'list_tasks', { area: area.id, query: 'plovers', limit: 2, ...args });
    expect(await page({})).toMatchObject({ total: 5, nextOffset: 2, tasks: [{ id: ids[0] }, { id: ids[1] }] });
    expect(await page({ offset: 4 })).toMatchObject({ total: 5, nextOffset: null, tasks: [{ id: ids[4] }] });
    expect(await page({ offset: 9 })).toMatchObject({ total: 5, nextOffset: null, tasks: [] });
  });
});

describe('what a search finds', () => {
  it('looks in every text of a task, and needs every word, in any of them', async () => {
    const area = await newProject(engine);
    const task = await file(area, {
      title: 'Alder in the title',
      labels: ['birch'],
      description: 'Cedar in the description.',
      acceptance: 'Dogwood in the acceptance.',
      notes: 'Elder in the notes.',
      design: 'Ficus in the design.',
    });
    await engine.addComment(area.id, task.id, 'Ginkgo in a comment.', AGENT);
    await file(area, { title: 'Alder alone' });

    for (const word of ['birch', 'cedar', 'dogwood', 'elder', 'ficus', 'ginkgo', task.id])
      expect(await found(area, word), word).toEqual([task.id]);
    expect(await found(area, 'ALDER ginkgo fic')).toEqual([task.id]);
    expect(await found(area, 'alder hazel')).toEqual([]);
  });

  it('finds text with punctuation or accents, and reads nothing in it as query syntax', async () => {
    const area = await newProject(engine);
    const path = await file(area, { title: 'Split src/app.ts by route' });
    const cafe = await file(area, { title: 'Réserver le café' });
    expect(await found(area, 'src/app.ts')).toEqual([path.id]);
    expect(await found(area, 'app/src.ts')).toEqual([]);
    expect(await found(area, 'reserver CAFE')).toEqual([cafe.id]);
    // What FTS5 reads as operators, columns, phrases and prefixes is text here, and a mark alone is no word.
    for (const query of [
      'split OR nothing',
      'split NOT src',
      'title:nothing',
      'NEAR(split nothing)',
      '"split nothing"',
    ])
      expect(await found(area, query), query).toEqual([]);
    for (const query of ['split -', '"split', 'split*', '(split)', '^split', "split '"])
      expect(await found(area, query), query).toEqual([path.id]);
    for (const query of ['*', '"', '-', '&&']) expect(await found(area, query), query).toEqual([]);
    // list_tasks refuses a control character; the web app's search reads one as a space.
    expect((await searched(target, 'src/app.ts\u0000', `&area=${area.id}`)).ids).toEqual([path.id]);
    expect((await searched(target, '\u0000', `&area=${area.id}`)).ids).toEqual([]);
  });

  it('never matches the words the index keeps to narrow a search', async () => {
    const area = await newProject(engine);
    const task = await file(area, { title: 'Unrelated work' });
    await engine.writeTask(
      area.id,
      task.id,
      { expectedVersion: 1, close: { reason: 'Finished.', resolution: 'done' } },
      OWNER,
    );
    const other = await file(area, { title: 'Other work' });
    expect((await found(area, 'work')).sort()).toEqual([task.id, other.id].sort());
    for (const word of ['open', 'closed', `area${area.prefix}`, 'closed20261106'])
      expect(await found(area, word), word).toEqual([]);
  });

  it('keeps the filters of a list: status, close date, parent, labels, type and assignee', async () => {
    const area = await newProject(engine);
    const epic = await file(area, { title: 'Osprey epic', type: 'epic' });
    const child = await file(area, { title: 'Osprey child', parentId: epic.id, labels: ['docs'] });
    const bug = await file(area, { title: 'Osprey bug', type: 'bug' });
    await write(target, 'claim_task', { task: bug.id });
    const done = await file(area, { title: 'Osprey done' });
    await engine.writeTask(
      area.id,
      done.id,
      { expectedVersion: 1, close: { reason: 'Finished.', resolution: 'done' } },
      OWNER,
    );
    // Closed five weeks before: outside the week a list holds unless it asks for more.
    const past = clock('2026-10-02T12:00:00.000Z');
    const before = api({ now: past.now }).engine;
    const old = (await before.createTask(area.id, { title: 'Osprey archive' }, AGENT)).task;
    await before.writeTask(
      area.id,
      old.id,
      { expectedVersion: 1, close: { reason: 'Finished.', resolution: 'done' } },
      OWNER,
    );

    const sorted = async (args: Record<string, unknown>) => (await found(area, 'osprey', args)).sort();
    expect(await sorted({})).toEqual([epic.id, child.id, bug.id, done.id].sort());
    expect(await sorted({ status: ['closed'] })).toEqual([done.id]);
    expect(await sorted({ status: ['closed'], closed_days: 56 })).toEqual([done.id, old.id].sort());
    expect(await sorted({ status: ['open'] })).toEqual([epic.id, child.id].sort());
    expect(await sorted({ status: ['in_progress'] })).toEqual([bug.id]);
    expect(await sorted({ parent: epic.id })).toEqual([child.id]);
    expect(await sorted({ labels: ['docs'] })).toEqual([child.id]);
    expect(await sorted({ type: ['bug'] })).toEqual([bug.id]);
    expect(await sorted({ assignee: 'me' })).toEqual([bug.id]);
    expect(await sorted({ ready: true, type: ['task'] })).toEqual([child.id]);
  });
});

describe('a search after a write', () => {
  it('finds a new task, an edit, a label and a comment at once, and no longer finds what an edit removed', async () => {
    const area = await newProject(engine);
    const { id } = await write<{ id: string }>(target, 'create_task', {
      area: area.id,
      title: 'Rebuild the turnstile',
      type: 'task',
    });
    expect(await found(area, 'turnstile')).toEqual([id]);

    await write(target, 'update_task', { task: id, title: 'Rebuild the gate', description: 'With a lintel.' });
    expect(await found(area, 'turnstile')).toEqual([]);
    expect(await found(area, 'gate lintel')).toEqual([id]);

    await write(target, 'update_task', { task: id, notes: 'Ask the mason.', design: 'Drawn as a portcullis.' });
    expect(await found(area, 'mason portcullis')).toEqual([id]);
    await write(target, 'update_task', { task: id, add_labels: ['masonry'] });
    expect(await found(area, 'masonry')).toEqual([id]);
    await write(target, 'update_task', { task: id, remove_labels: ['masonry'] });
    expect(await found(area, 'masonry')).toEqual([]);
    await write(target, 'comment_on_task', { task: id, text: 'The keystone arrived.' });
    expect(await found(area, 'keystone')).toEqual([id]);
  });

  it('follows a close, a reopen and a move to another Area, which gives the task a new id', async () => {
    const [area, next] = [await newProject(engine), await newProject(engine)];
    const { id } = await file(area, { title: 'Survey the culvert' });
    await write(target, 'close_task', { task: id, reason: 'Surveyed.', link: 'https://example.com/survey' });
    expect(await found(area, 'culvert', { status: ['open'] })).toEqual([]);
    expect(await found(area, 'culvert', { status: ['closed'] })).toEqual([id]);
    await write(target, 'update_task', { task: id, status: 'open' });
    expect(await found(area, 'culvert', { status: ['closed'] })).toEqual([]);
    expect(await found(area, 'culvert', { status: ['open'] })).toEqual([id]);

    const { moved } = await write<{ moved: Record<string, string> }>(target, 'move_tasks', { task: id, area: next.id });
    expect(await found(area, 'culvert')).toEqual([]);
    expect(await found(next, 'culvert')).toEqual([moved[id]]);
    expect(await found(next, moved[id]!)).toEqual([moved[id]]);
    // Whoever reaches only the Area it left finds it no more.
    const left = api({ principal: grantedOnly(area.id), now: time.now });
    expect(await searched(left, 'culvert')).toEqual({ ids: [], total: 0 });
  });

  // The free plan writes 100,000 rows a day. The index adds one to a write
  // that changes a task's words or closes it, and none to the others: a claim
  // or a priority at its limit here would pass it if it wrote an entry.
  it('keeps each write within its rows', async () => {
    const area = await newProject(engine);
    const rows = async (name: string, args: Record<string, unknown>) => {
      Object.assign(meter, newMeter());
      const answer = await write<{ id: string }>(target, name, args);
      return { id: answer.id, written: meter.rowsWritten };
    };
    const { id, written: created } = await rows('create_task', {
      area: area.id,
      title: 'Weigh the anvil',
      type: 'task',
      description: 'On the long scale. '.repeat(200),
      labels: ['iron', 'scale'],
    });
    const costs = {
      created,
      claimed: (await rows('claim_task', { task: id })).written,
      commented: (await rows('comment_on_task', { task: id, text: 'Halfway there.' })).written,
      retitled: (await rows('update_task', { task: id, title: 'Weigh the hammer' })).written,
      reprioritized: (await rows('update_task', { task: id, priority: 1 })).written,
      labelled: (await rows('update_task', { task: id, add_labels: ['steel'] })).written,
      closed: (await rows('close_task', { task: id, reason: 'Weighed.', commit: 'abcdef1234567' })).written,
    };
    expect(costs).toEqual({
      created: 16,
      claimed: 10,
      commented: 11,
      retitled: 9,
      reprioritized: 9,
      labelled: 11,
      closed: 16,
    });
  });
});

describe('a search by a sender granted some Areas', () => {
  it('never finds, counts or names a task in another, however the words reach it', async () => {
    const [own, hidden] = [await newProject(engine), await newProject(engine)];
    const mine = await file(own, { title: 'Order the marlin sails' });
    // Better matches than the sender's own task, in every text a search looks in.
    const secret = await file(hidden, {
      title: 'Marlin marlin',
      labels: ['marlin'],
      description: 'Marlin sails.',
      notes: 'Marlin sails.',
    });
    await engine.addComment(hidden.id, secret.id, 'Marlin sails only here: narwhal.', AGENT);

    for (const principal of [grantedOnly(own.id), granted({ [own.id]: 'write' })]) {
      const limited = api({ principal, now: time.now });
      for (const args of [
        {},
        { ready: true },
        { sort: 'title' },
        { status: ['open'] },
        { limit: 1 },
        { ready: true, sort: 'priority' },
        { status: ['open', 'in_progress', 'closed'], closed_days: 56 },
      ]) {
        const list = await read<Listed>(limited, 'list_tasks', { query: 'marlin', ...args });
        expect({ ids: idsOf(list), total: list.total, next: list.nextOffset }, JSON.stringify(args)).toEqual({
          ids: [mine.id],
          total: 1,
          next: null,
        });
        for (const query of ['narwhal', secret.id, hidden.prefix, `area${hidden.prefix}`])
          expect(await read<Listed>(limited, 'list_tasks', { query, ...args }), query).toMatchObject({
            tasks: [],
            total: 0,
          });
      }
      expect(await searched(limited, 'marlin')).toEqual({ ids: [mine.id], total: 1 });
      for (const query of ['narwhal', secret.id, hidden.prefix])
        expect(await searched(limited, query), query).toEqual({ ids: [], total: 0 });
      // The Area itself is one that does not exist for them.
      expect((await get(limited, `/api/tasks/search?q=marlin&area=${hidden.id}`)).status).toBe(404);
    }
    // A sender who reaches both finds both, so the tasks above were there to find.
    expect((await searched(target, 'marlin')).ids).toEqual([secret.id, mine.id]);
    // One granted no Area finds nothing.
    expect(await searched(api({ principal: grantedOnly(), now: time.now }), 'marlin')).toEqual({ ids: [], total: 0 });
  });
});

// Last, since it leaves an entry behind. The suites that make every kind of write end with the same comparison.
it('keeps the index as one filled now would be, and the comparison sees an entry left behind', async () => {
  const area = await newProject(engine);
  const { id } = await file(area, { title: 'Count the stock' });
  expect(await indexDrift()).toEqual([]);
  await storeDatabase().prepare("INSERT INTO task_labels (task_id, label) VALUES (?, 'unrecorded')").bind(id).run();
  expect(await indexDrift()).toEqual([`lacks ${id}: labels: unrecorded`]);
});
