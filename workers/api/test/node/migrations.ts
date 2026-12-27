// Run by `node --test`, not Vitest. The Vitest suite's task store applies
// every migration to an empty database, so it never shows what a migration
// does to a store that already holds tasks, as a deployed store does when a
// new migration ships. This file applies the task store's migration files in
// order to a SQLite database in memory, writing rows between them, with
// foreign keys enforced as the Durable Object enforces them. A migration that
// rebuilds a table or changes rows a store holds adds its own case here.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const FOLDER = new URL('../../src/store/migrations/', import.meta.url);
const AREA_RENAME = '0015_areas.sql';
const ALL_FILES = readdirSync(FOLDER)
  .filter((name) => name.endsWith('.sql'))
  .sort();
const FILES = ALL_FILES.filter((name) => name < AREA_RENAME);
const AT = '2026-11-06T12:00:00.000Z';
const LATER = '2026-11-06T12:05:00.000Z';

/** Applies these migration files in order, each in one transaction, as the store does (src/store/schema.ts). */
function migrated(db: DatabaseSync, files: readonly string[]): void {
  for (const file of files) {
    db.exec('BEGIN');
    db.exec(readFileSync(new URL(file, FOLDER), 'utf8'));
    db.exec('COMMIT');
  }
}

type Row = Record<string, string | number | null>;

function insert(db: DatabaseSync, table: string, row: Row): void {
  const columns = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`).run(
    ...Object.values(row),
  );
}

/** A row in each table of the first migration that holds a workspace's tasks, as a deployed store holds them. */
function heldRows(db: DatabaseSync): void {
  insert(db, 'projects', { id: 'p1', key: 'web.example.com', name: 'Web', prefix: 'web', created_at: AT });
  const task = (id: string, fields: Row = {}) =>
    insert(db, 'tasks', {
      id,
      project_id: 'p1',
      type: 'task',
      status: 'open',
      priority: 2,
      title: `Task ${id}`,
      created_at: AT,
      updated_at: AT,
      ...fields,
    });
  task('web-a1', { type: 'epic' });
  task('web-a1.1', { parent_id: 'web-a1', status: 'in_progress', assignee: 'agent-a' });
  task('web-b2', { status: 'closed', resolution: 'done', closed_at: LATER, closed_by: 'agent-a' });
  insert(db, 'task_labels', { task_id: 'web-a1.1', label: 'backend' });
  insert(db, 'task_edges', { task_id: 'web-a1.1', depends_on_id: 'web-b2', type: 'blocks', created_at: AT });
  insert(db, 'task_external_links', {
    task_id: 'web-b2',
    url: 'https://example.com/pull/1',
    title: 'The change',
    created_at: AT,
  });
  insert(db, 'custom_fields', { project_id: 'p1', key: 'area', name: 'Area', type: 'text', created_at: AT });
  insert(db, 'task_comments', { id: 'c1', task_id: 'web-a1.1', author: 'agent-a', text: 'Started.', created_at: AT });
  insert(db, 'task_events', {
    task_id: 'web-a1.1',
    project_id: 'p1',
    version: 1,
    kind: 'created',
    actor: 'agent-a',
    at: AT,
    changes: '{"title":"Task web-a1.1"}',
  });
  insert(db, 'write_receipts', {
    principal: 'agent-a',
    operation: 'create_task',
    idempotency_key: 'key-0001',
    project_id: 'p1',
    request_hash: '0'.repeat(64),
    result: '{}',
    created_at: AT,
  });
}

/** How many rows each table holds. */
function rowCounts(db: DatabaseSync): Record<string, number> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
  return Object.fromEntries(
    tables.map((table) => [table, Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n)]),
  );
}

test('every later migration applies to a store that holds rows, and keeps them', () => {
  assert.ok(FILES.length >= 1, 'the task store has a first migration');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrated(db, FILES.slice(0, 1));
  heldRows(db);
  const counts = rowCounts(db);
  migrated(db, FILES.slice(1));
  const beforeRename = rowCounts(db);
  for (const [table, rows] of Object.entries(counts)) assert.equal(beforeRename[table], rows, table);
  db.exec("UPDATE projects SET deploys = 1, website_url = 'https://example.com/' WHERE id = 'p1'");
  db.exec("INSERT INTO task_aliases (alias, task_id) VALUES ('old-a1', 'web-a1')");
  db.exec(`INSERT INTO project_icons (project_id, scheme, source_url, content_type, bytes, read_at)
    VALUES ('p1', 'dark', 'https://example.com/icon.png', 'image/png', X'0102', '${AT}')`);
  insert(db, 'store_loads', { id: 'waiting', started_at: AT, started_by: 'owner' });
  insert(db, 'store_load_pages', { load_id: 'waiting', page: 1, table_name: 'projects', rows: '[{"id":"other"}]' });

  const renames = new Map([
    ['projects', 'areas'],
    ['project_icons', 'area_icons'],
  ]);
  const rowsOf = (table: string) => db.prepare(`SELECT * FROM ${table}`).all();
  const before = Object.fromEntries(
    Object.keys(rowCounts(db))
      .filter((table) => table !== 'store_loads' && table !== 'store_load_pages')
      .map((table) => [table, rowsOf(table)]),
  );

  migrated(db, ALL_FILES.slice(ALL_FILES.indexOf(AREA_RENAME)));
  assert.deepEqual(rowsOf('projects'), []);

  for (const [table, rows] of Object.entries(before)) {
    const expected = rows.map(({ project_id, ...held }) => ({
      ...held,
      ...(project_id === undefined ? {} : { area_id: project_id }),
      ...(table === 'tasks' ? { unpushed_commit: null } : {}),
    }));
    assert.deepEqual(
      rowsOf(renames.get(table) ?? table).map((row) => ({ ...row })),
      expected,
      table,
    );
  }
  assert.deepEqual(rowsOf('store_loads'), []);
  assert.deepEqual(rowsOf('store_load_pages'), []);
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});

test('a store that holds tasks and approvals takes steps only on a gate', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0003_gate_steps.sql');
  assert.ok(index > 0, 'the steps migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);
  insert(db, 'tasks', {
    id: 'web-g1',
    project_id: 'p1',
    type: 'gate',
    await_type: 'human',
    status: 'open',
    priority: 2,
    title: 'Approve the deploy',
    created_at: AT,
    updated_at: AT,
  });

  migrated(db, FILES.slice(index));

  const steps = db.prepare('SELECT id, steps FROM tasks ORDER BY id').all();
  assert.ok(steps.length > 0 && steps.every((row) => row.steps === null), 'every task it held has no steps');
  const asked = JSON.stringify([{ text: 'Run it.', command: null, done: null, note: null, stuck: null }]);
  const set = (id: string, value: string) =>
    db.prepare('UPDATE tasks SET steps = ?, version = version + 1 WHERE id = ?').run(value, id);
  set('web-g1', asked);
  assert.throws(() => set('web-b2', asked), /CHECK constraint/u);
  assert.throws(() => set('web-g1', '[]'), /CHECK constraint/u);
  db.close();
});

test('a store that holds tasks takes an acceptance only on a task closed as done without a link', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0004_close_acceptance.sql');
  assert.ok(index > 0, 'the acceptance migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);
  insert(db, 'tasks', {
    id: 'web-c3',
    project_id: 'p1',
    type: 'task',
    status: 'closed',
    priority: 2,
    title: 'Publish the runbook',
    created_at: AT,
    updated_at: AT,
    closed_at: LATER,
    resolution: 'done',
    close_link: 'https://docs.example.com/runbook',
  });

  migrated(db, FILES.slice(index));

  const rows = db.prepare('SELECT id, close_acceptance FROM tasks ORDER BY id').all();
  assert.ok(rows.length > 0 && rows.every((row) => row.close_acceptance === null), 'no task it held is accepted');
  const accepted = JSON.stringify({ by: 'owner', criteria: [{ text: 'Merged.', met: false }] });
  const set = (id: string, value: string) =>
    db.prepare('UPDATE tasks SET close_acceptance = ?, version = version + 1 WHERE id = ?').run(value, id);
  set('web-b2', accepted);
  assert.throws(() => set('web-a1.1', accepted), /CHECK constraint/u, 'an open task');
  assert.throws(() => set('web-c3', accepted), /CHECK constraint/u, 'a close with a link');
  assert.throws(() => set('web-b2', '{"by":"owner"}'), /CHECK constraint/u, 'no criteria');
  db.close();
});

test('a store that holds comments keeps each unpinned, and lets a comment only be unpinned', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0005_parent_context.sql');
  assert.ok(index > 0, 'the pinned comments migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);

  migrated(db, FILES.slice(index));

  const held = db.prepare('SELECT id, pinned FROM task_comments').all();
  assert.deepEqual(
    held.map((row) => [row.id, row.pinned]),
    [['c1', 0]],
    'the comment it held is unpinned',
  );
  insert(db, 'task_comments', {
    id: 'c2',
    task_id: 'web-a1',
    author: 'agent-a',
    text: 'Every page shares the header.',
    created_at: LATER,
    pinned: 1,
  });
  const update = (sql: string) => () => db.prepare(`UPDATE task_comments SET ${sql} WHERE id = 'c2'`).run();
  assert.throws(update("text = 'Edited.'"), /comments are never edited/u, 'its text');
  assert.throws(update("author = 'agent-b'"), /comments are never edited/u, 'its author');
  update('pinned = 0')();
  assert.throws(update('pinned = 1'), /comments are never edited/u, 'pinned again');
  assert.throws(() => db.prepare("DELETE FROM task_comments WHERE id = 'c2'").run(), /never deleted/u);
  assert.throws(
    () =>
      insert(db, 'task_comments', { id: 'c3', task_id: 'web-a1', author: 'a', text: 'b', created_at: AT, pinned: 2 }),
    /CHECK constraint/u,
    'a pin is 0 or 1',
  );
  db.close();
});

test('a store that holds history, comments and closes takes helpers, sessions and test runs only where they belong', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0009_changed_through_and_tests.sql');
  assert.ok(index > 0, 'the migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);

  migrated(db, FILES.slice(index));

  const events = db.prepare('SELECT actor_for, session FROM task_events').all();
  assert.ok(events.length > 0 && events.every((row) => row.actor_for === null && row.session === null));
  // A change keeps whatever helper and session an imported task holds, past a new write's limits.
  const change = (actorFor: string, session: string) =>
    insert(db, 'task_events', {
      task_id: 'web-a1.1',
      project_id: 'p1',
      version: 1,
      kind: 'commented',
      actor: 'agent-a',
      at: LATER,
      changes: '{}',
      actor_for: actorFor,
      session,
    });
  change('h'.repeat(255), 's'.repeat(2048));
  change('helper-1', '');
  assert.throws(() => change('h'.repeat(256), 'session-1'), /CHECK constraint/u, 'a helper longer than a task holds');
  assert.deepEqual(
    db
      .prepare('SELECT id, test FROM task_comments')
      .all()
      .map((row) => [row.id, row.test]),
    [['c1', null]],
    'the comment it held reports no test',
  );
  const run = JSON.stringify({ command: 'pnpm test', result: 'passed' });
  const setClose = (id: string, value: string) =>
    db.prepare('UPDATE tasks SET close_test = ?, version = version + 1 WHERE id = ?').run(value, id);
  setClose('web-b2', run);
  assert.throws(() => setClose('web-a1.1', run), /CHECK constraint/u, 'an open task');
  assert.throws(() => setClose('web-b2', '"passed"'), /CHECK constraint/u, 'not an object');
  insert(db, 'task_comments', {
    id: 'c2',
    task_id: 'web-a1',
    author: 'a',
    text: 'Ran it.',
    created_at: LATER,
    test: run,
  });
  assert.throws(
    () => db.prepare("UPDATE task_comments SET test = NULL WHERE id = 'c2'").run(),
    /comments are never edited/u,
    'its test',
  );
  db.close();
});

test('a store that holds links keeps each one when the links table takes merges-after', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0006_merge_order.sql');
  assert.ok(index > 0, 'the merge order migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);
  const links = () =>
    db
      .prepare('SELECT task_id, depends_on_id, type, created_at, created_by FROM task_edges ORDER BY task_id')
      .all()
      .map((row) => ({ ...row }));
  const before = links();

  migrated(db, FILES.slice(index));

  assert.deepEqual(links(), before, 'every link it held, unchanged');
  const link = (task: string, type: string) =>
    insert(db, 'task_edges', { task_id: task, depends_on_id: 'web-a1', type, created_at: LATER });
  link('web-b2', 'merges-after');
  assert.throws(() => link('web-a1.1', 'merges-before'), /CHECK constraint/u, 'a type the model does not have');
  assert.throws(() => link('web-a1', 'related'), /CHECK constraint/u, 'a link onto itself');
  assert.throws(() => link('web-none', 'related'), /FOREIGN KEY/u, 'a task that does not exist');
  assert.ok(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = 'task_edges_by_dependency'").get(),
    'the index of links by the task they name',
  );
  db.close();
});

test('a store that holds project icons keeps each one when the icons table takes SVG', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0008_project_icon_svg.sql');
  assert.ok(index > 0, 'the SVG icon migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  db.prepare(
    'INSERT INTO project_icons (project_id, source_url, content_type, bytes, read_at) VALUES (?, ?, ?, ?, ?)',
  ).run('p1', 'https://web.example.com/touch.png', 'image/png', png, AT);
  const icons = () =>
    db
      .prepare('SELECT project_id, source_url, content_type, bytes, read_at FROM project_icons')
      .all()
      .map((row) => ({ ...row, bytes: [...(row.bytes as Uint8Array)] }));
  const before = icons();
  const svg = (type: string) => () =>
    db.prepare('UPDATE project_icons SET content_type = ? WHERE project_id = ?').run(type, 'p1');
  assert.throws(svg('image/svg+xml'), /CHECK constraint/u, 'no SVG before the migration');

  // Only this migration: a later one changes the table again, and has its own case.
  migrated(db, FILES.slice(index, index + 1));

  assert.deepEqual(icons(), before, 'every icon it held, unchanged');
  svg('image/svg+xml')();
  assert.throws(svg('text/html'), /CHECK constraint/u, 'a type that is not an image');
  assert.throws(
    () =>
      db
        .prepare(
          'INSERT INTO project_icons (project_id, source_url, content_type, bytes, read_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run('p-none', 'https://example.com/a.svg', 'image/svg+xml', png, AT),
    /FOREIGN KEY/u,
    'a project that does not exist',
  );
  db.close();
});

test('a store that holds tasks keeps every row as it was when tasks can move, and then moves one with its rows', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0010_task_moves.sql');
  assert.ok(index > 0, 'the task moves migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);
  const rows = (table: string, order: string) =>
    db
      .prepare(`SELECT * FROM ${table} ORDER BY ${order}`)
      .all()
      .map((row) => ({ ...row }));
  const tables = {
    tasks: 'id',
    task_events: 'seq',
    task_comments: 'id',
    task_labels: 'task_id',
    task_edges: 'task_id',
  };
  const before = Object.fromEntries(Object.entries(tables).map(([table, order]) => [table, rows(table, order)]));

  migrated(db, FILES.slice(index, index + 1));

  for (const [table, order] of Object.entries(tables))
    assert.deepEqual(rows(table, order), before[table], `${table} holds every row unchanged`);
  assert.deepEqual(rows('task_aliases', 'alias'), [], 'no task has a former id');
  insert(db, 'projects', { id: 'p2', key: 'ops.example.com', name: 'Ops', prefix: 'ops', created_at: AT });
  db.exec('BEGIN');
  db.exec('PRAGMA defer_foreign_keys = ON');
  db.prepare("UPDATE tasks SET id = 'ops-x1', project_id = 'p2', version = version + 1 WHERE id = 'web-b2'").run();
  db.exec('COMMIT');
  assert.deepEqual(rows('task_aliases', 'alias'), [{ alias: 'web-b2', task_id: 'ops-x1' }]);
  assert.deepEqual(
    rows('task_edges', 'task_id').map((row) => [row.task_id, row.depends_on_id]),
    [['web-a1.1', 'ops-x1']],
    'the link onto it follows it',
  );
  assert.equal(rows('task_external_links', 'task_id')[0]?.task_id, 'ops-x1', 'its external link follows it');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  db.close();
});

test('a store that holds project icons keeps each one as its light icon when the icons table takes a scheme', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0011_project_icon_schemes.sql');
  assert.ok(index > 0, 'the icon scheme migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"/>');
  db.prepare(
    'INSERT INTO project_icons (project_id, source_url, content_type, bytes, read_at) VALUES (?, ?, ?, ?, ?)',
  ).run('p1', 'https://web.example.com/favicon.svg', 'image/svg+xml', svg, AT);

  migrated(db, FILES.slice(index));

  const icons = db
    .prepare('SELECT project_id, scheme, source_url, content_type, bytes, read_at FROM project_icons')
    .all()
    .map((row) => ({ ...row, bytes: [...(row.bytes as Uint8Array)] }));
  assert.deepEqual(
    icons,
    [
      {
        project_id: 'p1',
        scheme: 'light',
        source_url: 'https://web.example.com/favicon.svg',
        content_type: 'image/svg+xml',
        bytes: [...svg],
        read_at: AT,
      },
    ],
    'the icon it held, as the light icon',
  );
  const add = (scheme: string) =>
    db
      .prepare(
        'INSERT INTO project_icons (project_id, scheme, source_url, content_type, bytes, read_at) VALUES (?, ?, ?, ?, ?, ?)',
      )
      .run('p1', scheme, 'https://web.example.com/dark.png', 'image/png', svg, LATER);
  add('dark');
  assert.throws(() => add('dark'), /UNIQUE|PRIMARY KEY/u, 'a second dark icon');
  assert.throws(() => add('dim'), /CHECK constraint/u, 'a scheme that is not light or dark');
  db.close();
});

test('a store that holds delivered tasks lists their repositories, each with its merges not live', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = FILES.indexOf('0014_repositories.sql');
  assert.ok(index > 0, 'the repositories migration is among the files');
  migrated(db, FILES.slice(0, index));
  heldRows(db);
  const delivered = (id: string, fields: Row) =>
    insert(db, 'tasks', {
      id,
      project_id: 'p1',
      type: 'task',
      status: 'closed',
      priority: 2,
      title: `Task ${id}`,
      resolution: 'done',
      closed_at: LATER,
      created_at: AT,
      updated_at: LATER,
      built_at: LATER,
      ...fields,
    });
  // A signal recorded the first one's repository; the rest name theirs only through their pull request.
  delivered('web-d1', {
    delivery_stage: 'merged',
    delivery_pull_request: 'https://github.com/example/site/pull/1',
    delivery_repository: 'example/site',
    merged_at: LATER,
  });
  delivered('web-d2', {
    delivery_stage: 'merged',
    delivery_pull_request: 'https://github.com/Example/Tool/pull/2',
    merged_at: LATER,
  });
  delivered('web-d3', { delivery_stage: 'built', delivery_pull_request: 'https://github.com/example/tool/pull/3' });
  delivered('web-d4', {
    delivery_stage: 'built',
    delivery_pull_request: 'https://git.example.com/app/merge_requests/4',
  });
  delivered('web-d5', { delivery_stage: 'built', delivery_commit: 'abcdef1' });
  const tasks = db.prepare('SELECT * FROM tasks ORDER BY id').all();

  migrated(db, FILES.slice(index));

  assert.deepEqual(
    db
      .prepare('SELECT name, merges_live FROM repositories ORDER BY name')
      .all()
      .map((row) => ({ ...row })),
    [
      { name: 'example/site', merges_live: 0 },
      { name: 'example/tool', merges_live: 0 },
    ],
  );
  assert.deepEqual(db.prepare('SELECT * FROM tasks ORDER BY id').all(), tasks, 'every task is as it was');
  assert.throws(
    () => insert(db, 'repositories', { name: 'Example/Other' }),
    /CHECK constraint/u,
    'a name that is not in lowercase',
  );
  assert.throws(() => insert(db, 'repositories', { name: 'example/site' }), /UNIQUE|PRIMARY KEY/u, 'a second row');
  db.close();
});

test('a store that holds tasks keeps every row, index and trigger when a close can name a commit that is not pushed', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = ALL_FILES.indexOf('0025_unpushed_commits.sql');
  assert.ok(index > 0, 'the unpushed commits migration is among the files');
  migrated(db, ALL_FILES.slice(0, 1));
  heldRows(db);
  migrated(db, ALL_FILES.slice(1, index));

  // Every table holds a row, so a change that lost some would show: the tables that point to a task most of all, since
  // some of them delete their rows with it.
  const closed = (id: string, fields: Row = {}) =>
    insert(db, 'tasks', {
      id,
      area_id: 'p1',
      type: 'task',
      status: 'closed',
      priority: 2,
      title: `Task ${id}`,
      resolution: 'done',
      closed_at: LATER,
      created_at: AT,
      updated_at: LATER,
      ...fields,
    });
  const pull = 'https://github.com/example/site/pull/';
  closed('web-d1', { delivery_stage: 'built', delivery_commit: 'abcdef1', built_at: LATER });
  closed('web-d2', {
    delivery_stage: 'merged',
    delivery_pull_request: `${pull}2`,
    delivery_merge_commit: 'abcdef2',
    delivery_repository: 'example/site',
    built_at: LATER,
    merged_at: LATER,
  });
  closed('web-d3', { delivery_stage: 'live', delivery_pull_request: `${pull}3`, built_at: LATER, live_at: LATER });
  closed('web-d4', { close_link: 'https://example.com/report' });
  insert(db, 'task_aliases', { alias: 'old-a1', task_id: 'web-a1' });
  db.exec(`INSERT INTO area_icons (area_id, scheme, source_url, content_type, bytes, read_at)
    VALUES ('p1', 'light', 'https://example.com/icon.png', 'image/png', X'0102', '${AT}')`);
  insert(db, 'pushed_commits', {
    commit_sha: 'abcdef2',
    repository: 'example/site',
    head: 'abcdef2',
    pushed_at: LATER,
  });
  insert(db, 'projects', { root_task_id: 'web-a1' });
  const criterion = {
    goal_id: 'g1',
    criterion_version: 1,
    version: 1,
    measure: 'Sign-ups',
    population: 'New visitors',
    unit: 'people',
    comparison: 'gte',
    target: 10,
    actor: 'owner',
    recorded_at: AT,
  };
  db.exec('BEGIN');
  insert(db, 'goals', {
    id: 'g1',
    area_id: 'p1',
    title: 'More sign-ups',
    version: 1,
    criterion_version: 1,
    created_at: AT,
    updated_at: AT,
  });
  insert(db, 'goal_criteria', criterion);
  db.exec('COMMIT');
  db.exec(`UPDATE goals SET version = 2, updated_at = '${LATER}' WHERE id = 'g1'`);
  insert(db, 'goal_observations', {
    goal_id: 'g1',
    version: 2,
    criterion_version: 1,
    value: 4,
    source: 'https://example.com/report',
    observed_at: LATER,
    actor: 'owner',
    recorded_at: LATER,
  });
  insert(db, 'goal_placements', { root_task_id: 'web-a1', goal_id: 'g1' });
  insert(db, 'maintenance_reviews', { area_id: 'p1', decision_event_seq: 1 });
  insert(db, 'rules', {
    id: 1,
    version: 1,
    status: 'active',
    action: 'guidance',
    task_id: 'web-b2',
    area_ids: '["p1"]',
    definition: '{"effect":"ask"}',
  });
  insert(db, 'rule_events', { rule_id: 1, version: 1, kind: 'created', actor: 'owner', at: AT, detail: 'Filed.' });
  insert(db, 'review_times', {
    person: 'person:1',
    task_id: 'web-a1.1',
    at: LATER,
    proposal_version: '0'.repeat(32),
    priority: 2,
    set_at: AT,
  });
  insert(db, 'store_loads', { id: 'waiting', started_at: AT, started_by: 'owner' });
  insert(db, 'store_load_pages', { load_id: 'waiting', page: 1, table_name: 'areas', rows: '[]' });

  const rows = () =>
    Object.fromEntries(
      Object.keys(rowCounts(db)).map((table) => [
        table,
        db
          .prepare(`SELECT * FROM ${table}`)
          .all()
          .map((row) => ({ ...row })),
      ]),
    );
  const parts = () =>
    new Map(
      db
        .prepare("SELECT name, sql FROM sqlite_master WHERE type IN ('index', 'trigger') ORDER BY name")
        .all()
        .map((row) => [row.name, row.sql]),
    );
  const before = { rows: rows(), parts: parts() };
  for (const [table, held] of Object.entries(before.rows)) assert.ok(held.length > 0, `${table} holds a row`);

  migrated(db, ALL_FILES.slice(index, index + 1));

  const tasks = before.rows.tasks!.map((task) => ({ ...task, unpushed_commit: null }));
  assert.deepEqual(rows(), { ...before.rows, tasks }, 'every row, with no commit that waits for its push');
  const after = parts();
  assert.ok(after.delete('tasks_by_unpushed_commit'), 'the new index');
  assert.deepEqual(after, before.parts, 'every index and trigger');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  assert.deepEqual(
    db
      .prepare('PRAGMA integrity_check')
      .all()
      .map((row) => ({ ...row })),
    [{ integrity_check: 'ok' }],
  );

  closed('web-e1', { unpushed_commit: 'abcdef3' });
  assert.throws(
    () => closed('web-e2', { delivery_stage: 'built', built_at: LATER, unpushed_commit: 'abcdef4' }),
    /CHECK constraint/u,
    'a commit both pushed and not',
  );
  assert.throws(
    () => db.exec("UPDATE tasks SET unpushed_commit = 'abcdef5', version = version + 1 WHERE id = 'web-a1'"),
    /CHECK constraint/u,
    'on a task that is not closed',
  );
  db.close();
});

test('a store that holds tasks gets each one in the search index, and no row of its own changed', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  const index = ALL_FILES.indexOf('0026_task_search.sql');
  assert.ok(index > 0, 'the search migration is among the files');
  migrated(db, FILES.slice(0, 1));
  heldRows(db);
  migrated(db, ALL_FILES.slice(1, index));
  const held = () =>
    ['tasks', 'task_labels', 'task_comments', 'task_events'].map((table) =>
      db
        .prepare(`SELECT * FROM ${table}`)
        .all()
        .map((row) => ({ ...row })),
    );
  const before = held();

  migrated(db, ALL_FILES.slice(index));

  assert.deepEqual(held(), before, 'every task, label, comment and change it held');
  const finds = (query: string) =>
    db
      .prepare(
        `SELECT t.id FROM task_search s JOIN tasks t ON t.rowid = s.rowid WHERE task_search MATCH ? ORDER BY t.id`,
      )
      .all(query)
      .map((row) => row.id);
  assert.deepEqual(finds('title : task'), ['web-a1', 'web-a1.1', 'web-b2']);
  assert.deepEqual(finds('labels : backend'), ['web-a1.1']);
  assert.deepEqual(finds('comments : started'), ['web-a1.1']);
  assert.deepEqual(finds('scope : (areaweb AND open)'), ['web-a1', 'web-a1.1']);
  assert.deepEqual(finds('scope : (areaweb AND closed20261106)'), ['web-b2']);
  db.close();
});
