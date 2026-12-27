// A backup through the command line: `backup` reads every page from a stand-in
// for the route, `restore` loads the file into a new store copy, and the
// verifier finds no difference from the store the pages came from.
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  AREA_BACKUP_FORMAT,
  AREA_STORAGE_MIGRATION,
  BACKUP_FORMAT,
  BACKUP_TABLES,
  LEGACY_BACKUP_FORMAT,
  backupKey,
  backupPageSql,
  legacyBackupPage,
  legacyBackupTable,
  type BackupFile,
  type BackupFormat,
  type BackupPage,
  type BackupRow,
  type BackupRows,
  type BackupTable,
  type TaskRow,
} from '@ntasks/domain';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { main, type Io } from '../src/cli.ts';
import { migrateLocalStore, openLocalStore, storeMigrations, type LocalStore } from '../src/local-store.ts';
import { verifyBackup } from '../src/verify.ts';
import { scenario } from './scenario.ts';

const API = 'https://ntasks.test';
const TOKEN = 'ntasks_service.00000000-0000-4000-8000-000000000001.synthetic-secret';
const ACME = 'a1111111-0000-4000-8000-00000000000a';
const BETA = 'b2222222-0000-4000-8000-00000000000b';
const AT = '2026-03-02T09:00:00.000Z';
const LATER = '2026-03-02T10:00:00.000Z';

const task = {
  parent_id: null,
  type: 'task',
  await_type: null,
  status: 'open',
  priority: 2,
  description: '',
  acceptance: '',
  assignee: null,
  assignee_model: null,
  defer_until: null,
  due_at: null,
  choices: null,
  choice: null,
  metadata: '{}',
  filed_by: 'agent-a',
  filed_model: 'model-a',
  close_reason: null,
  resolution: null,
  duplicate_of: null,
  closed_by: null,
  closed_model: null,
  version: 1,
  created_at: AT,
  updated_at: AT,
  started_at: null,
  closed_at: null,
} as const;

const TASKS: TaskRow[] = [
  // A child whose parent's id sorts after its own.
  { ...task, id: 'acme-a1', area_id: ACME, parent_id: 'acme-z9', title: 'Child', description: 'Ünïcode, "quotes"' },
  {
    ...task,
    id: 'acme-z9',
    area_id: ACME,
    type: 'epic',
    title: 'Parent',
    notes: 'Notes so far.',
    design: 'How it is built.',
    estimate_minutes: 90,
    field_values: JSON.stringify({ points: 3 }),
  },
  // A duplicate of a task whose id sorts after its own.
  {
    ...task,
    id: 'acme-b2',
    area_id: ACME,
    title: 'Filed twice',
    status: 'closed',
    version: 2,
    updated_at: LATER,
    closed_at: LATER,
    close_reason: 'Same as acme-c3.',
    resolution: 'duplicate',
    duplicate_of: 'acme-c3',
    closed_by: 'owner',
  },
  {
    ...task,
    id: 'acme-c3',
    area_id: ACME,
    type: 'decision',
    title: 'Pick one',
    choices: JSON.stringify({ question: 'Which?', options: [{ key: 'a', label: 'A', recommended: true }] }),
    choice: JSON.stringify({ key: 'a', by: 'owner', at: LATER }),
    metadata: JSON.stringify({ noticeos_card: { usd: 100 } }),
  },
  { ...task, id: 'beta-g1', area_id: BETA, type: 'gate', await_type: 'human', title: 'Approve it' },
  {
    ...task,
    id: 'beta-d1',
    area_id: BETA,
    status: 'deferred',
    priority: 0,
    title: 'Later',
    assignee: 'agent-b',
    assignee_model: 'model-b',
    defer_until: '2026-12-01T00:00:00.000Z',
    due_at: '2026-12-31T00:00:00.000Z',
    started_at: LATER,
  },
];

/** A row of every kind the store keeps. */
const ROWS: BackupRows = {
  areas: [
    { id: ACME, key: 'acme.example.com', name: 'Acme', prefix: 'acme', created_at: AT },
    { id: BETA, key: 'beta.example.com', name: 'Beta', prefix: 'beta', created_at: AT },
  ],
  custom_fields: [
    {
      area_id: ACME,
      key: 'points',
      name: 'Points',
      type: 'number',
      options: null,
      created_at: AT,
      created_by: 'owner',
      retired_at: null,
      retired_by: null,
    },
  ],
  tasks: TASKS,
  task_labels: [
    { task_id: 'acme-a1', label: 'backend' },
    { task_id: 'acme-a1', label: 'ünïcode' },
    { task_id: 'beta-g1', label: 'approval' },
  ],
  task_edges: [
    { task_id: 'acme-a1', depends_on_id: 'acme-c3', type: 'blocks', created_at: AT, created_by: 'agent-a' },
    { task_id: 'acme-c3', depends_on_id: 'beta-d1', type: 'related', created_at: AT, created_by: null },
    { task_id: 'beta-d1', depends_on_id: 'beta-g1', type: 'discovered-from', created_at: LATER, created_by: 'owner' },
    { task_id: 'acme-b2', depends_on_id: 'acme-c3', type: 'duplicates', created_at: LATER, created_by: 'owner' },
    { task_id: 'acme-z9', depends_on_id: 'acme-b2', type: 'supersedes', created_at: LATER, created_by: null },
  ],
  task_external_links: [
    {
      task_id: 'acme-a1',
      url: 'https://code.example.com/acme/pull/1',
      title: 'The pull request',
      kind: 'pull-request',
      created_at: AT,
      created_by: 'agent-a',
    },
    {
      task_id: 'beta-d1',
      url: 'https://docs.example.com/plan',
      title: 'The plan',
      kind: null,
      created_at: LATER,
      created_by: null,
    },
  ],
  task_comments: [{ id: 'k-0001', task_id: 'acme-a1', author: 'owner', text: 'Looks right.', created_at: LATER }],
  task_events: [
    ...TASKS.map((row, index) => ({
      seq: index + 1,
      task_id: row.id,
      area_id: row.area_id,
      version: 1,
      kind: 'created',
      actor: 'agent-a',
      model: 'model-a',
      at: AT,
      changes: JSON.stringify({ id: row.id, title: row.title }),
    })),
    {
      seq: 7,
      task_id: 'acme-b2',
      area_id: ACME,
      version: 2,
      kind: 'closed',
      actor: 'owner',
      model: null,
      at: LATER,
      changes: JSON.stringify({ status: 'closed' }),
    },
    {
      seq: 8,
      task_id: 'acme-a1',
      area_id: ACME,
      version: 1,
      kind: 'commented',
      actor: 'owner',
      model: null,
      at: LATER,
      changes: JSON.stringify({ commentId: 'k-0001', text: 'Looks right.' }),
    },
  ],
  write_receipts: [
    {
      principal: 'service:noticeos/agent',
      operation: 'create_task',
      idempotency_key: 'key-00000001',
      area_id: ACME,
      request_hash: 'a'.repeat(64),
      result: JSON.stringify({ taskId: 'acme-a1', created: [] }),
      created_at: AT,
    },
  ],
};

interface Position {
  readonly table: BackupTable;
  readonly after: readonly (string | number)[] | null;
}

/**
 * Stands in for GET /api/backup on a store copy: it pages each table by its
 * key, `rows` at a time, with the query the store runs, and answers
 * `store_changed` to the first `changes` requests after a first page.
 */
const FORMAT_DECLINED = 'unknown parameter format; this route takes page';

const BEFORE_RULES = '0022_rules';

// Several store schemas can share a wire format. Use the tables and columns
// from the migration ledger each older Worker advertised, including empty tables.
function earlierSchema(format: BackupFormat, before?: string) {
  const all = storeMigrations();
  const migrations =
    before !== undefined || format === BACKUP_FORMAT
      ? all.slice(0, all.indexOf(before ?? BEFORE_RULES))
      : all.slice(0, all.indexOf(AREA_STORAGE_MIGRATION) + Number(format === AREA_BACKUP_FORMAT));
  const hasAreas = migrations.includes(AREA_STORAGE_MIGRATION);
  const stored = (table: BackupTable) => (hasAreas ? table : legacyBackupTable(table));
  const db = new DatabaseSync(':memory:');
  try {
    migrateLocalStore(db, migrations);
    const names = new Set(
      db
        .prepare("SELECT name FROM sqlite_schema WHERE type = 'table'")
        .all()
        .map((row) => row.name),
    );
    const tables = BACKUP_TABLES.filter((table) => names.has(stored(table)));
    const columns = new Map(
      tables.map((table) => [
        table,
        new Set(
          db
            .prepare('SELECT name FROM pragma_table_info(?)')
            .all(stored(table))
            .map(({ name }) => (name === 'project_id' && !hasAreas ? 'area_id' : String(name))),
        ),
      ]),
    );
    /** A row as that store held it, without the columns later migrations add. */
    const row = (table: BackupTable, now: BackupRow): BackupRow =>
      Object.fromEntries(Object.entries(now).filter(([column]) => columns.get(table)?.has(column)));
    return { migrations, tables, row };
  } finally {
    db.close();
  }
}

function backupRoute(
  db: DatabaseSync,
  options: {
    readonly rows: number;
    readonly changes?: number;
    readonly olderFormat?: BackupFormat;
    readonly upgradeOnNext?: boolean;
    readonly refusal?: { readonly at: 'first' | 'next'; readonly detail: string };
  },
) {
  let changes = options.changes ?? 0;
  const requests: string[] = [];
  let { olderFormat } = options;
  const current = {
    migrations: storeMigrations(),
    tables: BACKUP_TABLES,
    row: (_table: BackupTable, now: BackupRow) => now,
  };
  let schema = olderFormat ? earlierSchema(olderFormat) : current;
  const fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(input instanceof Request ? input.url : input);
    requests.push(`${url.pathname}${url.search}`);
    if (url.origin !== API || url.pathname !== '/api/backup')
      return Response.json({ error: 'not_found' }, { status: 404 });
    if (new Headers(init?.headers).get('authorization') !== `Bearer ${TOKEN}`)
      return Response.json({ error: 'invalid_token' }, { status: 401 });
    const token = url.searchParams.get('page');
    if (token !== null && olderFormat && options.upgradeOnNext) {
      olderFormat = undefined;
      schema = current;
      return Response.json({ error: 'backup_format_upgrade_required' }, { status: 409 });
    }
    if (options.refusal?.at === (token === null ? 'first' : 'next'))
      return Response.json({ error: 'invalid_request', detail: options.refusal.detail }, { status: 400 });
    const format = url.searchParams.get('format');
    if (olderFormat === LEGACY_BACKUP_FORMAT && format !== null)
      return Response.json({ error: 'invalid_request', detail: FORMAT_DECLINED }, { status: 400 });
    if (olderFormat === AREA_BACKUP_FORMAT && format !== AREA_BACKUP_FORMAT)
      return Response.json({ error: 'invalid_request', detail: 'unknown backup format' }, { status: 400 });
    if (token !== null && changes > 0) {
      changes -= 1;
      return Response.json({ error: 'store_changed', detail: 'start again' }, { status: 409 });
    }
    const { tables, migrations, row } = schema;
    const { table, after }: Position =
      token === null
        ? { table: tables[0]!, after: null }
        : (JSON.parse(Buffer.from(token, 'base64url').toString()) as Position);
    const rows = db
      .prepare(backupPageSql(table, after === null ? 'first' : 'after'))
      .all(...(after ?? []), options.rows, 0) as Record<string, string | number>[];
    const last = rows.at(-1);
    const following = tables[tables.indexOf(table) + 1];
    const next: Position | null =
      rows.length === options.rows && last
        ? { table, after: backupKey(table).map((column) => last[column] ?? '') }
        : following
          ? { table: following, after: null }
          : null;
    const page: BackupPage = {
      format: BACKUP_FORMAT,
      takenAt: AT,
      migrations,
      table,
      rows: rows.map((now) => row(table, now)),
      next: next === null ? null : Buffer.from(JSON.stringify(next)).toString('base64url'),
    };
    return Response.json(
      olderFormat === LEGACY_BACKUP_FORMAT ? legacyBackupPage(page) : { ...page, format: olderFormat ?? BACKUP_FORMAT },
    );
  };
  return { fetch: fetch as typeof globalThis.fetch, requests };
}

function io() {
  const out: string[] = [];
  const err: string[] = [];
  const value: Io = { out: (line) => out.push(line), err: (line) => err.push(line) };
  return { io: value, out, err };
}

let folder = '';
let source: LocalStore;
let tokenFile = '';
beforeEach(async () => {
  folder = await mkdtemp(path.join(tmpdir(), 'ntasks-backup-test-'));
  source = await openLocalStore(':memory:', { create: true });
  source.load(ROWS);
  tokenFile = path.join(folder, 'token');
  await writeFile(tokenFile, `${TOKEN}\n`, { mode: 0o600 });
});
afterEach(async () => {
  source.close();
  await rm(folder, { recursive: true, force: true });
});

async function backup(route: ReturnType<typeof backupRoute>, out = path.join(folder, 'backup.json')) {
  const run = io();
  const code = await main(['backup', '--api', API, '--token-file', tokenFile, '--out', out], run.io, route);
  return { code, file: out, out: run.out, err: run.err };
}

describe('a backup through the command line', () => {
  it('writes every page to one private file, which restores into a new store copy with no difference', async () => {
    source.raw.exec("INSERT INTO projects (root_task_id) VALUES ('acme-z9')");
    const route = backupRoute(source.raw, { rows: 2 });
    const taken = await backup(route);
    expect(taken.err).toEqual([]);
    expect(taken.code).toBe(0);
    expect(taken.out[0]).toContain(`as the store stood at ${AT}, in ${route.requests.length} pages.`);
    expect((await stat(taken.file)).mode & 0o777).toBe(0o600);

    const restored = path.join(folder, 'restored.sqlite');
    const run = io();
    expect(await main(['restore', '--from', taken.file, '--store', restored], run.io)).toBe(0);
    expect(run.err).toEqual([]);
    expect(run.out).toContain('0 differences.');
    expect(run.out).toContain('  acme.example.com  closed: 1 / 1');

    const copy = await openLocalStore(restored, { create: false });
    try {
      for (const table of BACKUP_TABLES) expect(copy.read(table), table).toEqual(source.read(table));
    } finally {
      copy.close();
    }
    const verified = io();
    expect(await main(['verify', '--from', taken.file, '--store', restored], verified.io)).toBe(0);
    expect(verified.out).toContain('0 differences.');
  });

  it.each([
    { format: LEGACY_BACKUP_FORMAT, from: 'a store without Areas', before: AREA_STORAGE_MIGRATION },
    { format: LEGACY_BACKUP_FORMAT, from: 'a store with Areas', before: BEFORE_RULES },
    { format: AREA_BACKUP_FORMAT, from: 'the first store with Areas', before: undefined },
  ] as const)(
    'upgrades an earlier $format backup of $from, with task aliases and receipts',
    async ({ format, before }) => {
      const legacy = format === LEGACY_BACKUP_FORMAT;
      source.raw.exec("INSERT INTO task_aliases (alias, task_id) VALUES ('old-a1', 'acme-a1')");
      const schema = earlierSchema(format, before);
      const tables = Object.fromEntries(
        schema.tables.map((table) => {
          const rows = (source.read(table) as readonly BackupRow[]).map((now) => schema.row(table, now));
          return legacy
            ? [
                legacyBackupTable(table),
                rows.map(({ area_id, ...row }) => (area_id === undefined ? row : { ...row, project_id: area_id })),
              ]
            : [table, rows];
        }),
      );
      const migrations = storeMigrations();
      const old = path.join(folder, 'legacy.json');
      await writeFile(
        old,
        JSON.stringify({
          format,
          takenAt: AT,
          migrations: schema.migrations,
          tables,
        }),
      );
      const restored = path.join(folder, 'restored.sqlite');
      const run = io();
      expect(await main(['restore', '--from', old, '--store', restored], run.io)).toBe(0);
      expect(run.out).toContain('0 differences.');
      const copy = await openLocalStore(restored, { create: false });
      try {
        expect(copy.migrations()).toEqual(migrations);
        for (const table of BACKUP_TABLES) expect(copy.read(table), table).toEqual(source.read(table));
      } finally {
        copy.close();
      }
    },
  );

  it.each([LEGACY_BACKUP_FORMAT, AREA_BACKUP_FORMAT, BACKUP_FORMAT] as const)(
    'downloads %s from an earlier Worker and restores its Areas, task aliases and receipts',
    async (olderFormat) => {
      source.raw.exec("INSERT INTO task_aliases (alias, task_id) VALUES ('old-a1', 'acme-a1')");
      const migrations = storeMigrations();
      const route = backupRoute(source.raw, { rows: 2, olderFormat });
      const taken = await backup(route);
      expect(taken.code).toBe(0);
      expect(taken.err).toEqual([]);
      expect(route.requests[0]).toBe(`/api/backup?format=${BACKUP_FORMAT}`);
      const legacy = olderFormat === LEGACY_BACKUP_FORMAT;
      const historicalPath = legacy ? '/api/backup' : `/api/backup?format=${olderFormat}`;
      const start = olderFormat === BACKUP_FORMAT ? 0 : 1;
      expect(route.requests[start]).toBe(historicalPath);
      expect(
        route.requests
          .slice(start + 1)
          .every((request) => request.startsWith(historicalPath + (legacy ? '?' : '&') + 'page=')),
      ).toBe(true);
      expect(route.requests.length).toBeGreaterThan(3);

      const older = path.join(folder, 'older.sqlite');
      const db = new DatabaseSync(older);
      try {
        migrateLocalStore(db, migrations.slice(0, migrations.indexOf(AREA_STORAGE_MIGRATION)));
        db.prepare('INSERT INTO projects (id, key, name, prefix, created_at) VALUES (?, ?, ?, ?, ?)').run(
          ACME,
          'acme.example.com',
          'Acme',
          'acme',
          AT,
        );
      } finally {
        db.close();
      }
      const exported = path.join(folder, 'export.json');
      await writeFile(exported, JSON.stringify(scenario()));
      const original = await readFile(older);
      for (const from of [taken.file, exported]) {
        const verify = io();
        expect(await main(['verify', '--from', from, '--store', older], verify.io)).toBe(1);
        expect(verify.err.join('\n')).toContain(`expects through ${migrations.at(-1)}`);
      }
      expect(await readFile(older)).toEqual(original);

      const restored = path.join(folder, 'restored.sqlite');
      const run = io();
      expect(await main(['restore', '--from', taken.file, '--store', restored], run.io)).toBe(0);
      expect(run.out).toContain('0 differences.');
      expect(await main(['verify', '--from', taken.file, '--store', restored], io().io)).toBe(0);
      const copy = await openLocalStore(restored, { create: false });
      try {
        expect(copy.migrations()).toEqual(migrations);
        for (const table of BACKUP_TABLES) expect(copy.read(table), table).toEqual(source.read(table));
      } finally {
        copy.close();
      }
    },
  );

  it.each([
    { at: 'first', detail: 'unknown parameter trace; this route takes page', requests: 1 },
    { at: 'next', detail: FORMAT_DECLINED, requests: 2 },
  ] as const)('preserves a refusal at $at without changing backup formats', async ({ at, detail, requests }) => {
    const route = backupRoute(source.raw, { rows: 2, refusal: { at, detail } });
    const taken = await backup(route);
    expect(taken.code).toBe(1);
    expect(taken.err).toEqual([`The backup route answered 400 invalid_request: ${detail}.`]);
    expect(existsSync(taken.file)).toBe(false);
    expect(route.requests).toHaveLength(requests);
    expect(route.requests.every((request) => request.includes(`format=${BACKUP_FORMAT}`))).toBe(true);
  });

  it('restarts in the current format when the Worker upgrades between pages', async () => {
    const route = backupRoute(source.raw, { rows: 2, olderFormat: AREA_BACKUP_FORMAT, upgradeOnNext: true });
    const taken = await backup(route);
    expect(taken.code).toBe(0);
    expect(taken.err).toEqual(['The store changed during attempt 1. Starting again.']);
    expect(route.requests.slice(0, 2)).toEqual([
      `/api/backup?format=${BACKUP_FORMAT}`,
      `/api/backup?format=${AREA_BACKUP_FORMAT}`,
    ]);
    expect(route.requests[2]).toMatch(new RegExp(`^/api/backup\\?format=${AREA_BACKUP_FORMAT}&page=`));
    expect(route.requests[3]).toBe(`/api/backup?format=${BACKUP_FORMAT}`);
    expect(JSON.parse(await readFile(taken.file, 'utf8'))).toMatchObject({ format: BACKUP_FORMAT });
  });

  it('starts again when the store changes during a backup, and gives up after three tries', async () => {
    const once = await backup(backupRoute(source.raw, { rows: 500, changes: 1 }));
    expect(once.code).toBe(0);
    expect(once.err).toEqual(['The store changed during attempt 1. Starting again.']);

    const always = await backup(backupRoute(source.raw, { rows: 500, changes: 3 }), path.join(folder, 'never.json'));
    expect(always.code).toBe(1);
    expect(always.err.at(-1)).toBe(
      'The store was written to during each of 3 attempts, so no backup was taken. Run it again when agents are quiet.',
    );
    expect(existsSync(always.file)).toBe(false);
  });

  it('finds a restored store that differs from its backup', async () => {
    const taken = await backup(backupRoute(source.raw, { rows: 500 }));
    const restored = path.join(folder, 'restored.sqlite');
    expect(await main(['restore', '--from', taken.file, '--store', restored], io().io)).toBe(0);
    const db = new DatabaseSync(restored);
    db.exec("UPDATE task_labels SET label = 'frontend' WHERE task_id = 'acme-a1' AND label = 'backend'");
    db.exec('DELETE FROM write_receipts');
    db.close();
    const run = io();
    expect(await main(['verify', '--from', taken.file, '--store', restored], run.io)).toBe(1);
    expect(run.err).toEqual([
      '3 differences:',
      '- acme-a1: its task_labels row ["acme-a1","backend"] is missing',
      '- acme-a1: task_labels row ["acme-a1","frontend"] is not in the backup',
      '- retry record of service:noticeos/agent: its write_receipts row ["service:noticeos/agent","create_task","key-00000001"] is missing',
    ]);
  });

  it('tells apart two keys whose columns would read the same joined with a space', async () => {
    const receipt = ROWS.write_receipts![0]!;
    const spaced = { ...receipt, principal: 'service:a b', operation: 'x' };
    const split = { ...receipt, principal: 'service:a', operation: 'b x' };
    const tables = Object.fromEntries(BACKUP_TABLES.map((table) => [table, [] as BackupRow[]])) as Record<
      BackupTable,
      BackupRow[]
    >;
    tables.areas = ROWS.areas.map((row) => ({ ...row }));
    tables.write_receipts = [spaced, split];
    const file: BackupFile = { format: BACKUP_FORMAT, takenAt: AT, migrations: storeMigrations(), tables };
    const report = await verifyBackup(file, (table) => (table === 'write_receipts' ? [split] : tables[table]));
    expect(report.differences).toEqual([
      {
        subject: 'retry record of service:a b',
        difference: 'its write_receipts row ["service:a b","x","key-00000001"] is missing',
      },
    ]);
  });

  it('refuses an address that would send the token unencrypted, a file that exists, and a refused page', async () => {
    const route = backupRoute(source.raw, { rows: 500 });
    const plain = io();
    expect(
      await main(
        ['backup', '--api', 'http://ntasks.test', '--token-file', tokenFile, '--out', path.join(folder, 'a.json')],
        plain.io,
        route,
      ),
    ).toBe(1);
    expect(plain.err).toEqual([
      'http://ntasks.test does not use https. The token is sent only over https, or to this machine.',
    ]);
    expect(route.requests).toEqual([]);

    const existing = path.join(folder, 'existing.json');
    await writeFile(existing, 'kept');
    expect((await backup(route, existing)).code).toBe(1);
    expect(await readFile(existing, 'utf8')).toBe('kept');

    await writeFile(tokenFile, 'ntasks_service.wrong\n');
    const refused = await backup(route, path.join(folder, 'b.json'));
    expect(refused.code).toBe(1);
    expect(refused.err).toEqual(['The backup route answered 401 invalid_token.']);
    expect(route.requests).toEqual([`/api/backup?format=${BACKUP_FORMAT}`]);
  });

  it('restores only into a new store file, from a backup taken with the same migrations', async () => {
    const taken = await backup(backupRoute(source.raw, { rows: 500 }));
    const contents = JSON.parse(await readFile(taken.file, 'utf8')) as Record<string, unknown>;
    const newer = path.join(folder, 'newer.json');
    const migrations = [...storeMigrations(), '9999_from_a_later_version'];
    await writeFile(newer, JSON.stringify({ ...contents, migrations }));
    const target = path.join(folder, 'restored.sqlite');
    const run = io();
    expect(await main(['restore', '--from', newer, '--store', target], run.io)).toBe(1);
    expect(run.err[0]).toMatch(
      new RegExp(
        `^The backup was taken from a store with the migrations ${migrations.join(', ')}, and this version`,
        'u',
      ),
    );
    expect(existsSync(target)).toBe(false);

    expect(await main(['restore', '--from', taken.file, '--store', target], io().io)).toBe(0);
    const verify = io();
    expect(await main(['verify', '--from', newer, '--store', target], verify.io)).toBe(1);
    expect(verify.err[0]).toContain('Restore it with the version of Ntasks it was taken from.');

    await writeFile(target, '');
    expect(await main(['restore', '--from', taken.file, '--store', target], io().io)).toBe(1);
  });
});
