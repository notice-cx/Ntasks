// What each read costs the task store, on a store the size of a busy
// installation: eight projects, one much larger than the rest, about a
// thousand tasks open and several thousand closed, a quarter of them linking
// a pull request, every one with the values of two custom fields, and a
// quarter of the closed ones recording where their change is. The free
// plan allows 5
// million rows read per day and refuses reads for the rest of the day once
// that allowance is spent; these budgets keep each read far inside it. They
// measure a read the store has not cached; a cached one reads no rows
// (store.test.ts).
import {
  isProjectId,
  TASK_LIMITS,
  type AreaId,
  type AreaRootsPage,
  type CreateTaskInput,
  type HomePage,
  type Task,
  type TaskResolution,
} from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { cachedReads } from '../../src/store/cache.ts';
import { newMeter, type Meter } from '../../src/store/sqlite.ts';
import { storeDatabase } from '../store.ts';
import { api, get, grantedOnly, read, send, WRITER, type TestApi } from './helpers.ts';

const NOW = '2026-11-06T12:00:00.000Z';
/** Each project's task count and how many of those are not closed. */
const SIZES = [
  [3000, 400],
  [600, 85],
  [600, 85],
  [600, 85],
  [600, 85],
  [600, 85],
  [600, 85],
  [600, 85],
] as const;
/** Closed in the last week, per project; the rest closed earlier. */
const RECENTLY_CLOSED = 20;
/** A label every project carries on a few tasks, half of them closed long ago:
 * the label read's cost follows these, not the project's size. */
const TRIAGE = 'triage';
const TRIAGED = [1, 2, 3, 4, 5, 6, 500, 501, 502, 503, 504, 505];

const meter = newMeter();
const db = storeDatabase();
let target: TestApi;
let big: { id: AreaId; prefix: string };
/** Every seeded project, in the order of SIZES. */
const seeded: { id: AreaId; prefix: string }[] = [];

/** Fills one project with `total` tasks, of which the first `active` are not
 * closed. From `first`, it adds tasks `first` to `total` to a project seeded before. */
async function seed(projectId: string, prefix: string, total: number, active: number, first = 1): Promise<void> {
  // A bound number arrives as a real; the cast writes ids such as t1, not t1.0.
  const numbers = 'WITH RECURSIVE n(i) AS (SELECT CAST(?7 AS INTEGER) UNION ALL SELECT i + 1 FROM n WHERE i < ?3)';
  const added = 'CAST(substr(id, length(?2) + 3) AS INTEGER) >= ?7';
  const id = (expression: string) => `?2 || '-t' || (${expression})`;
  const statements = [
    `${numbers}
     INSERT INTO tasks (id, area_id, parent_id, type, status, priority, title, description, acceptance, defer_until,
       created_at, updated_at, closed_at, resolution, close_reason, filed_by)
     SELECT ${id('i')}, ?1,
       CASE WHEN i <= ?4 AND i % 25 <> 1 AND i % 2 = 0 THEN ${id('i - ((i - 1) % 25)')} END,
       CASE WHEN i = 50 THEN 'decision' WHEN i <= ?4 AND i % 25 = 1 THEN 'epic' WHEN i % 4 = 0 THEN 'bug' ELSE 'task' END,
       CASE WHEN i > ?4 THEN 'closed' WHEN i % 10 = 3 THEN 'in_progress' WHEN i % 10 = 7 THEN 'deferred' ELSE 'open' END,
       i % 5,
       'Seeded task ' || i || ' about indexing pages',
       'WHAT: ' || replace(hex(zeroblob(200)), '00', 'pages ') || char(10) || 'WHY: seeded',
       'The seeded check passes.',
       CASE WHEN i <= ?4 AND i % 10 = 7 THEN '2027-01-01T00:00:00.000Z' END,
       strftime('%Y-%m-%dT%H:%M:%fZ', ?5, '-' || i || ' hours'),
       strftime('%Y-%m-%dT%H:%M:%fZ', ?5, '-' || (i - 1) || ' hours'),
       CASE WHEN i > ?4 + ?6 THEN strftime('%Y-%m-%dT%H:%M:%fZ', ?5, '-' || (i - ?4) || ' days')
            WHEN i > ?4 THEN strftime('%Y-%m-%dT%H:%M:%fZ', ?5, '-' || (i - ?4) || ' hours') END,
       CASE WHEN i > ?4 THEN 'done' END,
       CASE WHEN i > ?4 THEN 'Shipped.' END,
       'seed'
     FROM n`,
    `${numbers}
     INSERT INTO task_edges (task_id, depends_on_id, type, created_at)
     SELECT ${id('i')}, ${id('i - 1')}, CASE WHEN i <= ?4 THEN 'blocks' ELSE 'discovered-from' END, ?5 FROM n WHERE i % 3 = 0`,
    `${numbers}
     INSERT INTO task_external_links (task_id, url, title, kind, created_at)
     SELECT ${id('i')}, 'https://example.com/' || ?2 || '/pull/' || i, 'Seeded change ' || i, 'pull-request', ?5
     FROM n WHERE i % 4 = 2`,
    ...(first === 1
      ? [
          `INSERT INTO custom_fields (area_id, key, name, type, options, created_at) VALUES
             (?1, 'severity', 'Severity', 'single-choice', '["low","medium","high"]', ?5),
             (?1, 'points', 'Points', 'number', NULL, ?5)`,
        ]
      : []),
    `UPDATE tasks SET version = version + 1, field_values = json_object(
       'severity', CASE CAST(substr(id, length(?2) + 3) AS INTEGER) % 3 WHEN 0 THEN 'low' WHEN 1 THEN 'medium' ELSE 'high' END,
       'points', CAST(substr(id, length(?2) + 3) AS INTEGER) % 8)
     WHERE area_id = ?1 AND ${added}`,
    // One in ten of these is built, waiting for its merge; the rest are live.
    `UPDATE tasks SET version = version + 1,
       delivery_stage = CASE WHEN CAST(substr(id, length(?2) + 3) AS INTEGER) % 40 = 2 THEN 'built' ELSE 'live' END,
       delivery_pull_request = 'https://example.com/' || ?2 || '/pull/' || substr(id, length(?2) + 3),
       delivery_commit = printf('%08x', (CAST(substr(id, length(?2) + 3) AS INTEGER) * ${SPREAD} + unicode(substr(?2, -1)))
         % 4294967296) || lower(hex(?2)),
       built_at = closed_at,
       live_at = CASE WHEN CAST(substr(id, length(?2) + 3) AS INTEGER) % 40 = 2 THEN NULL ELSE closed_at END
     WHERE area_id = ?1 AND status = 'closed' AND CAST(substr(id, length(?2) + 3) AS INTEGER) % 4 = 2 AND ${added}`,
    `${numbers}
     INSERT INTO task_labels (task_id, label)
     SELECT ${id('i')}, 'area-' || (i % 7) FROM n UNION ALL SELECT ${id('i')}, 'seo' FROM n WHERE i % 5 = 0`,
    `${numbers}, k(j) AS (VALUES (1), (2), (3))
     INSERT INTO task_comments (id, task_id, author, text, created_at)
     SELECT ?2 || '-c' || i || '-' || j, ${id('i')}, 'seed', 'Progress note ' || j, ?5 FROM n, k WHERE j = 1 OR i % 4 = 0`,
    `${numbers}
     INSERT INTO task_events (task_id, area_id, version, kind, actor, at, changes)
     SELECT ${id('i')}, ?1, 1, 'created', 'seed', ?5, json_object('title', 'Seeded task ' || i) FROM n`,
  ];
  const values = [projectId, prefix, total, active, NOW, RECENTLY_CLOSED, first];
  for (const sql of statements) {
    // SQLite takes exactly as many values as the statement's highest ?N.
    const used = Math.max(...Array.from(sql.matchAll(/\?(\d)/gu), (match) => Number(match[1])));
    await db
      .prepare(sql)
      .bind(...values.slice(0, used))
      .run();
  }
}

beforeAll(async () => {
  const setUp = api({ now: () => NOW });
  const run = crypto
    .randomUUID()
    .replaceAll('-', '')
    .slice(0, 6)
    .replace(/^[0-9]/u, 'x');
  for (const [index, [total, active]] of SIZES.entries()) {
    const prefix = `c${run}${String.fromCharCode(97 + index)}`;
    const project = await setUp.engine.createArea({
      id: crypto.randomUUID(),
      key: `${prefix}.example.com`,
      name: `Cost ${index}`,
      prefix,
    });
    await seed(project.id, prefix, total, active);
    seeded.push({ id: project.id, prefix });
    for (const i of TRIAGED) {
      await db
        .prepare('INSERT INTO task_labels (task_id, label) VALUES (?1, ?2)')
        .bind(`${prefix}-t${i}`, TRIAGE)
        .run();
    }
  }
  big = seeded[0]!;
  target = api({ now: () => NOW, meter });
}, 60_000);

/** Spreads the seeded commits over the hexadecimal range, as real ones are, so
 * no two tasks share their first characters (Knuth's multiplicative hash). */
const SPREAD = 2654435761;

/** The commit the seed gives task `i` of the project with this prefix. */
function seededCommit(prefix: string, i: number): string {
  const head = ((i * SPREAD + prefix.charCodeAt(prefix.length - 1)) % 4294967296).toString(16).padStart(8, '0');
  return head + Array.from(new TextEncoder().encode(prefix), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** What one read cost. */
async function costOf(work: () => Promise<unknown>): Promise<Meter> {
  Object.assign(meter, newMeter());
  await work();
  return { ...meter };
}

/**
 * Each read's most statements and rows read on this store. A read of one
 * task costs what that task and its links cost, and one statement more for
 * its parent's pinned comments and closed children; a list costs about ten rows
 * for each task it returns. The statements do not grow with the number of
 * projects. A search reads a few rows for each task that holds its words,
 * and the page it returns in full, so only a word in every task costs about
 * what a list does. list_tasks reads the external links of the page it returns
 * in a statement of its own, after the board. Agent statistics read one row for
 * each task in progress, blocked or closed in the last eight weeks. The wins
 * feed reads one row for each task not closed and each closed in the last
 * five weeks, and the children of the epics it finds finished. The burn-down
 * reads one index entry for each task not closed, and a row for each closed
 * in the last eight weeks.
 */
const BUDGETS: Record<string, { readonly statements: number; readonly rowsRead: number }> = {
  'HTTP board, largest project': { statements: 5, rowsRead: 7_000 },
  'HTTP task page': { statements: 4, rowsRead: 60 },
  'HTTP decision impact': { statements: 2, rowsRead: 60 },
  'HTTP task history': { statements: 3, rowsRead: 60 },
  'HTTP change feed, 200 changes': { statements: 1, rowsRead: 250 },
  'HTTP label read, 12 tasks in the largest project': { statements: 2, rowsRead: 300 },
  'HTTP label read, a page of 200 in the largest project': { statements: 2, rowsRead: 3_500 },
  list_projects: { statements: 1, rowsRead: 20 },
  'list_tasks ready, every project': { statements: 2, rowsRead: 8_000 },
  'list_tasks, every project': { statements: 4, rowsRead: 16_000 },
  'list_tasks search, every project': { statements: 2, rowsRead: 400 },
  'HTTP search, every project': { statements: 2, rowsRead: 400 },
  'list_tasks search for a word in every task': { statements: 2, rowsRead: 10_000 },
  'HTTP search for a word in every task': { statements: 2, rowsRead: 10_000 },
  'list_tasks, largest project': { statements: 4, rowsRead: 6_000 },
  'list_tasks by a field, largest project': { statements: 5, rowsRead: 4_000 },
  'HTTP board by a field, largest project': { statements: 6, rowsRead: 5_000 },
  'list_tasks at a stage, largest project': { statements: 4, rowsRead: 1_000 },
  'HTTP board at a stage, largest project': { statements: 5, rowsRead: 1_000 },
  // A call that names a task reads whether the id is a moved task's former id: one statement, no rows when it is not.
  get_task: { statements: 5, rowsRead: 60 },
  get_task_history: { statements: 4, rowsRead: 60 },
  'get_agent_stats, every project': { statements: 2, rowsRead: 800 },
  'HTTP agent stats, largest project': { statements: 2, rowsRead: 150 },
  'HTTP wins, every project': { statements: 4, rowsRead: 2_000 },
  'HTTP wins, largest project': { statements: 4, rowsRead: 700 },
  'HTTP burn-down, every project': { statements: 3, rowsRead: 2_000 },
  'HTTP burn-down, largest project': { statements: 3, rowsRead: 700 },
};

/** A project whose every task carries the most external links a task may,
 * each URL as long as a link may be. */
const LINKED = { tasks: 200, links: TASK_LIMITS.externalLinks, url: TASK_LIMITS.externalLinkUrl } as const;
let linked: Promise<{ id: string }> | undefined;

/** The project of LINKED, seeded on first use. */
function linkedProject(): Promise<{ id: string }> {
  linked ??= (async () => {
    const prefix = `l${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
    const project = await target.engine.createArea({
      id: crypto.randomUUID(),
      key: `${prefix}.example.com`,
      name: 'Many links',
      prefix,
    });
    const numbers = 'WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?3)';
    await db
      .prepare(
        `${numbers}
         INSERT INTO tasks (id, area_id, type, status, priority, title, created_at, updated_at, filed_by)
         SELECT ?2 || '-t' || i, ?1, 'task', 'open', 2, 'Linked task ' || i,
           strftime('%Y-%m-%dT%H:%M:%fZ', ?4, '-' || i || ' minutes'), ?4, 'seed' FROM n`,
      )
      .bind(project.id, prefix, LINKED.tasks, NOW)
      .run();
    // hex(zeroblob(n)) is 2n zeros: the padding that makes each URL as long as a link may be.
    await db
      .prepare(
        `${numbers}, k(j) AS (SELECT 1 UNION ALL SELECT j + 1 FROM k WHERE j < ?4)
         INSERT INTO task_external_links (task_id, url, title, kind, created_at)
         SELECT ?1 || '-t' || i,
           substr('https://example.com/' || ?1 || '/' || i || '/' || j || '/' || hex(zeroblob(CAST(?5 AS INTEGER))), 1, ?5),
           'Page ' || j || ' of task ' || i, 'document', ?2 FROM n, k`,
      )
      .bind(prefix, NOW, LINKED.tasks, LINKED.links, LINKED.url)
      .run();
    return project;
  })();
  return linked;
}

describe('the cost of each read', () => {
  it('stays inside its budget on a store this size', async () => {
    const task = `${big.prefix}-t2`;
    const reads: Record<string, () => Promise<unknown>> = {
      'HTTP board, largest project': () => get(target, `/api/tasks?project=${big.id}`),
      'HTTP task page': () => get(target, `/api/tasks/${task}?project=${big.id}`),
      'HTTP decision impact': async () =>
        expect(await get(target, `/api/tasks/${big.prefix}-t50/decision-impact?project=${big.id}`)).toMatchObject({
          status: 200,
          body: { tasks: [{ id: `${big.prefix}-t51`, ready: true }], next: null },
        }),
      'HTTP task history': () => get(target, `/api/tasks/${task}/history?project=${big.id}`),
      'HTTP change feed, 200 changes': () => get(target, '/api/changes?after=0&limit=200'),
      'HTTP label read, 12 tasks in the largest project': () =>
        get(target, `/api/tasks?project=${big.id}&label=${TRIAGE}`),
      'HTTP label read, a page of 200 in the largest project': () =>
        get(target, `/api/tasks?project=${big.id}&label=seo&limit=200`),
      list_projects: () => read(target, 'list_projects'),
      'list_tasks ready, every project': () => read(target, 'list_tasks', { ready: true }),
      'list_tasks, every project': () => read(target, 'list_tasks', {}),
      'list_tasks search, every project': () => read(target, 'list_tasks', { query: 'indexing 42' }),
      'HTTP search, every project': () => get(target, '/api/tasks/search?q=indexing%2042'),
      'list_tasks search for a word in every task': () => read(target, 'list_tasks', { query: 'seeded indexing' }),
      'HTTP search for a word in every task': () => get(target, '/api/tasks/search?q=seeded%20indexing'),
      'list_tasks, largest project': () => read(target, 'list_tasks', { project: big.id }),
      'list_tasks by a field, largest project': () =>
        read(target, 'list_tasks', { project: big.id, fields: { severity: 'high' } }),
      'HTTP board by a field, largest project': () => get(target, `/api/tasks?project=${big.id}&field.severity=high`),
      'list_tasks at a stage, largest project': () => read(target, 'list_tasks', { project: big.id, stage: 'built' }),
      'HTTP board at a stage, largest project': () => get(target, `/api/tasks?project=${big.id}&stage=built`),
      get_task: () => read(target, 'get_task', { project: big.id, task }),
      get_task_history: () => read(target, 'get_task_history', { project: big.id, task }),
      'get_agent_stats, every project': () => read(target, 'get_agent_stats'),
      'HTTP agent stats, largest project': () => get(target, `/api/tasks/agent-stats?project=${big.id}`),
      'HTTP wins, every project': () => get(target, '/api/tasks/wins'),
      'HTTP wins, largest project': () => get(target, `/api/tasks/wins?project=${big.id}`),
      'HTTP burn-down, every project': () => get(target, '/api/tasks/burndown'),
      'HTTP burn-down, largest project': () => get(target, `/api/tasks/burndown?project=${big.id}`),
    };
    expect(Object.keys(reads)).toEqual(Object.keys(BUDGETS));
    const costs: Record<string, Meter> = {};
    for (const [name, work] of Object.entries(reads)) costs[name] = await costOf(work);
    // Shown with --silent=false, to compare a change against these numbers.
    console.log(JSON.stringify(costs));
    for (const [name, cost] of Object.entries(costs)) {
      const budget = BUDGETS[name]!;
      expect(cost.statements, name).toBeLessThanOrEqual(budget.statements);
      expect(cost.rowsRead, name).toBeLessThanOrEqual(budget.rowsRead);
    }
  }, 60_000);

  it('reads a label through its index: the cost follows the tasks carrying it, not the project', async () => {
    const triaged = await costOf(() => get(target, `/api/tasks?project=${big.id}&label=${TRIAGE}`));
    const small = await costOf(async () => {
      const [, other] = await read<{ projects: { projectId: string }[] }>(target, 'list_projects').then(
        (body) => body.projects,
      );
      Object.assign(meter, newMeter());
      return get(target, `/api/tasks?project=${other!.projectId}&label=${TRIAGE}`);
    });
    const [total] = SIZES[0];
    expect(triaged.rowsRead).toBeLessThan(total / 10);
    // Eight times the tasks in the project, the same twelve carrying the label: about the same cost.
    expect(Math.abs(triaged.rowsRead - small.rowsRead)).toBeLessThan(60);
    const page = await get(target, `/api/tasks?project=${big.id}&label=${TRIAGE}`);
    expect((page.body.tasks as { id: string }[]).map((task) => task.id).sort()).toEqual(
      TRIAGED.map((i) => `${big.prefix}-t${i}`).sort(),
    );
  });

  it('answers what was seeded', async () => {
    const board = await get(target, `/api/tasks?project=${big.id}`);
    const [, active] = SIZES[0];
    expect(board.status).toBe(200);
    expect((board.body.tasks as unknown[]).length).toBe(active + RECENTLY_CLOSED);
    const every = await read<{ total: number }>(target, 'list_tasks', {});
    const open = SIZES.reduce((sum, [, count]) => sum + count, 0);
    expect(every.total).toBe(open + RECENTLY_CLOSED * SIZES.length);
    const stats = await read<{ projects: number; stats: { week: number } }>(target, 'get_agent_stats');
    expect(stats).toMatchObject({ projects: SIZES.length, stats: { week: RECENTLY_CLOSED * SIZES.length } });
  });

  it('counts only readable ready work and materializes only the requested page', async () => {
    const scopedArea = seeded[1]!;
    const scoped = api({ now: () => NOW, meter, principal: grantedOnly(scopedArea.id) });
    const args = { ready: true, limit: 5 };
    // An explicit sort keeps the whole-board path. None of these fixtures is in Next.
    const reference = await read(scoped, 'list_tasks', { ...args, sort: 'priority' });
    const fallback = await costOf(() => read(scoped, 'list_tasks', { ...args, sort: 'priority' }));
    const paged = await costOf(async () => {
      expect(await read(scoped, 'list_tasks', args)).toEqual(reference);
    });
    console.log(JSON.stringify({ 'list_tasks ready with one Area grant': { paged, fallback } }));
    expect(paged.rowsRead).toBeLessThan(fallback.rowsRead / 2);
    expect(paged.statements).toBeLessThanOrEqual(3);
  });

  it('finds the tasks a delivery signal names through their indexes: the cost follows those tasks, not the project', async () => {
    // Live already, so the signal moves nothing and the store stays as the other reads measure it.
    const named = [426, 430, 434, 438, 446];
    const signal = {
      repository: 'example/app',
      stage: 'merged',
      pullRequests: named.map((i) => `https://example.com/${big.prefix}/pull/${i}`),
      commits: named.map((i) => seededCommit(big.prefix, i).slice(0, 12)),
    };
    const writer = api({ now: () => NOW, meter, principal: WRITER });
    const cost = await costOf(async () =>
      expect(await send(writer, 'POST', '/api/delivery', signal)).toMatchObject({ status: 200, body: { moved: [] } }),
    );
    // The project list, then the named tasks: about ten rows for each one named.
    expect(cost.statements).toBeLessThanOrEqual(2);
    expect(cost.rowsRead).toBeLessThan(200);
  });

  it("reads the agent statistics through the work's indexes: the cost follows the work, not the project", async () => {
    const [total] = SIZES[0];
    const cost = await costOf(() => get(target, `/api/tasks/agent-stats?project=${big.id}`));
    expect(cost.rowsRead).toBeLessThan(total / 20);
  });

  // After the cases that measure the store as seeded, since this one adds to its history.
  it('reads the same rows with ten times the closed history: the board and the lists follow open work and the closed window', async () => {
    const homeAreas = seeded.slice(0, 3);
    for (const { id, prefix } of homeAreas) {
      const actor = { name: 'seed' };
      const epicId = `${prefix}-t1`;
      await target.engine.createBoundedProject(id, { epicId }, actor);
      const { task: phase } = await target.engine.createTask(
        id,
        { title: 'First phase', type: 'epic', parentId: epicId },
        actor,
      );
      await target.engine.createTask(id, { title: 'Work in the phase', parentId: phase.id }, actor);
    }
    const { id: quiet, prefix } = seeded.at(-1)!;
    await db.batch([
      db
        .prepare(
          `WITH pending(suffix, type, priority) AS (
          VALUES ('approval', 'gate', 1), ('standalone-gate', 'gate', 1), ('shadowed', 'gate', 0),
            ('answer', 'task', 2), ('fourth', 'task', 3)
        )
        INSERT INTO tasks (id, area_id, type, status, priority, title, created_at, updated_at)
        SELECT ?2 || '-' || suffix, ?1, type, 'open', priority, suffix, ?3, ?3 FROM pending`,
        )
        .bind(quiet, prefix, NOW),
      db
        .prepare("INSERT INTO task_labels (task_id, label) VALUES (?1, 'human'), (?2, 'human')")
        .bind(`${prefix}-answer`, `${prefix}-fourth`),
      db
        .prepare("INSERT INTO task_edges (task_id, depends_on_id, type, created_at) VALUES (?1, ?2, 'blocks', ?3)")
        .bind(`${prefix}-shadowed`, `${prefix}-approval`, NOW),
    ]);
    const readHome = async () => {
      const { status, body } = await get(target, '/api/home');
      expect(status).toBe(200);
      const { asks, areas, moreAsks, outcomes } = body as unknown as HomePage;
      expect(asks.map(({ taskId }) => taskId)).toEqual(
        ['approval', 'standalone-gate', 'answer'].map((suffix) => `${prefix}-${suffix}`),
      );
      expect(moreAsks).toBe(true);
      expect(areas).toHaveLength(SIZES.length);
      expect(areas.filter(({ project }) => project?.phases[0]?.progress.total === 1)).toHaveLength(homeAreas.length);
      expect(outcomes).toEqual([]);
      return body;
    };
    const later = new Date(Date.parse(NOW) + 31 * 86_400_000).toISOString();
    const session = api({ now: () => later, meter, principal: WRITER });
    const reads: Record<string, () => Promise<unknown>> = {
      'list_maintenance_reviews, old work': async () => {
        const inbox = await read(session, 'list_maintenance_reviews', {});
        expect(inbox).toHaveProperty('recheck.taskId');
        return inbox;
      },
      // The board's position in the change feed moves with the history added.
      'HTTP board, largest project': async () => {
        const { lastSeq: _, ...board } = (await get(target, `/api/tasks?project=${big.id}`)).body;
        return board;
      },
      'HTTP Home, enabled Areas': readHome,
      'HTTP Area overview, loose first page': async () => {
        const { status, body } = await get(target, `/api/areas/${big.id}/overview`);
        expect(status).toBe(200);
        const { items, nextCursor } = body.loose as AreaRootsPage;
        expect(items[0]?.project).toBeDefined();
        expect(items.filter((item) => !item.project)).toHaveLength(4);
        expect(items.every(({ status }) => status !== 'closed' && status !== 'deferred')).toBe(true);
        expect(nextCursor).not.toBeNull();
        return items.length;
      },
      'list_tasks, every project': () => read(target, 'list_tasks', {}),
      'list_tasks ready, every project': () => read(target, 'list_tasks', { ready: true }),
      'list_tasks search for a word in every task': () => read(target, 'list_tasks', { query: 'seeded indexing' }),
      'HTTP search for a word in every task': () => get(target, '/api/tasks/search?q=seeded%20indexing'),
      'list_tasks, largest project': () => read(target, 'list_tasks', { project: big.id }),
      'HTTP wins, every project': () => get(target, '/api/tasks/wins'),
      'HTTP burn-down, every project': () => get(target, '/api/tasks/burndown'),
    };
    const measure = async () => {
      const measured: Record<string, { cost: Meter; answer: unknown }> = {};
      for (const [name, work] of Object.entries(reads)) {
        let answer: unknown;
        const cost = await costOf(async () => {
          answer = await work();
        });
        measured[name] = { cost, answer };
      }
      return measured;
    };
    const closed = async () =>
      (await db.prepare("SELECT count(*) AS n FROM tasks WHERE status = 'closed'").first<{ n: number }>())!.n;

    const base = await measure();
    const homeCost = base['HTTP Home, enabled Areas']!.cost;
    expect(homeCost.statements).toBeLessThanOrEqual(6);
    expect(homeCost.rowsRead).toBeLessThan(2_000);
    const history = await closed();
    for (const [index, [total, active]] of SIZES.entries()) {
      const { id, prefix } = seeded[index]!;
      await seed(id, prefix, active + 10 * (total - active), active, total + 1);
    }
    expect(await closed()).toBe(10 * history);
    const older = await measure();
    console.log(
      JSON.stringify({
        homeBefore: homeCost,
        ...Object.fromEntries(Object.entries(older).map(([name, { cost }]) => [name, cost])),
      }),
    );

    for (const [name, { cost, answer }] of Object.entries(older)) {
      expect(answer, name).toEqual(base[name]!.answer);
      expect(cost.rowsRead, name).toBeLessThanOrEqual(base[name]!.cost.rowsRead * 1.05);
    }
    // A task closed a year ago is still read by its id.
    const [, active] = SIZES[0];
    const yearAgo = new Date(Date.parse(NOW) - 365 * 86_400_000).toISOString();
    const old = await read<{ task: Record<string, unknown> }>(target, 'get_task', {
      project: big.id,
      task: `${big.prefix}-t${active + 365}`,
    });
    expect(old.task).toMatchObject({ status: 'closed', closedAt: yearAgo });
  }, 60_000);

  // Last, since their project would change what the reads of every project above cost.
  it("reads the external links of a page's tasks only, however many the other matching tasks hold", async () => {
    const project = await linkedProject();
    let page: { total: number; tasks: { id: string; externalLinks: unknown[] }[] } | undefined;
    const cost = await costOf(async () => {
      page = await read(target, 'list_tasks', { project: project.id, limit: 5 });
    });
    console.log(JSON.stringify({ [`list_tasks, 5 of ${LINKED.tasks} tasks with ${LINKED.links} links each`]: cost }));
    expect(page!.total).toBe(LINKED.tasks);
    expect(page!.tasks.map((task) => task.externalLinks.length)).toEqual(Array(5).fill(LINKED.links));
    // Reading every matching task's links would read more than tasks * links rows.
    expect(cost.rowsRead).toBeLessThan(5 * (LINKED.links + 1) + 10 * LINKED.tasks);
  }, 60_000);

  it('keeps a board without external links in memory, however many long links its tasks hold', async () => {
    const project = await linkedProject();
    const cached = api({ now: () => NOW, meter, wrap: (engine) => cachedReads(engine, () => NOW) });
    const twice = async (path: string) => {
      let bytes = 0;
      let tasks: { externalLinks: unknown[] }[] = [];
      const first = await costOf(async () => {
        const { body } = await get(cached, path);
        bytes = JSON.stringify(body).length;
        tasks = body.tasks as typeof tasks;
      });
      const again = await costOf(() => get(cached, path));
      return { bytes, first, again, tasks };
    };
    const full = await twice(`/api/tasks?project=${project.id}`);
    const unlinked = await twice(`/api/tasks?project=${project.id}&externalLinks=none`);
    console.log(
      JSON.stringify({
        [`HTTP board of ${LINKED.tasks} tasks with ${LINKED.links} links each`]: {
          withLinks: { bytes: full.bytes, first: full.first, again: full.again },
          externalLinksNone: { bytes: unlinked.bytes, first: unlinked.first, again: unlinked.again },
        },
      }),
    );
    expect(full.tasks.map((task) => task.externalLinks.length)).toEqual(Array(LINKED.tasks).fill(LINKED.links));
    // Too large to keep, so the board with its links is read afresh each time.
    expect(full.again.rowsRead).toBeGreaterThan(LINKED.tasks * LINKED.links);
    expect(unlinked.tasks).toHaveLength(LINKED.tasks);
    expect(unlinked.tasks.every((task) => task.externalLinks.length === 0)).toBe(true);
    expect(unlinked.first.rowsRead).toBeGreaterThan(0);
    expect(unlinked.first.rowsRead).toBeLessThan(10 * LINKED.tasks);
    expect(unlinked.again).toEqual(newMeter());
  }, 60_000);

  it('looks for the open tasks that name a dropped task among the open tasks only, not the closed history', async () => {
    // Last of the store's own measurements, since it closes one seeded task.
    const open = SIZES.reduce((sum, [, count]) => sum + count, 0);
    const total = SIZES.reduce((sum, [count]) => sum + count, 0);
    const task = `${big.prefix}-t4`;
    const writer = api({ now: () => NOW, meter, principal: WRITER });
    const cost = await costOf(async () =>
      expect(
        await send(writer, 'POST', `/api/tasks/${task}/close`, {
          projectId: big.id,
          reason: 'Not needed.',
          resolution: 'wont-do',
        }),
      ).toMatchObject({ status: 200 }),
    );
    // One index entry and one row for each task not closed, and the close's own reads.
    expect(cost.rowsRead).toBeLessThan(2 * open + 300);
    expect(cost.rowsRead).toBeLessThan(total / 3);
  });

  it('counts all saved-meals work under its epic regardless of the board window', async () => {
    const earlier = api({ now: () => '2026-09-01T12:00:00.000Z' }).engine;
    const actor = { name: 'seed' };
    const add = async (input: CreateTaskInput) => (await earlier.createTask(big.id, input, actor)).task;
    const finish = (task: Task, resolution: TaskResolution = 'done') =>
      earlier.writeTask(
        big.id,
        task.id,
        { expectedVersion: task.version, close: { resolution, reason: 'Finished review.' } },
        actor,
      );
    const launch = await add({ title: 'Launch saved meals', type: 'epic' });
    const build = await add({ title: 'Build saved meals', type: 'epic', parentId: launch.id });
    const pilot = await add({ title: 'Run the pilot', type: 'epic', parentId: launch.id });
    const save = await add({ title: 'Save meals', type: 'feature', parentId: build.id });
    const fix = await add({ title: 'Fix meal editing', type: 'bug', parentId: save.id });
    const timing = await add({ title: 'Check the timing setup', type: 'chore', parentId: pilot.id });
    await add({ title: 'Invite testers', parentId: pilot.id });
    await add({ title: 'Measure the pilot', parentId: pilot.id });
    const retired = await add({ title: 'Replace the timing setup', parentId: pilot.id });
    await add({ title: 'Choose the pilot dates', type: 'decision', parentId: pilot.id });

    await finish(fix);
    await finish(save);
    await finish(timing);
    await finish(retired, 'no-longer-needed');

    const board = await target.engine.listBoard(big.id, { statuses: ['open'], closedSince: NOW });
    expect(board.some((task) => task.id === build.id)).toBe(false);
    expect(board.some((task) => task.id === pilot.id)).toBe(true);

    const cost = await costOf(async () =>
      expect(await target.engine.projectProgress(big.id, launch.id)).toEqual({ done: 3, total: 5, retired: 1 }),
    );
    expect(cost.statements).toBe(1);
    expect(cost.rowsRead).toBeLessThan(80);
    await target.engine.createBoundedProject(big.id, { epicId: launch.id }, actor);
    if (!isProjectId(launch.id)) throw new Error('The Project fixture requires a task ID.');
    const projectId = launch.id;
    const pageCost = await costOf(async () =>
      expect(await target.engine.boundedProject(big.id, projectId, { limit: 1 })).toMatchObject({
        project: { progress: { done: 3, total: 5, retired: 1 } },
        children: [{ id: pilot.id, progress: { done: 1, total: 3, retired: 1 } }],
      }),
    );
    expect(pageCost.statements).toBeLessThanOrEqual(7);
    expect(pageCost.rowsRead).toBeLessThan(300);
    const { goal } = await target.engine.createGoal(
      big.id,
      {
        title: 'Make repeat meals faster',
        criterion: { measure: 'Median time', population: 'Pilot', unit: 'seconds', comparison: 'lt', target: 30 },
      },
      actor,
    );
    await target.engine.setGoalPlacement(big.id, projectId, goal.id, actor);
    const overviewCost = await costOf(async () =>
      expect(await target.engine.areaOverview(big.id, { goalId: goal.id, limit: 1 })).toMatchObject({
        goals: [
          {
            goal: { id: goal.id },
            roots: {
              nextCursor: null,
              items: [{ id: projectId, project: { progress: { done: 3, total: 5, retired: 1 } } }],
            },
          },
        ],
        loose: null,
      }),
    );
    expect(overviewCost.statements).toBeLessThanOrEqual(5);
    expect(overviewCost.rowsRead).toBeLessThan(200);
    expect(await target.engine.projectProgress(big.id, build.id)).toEqual({ done: 2, total: 2, retired: 0 });
    expect(await target.engine.projectProgress(seeded[1]!.id, launch.id)).toBeNull();
    expect((await target.engine.listEpics(big.id)).find((epic) => epic.id === launch.id)).toMatchObject({
      children: 2,
      closedChildren: 1,
    });

    const continuations = async () => ({
      next: await costOf(async () =>
        expect(await target.engine.boundedProject(big.id, projectId, { cursor: pilot.id, limit: 1 })).toEqual({
          children: [expect.objectContaining({ id: build.id, progress: { done: 2, total: 2, retired: 0 } })],
          nextCursor: null,
        }),
      ),
      phase: await costOf(async () =>
        expect(await target.engine.boundedProject(big.id, projectId, { parent: build.id, limit: 1 })).toEqual({
          children: [expect.objectContaining({ id: save.id, progress: null })],
          nextCursor: null,
        }),
      ),
    });
    const before = await continuations();
    // These tasks are in the same Project, in the phase neither response needs to read.
    await db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 400)
         INSERT INTO tasks (id, area_id, parent_id, type, status, priority, title, created_at, updated_at)
         SELECT ?1 || '-buried' || i, ?2, ?3, 'task', 'open', 2, 'Unrelated phase work', ?4, ?4 FROM n`,
      )
      .bind(big.prefix, big.id, pilot.id, NOW)
      .run();
    const after = await continuations();
    expect(after.next.rowsRead).toBeLessThanOrEqual(before.next.rowsRead + 4);
    expect(after.phase.rowsRead).toBeLessThanOrEqual(before.phase.rowsRead + 4);
    expect(after.phase.statements).toBe(3);

    const fullBefore = await costOf(() => target.engine.getTask(big.id, save.id));
    await db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100)
         INSERT INTO task_comments (id, task_id, author, text, created_at)
         SELECT ?1 || '-review-' || i, ?1, 'seed', 'Review note ' || i, ?2 FROM n`,
      )
      .bind(save.id, NOW)
      .run();
    await db
      .prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 6)
         INSERT INTO task_external_links (task_id, url, title, kind, created_at)
         SELECT ?1, 'https://example.com/review/' || i, 'Review ' || i, 'document', ?2 FROM n`,
      )
      .bind(save.id, NOW)
      .run();
    const fullAfter = await costOf(() => target.engine.getTask(big.id, save.id));
    const withHistory = await continuations();
    console.log(
      JSON.stringify({
        projectContinuation: { before, after, withHistory },
        fullTask: { before: fullBefore, withHistory: fullAfter },
      }),
    );
    expect(fullAfter.rowsRead - fullBefore.rowsRead).toBeGreaterThanOrEqual(106);
    expect(withHistory.phase.rowsRead).toBeLessThanOrEqual(after.phase.rowsRead + 4);
  });
  // Use the same populated store last so the added open work does not affect other budgets.
  it('keeps Home scoped to grants and checks for work beyond the visible cards', async () => {
    const { id: quiet, prefix } = seeded.at(-1)!;
    const scoped = api({ now: () => NOW, meter, principal: grantedOnly(big.id) });
    const home = async (caller: TestApi) => {
      let answer: Awaited<ReturnType<typeof get>> | undefined;
      const cost = await costOf(async () => {
        answer = await get(caller, '/api/home');
        expect(answer.status).toBe(200);
      });
      return { answer, cost };
    };
    const before = await home(target);
    const scopedBefore = await home(scoped);
    await db
      .prepare(
        `WITH RECURSIVE added(n) AS (VALUES (1) UNION ALL SELECT n + 1 FROM added WHERE n < 4000)
         INSERT INTO tasks (id, area_id, type, status, priority, title, created_at, updated_at)
         SELECT ?2 || '-home-ordinary-' || n, ?1, 'task', 'open', 0, 'Ordinary open work', ?3, ?3 FROM added`,
      )
      .bind(quiet, prefix, NOW)
      .run();
    const moreOpen = await home(target);
    expect(moreOpen).toEqual(before);
    await db
      .prepare(
        `INSERT INTO task_labels (task_id, label)
        SELECT id, 'human' FROM tasks WHERE area_id = ?1 AND id GLOB ?2`,
      )
      .bind(quiet, `${prefix}-home-ordinary-*`)
      .run();
    const morePrivate = await home(scoped);
    expect(morePrivate).toEqual(scopedBefore);
    const emptyAreas = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        target.engine.createArea({
          id: crypto.randomUUID(),
          key: `a-preview-${index}.example.com`,
          name: `Empty preview ${index}`,
          prefix: `hca${index}`,
        }),
      ),
    );
    const extra = await target.engine.createArea({
      id: crypto.randomUUID(),
      key: 'z-preview-work.example.com',
      name: 'Work beyond the preview',
      prefix: 'hcaextra',
    });
    await target.engine.createTask(
      extra.id,
      { title: 'Ordinary work outside the visible cards' },
      { name: 'agent:setup' },
    );
    const emptyIds = emptyAreas.map(({ id }) => id);
    const emptyScope = api({ now: () => NOW, meter, principal: grantedOnly(...emptyIds) });
    const areaBeyondPreview = api({ now: () => NOW, meter, principal: grantedOnly(...emptyIds, extra.id) });
    const noWork = (await home(emptyScope)).answer!.body as unknown as HomePage;
    const withWork = (await home(areaBeyondPreview)).answer!.body as unknown as HomePage;
    expect(noWork.hasTasks).toBe(false);
    expect(withWork).toMatchObject({ hasTasks: true, asks: [] });
    expect(withWork.areas.map(({ id }) => id)).toEqual(noWork.areas.map(({ id }) => id));
    expect(withWork.areas).toHaveLength(12);

    console.log(
      JSON.stringify({
        homeWithMoreOpen: { before: before.cost, after: moreOpen.cost },
        scopedHomeWithMorePrivate: { before: scopedBefore.cost, after: morePrivate.cost },
      }),
    );
  });
});
