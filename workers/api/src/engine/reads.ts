// Every query the engine reads with. Statements number their parameters:
// ?1 is always the Area and ?2 the current time; others follow.
//
// Cloudflare bills, and its free plan limits, the rows a statement reads. So
// every read reaches its rows through an index, never by scanning an Area's
// history, and returns a task with its labels and links in the same
// statement. test/api/read-cost.test.ts holds each read to a budget.
import {
  canQueueNext,
  isDeliveryStage,
  isTaskId,
  isTaskResolution,
  isTaskStatus,
  isTaskType,
  missingProjectSections,
  missingSections,
  NEXT_LABEL,
  NEXT_METADATA,
  PARENT_CONTEXT_LIMITS,
  PAUSE_METADATA,
  PROVED_TYPES,
  TASK_LIMITS,
  TASK_TYPES,
  TaskRefused,
  waitsOnPerson,
  type AreaId,
  type ExternalLinkKind,
  type MaintenanceInbox,
  type AreaOverviewQuery,
  type GoalCriterion,
  type GoalId,
  type HomeRead,
  type TaskPlanningContext,
  type BoardQuery,
  type BurndownRead,
  type ChangePage,
  type ClosedChildrenPage,
  type ReadyTaskPageQuery,
  type SearchQuery,
  type CustomField,
  type DecisionImpactPage,
  type DecisionImpactQuery,
  type EpicProgress,
  type FormerId,
  type HeldTask,
  type LabelPage,
  type LabelQuery,
  type ParentContext,
  type Area,
  type ProjectActivity,
  type ProjectChild,
  type ProjectDetail,
  type ProjectId,
  type ProjectListQuery,
  type ProjectPage,
  type ProjectProgress,
  type ProjectQuery,
  type ProjectsPage,
  type ProjectSummary,
  type Repository,
  type Task,
  type TaskComment,
  type TaskExternalLinks,
  type TaskEvent,
  type TaskFilters,
  type TaskResolution,
  type TaskStatus,
  type IconScheme,
  type StoredAreaIcon,
  type TaskType,
  type WinsRead,
  type WorkItem,
} from '@ntasks/domain';
import {
  EXTERNAL_LINKS,
  externalLinks,
  toClosedSibling,
  toComment,
  toField,
  toEpic,
  toEvent,
  toHeld,
  toArea,
  toAreaIcon,
  toTask,
  toWin,
  toWork,
  DELIVERY_COMMIT,
  DELIVERY_STAGE,
  type ClosedSiblingRow,
  type CommentRow,
  type EpicRow,
  type EventRow,
  type FieldRow,
  type HeldRow,
  type AreaIconRow,
  type AreaRow,
  type TaskRow,
  type WinRow,
  type WorkRow,
} from './rows.ts';
import type { Bindable, Database, Statement } from './database.ts';
import { UNCLASSIFIED_DISCOVERY_IDS } from './discoveries.ts';
import { instant } from './validate.ts';
import { readAreaOverview } from './area-overview.ts';
import type { Goals } from './goals.ts';
import { currentFollowUp, decisionReview } from './maintenance.ts';
import { readHome } from './home.ts';
import { hasOpenRequest, ownerOf, requestKind, standsAlone } from './part-of.ts';
import { closedScopes, foundBy, OPEN_SCOPE, searchQueries } from './search.ts';

/** An Area's row with the times its light and dark icons were read, as `AreaRow` holds it. */
const AREA_SELECT = `SELECT p.*, i.read_at AS icon_at, d.read_at AS dark_icon_at FROM areas p
  LEFT JOIN area_icons i ON i.area_id = p.id AND i.scheme = 'light'
  LEFT JOIN area_icons d ON d.area_id = p.id AND d.scheme = 'dark'`;

/** The statuses of a task that is not closed, which the (area_id, status) index reaches. */
/** The repositories the tasks of Area ?1 at merged or live reached, each found
 * as the store's triggers on tasks find it: the one the delivery records, or
 * else the one its GitHub pull request is in. */
const AREA_REPOSITORIES = `SELECT name, merges_live FROM repositories
  WHERE name IN (
    SELECT coalesce(delivery_repository, CASE
      WHEN delivery_pull_request GLOB 'https://github.com/?*/?*/pull/[0-9]*'
      THEN lower(substr(delivery_pull_request, 20, instr(delivery_pull_request, '/pull/') - 20))
    END)
    FROM tasks INDEXED BY tasks_by_area_stage
    WHERE area_id = ?1 AND delivery_stage IN ('merged', 'live')
  )
  ORDER BY name`;

const NOT_CLOSED = `('open', 'in_progress', 'blocked', 'deferred')`;

/** Parked tasks with a date in Areas still in use, each Area's reached through the (area_id, status) index. */
const PARKED_WITH_DATE = `FROM areas a CROSS JOIN tasks t INDEXED BY tasks_by_area_status
  ON t.area_id = a.id AND t.status = 'deferred'
  WHERE a.disabled_at IS NULL AND t.defer_until IS NOT NULL`;

/** A parked task whose date has come, as the task store returns it to open. */
export interface DuePark {
  readonly areaId: AreaId;
  readonly id: string;
  readonly version: number;
  readonly deferUntil: string;
}

const NEXT_UNTIL = `json_extract(t.metadata, '$.${NEXT_METADATA}.until')`;

/** The tasks in Next whose place there names an end, in Areas that are on. */
const NEXT_WITH_END = `FROM task_labels l INDEXED BY task_labels_by_label
  CROSS JOIN tasks t ON t.id = l.task_id
  CROSS JOIN areas a ON a.id = t.area_id
  WHERE l.label = '${NEXT_LABEL}' AND a.disabled_at IS NULL AND ${NEXT_UNTIL} IS NOT NULL`;

/** A task whose place in Next has ended, as the task store takes it out of Next. */
export interface DueNextEnd {
  readonly areaId: AreaId;
  readonly id: string;
  readonly version: number;
  readonly until: string;
  readonly source: string | null;
}

// Allow some backfill for links the result projection rejects.
const RESULT_CANDIDATES_PER_DAY = 16;

/** The Areas a statement reads: Area ?1, the IDs in JSON array ?1, or every Area. Either way
 * the (area_id, …) indexes reach the rows. */
type Scope = 'area' | 'selected' | 'every';

function inScope(column: string, scope: Scope): string {
  if (scope === 'area') return `${column} = ?1`;
  if (scope === 'selected') return `${column} IN (SELECT value FROM json_each(?1))`;
  return `${column} IN (SELECT id FROM areas)`;
}

/** An edge onto an open blocker, optionally treating the previewed decision as closed. */
function openBlocker(except?: string): string {
  return `e.type = 'blocks' AND blocker.status <> 'closed'${except === undefined ? '' : ` AND blocker.id IS NOT ${except}`}`;
}

/**
 * The tasks that are blocked, as Beads derives it: a task that is not closed
 * is blocked when it has a `blocks` link onto a task that is not closed, or
 * when its parent is blocked, down any depth of children. Lists use this
 * form: one pass answers for every task in scope. It starts from the tasks
 * that are not closed, so its cost follows the open work, not the history.
 */
function blockedIn(scope: Scope): string {
  return `blocked(id) AS (
  SELECT waiting.id FROM tasks waiting
    CROSS JOIN task_edges e ON e.task_id = waiting.id
    JOIN tasks blocker ON blocker.id = e.depends_on_id
  WHERE ${inScope('waiting.area_id', scope)} AND waiting.status IN ${NOT_CLOSED}
    AND ${openBlocker()}
  UNION
  SELECT child.id FROM tasks child JOIN blocked ON child.parent_id = blocked.id WHERE child.status <> 'closed'
)`;
}

/** The task ids in a JSON array parameter, each once. */
function among(param: string): string {
  return `(SELECT DISTINCT value AS id FROM json_each(${param})) wanted`;
}

/** Follow only open ancestry, including the starting tasks themselves. */
function openChain(seed: string): string {
  return `chain(task_id, ancestor_id) AS (
  ${seed}
  UNION
  SELECT chain.task_id, parent.id FROM chain
    JOIN tasks child ON child.id = chain.ancestor_id
    JOIN tasks parent ON parent.id = child.parent_id
  WHERE parent.status <> 'closed'
)`;
}

/**
 * The same predicate for only the wanted tasks in scope, worked upwards:
 * such a task is blocked when it, or an ancestor reached through parents that
 * are not closed, has a `blocks` link onto a task that is not closed.
 * test/engine/ready.test.ts checks that both forms give every task the same
 * answer.
 */
function blockedAmong(wanted: string, except?: string, scope: Scope = 'area'): string {
  return `${openChain(`SELECT t.id, t.id FROM ${wanted} CROSS JOIN tasks t ON t.id = wanted.id
  WHERE ${inScope('t.area_id', scope)} AND t.status <> 'closed'`)},
blocked(id) AS (
  SELECT DISTINCT chain.task_id FROM chain
  WHERE EXISTS (
    SELECT 1 FROM task_edges e JOIN tasks blocker ON blocker.id = e.depends_on_id
    WHERE e.task_id = chain.ancestor_id AND ${openBlocker(except)}
  )
)`;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const RECHECK_AGE_DAYS = 30;
const PROVED_TASK_TYPES = PROVED_TYPES.map((type) => `'${type}'`).join(', ');

// A comment does not update the task row. Seek the latest comment and event
// in their per-task indexes, including comments imported without events.
const RECHECK_ACTIVITY = `max(
  t.updated_at,
  coalesce((SELECT e.at FROM task_events e INDEXED BY task_events_by_task
            WHERE e.task_id = t.id ORDER BY e.seq DESC LIMIT 1), ''),
  coalesce((SELECT max(c.created_at) FROM task_comments c WHERE c.task_id = t.id), '')
)`;

// Seek old open tasks at each priority within a readable Area. Stop at the
// first eligible result. CROSS JOIN from the ancestor chain keeps SQLite
// from building a temporary index over every dependency in the workspace.
const RECHECK = `
SELECT t.id AS taskId, t.area_id AS areaId, t.title, ${RECHECK_ACTIVITY} AS lastActivityAt
FROM json_each(?1) allowed CROSS JOIN areas a ON a.id = allowed.value
CROSS JOIN json_each('[0,1,2,3,4]') priority
CROSS JOIN tasks t INDEXED BY tasks_by_area_status
  ON t.area_id = a.id AND t.status = 'open' AND t.priority = priority.value AND t.created_at < ?2
LEFT JOIN tasks parent ON parent.id = t.parent_id AND parent.area_id = t.area_id
WHERE a.disabled_at IS NULL AND t.type IN (${PROVED_TASK_TYPES}) AND t.choices IS NULL AND t.assignee IS NULL
  AND (t.defer_until IS NULL OR t.defer_until <= ?3) AND (t.due_at IS NULL OR t.due_at <= ?3)
  AND (t.parent_id IS NULL OR parent.id IS NOT NULL)
  AND (parent.defer_until IS NULL OR parent.defer_until <= ?3) AND parent.status IS NOT 'deferred'
  AND t.updated_at < ?2 AND ${RECHECK_ACTIVITY} < ?2
  AND ${currentFollowUp('t')}
  AND NOT EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = t.id AND l.label IN ('human', '${NEXT_LABEL}'))
  AND NOT EXISTS (
    WITH RECURSIVE ${openChain('SELECT t.id, t.id')}
    SELECT 1 FROM chain CROSS JOIN task_edges e ON e.task_id = chain.ancestor_id
    JOIN tasks blocker ON blocker.id = e.depends_on_id
    WHERE ${openBlocker()}
      AND (blocker.type IN ('gate', 'decision')
        OR EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = blocker.id AND l.label = 'human'))
  )
LIMIT 1`;

/**
 * Whether task `t`, whose parent is `p`, can be started at time `now`
 * (?2 unless a statement binds the time elsewhere): it is open, not a gate,
 * not blocked, and neither it nor its parent is deferred past `now`. This is
 * Beads' ready work; both the ready filter and every task's `ready` flag use
 * this one expression.
 *
 * A task labelled `human` that is not an epic is a person's to answer, and
 * only its own `blocks` links hold it: a parent's wait does not, so the
 * person is asked while the work above them waits. The tasks under it stay
 * held, because `blocked` still lists it.
 */
function readyIf(except?: string, humanOnly = false, now = '?2'): string {
  const insteadOfParent = `NOT EXISTS (
    SELECT 1 FROM task_edges e JOIN tasks blocker ON blocker.id = e.depends_on_id
    WHERE e.task_id = t.id AND ${openBlocker(except)})`;
  // A query restricted to non-epic human work can omit the ancestor walk.
  const parentReady = humanOnly
    ? `NOT EXISTS (SELECT 1 FROM tasks p WHERE p.id = t.parent_id AND p.defer_until > ${now})`
    : `(p.defer_until IS NULL OR p.defer_until <= ${now})`;
  const unblocked = humanOnly
    ? insteadOfParent
    : `(t.id NOT IN (SELECT id FROM blocked)
    OR (t.type <> 'epic'
      AND EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = t.id AND l.label = 'human')
      AND ${insteadOfParent}))`;
  return `(t.status = 'open' AND t.type <> 'gate'
  AND (t.defer_until IS NULL OR t.defer_until <= ${now})
  AND ${parentReady}
  AND ${currentFollowUp('t')}
  AND ${unblocked})`;
}

const READY = readyIf();

/** When task t's assignee last wrote to it: their latest event in its
 * history, which task_events_by_actor answers from one entry. */
const LAST_ACTIVITY = `CASE WHEN t.assignee IS NOT NULL THEN
  (SELECT max(e.at) FROM task_events e INDEXED BY task_events_by_actor WHERE e.task_id = t.id AND e.actor = t.assignee)
  END`;

/** Which assignment of task t is in effect: the version of the newest change
 * that set its assignee to the current one. Every change of assignee records
 * the new value, so that change began the current hold; comments and other
 * changes leave it. The scan reads the task's history newest first through
 * task_events_by_task and stops at that change. */
const ASSIGNMENT = `CASE WHEN t.assignee IS NOT NULL THEN
  (SELECT e.version FROM task_events e INDEXED BY task_events_by_task
    WHERE e.task_id = t.id AND e.kind <> 'commented' AND json_extract(e.changes, '$.assignee') = t.assignee
    ORDER BY e.seq DESC LIMIT 1)
  END`;

/** A pending pause request on task t: one asked, with no reply yet. pauseRequestOf checks the rest. */
const PAUSE_REQUESTED = `(json_extract(t.metadata, '$.${PAUSE_METADATA}.code') IS NOT NULL
  AND json_extract(t.metadata, '$.${PAUSE_METADATA}.reply') IS NULL)`;

/** A task's columns with what the engine computes for it (TaskRow), its
 * external links left out. Each subquery reaches its rows through the task's
 * own index entries. */
const TASK_FACTS = `${LAST_ACTIVITY} AS last_activity_at,
  ${ASSIGNMENT} AS assignment,
  (SELECT count(*) FROM task_comments m WHERE m.task_id = t.id) AS comment_count,
  (SELECT json_group_array(l.label) FROM task_labels l WHERE l.task_id = t.id) AS labels_json,
  (SELECT json_group_array(json_object('id', e.depends_on_id, 'type', e.type, 'title', o.title, 'status', o.status,
       'resolution', o.resolution, 'closedAt', o.closed_at, 'request', ${requestKind('e', 'o', 't')}))
     FROM task_edges e JOIN tasks o ON o.id = e.depends_on_id WHERE e.task_id = t.id) AS dependencies_json,
  (SELECT json_group_array(json_object('id', e.task_id, 'type', e.type, 'title', o.title, 'status', o.status,
       'resolution', o.resolution, 'closedAt', o.closed_at))
     FROM task_edges e JOIN tasks o ON o.id = e.task_id WHERE e.depends_on_id = t.id) AS dependents_json,
  ${ownerOf('t')} AS part_of`;

const COLUMNS_WITHOUT_LINKS = `t.*, ${READY} AS ready, ${TASK_FACTS}`;
const TASK_COLUMNS = `${COLUMNS_WITHOUT_LINKS}, ${EXTERNAL_LINKS} AS external_links_json`;

/** Follow the stored parent links in this Area. UNION terminates a cycle imported from an older store. */
const TASK_PLANNING = `(
  WITH RECURSIVE ancestors(id, parent_id, title, type, status) AS (
    SELECT t.id, t.parent_id, t.title, t.type, t.status
    UNION
    SELECT parent.id, parent.parent_id, parent.title, parent.type, parent.status
    FROM ancestors JOIN tasks parent ON parent.id = ancestors.parent_id AND parent.area_id = t.area_id
  )
  SELECT CASE
    WHEN project.root_task_id IS NOT NULL OR goal.id IS NOT NULL THEN json_object(
      'project', CASE WHEN project.root_task_id IS NOT NULL THEN json_object('id', root.id, 'title', root.title) END,
      'goal', CASE WHEN goal.id IS NOT NULL THEN json_object('id', goal.id, 'title', goal.title) END)
    WHEN root.type = 'epic' AND root.status IN ('open', 'in_progress', 'blocked') THEN
      json_object('project', NULL, 'goal', NULL, 'rootEpic', json_object('id', root.id, 'title', root.title))
  END
  FROM ancestors root
  LEFT JOIN projects project ON project.root_task_id = root.id
  LEFT JOIN goal_placements placement ON placement.root_task_id = root.id
  LEFT JOIN goals goal ON goal.id = placement.goal_id AND goal.area_id = t.area_id
  WHERE root.parent_id IS NULL
)`;

/** The index a read of closed tasks reaches them through. */
type ClosedIndex =
  'tasks_by_area_closed' | 'tasks_by_area_stage' | 'tasks_by_unpushed_commit' | 'tasks_closed_by_parent';

/** A list's columns. Without links, each task's external links are an empty list, unread. */
function listColumns(links: boolean): string {
  return links ? TASK_COLUMNS : `${COLUMNS_WITHOUT_LINKS}, '[]' AS external_links_json`;
}

/** Tasks in scope, for lists. A read of closed tasks reaches them through
 * the index for its close date, stage or parent. */
function tasksIn(scope: Scope, index: ClosedIndex | null, links = true): string {
  return `WITH RECURSIVE ${blockedIn(scope)}
SELECT ${listColumns(links)}
FROM tasks t${index === null ? '' : ` INDEXED BY ${index}`} LEFT JOIN tasks p ON p.id = t.parent_id
WHERE ${inScope('t.area_id', scope)}`;
}

/** The tasks of Area ?1 whose ids are in the JSON array ?3, each by its primary key. */
function tasksAmong(columns: string): string {
  return `WITH RECURSIVE ${blockedAmong(among('?3'))}
SELECT ${columns}
FROM ${among('?3')} CROSS JOIN tasks t ON t.id = wanted.id LEFT JOIN tasks p ON p.id = t.parent_id
WHERE t.area_id = ?1`;
}

/** The kinds Project progress sorts its delivery tasks into, one each. */
const PROGRESS_KINDS = ['done', 'retired', 'parked', 'waiting', 'blocked', 'inProgress', 'remaining'] as const;
type ProgressKind = (typeof PROGRESS_KINDS)[number];

type ProjectTaskFacts = Omit<ProjectChild, 'hasChildren' | 'progress'>;
type ProjectTaskRow = Pick<ProjectTaskFacts, 'id' | 'title' | 'status' | 'type' | 'assignee' | 'resolution'> & {
  ready: number;
  human: number;
  awaitType: Task['awaitType'];
  choice: string | null;
};

const PROJECT_TASK_COLUMNS = `t.id, t.title, t.type, t.status, t.assignee, t.await_type AS awaitType, t.choice,
  CASE WHEN t.status = 'closed' AND t.closed_at IS NOT NULL THEN t.resolution END AS resolution,
  ${READY} AS ready, EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = t.id AND l.label = 'human') AS human`;

function projectTaskFacts({ ready, human, choice, awaitType, ...task }: ProjectTaskRow): ProjectTaskFacts {
  return {
    ...task,
    ready: ready === 1,
    awaitingHuman: waitsOnPerson({
      ...task,
      ready: ready === 1,
      labels: human === 1 ? ['human'] : [],
      awaitType,
      choice: choice === null ? null : (JSON.parse(choice) as Task['choice']),
    }),
  };
}

const ORDER = 'ORDER BY t.priority, t.created_at, t.id';

// A different agent can reopen or move the cursor row between page reads.
function childCursor(id: string, closedAt: string | null): string {
  return closedAt === null ? id : `${id}~${closedAt}`;
}

function childPosition(cursor?: string) {
  if (cursor === undefined) return { id: '', closedAt: null };
  const [id, date, extra] = cursor.split('~');
  if (!isTaskId(id) || extra !== undefined) invalid('Use the nextCursor returned with the preceding page.');
  return { id, closedAt: date === undefined ? null : instant(date, 'cursor') };
}

const CLOSED_CHILDREN = `FROM tasks child INDEXED BY tasks_closed_by_parent
  WHERE area_id = ?1 AND parent_id = ?2 AND closed_at IS NOT NULL
    AND (closed_at, id) < (coalesce(?5, '~'), ?3)`;
const CLOSED_ORDER = 'ORDER BY closed_at DESC, id DESC LIMIT ?4';

const NEXT_TYPES = TASK_TYPES.filter((type) => canQueueNext({ type, labels: [] }))
  .map((type) => `'${type}'`)
  .join(', ');

/**
 * The tasks of Area ?1 carrying label ?3, after id ?4, at most ?5 of them,
 * with the upward blocking test for those tasks only. Every task id starts
 * with its Area's prefix and a hyphen, and a prefix has no hyphen, so the
 * Area's ids lie strictly between `prefix-` and `prefix.` ('.' follows '-'):
 * the label index (label, task_id) is read over that range and nothing else.
 */
const LABELLED = `WITH RECURSIVE bounds(low, high) AS (
  SELECT max(?4, p.prefix || '-'), p.prefix || '.' FROM areas p WHERE p.id = ?1
),
wanted(id) AS (
  SELECT l.task_id FROM bounds CROSS JOIN task_labels l INDEXED BY task_labels_by_label
  WHERE l.label = ?3 AND l.task_id > bounds.low AND l.task_id < bounds.high
  ORDER BY l.task_id LIMIT ?5
),
${blockedAmong('wanted')}
SELECT ${TASK_COLUMNS}
FROM wanted CROSS JOIN tasks t ON t.id = wanted.id LEFT JOIN tasks p ON p.id = t.parent_id
WHERE t.area_id = ?1
ORDER BY t.id`;

/** In a preview the decision is treated as closed. After the answer every open blocker counts. */
const PREVIEW_DECISION = '(CASE WHEN ?6 = 0 THEN ?3 END)';

/**
 * Direct blockers stay within the Area. Check the Area on both ends
 * before paging, then test readiness only for the returned page.
 */
const DECISION_IMPACT = `WITH RECURSIVE decision AS (
  SELECT id, status FROM tasks WHERE id = ?3 AND area_id = ?1 AND type = 'decision'
),
wanted(id) AS (
  SELECT e.task_id FROM decision
  CROSS JOIN task_edges e INDEXED BY task_edges_by_dependency ON e.depends_on_id = decision.id AND e.type = 'blocks'
  CROSS JOIN tasks t ON t.id = e.task_id
  WHERE (?6 = 1 OR decision.status <> 'closed')
    AND t.area_id = ?1 AND e.task_id > ?4
    AND t.status IN ${NOT_CLOSED} AND t.type <> 'gate'
  ORDER BY e.task_id LIMIT ?5
),
${blockedAmong('wanted', PREVIEW_DECISION)},
impact AS (
  SELECT t.id, t.title, ${readyIf(PREVIEW_DECISION)} AS ready FROM wanted
  CROSS JOIN tasks t ON t.id = wanted.id LEFT JOIN tasks p ON p.id = t.parent_id
)
SELECT impact.* FROM decision LEFT JOIN impact ON TRUE ORDER BY impact.id`;

/** Most urgent first, then oldest, then by id: ORDER, for tasks already read. */
export function byUrgency(a: Task, b: Task): number {
  return (
    a.priority - b.priority ||
    (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0) ||
    (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  );
}

/** Orders text newest or largest first. */
function compareDesc(a: string, b: string): number {
  return a < b ? 1 : a > b ? -1 : 0;
}

/** The row parentContext reads: the parent, and its lists as JSON arrays with their totals. */
interface ParentContextRow {
  readonly id: string;
  readonly title: string;
  readonly type: TaskType;
  readonly status: TaskStatus;
  readonly pinned_total: number;
  readonly pinned_json: string;
  readonly closed_total: number;
  readonly closed_json: string;
}

function invalid(message: string): never {
  throw new TaskRefused('invalid', message);
}

/** A statuses list, written into the statement. Each is checked against the
 * task statuses first, so the text is one of five fixed words. */
function statusList(statuses: readonly string[]): string {
  if (!statuses.every(isTaskStatus)) invalid('statuses must be task statuses');
  return `(${statuses.map((status) => `'${status}'`).join(', ')})`;
}

/** What a read of closed tasks by stage selects on, and the index that reaches them in an Area. */
interface StageRead {
  readonly where: string;
  readonly index: ClosedIndex;
}

/** The reads that find the tasks at these stages: a commit that is not pushed has its own column and index. The
 * stages are written into the statement as statusList writes statuses. */
function stageReads(stages: unknown): StageRead[] {
  if (!Array.isArray(stages) || stages.length === 0 || !stages.every(isDeliveryStage))
    invalid('stages must be stages of delivery: committed, built, merged or live');
  const pushed = stages.filter((stage) => stage !== 'committed');
  return [
    ...(pushed.length === stages.length
      ? []
      : [{ where: 't.unpushed_commit IS NOT NULL', index: 'tasks_by_unpushed_commit' } as const]),
    ...(pushed.length === 0
      ? []
      : [
          {
            where: `t.delivery_stage IN (${pushed.map((stage) => `'${stage}'`).join(', ')})`,
            index: 'tasks_by_area_stage',
          } as const,
        ]),
  ];
}

/** A query under construction: its WHERE clauses and its values, numbered after ?1 and ?2. */
class Query {
  readonly args: Bindable[];
  readonly where: string[] = [];
  constructor(areaScope: string | null, now: string) {
    this.args = [areaScope, now];
  }
  param(value: Bindable): string {
    this.args.push(value);
    return `?${this.args.length}`;
  }
}

/** Whether a list is a search, which finds the tasks holding its words first and then filters them (searchTasks). */
function isSearch<Q extends TaskFilters>(query: Q): query is Q & { readonly words: readonly string[] } {
  return query.words !== undefined && query.words.length > 0;
}

/** Refuses a page no list answers. */
function checkPage(limit: number, offset: number): void {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > TASK_LIMITS.page)
    invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
  if (!Number.isSafeInteger(offset) || offset < 0) invalid('offset must be a non-negative whole number');
}

/** The clauses for the filters lists share, all but the words of a search. */
function filter(statement: Query, query: TaskFilters): void {
  const { where } = statement;
  if (query.ready === true) where.push(READY);
  if (query.ready === false) where.push(`NOT ${READY}`);
  if (query.parentId !== undefined) where.push(`t.parent_id = ${statement.param(query.parentId)}`);
  if (query.assignee !== undefined) where.push(`t.assignee = ${statement.param(query.assignee)}`);
  // Each reads the task's own history entries: task_events_by_actor for a
  // writer, and the partial indexes of the changes that name a helper or a session.
  if (query.changedBy !== undefined)
    where.push(`EXISTS (SELECT 1 FROM task_events e INDEXED BY task_events_by_actor
      WHERE e.task_id = t.id AND e.actor = ${statement.param(query.changedBy)})`);
  if (query.changedFor !== undefined)
    where.push(`EXISTS (SELECT 1 FROM task_events e INDEXED BY task_events_by_helper
      WHERE e.task_id = t.id AND e.actor_for = ${statement.param(query.changedFor)})`);
  if (query.changedIn !== undefined)
    where.push(`EXISTS (SELECT 1 FROM task_events e INDEXED BY task_events_by_session
      WHERE e.task_id = t.id AND e.session = ${statement.param(query.changedIn)})`);
  // Labels travel as one JSON array, because a statement binds at most 100
  // values; a task must carry every label.
  if (query.labels !== undefined && query.labels.length > 0) {
    if (!query.labels.every((label) => typeof label === 'string')) invalid('labels must be text');
    where.push(`NOT EXISTS (SELECT 1 FROM json_each(${statement.param(JSON.stringify(query.labels))}) wanted
      WHERE NOT EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = t.id AND l.label = wanted.value))`);
  }
  if (query.types !== undefined) {
    if (!query.types.every(isTaskType)) invalid('types must be task types');
    where.push(`t.type IN (SELECT value FROM json_each(${statement.param(JSON.stringify(query.types))}))`);
  }
  if (query.fields !== undefined && Object.keys(query.fields).length > 0) {
    // Each wanted value as JSON text, against the task's value at its key's
    // path in the task's own row: equal to it, or, for a multiple-choice
    // value, one of its options. The key's characters need no escaping in a path.
    const wanted = Object.entries(query.fields).map(([key, value]) => {
      if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(key)) invalid('fields must name fields by key');
      if (!['string', 'number', 'boolean'].includes(typeof value) || (typeof value === 'number' && !isFinite(value)))
        invalid(`fields.${key} must be text, a number, or true or false`);
      return { path: `$."${key}"`, value: JSON.stringify(value) };
    });
    where.push(`NOT EXISTS (SELECT 1 FROM json_each(${statement.param(JSON.stringify(wanted))}) w
      WHERE NOT coalesce(t.field_values -> json_extract(w.value, '$.path') = json_extract(w.value, '$.value')
        OR (json_type(t.field_values, json_extract(w.value, '$.path')) = 'array' AND EXISTS (
          SELECT 1 FROM json_each(t.field_values, json_extract(w.value, '$.path')) o
          WHERE json_quote(o.value) = json_extract(w.value, '$.value'))), 0))`);
  }
  const ranges = [
    ['created_at', '>=', query.createdAfter, 'createdAfter'],
    ['created_at', '<', query.createdBefore, 'createdBefore'],
    ['updated_at', '>=', query.updatedAfter, 'updatedAfter'],
    ['updated_at', '<', query.updatedBefore, 'updatedBefore'],
  ] as const;
  for (const [column, comparison, value, field] of ranges) {
    if (value !== undefined) where.push(`t.${column} ${comparison} ${statement.param(instant(value, field))}`);
  }
}

export class Reads {
  readonly #db: Database;
  readonly #now: () => string;

  constructor(db: Database, now: () => string) {
    this.#db = db;
    this.#now = now;
  }

  async openDescendantIds(areaId: AreaId, taskId: string, limit: number): Promise<string[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > TASK_LIMITS.page)
      invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
    // Walk through closed parents. UNION makes a legacy parent loop terminate.
    const { results } = await this.#db
      .prepare(
        `WITH RECURSIVE under(id, status) AS (
           SELECT id, status FROM tasks WHERE id = ?2 AND area_id = ?1
           UNION
           SELECT child.id, child.status FROM under CROSS JOIN tasks child INDEXED BY tasks_by_parent
           WHERE child.parent_id = under.id AND child.area_id = ?1
         )
         SELECT id FROM under WHERE id <> ?2 AND status <> 'closed' LIMIT ?3`,
      )
      .bind(areaId, taskId, limit)
      .all<{ id: string }>();
    return results.map(({ id }) => id);
  }

  async unclassifiedDiscoveryIds(areaId: AreaId, taskId: string, limit: number): Promise<string[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > TASK_LIMITS.page)
      invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
    const { results } = await this.#db
      .prepare(UNCLASSIFIED_DISCOVERY_IDS)
      .bind(areaId, taskId, limit)
      .all<{ id: string }>();
    return results.map(({ id }) => id);
  }

  async recheck(areas: readonly AreaId[]) {
    const now = this.#now();
    const cutoff = new Date(Date.parse(now) - RECHECK_AGE_DAYS * DAY_MS).toISOString();
    return this.#db
      .prepare(RECHECK)
      .bind(JSON.stringify(areas), cutoff, now)
      .first<NonNullable<MaintenanceInbox['recheck']>>();
  }

  async lint(areaId: AreaId, taskIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>> {
    const missing = new Map<string, readonly string[]>();
    if (taskIds.length === 0) return missing;
    const { results } = await this.#db
      .prepare(
        `SELECT t.id, t.type, t.description, t.acceptance, p.root_task_id AS projectId
         FROM ${among('?2')} CROSS JOIN tasks t ON t.id = wanted.id
         LEFT JOIN projects p ON p.root_task_id = t.id
         WHERE t.area_id = ?1`,
      )
      .bind(areaId, JSON.stringify(taskIds))
      .all<Pick<Task, 'id' | 'type' | 'description' | 'acceptance'> & { projectId: string | null }>();
    for (const task of results) {
      const sections = task.projectId === null ? missingSections(task) : missingProjectSections(task.description);
      if (sections.length > 0) missing.set(task.id, sections);
    }
    return missing;
  }

  async taskRows(areaId: AreaId, taskIds: readonly string[]): Promise<TaskRow[]> {
    if (taskIds.length === 0) return [];
    const { results } = await this.#db
      .prepare(`${tasksAmong(TASK_COLUMNS)} ${ORDER}`)
      .bind(areaId, this.#now(), JSON.stringify(taskIds))
      .all<TaskRow>();
    return results;
  }

  async #projectTaskFacts(areaId: AreaId, taskIds: readonly string[]): Promise<ProjectTaskFacts[]> {
    if (taskIds.length === 0) return [];
    const { results } = await this.#db
      .prepare(
        `${tasksAmong(`${PROJECT_TASK_COLUMNS},
          CASE WHEN t.status = 'closed' THEN t.closed_by END AS closedBy,
          t.id IN (SELECT id FROM blocked) AS dependencyBlocked,
          CASE WHEN t.status IN ('open', 'in_progress', 'blocked') THEN EXISTS (
            SELECT 1 FROM task_edges e CROSS JOIN tasks blocker ON blocker.id = e.depends_on_id
            WHERE e.task_id = t.id AND ${openBlocker()} AND blocker.area_id = t.area_id
              AND blocker.type = 'decision' AND blocker.choice IS NULL
          ) ELSE 0 END AS needsDecision`)} ${ORDER}`,
      )
      .bind(areaId, this.#now(), JSON.stringify(taskIds))
      .all<ProjectTaskRow & { closedBy: string | null; dependencyBlocked: number; needsDecision: number }>();
    return results.map(({ closedBy, dependencyBlocked, needsDecision, ...row }) => ({
      ...projectTaskFacts(row),
      ...(closedBy === null ? {} : { closedBy }),
      ...(dependencyBlocked === 1 ? { blocked: true } : {}),
      ...(needsDecision === 1 ? { needsDecision: true } : {}),
    }));
  }

  async getTask(areaId: AreaId, taskId: string): Promise<Task | null> {
    const [row] = await this.taskRows(areaId, [taskId]);
    return row === undefined ? null : toTask(row);
  }

  async closedChildren(areaId: AreaId, taskId: string, after?: string): Promise<ClosedChildrenPage> {
    const limit = after ? 25 : 8;
    const { id, closedAt } = childPosition(after);
    if (after && !closedAt) invalid('Use the nextCursor returned with completed children.');
    const { results } = await this.#db
      .prepare(
        `SELECT id, title, type AS issueType, resolution, closed_at AS closedAt
        ${CLOSED_CHILDREN} ${CLOSED_ORDER}`,
      )
      .bind(areaId, taskId, id, limit + 1, closedAt)
      .all<ClosedChildrenPage['items'][number]>();
    const items = results.slice(0, limit);
    const last = items.at(-1);
    return { items, nextCursor: last && results.length > limit ? childCursor(last.id, last.closedAt) : null };
  }

  async taskDetail(areaId: AreaId, taskId: string) {
    // Read only the fields used at pickup. Long discussions do not crowd out a handoff.
    // A rule covering several Areas shares only the steps written for this Area.
    const history = `(SELECT json_group_array(json_object('at',at,'kind',kind,'actor',actor,'version',version,
      'changes',json_object('assignee',json_extract(changes,'$.assignee'),'work',json_extract(changes,'$.work'),
      'test',coalesce(json_extract(changes,'$.test'),json_extract(changes,'$.close.test')),
      'check',json_extract(changes,'$.metadata.ntasks_verification.results[#-1]'),
      'definition',json_extract(changes,'$.metadata.ntasks_verification.definition'))))
      FROM (SELECT at,kind,actor,version,changes FROM task_events INDEXED BY task_events_by_task
      WHERE task_id=t.id AND area_id=t.area_id AND (kind IN ('reopened','closed')
        OR json_type(changes,'$.assignee') IS NOT NULL OR json_type(changes,'$.work') IS NOT NULL
        OR json_type(changes,'$.test') IS NOT NULL OR json_type(changes,'$.metadata.ntasks_verification.results[0]') IS NOT NULL)
      ORDER BY seq DESC LIMIT 64))`;
    const instructions = `(SELECT json_group_array(json_object('id','rule-'||r.id,'action',r.action,
      'version',r.version,'effect',json_extract(r.definition,'$.effect'),'updatedAt',json_extract(r.definition,'$.updatedAt'),
      'repository',json_extract(r.definition,'$.repository'),
      'instruction',CASE WHEN json_array_length(r.area_ids)=1 THEN json_extract(r.definition,'$.instruction') ELSE '' END,
      'details',json_extract(a.value,'$.details')))
      FROM effective_rules r CROSS JOIN json_each(r.definition,'$.adaptations') a
      WHERE t.status<>'closed' AND json_extract(a.value,'$.areaId')=t.area_id
      AND EXISTS(SELECT 1 FROM areas WHERE id=t.area_id AND disabled_at IS NULL))`;
    const row = await this.#db
      .prepare(
        tasksAmong(`${TASK_COLUMNS}, ${TASK_PLANNING} AS planning, ${history} AS work_history,
        ${instructions} AS instructions,
        EXISTS(SELECT 1 FROM tasks c INDEXED BY tasks_closed_by_parent
               WHERE c.parent_id = t.id AND c.area_id = t.area_id AND c.closed_at IS NOT NULL) AS has_closed_children`),
      )
      .bind(areaId, this.#now(), JSON.stringify([taskId]))
      .first<
        TaskRow & { planning: string | null; has_closed_children: number; work_history: string; instructions: string }
      >();
    return row === null
      ? null
      : {
          task: toTask(row),
          hasClosedChildren: row.has_closed_children === 1,
          signals: {
            history: JSON.parse(row.work_history),
            rules: JSON.parse(row.instructions),
          } as import('@ntasks/domain').WorkSignals,
          planning: row.planning === null ? null : (JSON.parse(row.planning) as TaskPlanningContext),
        };
  }

  async getTasks(areaId: AreaId, taskIds: readonly string[]): Promise<Task[]> {
    if (taskIds.length > TASK_LIMITS.page) invalid(`taskIds must be at most ${TASK_LIMITS.page} task ids`);
    return (await this.taskRows(areaId, taskIds)).map(toTask);
  }

  async decisionImpact(areaId: AreaId, taskId: string, query: DecisionImpactQuery): Promise<DecisionImpactPage | null> {
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > TASK_LIMITS.page) {
      invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
    }
    const { results } = await this.#db
      .prepare(DECISION_IMPACT)
      .bind(areaId, this.#now(), taskId, query.after ?? '', query.limit + 1, query.answered ? 1 : 0)
      .all<{ id: string; title: string; ready: number } | { id: null; title: null; ready: null }>();
    if (results.length === 0) return null;
    const tasks = results
      .slice(0, query.limit)
      .flatMap((row) => (row.id === null ? [] : [{ id: row.id, title: row.title, ready: row.ready === 1 }]));
    const review =
      query.answered && query.after === undefined ? await decisionReview(this.#db, areaId, taskId) : undefined;
    return {
      tasks,
      next: results.length > query.limit ? (tasks.at(-1)?.id ?? null) : null,
      ...(review === undefined ? {} : { review }),
    };
  }

  /** The work agent statistics count, with where its change is: in progress
   * or blocked through the (area_id, status) index, and closed from a time
   * through the (area_id, closed_at) one, as one statement over every
   * Area named. */
  async listWork(areaIds: readonly AreaId[], closedSince: string): Promise<WorkItem[]> {
    if (areaIds.length === 0) return [];
    if (!areaIds.every((id) => typeof id === 'string')) invalid('areaIds must be Area IDs');
    const columns = `t.id, t.area_id, t.type, t.await_type, t.status, t.priority, t.assignee, t.assignee_model,
      t.created_at, t.started_at, t.updated_at, t.closed_at, t.closed_by, t.closed_model, t.delivery_pull_request,
      ${DELIVERY_COMMIT} AS delivery_commit, t.delivery_merge_commit, ${DELIVERY_STAGE} AS delivery_stage,
      t.merged_at, t.live_at`;
    const { results } = await this.#db
      .prepare(
        `SELECT ${columns} FROM json_each(?1) wanted CROSS JOIN tasks t INDEXED BY tasks_by_area_status
           ON t.area_id = wanted.value WHERE t.status IN ('in_progress', 'blocked')
         UNION ALL
         SELECT ${columns} FROM json_each(?1) wanted CROSS JOIN tasks t INDEXED BY tasks_by_area_closed
           ON t.area_id = wanted.value WHERE t.closed_at >= ?2`,
      )
      .bind(JSON.stringify([...new Set(areaIds)]), instant(closedSince, 'closedSince'))
      .all<WorkRow>();
    return results.map(toWork);
  }

  /**
   * The wins between ?2 and ?3: the tasks not closed whose choice a person
   * answered then, through the (area_id, status) index, and the tasks
   * closed from ?4 on that shipped then, were answered then, or are epics or
   * approvals closed as done then, through the (area_id, closed_at) one.
   * Beside them, whether any change shipped before ?2, which stops at the
   * first such task the stage index holds. Then, for the epics, their
   * children closed as done through the parent index.
   */
  async listWins(
    areaIds: readonly AreaId[],
    from: string,
    to: string,
    closedSince: string,
    resultDays: readonly { readonly from: string; readonly to: string }[],
  ): Promise<WinsRead> {
    if (areaIds.length === 0) return { items: [], shippedBefore: false };
    if (!areaIds.every((id) => typeof id === 'string')) invalid('areaIds must be Area IDs');
    const columns = `t.id, t.area_id, t.type, t.title, t.status, t.resolution, t.closed_at, t.closed_by,
      t.closed_model, t.choice, t.delivery_pull_request, ${DELIVERY_COMMIT} AS delivery_commit,
      t.delivery_merge_commit, ${DELIVERY_STAGE} AS delivery_stage, t.merged_at, t.live_at`;
    const winColumns = `${columns}, NULL AS close_reason, NULL AS close_link, NULL AS close_test`;
    const answered = `(t.choice IS NOT NULL AND json_extract(t.choice, '$.at') >= ?2 AND json_extract(t.choice, '$.at') < ?3)`;
    const shipped = 'coalesce(t.merged_at, t.live_at)';
    const completed = "t.closed_at >= ?2 AND t.closed_at < ?3 AND t.resolution = 'done'";
    const projectArea = `CASE WHEN t.type = 'epic' AND ${completed} THEN (
      SELECT a.key FROM projects p CROSS JOIN areas a ON a.id = t.area_id WHERE p.root_task_id = t.id
    ) END`;
    const areaScope = JSON.stringify([...new Set(areaIds)]);
    const args: Bindable[] = [areaScope, instant(from, 'from'), instant(to, 'to'), instant(closedSince, 'closedSince')];
    const whitespace = 'char(9, 10, 11, 12, 13, 32)';
    const claudeSuffix = `ltrim(substr(lower(t.closed_by), 7), ${whitespace})`;
    const [found, before, agentResults] = await this.#db.batch<WinRow | { shipped_before: number }>([
      this.#db
        .prepare(
          `SELECT ${winColumns}, NULL AS project_area_key
           FROM json_each(?1) wanted CROSS JOIN tasks t INDEXED BY tasks_by_area_status
             ON t.area_id = wanted.value WHERE t.status IN ${NOT_CLOSED} AND ${answered}
           UNION ALL
           SELECT ${winColumns}, ${projectArea} AS project_area_key
           FROM json_each(?1) wanted CROSS JOIN tasks t INDEXED BY tasks_by_area_closed
             ON t.area_id = wanted.value WHERE t.closed_at >= ?4 AND (${answered}
               OR (${shipped} >= ?2 AND ${shipped} < ?3)
               OR (${completed} AND t.type IN ('epic', 'gate')))`,
        )
        .bind(...args),
      this.#db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM json_each(?1) wanted CROSS JOIN tasks t INDEXED BY tasks_by_area_stage
             ON t.area_id = wanted.value WHERE t.delivery_stage IN ('merged', 'live') AND ${shipped} < ?2) AS shipped_before`,
        )
        .bind(args[0]!, args[1]!),
      // Rank IDs with the close index before reading notes or check commands.
      // Prefixes cover current actors; the bare-name patterns include imported agents.
      this.#db
        .prepare(
          `WITH ranked AS MATERIALIZED (
             SELECT t.id, row_number() OVER (PARTITION BY day.key ORDER BY t.closed_at DESC, t.id) AS rank
             FROM json_each(?2) day CROSS JOIN json_each(?1) scope
             CROSS JOIN tasks t INDEXED BY tasks_by_area_closed ON t.area_id = scope.value
             WHERE t.closed_at >= json_extract(day.value, '$.from')
               AND t.closed_at < json_extract(day.value, '$.to')
               AND t.status = 'closed' AND t.resolution = 'done' AND t.type NOT IN ('epic', 'gate', 'decision')
               AND t.choice IS NULL AND t.merged_at IS NULL AND t.live_at IS NULL
               AND (t.closed_by GLOB 'agent:?*' OR t.closed_by GLOB 'service:?*'
                 OR lower(t.closed_by) IN ('claude', 'codex', '/root', 'lead', 'beads')
                 OR lower(t.closed_by) GLOB 'codex[/-]*'
                 OR lower(t.closed_by) GLOB 'lane-?*'
                 OR lower(t.closed_by) GLOB 'claude[/-]*'
                 OR (substr(lower(t.closed_by), 1, 6) = 'claude'
                   AND instr(${whitespace}, substr(t.closed_by, 7, 1)) > 0
                   AND (${claudeSuffix} = 'code' OR EXISTS (
                     SELECT 1 FROM json_each('["opus", "sonnet", "haiku", "fable"]') family
                     WHERE substr(${claudeSuffix}, 1, length(family.value)) = family.value
                       AND substr(${claudeSuffix}, length(family.value) + 1, 1) NOT GLOB '[a-z0-9_]'
                   ))))
               AND (t.close_link IS NOT NULL OR json_extract(t.close_test, '$.result') = 'passed')
           )
           SELECT ${columns}, t.close_reason, t.close_link, t.close_test, NULL AS project_area_key
           FROM ranked CROSS JOIN tasks t ON t.id = ranked.id WHERE ranked.rank <= ?3`,
        )
        .bind(areaScope, JSON.stringify(resultDays), RESULT_CANDIDATES_PER_DAY),
    ]);
    const rows = found!.results as WinRow[];
    const epics = rows.filter((row) => row.type === 'epic' && row.resolution === 'done').map((row) => row.id);
    const done = new Map<string, number>();
    if (epics.length > 0) {
      const { results } = await this.#db
        .prepare(
          `SELECT t.parent_id AS epic, count(*) AS done FROM ${among('?1')} CROSS JOIN tasks t INDEXED BY tasks_by_parent
             ON t.parent_id = wanted.id WHERE t.status = 'closed' AND t.resolution = 'done' GROUP BY t.parent_id`,
        )
        .bind(JSON.stringify(epics))
        .all<{ epic: string; done: number }>();
      for (const row of results) done.set(row.epic, row.done);
    }
    const shippedBefore = (before!.results[0] as { shipped_before: number } | undefined)?.shipped_before === 1;
    return {
      items: [...rows, ...(agentResults!.results as WinRow[])].map((row) => toWin(row, done.get(row.id) ?? 0)),
      shippedBefore,
    };
  }

  /**
   * What a burn-down from ?2 counts: when each task not closed was created,
   * through the (area_id, status) index, and when each task closed from ?2
   * on was created and closed, and how, through the (area_id, closed_at) one.
   * A gate that is part of a task counts as that task does, so it is left
   * out. Beside them, whether any task closed before ?2, which stops at the
   * first the closed index holds.
   */
  async listBurndown(areaIds: readonly AreaId[], from: string): Promise<BurndownRead> {
    if (areaIds.length === 0) return { items: [], closedBefore: false };
    if (!areaIds.every((id) => typeof id === 'string')) invalid('areaIds must be Area IDs');
    const args: Bindable[] = [JSON.stringify([...new Set(areaIds)]), instant(from, 'from')];
    type Row = { created_at: string; closed_at: string | null; resolution: TaskResolution | null };
    const [found, before] = await this.#db.batch<Row | { closed_before: number }>([
      this.#db
        .prepare(
          `SELECT t.created_at, NULL AS closed_at, NULL AS resolution
             FROM json_each(?1) wanted CROSS JOIN tasks t INDEXED BY tasks_by_area_status
             ON t.area_id = wanted.value WHERE t.status IN ${NOT_CLOSED} AND ${standsAlone('t')}
           UNION ALL
           SELECT t.created_at, t.closed_at, t.resolution
             FROM json_each(?1) wanted CROSS JOIN tasks t INDEXED BY tasks_by_area_closed
             ON t.area_id = wanted.value WHERE t.closed_at >= ?2 AND ${standsAlone('t')}`,
        )
        .bind(...args),
      this.#db
        .prepare(
          `SELECT EXISTS (SELECT 1 FROM json_each(?1) wanted CROSS JOIN tasks t INDEXED BY tasks_by_area_closed
             ON t.area_id = wanted.value WHERE t.closed_at < ?2) AS closed_before`,
        )
        .bind(...args),
    ]);
    return {
      items: (found!.results as Row[]).map((row) => ({
        createdAt: row.created_at,
        closedAt: row.closed_at,
        resolution: row.resolution,
      })),
      closedBefore: (before!.results[0] as { closed_before: number } | undefined)?.closed_before === 1,
    };
  }

  /** The open tasks one holder holds, through the assignee index: one entry
   * per task held, and its last activity from task_events_by_actor. */
  async listHeld(assignee: string): Promise<HeldTask[]> {
    if (typeof assignee !== 'string' || assignee === '') invalid('assignee must be a name');
    const { results } = await this.#db
      .prepare(
        `SELECT t.id, t.area_id, t.title, t.priority, t.assignee_for, t.work, ${LAST_ACTIVITY} AS last_activity_at,
           ${PAUSE_REQUESTED} AS pause_requested
         FROM tasks t INDEXED BY tasks_by_assignee WHERE t.assignee = ?1 AND t.status <> 'closed' ${ORDER}`,
      )
      .bind(assignee)
      .all<HeldRow>();
    return results.map(toHeld);
  }

  async findTasks(areaId: AreaId, taskIds: readonly string[]): Promise<string[]> {
    const { results } = await this.#db
      .prepare(
        `SELECT t.id FROM ${among('?2')} CROSS JOIN tasks t ON t.id = wanted.id WHERE t.area_id = ?1 ORDER BY t.id`,
      )
      .bind(areaId, JSON.stringify(taskIds))
      .all<{ id: string }>();
    return results.map((row) => row.id);
  }

  async listUnder(areaId: AreaId, taskIds: readonly string[], limit: number): Promise<Task[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > TASK_LIMITS.page)
      invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
    if (taskIds.length === 0) return [];
    // UNION ends a parent loop an import could leave; the LIMIT stops the walk itself.
    const { results } = await this.#db
      .prepare(
        `WITH RECURSIVE under(id) AS (
           SELECT c.id FROM ${among('?2')} CROSS JOIN tasks c INDEXED BY tasks_by_parent ON c.parent_id = wanted.id
           WHERE c.area_id = ?1
           UNION
           SELECT c.id FROM under CROSS JOIN tasks c INDEXED BY tasks_by_parent ON c.parent_id = under.id
           LIMIT ?3
         )
         SELECT id FROM under`,
      )
      .bind(areaId, JSON.stringify(taskIds), limit)
      .all<{ id: string }>();
    return (
      await this.taskRows(
        areaId,
        results.map((row) => row.id),
      )
    ).map(toTask);
  }

  async formerIds(taskIds: readonly string[]): Promise<FormerId[]> {
    if (taskIds.length === 0) return [];
    if (taskIds.length > TASK_LIMITS.page) invalid(`taskIds must be at most ${TASK_LIMITS.page} task ids`);
    const { results } = await this.#db
      .prepare(
        `SELECT a.alias AS former_id, t.id AS task_id, t.area_id FROM ${among('?1')}
         CROSS JOIN task_aliases a ON a.alias = wanted.id JOIN tasks t ON t.id = a.task_id ORDER BY a.alias`,
      )
      .bind(JSON.stringify(taskIds))
      .all<{ former_id: string; task_id: string; area_id: AreaId }>();
    return results.map((row) => ({ formerId: row.former_id, taskId: row.task_id, areaId: row.area_id }));
  }

  /** A board's tasks: the open ones in full and the closed ones from a date,
   * as two statements in one round trip, most urgent first. A search answers
   * every match, best first. */
  async listBoard(areaId: AreaId | null, query: BoardQuery): Promise<readonly Task[]> {
    if (isSearch(query)) return (await this.searchTasks(areaId, { ...query, limit: null, offset: 0 })).tasks;
    const scope: Scope = areaId === null ? 'every' : 'area';
    const now = this.#now();
    const statements: Statement[] = [];
    const add = (statuses: readonly string[], closedSince: string | null | undefined, stage?: StageRead) => {
      const statement = new Query(areaId, now);
      let index: ClosedIndex | null = null;
      if (closedSince === undefined && stage === undefined) statement.where.push(`t.status IN ${statusList(statuses)}`);
      // Only a closed task has a closed_at or a stage (the schema checks it), so either reads closed tasks alone.
      if (typeof closedSince === 'string') {
        index = 'tasks_by_area_closed';
        statement.where.push(`t.closed_at >= ${statement.param(instant(closedSince, 'closedSince'))}`);
      } else if (closedSince === null) {
        if (stage === undefined) index = 'tasks_by_area_closed';
        statement.where.push('t.closed_at IS NOT NULL');
      }
      if (stage !== undefined) {
        index ??= stage.index;
        statement.where.push(stage.where);
      }
      if (query.parentId !== undefined && index !== null) {
        index = 'tasks_closed_by_parent';
        if (closedSince === undefined) statement.where.push('t.closed_at IS NOT NULL');
      }
      filter(statement, query);
      const sql = `${tasksIn(scope, index, query.withoutExternalLinks !== true)}${statement.where.map((clause) => ` AND ${clause}`).join('')}`;
      // An every-Area statement never reads ?1, which is null; READY always reads ?2.
      statements.push(this.#db.prepare(sql).bind(...statement.args));
    };
    if ((query.statuses as readonly string[]).includes('closed'))
      invalid('a board reads closed tasks through closedSince');
    if (query.stages !== undefined) {
      // No open task has a stage, and no closed task is ready.
      const reads = stageReads(query.stages);
      if (query.ready !== true) for (const stage of reads) add([], query.closedSince, stage);
    } else {
      if (query.statuses.length > 0) add(query.statuses, undefined);
      if (query.closedSince !== undefined && query.ready !== true) add([], query.closedSince);
    }
    if (statements.length === 0) return [];
    const results = await this.#db.batch<TaskRow>(statements);
    return results.flatMap((result) => result.results.map(toTask)).sort(byUrgency);
  }

  /** Count and order the matching IDs before reading their details. Even an empty page returns the total. */
  async readyTaskPage(
    areaScope: AreaId | readonly AreaId[] | null,
    query: ReadyTaskPageQuery,
  ): Promise<{ tasks: Task[]; total: number }> {
    if (isSearch(query)) return this.searchTasks(areaScope, { ...query, ready: true, statuses: ['open'] });
    checkPage(query.limit, query.offset);
    if (Array.isArray(areaScope) && areaScope.length === 0) return { tasks: [], total: 0 };
    const scope: Scope = areaScope === null ? 'every' : typeof areaScope === 'string' ? 'area' : 'selected';
    const statement = new Query(
      areaScope === null || typeof areaScope === 'string' ? areaScope : JSON.stringify(areaScope),
      this.#now(),
    );
    // A workspace-wide read keeps ancestor blocking across Areas. Older imports can cross Areas here.
    const blocked =
      scope === 'selected'
        ? `wanted AS (SELECT id FROM tasks WHERE ${inScope('area_id', scope)} AND status = 'open'),
           ${blockedAmong('wanted', undefined, scope)}`
        : blockedIn(scope);
    filter(statement, { ...query, ready: true });
    const limit = statement.param(query.limit);
    const offset = statement.param(query.offset);
    const { results } = await this.#db
      .prepare(
        `WITH RECURSIVE ${blocked},
         matched AS MATERIALIZED (
           SELECT t.id, t.priority, t.created_at,
             CASE WHEN t.assignee IS NULL AND t.type IN (${NEXT_TYPES})
               AND EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = t.id AND l.label = '${NEXT_LABEL}')
               AND NOT EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = t.id AND l.label = 'human')
             THEN 1 ELSE 0 END AS next_work
           FROM tasks t LEFT JOIN tasks p ON p.id = t.parent_id
           WHERE ${inScope('t.area_id', scope)} AND ${statement.where.join(' AND ')}
         ), page AS MATERIALIZED (
           SELECT * FROM matched ORDER BY next_work DESC, priority, created_at, id LIMIT ${limit} OFFSET ${offset}
         ), counts AS (SELECT count(*) AS total FROM matched)
         SELECT counts.total, t.*, 1 AS ready, ${TASK_FACTS}, ${EXTERNAL_LINKS} AS external_links_json
         FROM counts LEFT JOIN page ON 1 LEFT JOIN tasks t ON t.id = page.id
         ORDER BY page.next_work DESC, page.priority, page.created_at, page.id`,
      )
      .bind(...statement.args)
      .all<(TaskRow & { total: number }) | { id: null; total: number }>();
    return { tasks: results.flatMap((row) => (row.id === null ? [] : [toTask(row)])), total: results[0]?.total ?? 0 };
  }

  /**
   * The tasks that hold every word of a search, best match first, then most
   * urgent, then oldest. The index finds the matches (search.ts); each is
   * then filtered on its own row, and only the page's tasks are read in full.
   */
  async searchTasks(
    areaScope: AreaId | readonly AreaId[] | null,
    query: SearchQuery,
  ): Promise<{ tasks: Task[]; total: number }> {
    const nothing = { tasks: [], total: 0 };
    if (query.limit !== null) checkPage(query.limit, query.offset);
    if (!query.words.every((word) => typeof word === 'string' && word.trim() !== ''))
      invalid('words must be non-empty text');
    if ((query.statuses as readonly string[]).includes('closed'))
      invalid('a search reads closed tasks through closedSince');
    if (Array.isArray(areaScope) && areaScope.length === 0) return nothing;
    const scope: Scope = areaScope === null ? 'every' : typeof areaScope === 'string' ? 'area' : 'selected';
    const now = this.#now();
    const statement = new Query(
      areaScope === null || typeof areaScope === 'string' ? areaScope : JSON.stringify(areaScope),
      now,
    );
    // The scope words narrow what the index answers; these clauses decide it, on each task's own row.
    const scopes: string[] = [];
    const states: string[] = [];
    if (query.stages === undefined && query.statuses.length > 0) {
      scopes.push(OPEN_SCOPE);
      states.push(`t.status IN ${statusList(query.statuses)}`);
    }
    // No closed task is ready.
    if ((query.closedSince !== undefined || query.stages !== undefined) && query.ready !== true) {
      const since = typeof query.closedSince === 'string' ? instant(query.closedSince, 'closedSince') : null;
      const closed = [since === null ? 't.closed_at IS NOT NULL' : `t.closed_at >= ${statement.param(since)}`];
      if (query.stages !== undefined)
        closed.push(
          `(${stageReads(query.stages)
            .map(({ where }) => where)
            .join(' OR ')})`,
        );
      scopes.push(...closedScopes(since, now));
      states.push(`(${closed.join(' AND ')})`);
    }
    const searches = searchQueries(query.words, scopes);
    if (states.length === 0 || searches === null) return nothing;
    const params = searches.map((search) => statement.param(search));
    const found = foundBy(params, scope === 'every' ? null : inScope('id', scope));
    statement.where.push(`(${states.join(' OR ')})`);
    if (query.standalone === true) statement.where.push(standsAlone('t'));
    filter(statement, query);
    const limit = statement.param(query.limit ?? -1);
    const offset = statement.param(query.offset);
    // A filter by readiness needs to know which matches are blocked; otherwise only the page's tasks show it.
    const wanted =
      query.ready === undefined
        ? 'SELECT id FROM page'
        : 'SELECT t.id FROM found CROSS JOIN tasks t ON t.rowid = found.doc';
    const { results } = await this.#db
      .prepare(
        `WITH RECURSIVE ${found},
         wanted(id) AS (${wanted}),
         ${blockedAmong('wanted', undefined, scope)},
         matched AS MATERIALIZED (
           SELECT t.id, t.priority, t.created_at, found.place
           FROM found CROSS JOIN tasks t ON t.rowid = found.doc LEFT JOIN tasks p ON p.id = t.parent_id
           WHERE ${inScope('t.area_id', scope)} AND ${statement.where.join(' AND ')}
         ), page AS MATERIALIZED (
           SELECT * FROM matched ORDER BY place, priority, created_at, id LIMIT ${limit} OFFSET ${offset}
         ), counts AS (SELECT count(*) AS total FROM matched)
         SELECT counts.total, ${listColumns(query.withoutExternalLinks !== true)}
         FROM counts LEFT JOIN page ON 1 LEFT JOIN tasks t ON t.id = page.id LEFT JOIN tasks p ON p.id = t.parent_id
         ORDER BY page.place, page.priority, page.created_at, page.id`,
      )
      .bind(...statement.args)
      .all<(TaskRow & { total: number }) | { id: null; total: number }>();
    return { tasks: results.flatMap((row) => (row.id === null ? [] : [toTask(row)])), total: results[0]?.total ?? 0 };
  }

  async listLabelled(areaId: AreaId, query: LabelQuery): Promise<LabelPage> {
    if (!Number.isInteger(query.limit) || query.limit < 1 || query.limit > TASK_LIMITS.page) {
      invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
    }
    if (typeof query.label !== 'string' || query.label.length < 1 || query.label.length > TASK_LIMITS.label) {
      invalid(`label must be text of 1 to ${TASK_LIMITS.label} characters`);
    }
    if (query.after !== undefined && typeof query.after !== 'string') invalid('after must be a task id');
    const { results } = await this.#db
      .prepare(LABELLED)
      .bind(areaId, this.#now(), query.label, query.after ?? '', query.limit + 1)
      .all<TaskRow>();
    const page = results.slice(0, query.limit);
    return {
      tasks: page.map(toTask),
      next: results.length > query.limit ? (page.at(-1)?.id ?? null) : null,
    };
  }

  async listExternalLinks(taskIds: readonly string[], kind?: ExternalLinkKind): Promise<TaskExternalLinks[]> {
    if (taskIds.length === 0) return [];
    const { results } = await this.#db
      .prepare(
        `SELECT x.task_id, json_group_array(json_object('url', x.url, 'title', x.title, 'kind', x.kind)) AS links
         FROM ${among('?1')} CROSS JOIN task_external_links x ON x.task_id = wanted.id
         WHERE ?2 IS NULL OR x.kind = ?2
         GROUP BY x.task_id ORDER BY x.task_id`,
      )
      .bind(JSON.stringify(taskIds), kind ?? null)
      .all<{ task_id: string; links: string }>();
    return results.map((row) => ({ taskId: row.task_id, externalLinks: externalLinks(row.links) }));
  }

  async listFields(areaId: AreaId): Promise<CustomField[]> {
    const { results } = await this.#db
      .prepare('SELECT * FROM custom_fields WHERE area_id = ?1 ORDER BY created_at, key')
      .bind(areaId)
      .all<FieldRow>();
    return results.map(toField);
  }

  async listEpics(areaId: AreaId): Promise<EpicProgress[]> {
    const { results } = await this.#db
      .prepare(
        `SELECT t.id, t.title, t.status, t.priority, count(c.id) AS children,
           coalesce(sum(c.status = 'closed'), 0) AS closed_children,
           EXISTS (SELECT 1 FROM projects p WHERE p.root_task_id = t.id) AS bounded_project
         FROM tasks t LEFT JOIN tasks c ON c.parent_id = t.id
         WHERE t.area_id = ?1 AND t.status IN ${NOT_CLOSED} AND t.type = 'epic'
         GROUP BY t.id ORDER BY t.priority, t.created_at, t.id`,
      )
      .bind(areaId)
      .all<EpicRow & { bounded_project: number }>();
    const ids = results.filter(({ bounded_project }) => bounded_project === 1).map(({ id }) => id);
    if (ids.length === 0) return results.map(toEpic);
    const progress = await this.#progressUnder(areaId, ids);
    return results.map((row) => {
      const projectProgress = progress.get(row.id);
      return projectProgress === undefined ? toEpic(row) : { ...toEpic(row), projectProgress };
    });
  }

  areaOverview(goals: Goals, areaId: AreaId, query: AreaOverviewQuery) {
    this.#checkProjectPageSize(query.limit);
    return readAreaOverview(this.#db, goals, (area, epics) => this.#progressUnder(area, epics), areaId, query);
  }

  home(goals: Goals, areaIds: readonly AreaId[], reader: string | null): Promise<HomeRead> {
    return readHome(
      this.#db,
      goals,
      areaIds,
      reader,
      this.#now(),
      readyIf(undefined, true),
      (areaId, taskId) => this.decisionImpact(areaId, taskId, { limit: 3, answered: false }),
      (epicIds) => this.#progressUnder(areaIds, epicIds),
    );
  }

  async goalPlacement(areaId: AreaId, taskId: string): Promise<GoalId | null> {
    const row = await this.#db
      .prepare(
        'SELECT g.goal_id FROM goal_placements g JOIN tasks t ON t.id = g.root_task_id WHERE g.root_task_id = ?2 AND t.area_id = ?1',
      )
      .bind(areaId, taskId)
      .first<{ goal_id: GoalId }>();
    return row?.goal_id ?? null;
  }

  async projectProgress(areaId: AreaId, epicId: string): Promise<ProjectProgress | null> {
    return (await this.#progressUnder(areaId, [epicId])).get(epicId) ?? null;
  }

  async #progressUnder(
    areaId: AreaId | readonly AreaId[],
    epicIds: readonly string[],
    phases: readonly string[] = [],
  ): Promise<ReadonlyMap<string, ProjectProgress>> {
    // A task has one parent, so a loop under an epic must return to that epic. Stop at that edge.
    // Split a Project into disjoint groups so its phase totals do not need another traversal.
    const group = phases.length
      ? 'CASE WHEN phase_id IN (SELECT value FROM json_each(?3)) THEN phase_id ELSE epic_id END'
      : 'epic_id';
    const { results } = await this.#db
      .prepare(
        `WITH RECURSIVE subtree(epic_id, area_id, phase_id, id, type, status, resolution, dependency_blocked) AS (
           SELECT root.id, root.area_id, NULL, root.id, root.type, root.status, root.resolution,
             CASE WHEN root.status = 'closed' THEN 0 WHEN root.parent_id IS NULL THEN EXISTS (
               SELECT 1 FROM task_edges e CROSS JOIN tasks blocker ON blocker.id = e.depends_on_id
               WHERE e.task_id = root.id AND ${openBlocker()}
             ) ELSE EXISTS (
               WITH RECURSIVE ancestors(id, parent_id) AS (
                 SELECT root.id, root.parent_id
                 UNION
                 SELECT p.id, p.parent_id FROM ancestors CROSS JOIN tasks p ON p.id = ancestors.parent_id
                 WHERE p.status <> 'closed'
               )
               SELECT 1 FROM ancestors CROSS JOIN task_edges e ON e.task_id = ancestors.id
               CROSS JOIN tasks blocker ON blocker.id = e.depends_on_id WHERE ${openBlocker()}
             ) END
           FROM ${among('?2')} CROSS JOIN tasks root ON root.id = wanted.id
           WHERE root.area_id IN (SELECT value FROM json_each(?1)) AND root.type = 'epic'
           UNION ALL
           SELECT subtree.epic_id, subtree.area_id, coalesce(subtree.phase_id, child.id), child.id, child.type, child.status, child.resolution,
             CASE WHEN child.status = 'closed' THEN 0 WHEN subtree.dependency_blocked THEN 1 ELSE EXISTS (
                 SELECT 1 FROM task_edges e CROSS JOIN tasks blocker ON blocker.id = e.depends_on_id
                 WHERE e.task_id = child.id AND ${openBlocker()}
               ) END
           FROM subtree CROSS JOIN tasks child INDEXED BY tasks_by_parent ON child.parent_id = subtree.id
           WHERE child.area_id = subtree.area_id AND child.id <> subtree.epic_id
         ), work AS (
           -- Each delivery task falls into exactly one kind, the first that fits; other tasks have none.
           SELECT ${group} AS group_id, CASE
             WHEN type NOT IN (${PROVED_TASK_TYPES}) THEN NULL
             WHEN status = 'closed' THEN CASE WHEN resolution = 'done' THEN 'done' ELSE 'retired' END
             WHEN status = 'deferred' THEN 'parked'
             -- A request part of the task waits for a person, so the task does too.
             WHEN ${hasOpenRequest('subtree.id')} THEN 'waiting'
             -- Waiting for you's rule (waitsOnPerson): an unanswered, ready task labelled human.
             -- Only its own blocks links hold it, so a held parent leaves it waiting.
             WHEN status = 'open'
               AND EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = subtree.id AND l.label = 'human')
               AND EXISTS (
                 SELECT 1 FROM tasks t WHERE t.id = subtree.id AND t.choice IS NULL
                   AND ${readyIf(undefined, true, '?4')}
               ) THEN 'waiting'
             WHEN status = 'blocked' OR dependency_blocked THEN 'blocked'
             WHEN status = 'in_progress' THEN 'inProgress'
             ELSE 'remaining'
           END AS kind
           FROM subtree
         )
         SELECT group_id AS epic_id, kind, count(*) AS tasks FROM work GROUP BY group_id, kind`,
      )
      .bind(
        JSON.stringify(typeof areaId === 'string' ? [areaId] : areaId),
        JSON.stringify(epicIds),
        JSON.stringify(phases),
        this.#now(),
      )
      .all<{ epic_id: string; kind: ProgressKind | null; tasks: number }>();
    const groups = new Map<string, Record<ProgressKind, number>>();
    for (const { epic_id, kind, tasks } of results) {
      let counts = groups.get(epic_id);
      if (counts === undefined) {
        counts = { done: 0, retired: 0, parked: 0, waiting: 0, blocked: 0, inProgress: 0, remaining: 0 };
        groups.set(epic_id, counts);
      }
      if (kind !== null) counts[kind] += tasks;
    }
    if (phases.length) {
      const root = groups.get(epicIds[0]!);
      if (!root) return new Map();
      for (const [id, phase] of groups) {
        if (id === epicIds[0]) continue;
        for (const kind of PROGRESS_KINDS) root[kind] += phase[kind];
      }
    }
    return new Map(
      [...groups].map(([id, { done, retired, parked, waiting, blocked, inProgress, remaining }]) => [
        id,
        {
          done,
          total: done + inProgress + waiting + blocked + remaining,
          retired,
          ...(inProgress ? { inProgress } : {}),
          ...(waiting ? { waiting } : {}),
          ...(blocked ? { blocked } : {}),
          ...(parked ? { parked } : {}),
        },
      ]),
    );
  }

  async listBoundedProjects(areaId: AreaId, query: ProjectListQuery): Promise<ProjectsPage> {
    this.#checkProjectPageSize(query.limit);
    const { results } = await this.#db
      .prepare(
        `SELECT root.id, root.title, root.status
         FROM tasks root INDEXED BY tasks_root_epics_by_area CROSS JOIN projects p ON p.root_task_id = root.id
         WHERE root.area_id = ?1 AND root.type = 'epic' AND root.parent_id IS NULL AND root.id > ?2
         ORDER BY root.id LIMIT ?3`,
      )
      .bind(areaId, query.cursor ?? '', query.limit + 1)
      .all<Pick<ProjectSummary, 'id' | 'title' | 'status'>>();
    const page = results.slice(0, query.limit);
    const progress =
      page.length === 0
        ? new Map<string, ProjectProgress>()
        : await this.#progressUnder(
            areaId,
            page.map(({ id }) => id),
          );
    return {
      projects: page.flatMap((root) => {
        const counts = progress.get(root.id);
        return counts === undefined ? [] : [{ ...root, areaId, progress: counts }];
      }),
      nextCursor: results.length > query.limit ? page.at(-1)!.id : null,
    };
  }

  async boundedProject(areaId: AreaId, projectId: ProjectId, query: ProjectQuery): Promise<ProjectPage | null> {
    this.#checkProjectPageSize(query.limit);
    const parent = query.parent ?? projectId;
    const initial = query.parent === undefined && query.cursor === undefined;
    const lastSeq = initial ? await this.latestChange() : undefined;
    const root = initial ? await this.#rootProject(areaId, projectId) : null;
    if (initial ? root === null : !(await this.#projectContains(areaId, projectId, parent))) return null;
    const position = childPosition(query.cursor);
    if (position.id && position.id.split('-')[0] !== projectId.split('-')[0])
      invalid('The cursor belongs to another Area. Restart paging this Project.');
    const { results } = await this.#db
      .prepare(
        `WITH active AS (
           SELECT id, closed_at FROM tasks INDEXED BY tasks_by_parent
           WHERE area_id = ?1 AND parent_id = ?2 AND closed_at IS NULL
             AND id > ?3 AND ?5 IS NULL
           ORDER BY id LIMIT ?4
         ), finished AS (
           SELECT id, closed_at ${CLOSED_CHILDREN}
             AND (?6 = 1 OR EXISTS (SELECT 1 FROM tasks WHERE parent_id = child.id AND area_id = ?1))
           ${CLOSED_ORDER}
         )
         SELECT child.id, child.closed_at, EXISTS (
           SELECT 1 FROM tasks next INDEXED BY tasks_by_parent
           WHERE next.parent_id = child.id AND next.area_id = ?1
         ) AS has_children
         FROM (SELECT * FROM active UNION ALL SELECT * FROM finished) child
         ORDER BY closed_at IS NOT NULL, closed_at DESC,
           CASE WHEN closed_at IS NULL THEN id END, id DESC LIMIT ?4`,
      )
      .bind(areaId, parent, position.id, query.limit + 1, position.closedAt, query.includeClosed === false ? 0 : 1)
      .all<{ id: string; closed_at: string | null; has_children: number }>();
    const page = results.slice(0, query.limit);
    const rows = await this.#projectTaskFacts(
      areaId,
      page.map(({ id }) => id),
    );
    const children = new Map(rows.map((task) => [task.id, task]));
    const phases = rows.filter(({ type }) => type === 'epic').map(({ id }) => id);
    const progress =
      root === null && phases.length === 0
        ? new Map<string, ProjectProgress>()
        : root === null
          ? await this.#progressUnder(areaId, phases)
          : await this.#progressUnder(areaId, [root.id], phases);
    const last = page.at(-1);
    const result = {
      children: page.flatMap(({ id, closed_at, has_children }) => {
        const task = children.get(id);
        return task === undefined
          ? []
          : [
              {
                ...task,
                ...(closed_at === null ? {} : { closedAt: closed_at }),
                hasChildren: has_children === 1,
                progress: progress.get(id) ?? null,
              },
            ];
      }),
      nextCursor: last && results.length > query.limit ? childCursor(last.id, last.closed_at) : null,
    };
    if (root === null) return result;
    const counts = progress.get(root.id);
    if (counts === undefined) return null;
    const { goalId, goalTitle, goalCriterion, ...task } = root;
    return {
      ...result,
      lastSeq,
      project: {
        ...task,
        areaId,
        // Retain the published boolean for clients that read the legacy outcome field.
        progress: task.acceptance ? { ...counts, needsVerification: false } : counts,
        goal:
          goalId === null || goalTitle === null
            ? null
            : {
                id: goalId,
                title: goalTitle,
                ...(goalCriterion === null ? {} : { criterion: JSON.parse(goalCriterion) as GoalCriterion }),
              },
      },
      ...(await this.#projectHeader(areaId, root.id)),
    };
  }

  async boundedProjectSummary(areaId: AreaId, projectId: ProjectId): Promise<ProjectSummary | null> {
    const root = await this.#rootProject(areaId, projectId);
    if (root === null) return null;
    const progress = await this.projectProgress(areaId, root.id);
    if (progress === null) return null;
    return { id: root.id, title: root.title, status: root.status, areaId, progress };
  }

  async #projectContains(areaId: AreaId, projectId: ProjectId, parent: string): Promise<boolean> {
    const present = await this.#db
      .prepare(
        `WITH RECURSIVE ancestors(id, parent_id) AS (
           SELECT id, parent_id FROM tasks WHERE area_id = ?1 AND id = ?3
           UNION
           SELECT t.id, t.parent_id FROM ancestors CROSS JOIN tasks t ON t.id = ancestors.parent_id
           WHERE t.area_id = ?1
         )
         SELECT 1 AS present FROM ancestors CROSS JOIN projects p ON p.root_task_id = ancestors.id
         WHERE p.root_task_id = ?2`,
      )
      .bind(areaId, projectId, parent)
      .first<{ present: number }>();
    return present !== null;
  }

  async #rootProject(areaId: AreaId, projectId: ProjectId) {
    return this.#db
      .prepare(
        `SELECT t.id, t.title, t.description, t.acceptance, t.status, g.id AS goalId, g.title AS goalTitle,
          CASE WHEN c.goal_id IS NOT NULL THEN json_object('measure', c.measure, 'population', c.population,
            'comparison', c.comparison, 'target', c.target, 'unit', c.unit) END AS goalCriterion
         FROM projects p CROSS JOIN tasks t ON t.id = p.root_task_id
         LEFT JOIN goal_placements placement ON placement.root_task_id = t.id
         LEFT JOIN goals g ON g.id = placement.goal_id AND g.area_id = t.area_id
         LEFT JOIN goal_criteria c ON c.goal_id = g.id AND c.criterion_version = g.criterion_version
         WHERE p.root_task_id = ?2 AND t.area_id = ?1`,
      )
      .bind(areaId, projectId)
      .first<
        Pick<ProjectDetail, 'id' | 'title' | 'description' | 'acceptance' | 'status'> & {
          goalId: GoalId | null;
          goalTitle: string | null;
          goalCriterion: string | null;
        }
      >();
  }

  async #projectHeader(areaId: AreaId, projectId: ProjectId) {
    const subtree = `WITH RECURSIVE subtree(id, status, title) AS (
      SELECT id, status, title FROM tasks WHERE id = ?3 AND area_id = ?1
      UNION ALL
      SELECT child.id, child.status, child.title FROM subtree CROSS JOIN tasks child INDEXED BY tasks_by_parent ON child.parent_id = subtree.id
      WHERE child.area_id = ?1 AND child.id <> ?3
    )`;
    const decisionPreview = 12;
    const activityPreview = 20;
    const pending = this.#db
      .prepare(
        `${subtree}
          , candidates(id) AS (
            SELECT id FROM subtree WHERE status IN ('open', 'in_progress', 'blocked')
            UNION
            SELECT edge.depends_on_id FROM subtree CROSS JOIN task_edges edge ON edge.task_id = subtree.id
            WHERE subtree.status <> 'closed' AND edge.type = 'blocks'
          )
          , requests(id) AS (
            SELECT t.id FROM candidates CROSS JOIN tasks t ON t.id = candidates.id
            WHERE t.area_id = ?1 AND t.status IN ('open', 'in_progress', 'blocked')
              AND (t.type = 'gate' OR EXISTS (
                SELECT 1 FROM task_labels l WHERE l.task_id = t.id AND l.label = 'human'
              ))
          ), ${blockedAmong('requests wanted')}
          SELECT ${PROJECT_TASK_COLUMNS}, t.steps IS NOT NULL AS has_steps, json_extract(t.choices, '$.question') AS question, (
            SELECT waiting.title
            FROM task_edges edge INDEXED BY task_edges_by_dependency
            CROSS JOIN tasks waiting ON waiting.id = edge.task_id
            WHERE edge.depends_on_id = t.id AND edge.type = 'blocks'
              AND waiting.area_id = ?1 AND waiting.type IN (${PROVED_TASK_TYPES})
              AND waiting.status IN ('open', 'in_progress', 'blocked') AND waiting.id IN (SELECT id FROM subtree)
            ORDER BY edge.task_id LIMIT 1
          ) AS blocks
          FROM requests CROSS JOIN tasks t ON t.id = requests.id LEFT JOIN tasks p ON p.id = t.parent_id
          ${ORDER}`,
      )
      .bind(areaId, this.#now(), projectId)
      .all<ProjectTaskRow & { blocks: string | null; question: string | null; has_steps: number }>();
    const activity = this.#db
      .prepare(
        `${subtree}
         SELECT t.id AS taskId, t.title, e.actor, e.kind AS action, e.at, e.seq,
           json_extract(e.changes, '$.close.resolution') AS resolution,
           (json_extract(e.changes, '$.status') IS 'in_progress'
             AND (json_extract(e.changes, '$.startedAt') IS NOT NULL
               OR json_extract(e.changes, '$.assignee') IS e.actor)) AS claimed,
           json_extract(e.changes, '$.choice.option') AS choice_option,
           json_extract(e.changes, '$.choice.label') AS choice_label,
           json_extract(e.changes, '$.choice.by') AS choice_by
         FROM subtree t
         CROSS JOIN task_events e INDEXED BY task_events_by_task ON e.task_id = t.id AND e.seq >= coalesce((
           SELECT recent.seq FROM task_events recent INDEXED BY task_events_by_task
           WHERE recent.task_id = t.id AND recent.area_id = ?1
           ORDER BY recent.seq DESC LIMIT 1 OFFSET ?4 - 1
         ), 0)
         WHERE e.area_id = ?1 ORDER BY e.seq DESC LIMIT ?4`,
      )
      .bind(areaId, null, projectId, activityPreview)
      .all<
        Omit<ProjectActivity, 'choice' | 'resolution' | 'claimed'> & {
          resolution: string | null;
          claimed: number;
          choice_option: string | null;
          choice_label: string | null;
          choice_by: string | null;
        }
      >();
    const [candidates, changes] = await Promise.all([pending, activity]);
    const decisions = candidates.results.filter(({ blocks: _blocks, ...row }) => projectTaskFacts(row).awaitingHuman);
    return {
      decisions: decisions.slice(0, decisionPreview).map(({ id, title, type, blocks, question, has_steps }) => ({
        id,
        title,
        ...(type === 'decision'
          ? {}
          : { kind: type === 'gate' && has_steps === 0 ? ('approval' as const) : ('request' as const) }),
        ...(typeof question === 'string' && question.trim() ? { question } : {}),
        ...(blocks === null ? {} : { blocks }),
      })),
      decisionCount: decisions.length,
      changes: changes.results.map(({ choice_option, choice_label, choice_by, resolution, claimed, ...event }) => ({
        ...event,
        ...(isTaskResolution(resolution) ? { resolution } : {}),
        ...(claimed === 1 ? { claimed: true } : {}),
        choice:
          typeof choice_option === 'string' && typeof choice_label === 'string' && typeof choice_by === 'string'
            ? { option: choice_option, label: choice_label, by: choice_by }
            : null,
      })),
    };
  }

  #checkProjectPageSize(limit: number): void {
    if (!Number.isInteger(limit) || limit < 1 || limit > TASK_LIMITS.page)
      invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
  }

  async nextDeferralAfter(time: string): Promise<string | null> {
    // The partial index tasks_by_defer_until answers the first from one entry, and review_times_by_at the second.
    // A request set aside comes back at its time, or at its due date when that comes first; the third reads only
    // the times still ahead, since a save clears the past ones.
    const row = await this.#db
      .prepare(
        `SELECT min(next) AS next FROM (
           SELECT min(defer_until) AS next FROM tasks WHERE defer_until > ?1
           UNION ALL SELECT min(at) FROM review_times WHERE at > ?1
           UNION ALL SELECT min(t.due_at) FROM review_times r JOIN tasks t ON t.id = r.task_id
             WHERE r.at > ?1 AND t.due_at > ?1 AND t.due_at < r.at
         )`,
      )
      .bind(instant(time, 'time'))
      .first<{ next: string | null }>();
    return row?.next ?? null;
  }

  /** The earliest date a parked task waits for, past or ahead; null when none waits for one. */
  async nextParkReturn(): Promise<string | null> {
    const row = await this.#db
      .prepare(`SELECT min(t.defer_until) AS next ${PARKED_WITH_DATE}`)
      .first<{ next: string | null }>();
    return row?.next ?? null;
  }

  /** Up to `limit` parked tasks whose date is at or before `time`, earliest date first. */
  async dueParks(time: string, limit: number): Promise<readonly DuePark[]> {
    const { results } = await this.#db
      .prepare(
        `SELECT t.area_id AS areaId, t.id, t.version, t.defer_until AS deferUntil ${PARKED_WITH_DATE}
           AND t.defer_until <= ?1
         ORDER BY t.defer_until, t.id LIMIT ?2`,
      )
      .bind(instant(time, 'time'), limit)
      .all<DuePark>();
    return results;
  }

  /** The earliest end a place in Next names, past or ahead; null when none names one. */
  async nextNextEnd(): Promise<string | null> {
    const row = await this.#db
      .prepare(`SELECT min(${NEXT_UNTIL}) AS next ${NEXT_WITH_END}`)
      .first<{ next: string | null }>();
    return row?.next ?? null;
  }

  /** Up to `limit` tasks whose place in Next ended at or before `time`, earliest end first. */
  async dueNextEnds(time: string, limit: number): Promise<readonly DueNextEnd[]> {
    const { results } = await this.#db
      .prepare(
        `SELECT t.area_id AS areaId, t.id, t.version, ${NEXT_UNTIL} AS until,
           json_extract(t.metadata, '$.${NEXT_METADATA}.source') AS source ${NEXT_WITH_END}
           AND ${NEXT_UNTIL} <= ?1
         ORDER BY until, t.id LIMIT ?2`,
      )
      .bind(instant(time, 'time'), limit)
      .all<DueNextEnd>();
    return results;
  }

  async listComments(areaId: AreaId, taskId: string): Promise<TaskComment[]> {
    const { results } = await this.#db
      .prepare(
        `SELECT m.* FROM task_comments m
         WHERE m.task_id = ?2 AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = ?2 AND t.area_id = ?1)
         ORDER BY m.created_at, m.id`,
      )
      .bind(areaId, taskId)
      .all<CommentRow>();
    return results.map(toComment);
  }

  /**
   * The task's parent, its newest pinned comments and its most recently
   * closed other children, each list with its total, in one statement. Each
   * list and count reads its own index entries (task_comments_pinned,
   * tasks_closed_by_parent), so the parent's other comments and open
   * children are never read.
   */
  async parentContext(areaId: AreaId, taskId: string): Promise<ParentContext | null> {
    const pinnedFrom = `FROM task_comments m INDEXED BY task_comments_pinned WHERE m.task_id = p.id AND m.pinned = 1`;
    const closedFrom = `FROM tasks s INDEXED BY tasks_closed_by_parent
      WHERE s.parent_id = p.id AND s.closed_at IS NOT NULL AND s.id <> t.id`;
    const row = await this.#db
      .prepare(
        `SELECT p.id, p.title, p.type, p.status,
           (SELECT count(*) ${pinnedFrom}) AS pinned_total,
           (SELECT json_group_array(json_object('id', id, 'task_id', task_id, 'author', author, 'text', text,
               'created_at', created_at, 'pinned', pinned, 'test', test))
              FROM (SELECT m.* ${pinnedFrom} ORDER BY m.created_at DESC, m.id DESC LIMIT ?3)) AS pinned_json,
           (SELECT count(*) ${closedFrom}) AS closed_total,
           (SELECT json_group_array(json_object('id', id, 'title', title, 'resolution', resolution,
               'closed_at', closed_at, 'closed_by', closed_by, 'close_reason', close_reason,
               'delivery_commit', delivery_commit, 'unpushed_commit', unpushed_commit,
               'delivery_pull_request', delivery_pull_request,
               'close_link', close_link))
              FROM (SELECT s.* ${closedFrom} ORDER BY s.closed_at DESC, s.id LIMIT ?4)) AS closed_json
         FROM tasks t CROSS JOIN tasks p ON p.id = t.parent_id
         WHERE t.id = ?2 AND t.area_id = ?1`,
      )
      .bind(areaId, taskId, PARENT_CONTEXT_LIMITS.pinned, PARENT_CONTEXT_LIMITS.closedSiblings)
      .first<ParentContextRow>();
    if (row === null) return null;
    // json_group_array keeps no order SQLite promises, so each list is put back in its own.
    const pinned = (JSON.parse(row.pinned_json) as CommentRow[])
      .sort((a, b) => compareDesc(a.created_at, b.created_at) || compareDesc(a.id, b.id))
      .map(toComment);
    const closed = (JSON.parse(row.closed_json) as ClosedSiblingRow[])
      .sort((a, b) => compareDesc(a.closed_at, b.closed_at) || compareDesc(b.id, a.id))
      .map(toClosedSibling);
    return {
      id: row.id,
      title: row.title,
      type: row.type,
      status: row.status,
      pinned,
      pinnedTotal: row.pinned_total,
      closedSiblings: closed,
      closedSiblingsTotal: row.closed_total,
    };
  }

  async listHistory(areaId: AreaId, taskId: string, limit: number, beforeSeq?: number): Promise<TaskEvent[]> {
    if (!Number.isInteger(limit) || limit < 1 || limit > TASK_LIMITS.page)
      invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
    const { results } = await this.#db
      .prepare(
        // An event keeps the Area its task was in when it was recorded, so a
        // moved task's earlier events name its earlier Area: the task's own
        // Area decides. A move is also recorded in the Area the task
        // left, for that Area's changes; its history keeps the move once,
        // as the Area it went to recorded it.
        `SELECT e.* FROM task_events e INDEXED BY task_events_by_task
         WHERE e.task_id = ?2 AND e.seq < ?3 AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = ?2 AND t.area_id = ?1)
           AND NOT (e.kind = 'updated' AND coalesce(
             json_extract(e.changes, '$.areaId'), json_extract(e.changes, '$.projectId'), e.area_id
           ) <> e.area_id)
         ORDER BY e.seq DESC LIMIT ?4`,
      )
      .bind(areaId, taskId, beforeSeq ?? Number.MAX_SAFE_INTEGER, limit)
      .all<EventRow>();
    return results.map(toEvent);
  }

  async latestChange(): Promise<number> {
    // seq is the table's integer primary key, so max() reads one entry.
    const row = await this.#db.prepare('SELECT coalesce(max(seq), 0) AS seq FROM task_events').first<{ seq: number }>();
    return row?.seq ?? 0;
  }

  async listChanges(after: number, limit: number, areaId?: AreaId): Promise<ChangePage> {
    if (!Number.isInteger(after) || after < 0) invalid('after must be a whole number of 0 or more');
    if (!Number.isInteger(limit) || limit < 1 || limit > TASK_LIMITS.page)
      invalid(`limit must be a whole number from 1 to ${TASK_LIMITS.page}`);
    const statement =
      areaId === undefined
        ? this.#db.prepare('SELECT * FROM task_events WHERE seq > ?1 ORDER BY seq LIMIT ?2').bind(after, limit)
        : this.#db
            .prepare('SELECT * FROM task_events WHERE seq > ?1 AND area_id = ?3 ORDER BY seq LIMIT ?2')
            .bind(after, limit, areaId);
    const { results } = await statement.all<EventRow>();
    const events = results.map(toEvent);
    return { events, lastSeq: events.at(-1)?.seq ?? after };
  }

  async listAreas(): Promise<Area[]> {
    const { results } = await this.#db.prepare(`${AREA_SELECT} ORDER BY p.key`).all<AreaRow>();
    return results.map(toArea);
  }

  async listRepositories(areaId?: AreaId): Promise<Repository[]> {
    const listed =
      areaId === undefined
        ? this.#db.prepare('SELECT name, merges_live FROM repositories ORDER BY name')
        : this.#db.prepare(AREA_REPOSITORIES).bind(areaId);
    const { results } = await listed.all<{ readonly name: string; readonly merges_live: number }>();
    return results.map((row) => ({ name: row.name, mergesLive: row.merges_live === 1 }));
  }

  async area(areaId: AreaId): Promise<Area | null> {
    const row = await this.#db.prepare(`${AREA_SELECT} WHERE p.id = ?1`).bind(areaId).first<AreaRow>();
    return row === null ? null : toArea(row);
  }

  async areaIcon(areaId: AreaId, scheme: IconScheme): Promise<StoredAreaIcon | null> {
    const row = await this.#db
      .prepare('SELECT source_url, content_type, bytes, read_at FROM area_icons WHERE area_id = ?1 AND scheme = ?2')
      .bind(areaId, scheme)
      .first<AreaIconRow>();
    return row === null ? null : toAreaIcon(row);
  }
}
