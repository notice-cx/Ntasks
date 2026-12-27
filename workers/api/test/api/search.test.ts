// Word search as a person and an agent use it: list_tasks with `query` and
// GET /api/tasks/search. Both read the task_search index, so these tests
// cover what the index holds, that it follows every write, the order it
// answers in, and that neither what it finds nor its order tells a sender
// anything of a task they may not read.
import type { Area, CreateTaskInput, Task, TaskEngine } from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { searchQueries } from '../../src/engine/search.ts';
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
  it('puts a word in the title above one in the description, and that above one in the notes or a comment', async () => {
    const area = await newProject(engine);
    // Filed and ranked against the order expected, so neither age nor priority explains it.
    const commented = await file(area, { title: 'Publish the letters', priority: 0 });
    await engine.addComment(area.id, commented.id, 'The heron page still loads slowly.', AGENT);
    const noted = await file(area, { title: 'Publish the list', notes: 'Ask who drew the heron.', priority: 1 });
    const described = await file(area, { title: 'Publish the guide', description: 'Covers the heron.', priority: 2 });
    const labelled = await file(area, { title: 'Publish the index', labels: ['heron'], priority: 3 });
    const titled = await file(area, { title: 'Publish the heron page', priority: 4 });

    const best = [titled.id, labelled.id, described.id, commented.id, noted.id];
    expect(await found(area, 'heron')).toEqual(best);
    expect((await searched(target, 'heron', `&area=${area.id}`)).ids).toEqual(best);
    // Ready work is ranked the same way, and an order the call names still wins.
    expect(await found(area, 'heron', { ready: true })).toEqual(best);
    const urgent = [commented.id, noted.id, described.id, labelled.id, titled.id];
    expect(await found(area, 'heron', { sort: 'priority' })).toEqual(urgent);
  });

  it('ranks a task by the text that holds the last of the words, and equal matches most urgent first, then oldest', async () => {
    const area = await newProject(engine);
    // The better places go to longer texts that say each word once, which a score by frequency would put last.
    const spread = await file(area, { title: 'Tern, tern, tern', notes: 'Jetty jetty jetty.', priority: 0 });
    const third = await file(area, { title: 'Jetty tern', priority: 3 });
    const first = await file(area, { title: 'Count each tern that lands on the north side of the jetty', priority: 1 });
    const fourth = await file(area, { title: 'Tern jetty tern jetty', priority: 3 });
    const second = await file(area, { title: 'Tern jetty', priority: 2 });
    const best = [first.id, second.id, third.id, fourth.id, spread.id];
    expect(await found(area, 'tern jetty')).toEqual(best);
    expect(await found(area, 'tern TERN jetty tern, Jetty')).toEqual(best);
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

  it('looks for a word once, however often and in whatever capitals or punctuation a search repeats it', () => {
    const once = searchQueries(['web-a1', 'tern', 'été'], ['open']);
    expect(searchQueries(['web-a1', 'tern', 'Web-A1', 'web.a1', '"TERN"', 'été', 'tern', 'ÉTÉ'], ['open'])).toEqual(
      once,
    );
    // Words that start alike, or have the same letters, stay apart.
    expect(searchQueries(['web-a1', 'weba1', 'ter', 'tern'], ['open'])![0]).toBe(
      'scope : (open) AND {id title} : ("web-a1" * AND "weba1" * AND "ter" * AND "tern" *)',
    );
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

  it('finds closed tasks by the stage their change is at, one that is not pushed among them', async () => {
    const area = await newProject(engine);
    const closed = async (title: string, proof: Record<string, unknown>) => {
      const { id } = await file(area, { title });
      await write(target, 'close_task', { task: id, reason: 'Finished.', ...proof });
      return id;
    };
    const local = await closed('Petrel on this machine', { commit: 'abcdef1234567', pushed: false });
    const built = await closed('Petrel on the branch', { commit: 'abcdef2234567' });
    await file(area, { title: 'Petrel still open' });
    expect(await found(area, 'petrel', { stage: 'committed' })).toEqual([local]);
    expect(await found(area, 'petrel', { stage: 'built' })).toEqual([built]);
    expect(await found(area, 'petrel', { stage: 'live' })).toEqual([]);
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

  it('indexes a limited part of a task, so one with a very long discussion still takes every write', async () => {
    const area = await newProject(engine);
    const { id } = await file(area, { title: 'Untangle the longest thread' });
    // An import may hold more than a write accepts: 700 comments, over 8 MB of three-byte text, 101 labels and
    // four texts past 20,000 characters.
    const text = "replace(hex(zeroblob(2048)), '0', '語')";
    await storeDatabase()
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 700)
         INSERT INTO task_comments (id, task_id, author, text, created_at)
         SELECT ?1 || '-c' || i, ?1, 'importer', 'comment' || i || ' ' || ${text} || ' beyond', '2026-01-01T00:00:00.000Z' FROM n`,
      )
      .bind(id)
      .run();
    await storeDatabase()
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 101)
         INSERT INTO task_labels (task_id, label) SELECT ?1, printf('label%03d', i) FROM n`,
      )
      .bind(id)
      .run();
    const texts = ['description', 'acceptance', 'notes', 'design'];
    const long = Array(5).fill(text).join(' || ');
    await storeDatabase()
      .prepare(
        `UPDATE tasks SET ${texts.map((name) => `${name} = 'first${name} ' || ${long} || ' last${name}'`).join(', ')},
        version = version + 1 WHERE id = ?`,
      )
      .bind(id)
      .run();

    await write(target, 'comment_on_task', { task: id, text: 'The bosun has the other end.' });
    // The newest 200 comments, the one above among them, the first 100 labels and the start of each text.
    const held = ['bosun', 'comment700', 'comment502', 'label100', ...texts.map((name) => `first${name}`)];
    const left = ['comment501', 'beyond', 'label101', ...texts.map((name) => `last${name}`)];
    const answered: string[] = [];
    for (const word of [...held, ...left]) if ((await found(area, word)).includes(id)) answered.push(word);
    expect(answered).toEqual(held);
    await write(target, 'close_task', { task: id, reason: 'The thread is gone.', resolution: 'no-longer-needed' });
    expect(await found(area, 'bosun', { status: ['closed'] })).toEqual([id]);
    // Filling the index afresh, as the migration does on a store that holds such a task, works too.
    expect(await indexDrift()).toEqual([]);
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
    // It holds the words more often than the sender's own task, in every text a search looks in.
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
    expect((await searched(target, 'marlin')).ids).toEqual([mine.id, secret.id]);
    // One granted no Area finds nothing.
    expect(await searched(api({ principal: grantedOnly(), now: time.now }), 'marlin')).toEqual({ ids: [], total: 0 });
  });

  it('orders the tasks they read by those tasks alone, whatever words the others hold', async () => {
    const [own, hidden] = [await newProject(engine), await newProject(engine)];
    for (let index = 0; index < 12; index += 1) await file(own, { title: `Ordinary work ${index}` });
    // Each holds one half of the search in its title and the other in its notes. A score that weighs a word by how
    // rare it is puts one or the other first by what the hidden tasks say, and so spells their words out.
    const description = 'The same long description. '.repeat(20);
    const guess = await file(own, { title: 'buyer is g', notes: 'calib1', description, priority: 0 });
    const calibration = await file(own, { title: 'calib1', notes: 'buyer is g pad', description, priority: 4 });
    const senders = [grantedOnly(own.id), granted({ [own.id]: 'write' }), WRITER].map((principal) =>
      api({ principal, now: time.now }),
    );
    const orders = async () => {
      const seen: string[][] = [];
      for (const sender of senders) {
        for (const args of [{}, { ready: true }, { area: own.id }, { limit: 1 }, { labels: [] }])
          seen.push(
            idsOf(await read<Listed>(sender, 'list_tasks', { query: 'buyer-is-g calib1', ...args })).slice(0, 1),
          );
        for (const more of ['', `&area=${own.id}`, '&limit=1'])
          seen.push((await searched(sender, 'buyer-is-g calib1', more)).ids.slice(0, 1));
      }
      return seen;
    };
    const before = await orders();
    expect(before).toEqual(before.map(() => [guess.id]));

    // Hidden tasks that make one half of the search common, then the other half. None holds both.
    for (const title of ['Buyer is Globex. Price 4200000 euros.', 'calib1']) {
      for (let copy = 0; copy < 40; copy += 1) await file(hidden, { title });
      expect(await orders(), title).toEqual(before);
    }
    expect(await found(own, 'buyer-is-g calib1')).toEqual([guess.id, calibration.id]);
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
