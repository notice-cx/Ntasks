// Loading an empty store through POST /api/restore, page by page: a backup of
// a store with every kind of row lands as the same rows, in one transaction at
// the commit. A store that holds rows, a sender without the restore scope, a
// page that does not fit its table and a count that does not match are each
// refused, with nothing written.
import {
  BACKUP_FORMAT,
  BACKUP_TABLES,
  collectBackup,
  LoadRefused,
  RULE_CATALOG,
  sendLoad,
  type BackupFile,
  type BackupTable,
  type LoadPost,
  type Rule,
} from '@ntasks/domain';
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { SCOPES, type Principal } from '../src/auth.ts';
import type { TaskStore } from '../src/store/index.ts';
import { MIGRATIONS } from '../src/store/schema.ts';
import { newMeter } from '../src/store/sqlite.ts';
import { AGENT } from './engine/helpers.ts';
import { ACME, BETA, LATER, ROWS, task } from './fixtures/every-row.ts';

const ORIGIN = 'https://ntasks.test';
const MIGRATION_NAMES = MIGRATIONS.map((migration) => migration.name);

const OWNER: Principal = Object.freeze({
  id: 'person:owner',
  name: 'owner',
  scopes: [SCOPES.read, SCOPES.write, SCOPES.backup, SCOPES.restore],
  areas: 'all',
});
/** A restore credential granted no project. */
const RESTORE_ONLY: Principal = Object.freeze({
  id: 'service:restore',
  name: 'service:restore',
  scopes: [SCOPES.restore],
  areas: new Map(),
});
const WRITER: Principal = Object.freeze({
  id: 'service:writer',
  name: 'service:writer',
  scopes: [SCOPES.read, SCOPES.write, SCOPES.backup],
  areas: 'all',
});

function freshStore(): DurableObjectStub<TaskStore> {
  return env.TASK_STORE.getByName(`load-${crypto.randomUUID()}`);
}

/** Sends load requests to a store's API as `principal`. */
function poster(stub: DurableObjectStub<TaskStore>, principal: Principal = OWNER): LoadPost {
  return async (path, body) => {
    const response = await stub.serve(
      new Request(`${ORIGIN}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      principal,
    );
    return { status: response.status, body: await response.json() };
  };
}

async function tablesOf(stub: DurableObjectStub<TaskStore>) {
  const tables = {} as Record<BackupTable, Record<string, SqlStorageValue>[]>;
  for (const table of BACKUP_TABLES) tables[table] = [...(await stub.tableRows(table))];
  return tables;
}

async function backupOf(source: DurableObjectStub<TaskStore>): Promise<BackupFile> {
  const { file } = await collectBackup(async (token) => {
    const answer = await source.backupPage(token);
    if (!answer.ok) throw new Error(answer.detail);
    return answer.page;
  });
  return file;
}

/** A backup of a store holding a row of every kind, imported ones and ones the engine wrote. */
async function backupOfEveryRow(): Promise<{ file: BackupFile; source: DurableObjectStub<TaskStore> }> {
  const source = freshStore();
  await source.importRows(ROWS);
  await runInDurableObject(source, async (instance: TaskStore) => {
    const { task } = await instance.tasks.createTask(
      ACME,
      { title: 'Filed by the engine', labels: ['engine'] },
      AGENT,
      {
        principal: 'service:noticeos/agent',
        operation: 'create_task',
        key: 'key-00000009',
        requestHash: 'c'.repeat(64),
      },
    );
    await instance.tasks.addComment(ACME, task.id, 'A comment the engine wrote.', AGENT);
  });
  return { file: await backupOf(source), source };
}

async function stagedPages(stub: DurableObjectStub<TaskStore>): Promise<number> {
  return runInDurableObject(stub, (_instance: TaskStore, state) =>
    Number(state.storage.sql.exec<{ n: number }>('SELECT COUNT(*) AS n FROM store_load_pages').one().n),
  );
}

describe('a load into an empty store', () => {
  it('lands a backup of a store with every kind of row, page by page, as exactly its rows', async () => {
    const { file, source } = await backupOfEveryRow();
    const held = await tablesOf(source);
    for (const table of BACKUP_TABLES) expect(held[table].length, table).toBeGreaterThan(0);

    const target = freshStore();
    const result = await sendLoad(file.tables, file.migrations, poster(target), { rows: 2, bytes: 100_000 });
    const total = BACKUP_TABLES.reduce((sum, table) => sum + held[table].length, 0);
    expect(result.rows).toBe(total);
    expect(result.rowsWritten).toBeGreaterThanOrEqual(total);
    expect(result.pages).toBeGreaterThan(BACKUP_TABLES.length);
    expect(await tablesOf(target)).toEqual(held);
    expect(await stagedPages(target)).toBe(0);

    // Every task it loaded is in the search index, and a search answers as it did where the backup was made.
    const indexed = (stub: DurableObjectStub<TaskStore>) =>
      runInDurableObject(stub, async (instance: TaskStore, state) => {
        const word = { words: ['a'], statuses: ['open'] as const, closedSince: null, limit: null, offset: 0 };
        const { tasks } = await instance.tasks.searchTasks(null, word);
        const { entries } = state.storage.sql
          .exec<{ entries: number }>('SELECT count(*) AS entries FROM task_search')
          .one();
        return { entries, found: tasks.map((task) => task.id) };
      });
    const search = await indexed(target);
    expect(search.entries).toBe(held.tasks.length);
    expect(search.found.length).toBeGreaterThan(0);
    expect(search).toEqual(await indexed(source));

    // The engine reads the loaded tasks, and numbers new history after the last change loaded.
    const lastSeq = Math.max(...held.task_events.map((event) => Number(event.seq)));
    const written = await runInDurableObject(target, (instance: TaskStore) =>
      instance.tasks.createTask(ACME, { title: 'After the load' }, AGENT),
    );
    const history = await runInDurableObject(target, (instance: TaskStore) =>
      instance.tasks.listHistory(ACME, written.task.id, { limit: 1 }),
    );
    expect(history[0]?.seq).toBe(lastSeq + 1);
  });

  it('pauses restored grants, keeps approved restrictions and protects open reviews', async () => {
    const dismissAction = 'dismiss_stale_review';
    const instruction = RULE_CATALOG.find(({ action }) => action === dismissAction)!.instruction;
    const grant = {
      id: 2,
      version: 4,
      status: 'active',
      action: dismissAction,
      task_id: 'beta-r1',
      area_ids: JSON.stringify([BETA]),
      definition: JSON.stringify({ effect: 'allow', repository: 'example/earlier', instruction }),
    };
    const draft = {
      ...grant,
      id: 3,
      status: 'draft',
      task_id: 'beta-t3',
      definition: JSON.stringify({ effect: 'allow', repository: 'example/app', instruction }),
    };
    const replacement = {
      ...draft,
      id: 4,
      task_id: 'beta-t4',
      definition: '{"effect":"deny","effect":"allow","repository":"example/duplicate"}',
    };
    const earlierEvent = {
      seq: grant.id,
      rule_id: grant.id,
      version: grant.version,
      kind: 'activated',
      actor: 'reviewer',
      at: LATER,
      detail: 'Conditions verified.',
      snapshot: null,
    };
    const restriction = (id: number, action: Rule['action'], effect: Rule['effect']) => ({
      ...earlierEvent,
      seq: id,
      rule_id: id,
      version: 3,
      snapshot: JSON.stringify({
        action,
        effect,
        ...(action === dismissAction ? { repository: 'example/app' } : {}),
        areaIds: [ACME],
        taskId: 'acme-a1',
        instruction: 'Check the original work first.',
        summary: 'Keep the original safeguard.',
        adaptations: [{ areaId: ACME, details: 'Check the original work first.' }],
      }),
    });
    const reviewTask = ROWS.tasks.find(({ id }) => id === 'acme-a1')!;
    const rows = {
      ...ROWS,
      tasks: [
        ...ROWS.tasks,
        ...[draft, replacement].map(({ task_id: id }) => ({
          ...reviewTask,
          id,
          parent_id: null,
          area_id: BETA,
          title: 'Review rule',
        })),
      ],
      rules: [...(ROWS.rules ?? []), grant, draft, replacement],
      rule_events: [
        ...(ROWS.rule_events ?? []),
        earlierEvent,
        restriction(draft.id, dismissAction, 'ask'),
        restriction(replacement.id, 'retire_duplicate', 'deny'),
      ],
    };
    const direct = freshStore();
    await direct.importRows(rows);
    const paged = freshStore();
    // Use complete stored columns but replay the rules as they were before the restore.
    const tables = { ...(await backupOf(direct)).tables, rules: rows.rules, rule_events: rows.rule_events };
    await sendLoad(tables, MIGRATION_NAMES, poster(paged, RESTORE_ONLY));

    const owner = { read: [ACME, BETA], write: [ACME, BETA], manage: true, agent: false };
    const agent = { ...owner, manage: false, agent: true };
    const ownerActor = { name: OWNER.name };
    const reviewer = { name: 'agent:reviewer' };
    for (const store of [direct, paged]) {
      const [release, restoredGrant, restoredDraft, restoredReplacement] = await store.tableRows('rules');
      expect(release).toMatchObject({ status: 'active', version: 1 });
      expect([restoredGrant, restoredDraft, restoredReplacement]).toMatchObject(
        [grant, draft, replacement].map(({ task_id }) => ({ status: 'paused', version: 5, task_id })),
      );
      const events = await store.tableRows('rule_events');
      expect(events).toEqual(expect.arrayContaining(rows.rule_events));
      expect(events.filter(({ kind }) => kind === 'paused').map(({ rule_id }) => rule_id)).toEqual([2, 3, 4]);

      await runInDurableObject(store, async ({ tasks }: TaskStore) => {
        const dismiss = (areaId: typeof ACME, repository = 'example/app') =>
          tasks.checkRules(agent, { areaId, action: dismissAction, repository });
        const approval = {
          outcome: 'ask',
          matches: [{ id: 'rule-3', version: 3, details: 'Check the original work first.' }],
        };
        expect(await dismiss(ACME)).toMatchObject(approval);
        expect(await dismiss(BETA)).toMatchObject({ outcome: 'none' });
        expect(await dismiss(BETA, 'example/earlier')).toMatchObject({ outcome: 'none' });
        expect(await tasks.rule(owner, 'rule-3')).toMatchObject({
          previous: { version: 3, areaIds: [ACME], applies: true },
        });

        const retire = () =>
          tasks.writeTask(
            ACME,
            'acme-a1',
            {
              expectedVersion: 1,
              close: { resolution: 'duplicate', reason: 'Same request.', duplicateOf: 'acme-c3' },
            },
            reviewer,
          );
        await expect(retire()).rejects.toThrow('prohibits agents from retiring this duplicate');
        const move = (taskId: string, expectedVersion: number) =>
          tasks.moveTasks(ACME, [{ taskId, expectedVersion, parentId: null }], ownerActor);
        await expect(move(draft.task_id, 1)).rejects.toThrow('An open rule review must stay in its original Area.');
        expect((await move(grant.task_id, 2)).tasks[0]).toMatchObject({ areaId: ACME });

        const resumed = await tasks.changeRule(owner, 'rule-3', { operation: 'resume', version: 5 }, ownerActor);
        expect(resumed).toMatchObject({ status: 'draft', taskId: draft.task_id });
        expect(await dismiss(ACME)).toMatchObject(approval);
        await tasks.writeTask(
          BETA,
          resumed.taskId,
          { expectedVersion: 2, set: { assignee: reviewer.name, status: 'in_progress' } },
          reviewer,
        );
        await tasks.reviewRule(
          agent,
          resumed.id,
          {
            version: resumed.version,
            summary:
              '## Why\nAvoid acting too soon.\n## Purpose\nPreserve review.\n## Scope\nSelected Areas.\n## Execution\nCheck first.',
            evidence: 'Confirmed the review conditions.',
            adaptations: [{ areaId: BETA, details: 'Check the original work.' }],
          },
          reviewer,
        );
        expect(await dismiss(ACME)).toMatchObject({ outcome: 'none' });
        expect(await dismiss(BETA)).toMatchObject({ outcome: 'allow' });

        await tasks.changeRule(owner, 'rule-4', { operation: 'remove', version: 5 }, ownerActor);
        expect((await retire()).task.close?.duplicateOf).toBe('acme-c3');
      });
    }
  });

  it('loads an Area and its task using the original backup names', async () => {
    const { file } = await backupOfEveryRow();
    const scope = file.tables.areas.find((area) => area.id === BETA)!;
    const { area_id, ...task } = file.tables.tasks.find((task) => task.id === 'beta-g1')!;
    const target = freshStore();
    const post = poster(target);
    const { body } = await post('/api/restore', { migrations: file.migrations });
    const { load } = body as { load: string };
    expect(await post('/api/restore/rows', { load, table: 'projects', rows: [scope] })).toMatchObject({
      status: 200,
      body: { table: 'projects' },
    });
    expect(
      await post('/api/restore/rows', { load, table: 'tasks', rows: [{ ...task, project_id: area_id }] }),
    ).toMatchObject({
      status: 200,
      body: { table: 'tasks' },
    });
    expect(await post('/api/restore/commit', { load, counts: { projects: 1, tasks: 1 } })).toMatchObject({
      status: 200,
      body: { rows: 2 },
    });
    expect(await target.tableRows('areas')).toEqual([scope]);
    expect(await target.tableRows('tasks')).toEqual([{ ...task, area_id }]);
  });

  it('commits tasks that name a task loaded after them, reading rows in proportion to the load', async () => {
    // The first task is a duplicate of the last, so its key waits for the whole table to arrive.
    const count = 400;
    const ids = Array.from({ length: count }, (_, index) => `acme-t${String(index + 1).padStart(3, '0')}`);
    const source = freshStore();
    await source.importRows({
      areas: ROWS.areas.filter((project) => project.id === ACME),
      tasks: ids.map((id, index) =>
        index === 0
          ? {
              ...task,
              id,
              area_id: ACME,
              title: 'Filed twice',
              status: 'closed',
              version: 2,
              updated_at: LATER,
              closed_at: LATER,
              resolution: 'duplicate',
              duplicate_of: ids.at(-1) ?? null,
              closed_by: 'owner',
            }
          : { ...task, id, area_id: ACME, title: `Task ${index + 1}` },
      ),
      task_labels: [],
      task_edges: [],
      task_comments: [],
      task_events: [],
    });
    const file = await backupOf(source);

    const target = freshStore();
    await runInDurableObject(target, (instance: TaskStore) => void Object.assign(instance.meter, newMeter()));
    const result = await sendLoad(file.tables, file.migrations, poster(target));
    expect(result.rows).toBe(count + 1);
    expect(await tablesOf(target)).toEqual(await tablesOf(source));
    // A few rows for each row loaded; looking the duplicate up by scanning the tasks would read about count² / 2.
    const read = await runInDurableObject(target, (instance: TaskStore) => instance.meter.rowsRead);
    expect(read).toBeLessThan(10 * count);
  });

  it('refuses a store that holds rows when the load begins, and when it commits', async () => {
    const { file } = await backupOfEveryRow();
    const held = freshStore();
    await held.importRows({
      ...ROWS,
      tasks: [],
      projects: [],
      goal_placements: [],
      task_labels: [],
      task_edges: [],
      task_external_links: [],
      task_comments: [],
      task_events: [],
      maintenance_reviews: [],
      rules: [],
      rule_events: [],
      task_aliases: [],
      repositories: [],
      write_receipts: [],
      custom_fields: [],
    });
    await expect(sendLoad(file.tables, file.migrations, poster(held))).rejects.toThrow(
      '/api/restore answered 409 store_not_empty: the store already holds rows in areas; a load goes only into an empty store.',
    );

    // A write between the begin and the commit: the commit writes nothing, and the abort drops the pages.
    const target = freshStore();
    const post = poster(target);
    const begun = await post('/api/restore', { migrations: MIGRATION_NAMES, format: BACKUP_FORMAT });
    const load = (begun.body as { load: string }).load;
    expect(await post('/api/restore/rows', { load, table: 'areas', rows: file.tables.areas })).toMatchObject({
      status: 200,
    });
    await runInDurableObject(target, (instance: TaskStore) =>
      instance.tasks.createArea({ id: 'p-late', key: 'late.example.com', name: 'Late', prefix: 'late' }),
    );
    expect(await post('/api/restore/commit', { load, counts: { areas: file.tables.areas.length } })).toEqual({
      status: 409,
      body: {
        error: 'store_not_empty',
        detail: 'the store already holds rows in areas; a load goes only into an empty store',
      },
    });
    expect((await tablesOf(target)).areas.map((row) => row.id)).toEqual(['p-late']);
    expect(await stagedPages(target)).toBe(1);
    expect(await post('/api/restore/abort', { load })).toEqual({ status: 200, body: { aborted: true } });
    expect(await stagedPages(target)).toBe(0);
  });

  it('answers the owner and a restore credential granted no project, and refuses a sender without the restore scope', async () => {
    const begin = (principal: Principal) =>
      poster(freshStore(), principal)('/api/restore', { migrations: MIGRATION_NAMES, format: BACKUP_FORMAT });
    expect((await begin(OWNER)).status).toBe(200);
    expect((await begin(RESTORE_ONLY)).status).toBe(200);
    for (const path of ['/api/restore', '/api/restore/rows', '/api/restore/commit', '/api/restore/abort']) {
      expect(await poster(freshStore(), WRITER)(path, {})).toEqual({
        status: 403,
        body: { error: 'insufficient_scope', detail: 'this route needs tasks:restore' },
      });
    }
  });

  it('refuses rows made with other migrations, and pages that do not fit their table', async () => {
    const target = freshStore();
    const post = poster(target);
    const later = [...MIGRATION_NAMES, '9999_from_a_later_version'];
    expect(await post('/api/restore', { migrations: later })).toMatchObject({
      status: 409,
      body: { error: 'schema_mismatch' },
    });
    const load = (
      (await post('/api/restore', { migrations: MIGRATION_NAMES, format: BACKUP_FORMAT })).body as { load: string }
    ).load;
    const project = {
      id: 'p1',
      key: 'web.example.com',
      name: 'Web',
      prefix: 'web',
      created_at: '2026-03-02T09:00:00.000Z',
      deploys: 0,
      disabled_at: null,
      website_url: null,
    };
    const pages: [unknown, string][] = [
      [{ load, table: 'store_migrations', rows: [project] }, 'table must be one of'],
      [{ load, table: 'areas', rows: [] }, 'rows must list 1 to 500 rows'],
      [{ load, table: 'areas', rows: Array.from({ length: 501 }, () => project) }, 'rows must list 1 to 500 rows'],
      [
        { load, table: 'areas', rows: [{ ...project, prefix: undefined }] },
        'rows[0] must hold exactly the columns of areas',
      ],
      [{ load, table: 'areas', rows: [{ ...project, extra: 1 }] }, 'rows[0] must hold exactly the columns of areas'],
      [
        { load, table: 'areas', rows: [{ ...project, name: { text: 'Web' } }] },
        'rows[0].name must be text, a number or null',
      ],
      [{ load, table: 'areas', rows: [project], more: true }, 'unknown field more'],
    ];
    for (const [body, detail] of pages) {
      const answer = await post('/api/restore/rows', body);
      expect([answer.status, (answer.body as { detail: string }).detail]).toEqual([
        400,
        expect.stringContaining(detail),
      ]);
    }
    expect(await post('/api/restore/rows', { load: 'another', table: 'areas', rows: [project] })).toMatchObject({
      status: 409,
      body: { error: 'no_such_load' },
    });
    expect(await stagedPages(target)).toBe(0);
  });

  it('writes nothing when the counts differ or a row breaks a rule of the store', async () => {
    const target = freshStore();
    const post = poster(target);
    const { file } = await backupOfEveryRow();
    const load = (
      (await post('/api/restore', { migrations: file.migrations, format: BACKUP_FORMAT })).body as { load: string }
    ).load;
    await post('/api/restore/rows', { load, table: 'areas', rows: file.tables.areas });
    await post('/api/restore/rows', { load, table: 'task_labels', rows: [{ task_id: 'acme-a1', label: '' }] });
    expect(await post('/api/restore/commit', { load, counts: { areas: 1 } })).toMatchObject({
      status: 409,
      body: {
        error: 'counts_differ',
        detail: `the load holds ${file.tables.areas.length} rows of areas, not 1; send the missing pages, or abort the load and begin again`,
      },
    });
    const committed = await post('/api/restore/commit', {
      load,
      counts: { areas: file.tables.areas.length, task_labels: 1 },
    });
    expect(committed).toMatchObject({ status: 409, body: { error: 'load_refused' } });
    for (const [table, rows] of Object.entries(await tablesOf(target))) expect(rows, table).toEqual([]);
    expect(await stagedPages(target)).toBe(2);
  });

  it('reports a failure of the store itself as load_failed, not as a row breaking a rule', async () => {
    const target = freshStore();
    const post = poster(target);
    const load = (
      (await post('/api/restore', { migrations: MIGRATION_NAMES, format: BACKUP_FORMAT })).body as { load: string }
    ).load;
    const project = {
      id: 'p1',
      key: 'web.example.com',
      name: 'Web',
      prefix: 'web',
      created_at: '2026-03-02T09:00:00.000Z',
      deploys: 0,
      disabled_at: null,
      website_url: null,
    };
    await post('/api/restore/rows', { load, table: 'areas', rows: [project] });
    // A fault no row causes: a table the commit writes is gone.
    await runInDurableObject(target, (_instance: TaskStore, state) =>
      state.storage.sql.exec('DROP TABLE task_external_links'),
    );
    const committed = await post('/api/restore/commit', { load, counts: { areas: 1 } });
    expect(committed).toMatchObject({ status: 500, body: { error: 'load_failed' } });
    expect((committed.body as { detail: string }).detail).toMatch(
      /^the store could not write the load, so nothing was written: .*no such table/u,
    );
    expect(await stagedPages(target)).toBe(1);
  });

  it('aborts a load that a page refused, so the store keeps none of it', async () => {
    const target = freshStore();
    const { file } = await backupOfEveryRow();
    const broken = { ...file.tables, task_labels: [{ task_id: 'acme-a1', label: '' }] };
    await expect(sendLoad(broken, file.migrations, poster(target))).rejects.toBeInstanceOf(LoadRefused);
    expect(await stagedPages(target)).toBe(0);
    for (const [table, rows] of Object.entries(await tablesOf(target))) expect(rows, table).toEqual([]);
  });
});
