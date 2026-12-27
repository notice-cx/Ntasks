// Every write the engine makes. Each is one batch, which commits whole or not
// at all; the write guard (src/store/migrations/0001_task_store.sql) rolls a
// batch back when its versioned update matched no row or a link would close a
// loop.
import {
  closedByNtasks,
  COMMIT_SHA,
  hasOutstandingAcceptance,
  epicChange,
  epicCloseReason,
  guardRefusalOf,
  KEEP_OPEN,
  NEXT_LABEL,
  NEXT_METADATA,
  NTASKS_ACTOR,
  PAUSE_METADATA,
  ICON_SCHEMES,
  AREA_ICON_MAX_BYTES,
  AREA_ICON_TYPES,
  TASK_LIMITS,
  TaskRefused,
  WORK_DETAILS,
  type Actor,
  type AreaId,
  type CommentPins,
  type CommentResult,
  type Area,
  type CreateAreaInput,
  type CreateTaskInput,
  type CustomField,
  type DefineFieldInput,
  type DeliveryMove,
  type DeliveryOptions,
  type DeliverySignal,
  type DeliveryStage,
  type DependencyType,
  type EpicCause,
  type ExternalLink,
  type FieldResult,
  type FieldValue,
  type GoalId,
  type Json,
  type MovedId,
  type MaintenanceDisposition,
  type MaintenanceReceipt,
  type MoveResult,
  type NewProjectInput,
  type JsonObject,
  type AreaChange,
  type IconScheme,
  type RepositoryResult,
  type AreaIcon,
  type Retry,
  type Task,
  type TaskDelivery,
  type TaskComment,
  type TaskEventKind,
  type TaskPlacement,
  type TaskRefusal,
  type TaskResolution,
  type TaskStatus,
  type TaskStep,
  type TaskTestResult,
  type TaskType,
  reopenChecks,
  type TaskWork,
  type TaskWrite,
  type WriteResult,
} from '@ntasks/domain';
import { approvalReviewReason } from '../approval-review.ts';
import { GITHUB_DELIVERY_ACTOR, githubPullOf, pullRequestUrl } from '../delivery.ts';
import type { Bindable, Database, Statement } from './database.ts';
import { UNCLASSIFIED_DISCOVERY_IDS } from './discoveries.ts';
import { checkedDisposition, ownerAnswerReview, MaintenanceReviews } from './maintenance.ts';
import { checkDuplicateRetirement } from './rules.ts';
import type { Reads } from './reads.ts';
import { deliveryOf, DROPPED, toField, toTask, type FieldRow, type StoredTaskRow } from './rows.ts';
import * as check from './validate.ts';
import { keepUntold } from './untold.ts';
import { guardVerification, VERIFICATION } from './verification.ts';

/** The helper agent and the agent session a change was made through, as its history event records them. */
interface Through {
  readonly actorFor: string | null;
  readonly session: string | null;
}
const THROUGH_NONE: Through = Object.freeze({ actorFor: null, session: null });

/** What a change by `actor` to `task` was made through: the task's helper and session when `actor` holds it. */
function heldThrough(actor: Actor, task: Pick<Task, 'assignee' | 'assigneeFor' | 'work'>): Through {
  return task.assignee === actor.name
    ? { actorFor: task.assigneeFor, session: task.work.session ?? null }
    : THROUGH_NONE;
}

/** How long a retry record answers a repeated key. */
const RECEIPT_DAYS = 7;
/** How long a derived key's record of a new task answers: a task asked for later is a new one. */
const DERIVED_NEW_TASK_HOURS = 24;
/**
 * Whether a derived key's record no longer answers, as SQL on a write_receipts
 * row. The record carries its own rule: a task its write left (`$.left`) has
 * moved from the version it was left at (linking waiters leaves an approval's
 * scope and state intact), or a record of new tasks
 * (`$.newTask`) is older than ?dayAgo. Every lookup reads the same rule.
 */
const STALE = (dayAgo: string) => `((json_extract(result, '$.newTask') = 1 AND created_at < ${dayAgo}) OR EXISTS (
  SELECT 1 FROM json_each(write_receipts.result, '$.left') AS l
  WHERE json_extract(l.value, '$.version') IS NOT (
    SELECT version FROM tasks WHERE id = json_extract(l.value, '$.taskId') AND area_id = write_receipts.area_id)
  AND NOT EXISTS (
    SELECT 1 FROM tasks gate
    WHERE gate.id = json_extract(l.value, '$.taskId') AND gate.area_id = write_receipts.area_id AND gate.type = 'gate'
      AND gate.version > json_extract(l.value, '$.version')
      AND gate.version - json_extract(l.value, '$.version') = (
        SELECT count(*) FROM task_events event
        WHERE event.task_id = gate.id AND event.area_id = gate.area_id
          AND event.version > json_extract(l.value, '$.version') AND event.version <= gate.version
          AND json_extract(event.changes, '$.approvalWaiterLinked') = 1))))`;

/** All waiters an answer may need to update, including tasks moved to another Area. */
const APPROVAL_WAITERS = `SELECT count(*) FROM task_edges edge
  JOIN tasks waiter ON waiter.id = edge.task_id
  WHERE edge.depends_on_id = gate.id AND edge.type = 'blocks' AND waiter.status <> 'closed'`;

const MATCHING_APPROVAL = `SELECT gate.id, gate.version, (${APPROVAL_WAITERS}) AS waiters
  FROM tasks gate INDEXED BY tasks_pending_gates_by_area
  WHERE gate.area_id = ?1 AND gate.type = 'gate' AND gate.status IN ('open', 'in_progress', 'blocked')
    AND gate.await_type = 'human' AND gate.steps IS NULL AND gate.id <> ?2
    AND gate.title = ?3 AND gate.description = ?4
    AND EXISTS (SELECT 1 FROM task_external_links link
      WHERE link.task_id = gate.id AND link.kind = 'pull-request' AND link.url = ?5)
    AND NOT EXISTS (SELECT 1 FROM task_external_links link
      WHERE link.task_id = gate.id AND link.kind = 'pull-request' AND link.url <> ?5)`;

interface GateWrite {
  readonly id: string;
  readonly reused: boolean;
  readonly statements: readonly Statement[];
}

/** How many times a write tries again, with a new task id or a fresh read,
 * after another write took its id or changed a task it also changes. */
const ATTEMPTS = 5;

/**
 * How long the store keeps a push's commits, for a task closed with one of
 * them after the push: 28 days, since a task often closes days after its
 * commit landed, once its checks are done. The comment in store migration
 * 0013, which no edit may change, says a day; this constant is the length.
 */
export const PUSH_KEPT_MS = 28 * 86_400_000;

/** The push that brought a commit onto a repository's default branch: the repository, the push's newest commit and its time. */
interface PushedCommit {
  readonly repository: string;
  readonly head: string;
  readonly pushedAt: string;
  /** A merge in the repository is the change going live, so the push shipped it. */
  readonly mergesLive: boolean;
  readonly deployedAt?: string | null;
}

interface RecordedGitHubMerge extends PushedCommit {
  readonly headCommit: string | null;
  readonly workCommit: string | null;
}

type ObservedGitHubMerge = NonNullable<TaskWrite['githubMerge']> & { readonly workCommit?: string };

export interface OpenGitHubMerge {
  readonly seq: number;
  readonly taskId: string;
  readonly areaId: AreaId;
  readonly merge: NonNullable<TaskWrite['githubMerge']>;
}

export interface OpenGitHubDeploy {
  readonly repository: string;
  readonly mergeCommit: string;
  readonly mergedAt: string;
  readonly updatedAt: string;
  readonly liveAt: string | null;
  readonly position: string;
}

/** A commit a push brought onto its repository's default branch, and that push's newest commit. */
export interface PushHead {
  readonly commit: string;
  readonly repository: string;
  readonly head: string;
}

const GITHUB_PULL_PREFIX = 'https://github.com/';

const OPEN_GITHUB_MERGES = `WITH observations AS (
  SELECT e.seq, t.id AS task_id, t.area_id, e.at AS observed_at,
    json_extract(e.changes, '$.githubMerge') AS merge,
    substr(json_extract(e.changes, '$.githubMerge.pullRequest'), ${GITHUB_PULL_PREFIX.length + 1}) AS pull_path,
    json_extract(e.changes, '$.githubMerge.commit') AS merge_commit,
    json_extract(e.changes, '$.githubMerge.at') AS merged_at,
    json_extract(e.changes, '$.githubMerge.deployedAt') AS live_at
  FROM json_each(?1) areas
  CROSS JOIN tasks t INDEXED BY tasks_by_area_status
    ON t.area_id = areas.value AND t.status IN ('open', 'in_progress', 'blocked', 'deferred')
  CROSS JOIN task_events e INDEXED BY task_events_by_actor
    ON e.task_id = t.id AND e.actor = ?2 AND e.kind = 'updated'
  WHERE json_type(e.changes, '$.githubMerge') = 'object'
    AND NOT EXISTS (
      SELECT 1 FROM task_events deployed INDEXED BY task_events_by_actor
      WHERE deployed.task_id = e.task_id AND deployed.actor = e.actor AND deployed.seq > e.seq
        AND json_extract(deployed.changes, '$.githubMerge.pullRequest') = json_extract(e.changes, '$.githubMerge.pullRequest')
        AND json_extract(deployed.changes, '$.githubMerge.deployedAt') IS NOT NULL
    )
), recorded AS (
  SELECT *, substr(pull_path, 1, instr(pull_path, '/pull/') - 1) AS repository
  FROM observations
)`;

/**
 * Where the change of a task closed with a commit or a pull request starts:
 * where the push that brought its commit onto a default branch left it, at
 * committed when its closer says the commit is not pushed, or else at built.
 */
function startedDelivery(
  close: { readonly commit: string | null; readonly pushed: boolean; readonly pullRequest: string | null },
  brought: PushedCommit | null,
  at: string,
): TaskDelivery {
  const started = { commit: close.commit, pullRequest: close.pullRequest, builtAt: at };
  if (brought === null) {
    const stage = close.pushed ? 'built' : 'committed';
    return { ...started, stage, mergeCommit: null, repository: null, mergedAt: null, liveAt: null };
  }
  const liveAt = brought.mergesLive ? brought.pushedAt : (brought.deployedAt ?? null);
  return {
    ...started,
    stage: liveAt === null ? 'merged' : 'live',
    mergeCommit: brought.head,
    repository: brought.repository,
    mergedAt: brought.pushedAt,
    liveAt,
  };
}

/** The most open tasks one drop links to for naming it, which bounds the close's write. */
export const NAMED_LINKS = 20;

/**
 * Whether a text names this task id as a whole id: not inside a longer
 * word, and not as the start of a child's id, as `web-a1.2` starts with
 * `web-a1`. A sentence's full stop after it still names it.
 */
function namesTask(taskId: string): (text: string) => boolean {
  const escaped = taskId.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
  const whole = new RegExp(`(?<![A-Za-z0-9_.-])${escaped}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, 'u');
  return (text) => whole.test(text);
}

const MESSAGES: Readonly<Record<TaskRefusal, string>> = Object.freeze({
  not_found: 'The task does not exist in this Area.',
  version_conflict: 'The task changed after you read it. Read it again and retry with its new version.',
  cycle: 'This would make tasks wait on each other in a loop.',
  held: 'Someone else holds this task.',
  retry_conflict: 'This idempotency key was already used for a different request.',
  invalid: 'The write is not valid.',
  unclassified_discoveries: 'Discovered work still needs a scope decision.',
});

function refuse(refusal: TaskRefusal, message: string = MESSAGES[refusal]): never {
  throw new TaskRefused(refusal, message);
}

/** A random task key of lowercase letters and digits, as Beads' hash ids have. */
export function randomKey(length = 4): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  return Array.from(crypto.getRandomValues(new Uint8Array(length)), (byte) => alphabet[byte % alphabet.length]).join(
    '',
  );
}

/** What a failed batch means for the caller: a refusal is thrown; a collision is returned for a retry. */
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function failureOf(error: unknown): 'id_taken' | 'receipt_taken' {
  const message = messageOf(error);
  const refusal = guardRefusalOf(message);
  if (refusal !== null) refuse(refusal);
  if (message.includes('UNIQUE constraint failed: tasks.id') || message.includes("a moved task's former id"))
    return 'id_taken';
  if (message.includes('UNIQUE constraint failed: write_receipts')) return 'receipt_taken';
  if (message.includes('FOREIGN KEY constraint failed')) refuse('not_found', 'A task this write names does not exist.');
  throw error;
}

type Row = Record<string, string | number | null>;

export interface WriteOptions {
  readonly now: () => string;
  readonly newKey: () => string;
}

/** Links as history events record them: the full list, sorted. */
function linkList(links: ReadonlyMap<string, DependencyType>): Json {
  return [...links].sort(([a], [b]) => a.localeCompare(b)).map(([taskId, type]) => ({ taskId, type }));
}

/** External links as history events record them: the full list, ordered by URL as a read orders them. */
function externalList(links: ReadonlyMap<string, ExternalLink>): Json {
  return [...links.values()]
    .sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0))
    .map(({ url, title, kind }) => ({ url, title, kind }));
}

/** A delivery as history events record it. */
function deliveryJson(delivery: TaskDelivery): JsonObject {
  const { stage, commit, pullRequest, mergeCommit, repository, builtAt, mergedAt, liveAt } = delivery;
  return {
    stage,
    commit,
    pullRequest,
    mergeCommit,
    ...(repository === null ? {} : { repository }),
    builtAt,
    mergedAt,
    liveAt,
  };
}

/** Whether two commits are one: either may be written short. */
function sameCommit(a: string, b: string): boolean {
  return a.startsWith(b) || b.startsWith(a);
}

/** The repository a task's change reached: the one its delivery records, or else the one its GitHub pull request is in. */
function repositoryOf(delivery: TaskDelivery): string | null {
  if (delivery.repository !== null) return delivery.repository;
  return delivery.pullRequest === null ? null : (githubPullOf(delivery.pullRequest)?.repository ?? null);
}

/** The order of the stages: a task moves only to a later one. */
const STAGE_ORDER: Readonly<Record<DeliveryStage, number>> = Object.freeze({
  committed: 0,
  built: 1,
  merged: 2,
  live: 3,
});

/**
 * The columns that hold a task's delivery, which `deliveryOf` in rows.ts
 * reads back; null clears them all, as a reopen does. A commit that is not
 * pushed has a column of its own (store migration 0025).
 */
function deliveryColumns(delivery: TaskDelivery | null) {
  const pushed = delivery?.stage === 'committed' ? null : delivery;
  return {
    delivery_stage: pushed?.stage ?? null,
    delivery_commit: pushed?.commit ?? null,
    delivery_pull_request: pushed?.pullRequest ?? null,
    delivery_merge_commit: pushed?.mergeCommit ?? null,
    delivery_repository: pushed?.repository ?? null,
    built_at: pushed?.builtAt ?? null,
    merged_at: pushed?.mergedAt ?? null,
    live_at: pushed?.liveAt ?? null,
    unpushed_commit: delivery?.stage === 'committed' ? delivery.commit : null,
  } satisfies Partial<StoredTaskRow>;
}

const DELIVERY_COLUMNS = Object.keys(deliveryColumns(null));

/**
 * The committed, built and merged tasks of the Areas in ?1 whose pull request
 * is in ?2, or whose commit or merge commit matches one in ?3, with whether
 * their area deploys. Two commits match when one is a prefix of the other; both
 * then share their first 7 characters, so each commit reads one range of an
 * index ('g' sorts after every hexadecimal digit). A live task of a pull
 * request in ?2 comes too while its merge commit is ?5, the newest commit of
 * the push that brought the merge, which the merge's own commit replaces.
 * Each comes with its former ids in ?4, as a JSON array, and a committed one with
 * the branch its work named since it was last reopened, which its close cleared
 * from the task.
 */
const DELIVERY_CANDIDATES = `WITH by_commit(id) AS (
  ${['delivery_commit', 'unpushed_commit', 'delivery_merge_commit']
    .map(
      (column) => `SELECT t.id FROM json_each(?3) w CROSS JOIN tasks t INDEXED BY tasks_by_${column}
    ON t.${column} >= substr(w.value, 1, 7) AND t.${column} < substr(w.value, 1, 7) || 'g'
  WHERE substr(w.value, 1, length(t.${column})) = t.${column}
    OR substr(t.${column}, 1, length(w.value)) = w.value`,
    )
    .join('\n  UNION\n  ')}
),
-- Two lists, since a Durable Object's SQLite joins at most five SELECTs in one.
matched(id) AS (
  SELECT id FROM by_commit
  UNION
  SELECT t.id FROM json_each(?2) w CROSS JOIN tasks t INDEXED BY tasks_by_delivery_pull_request
    ON t.delivery_pull_request = w.value
  UNION
  SELECT t.id FROM json_each(?4) w CROSS JOIN tasks t ON t.id = w.value
  UNION
  -- A moved task's old id, such as on a Refs: line written before the move, still names it.
  SELECT a.task_id FROM json_each(?4) w CROSS JOIN task_aliases a ON a.alias = w.value
)
SELECT t.*, p.deploys AS deploys,
  (SELECT json_group_array(a.alias) FROM task_aliases a INDEXED BY task_aliases_by_task
    WHERE a.task_id = t.id AND a.alias IN (SELECT value FROM json_each(?4))) AS former_ids,
  CASE WHEN t.unpushed_commit IS NOT NULL THEN (
    SELECT json_extract(e.changes, '$.work.branch') FROM task_events e INDEXED BY task_events_by_task
    WHERE e.task_id = t.id
      AND (e.kind = 'reopened' OR (e.kind <> 'closed' AND json_type(e.changes, '$.work') IS NOT NULL))
    ORDER BY e.seq DESC LIMIT 1) END AS work_branch
FROM matched CROSS JOIN tasks t ON t.id = matched.id JOIN areas p ON p.id = t.area_id
WHERE t.area_id IN (SELECT value FROM json_each(?1))
  AND (t.unpushed_commit IS NOT NULL OR t.delivery_stage IN ('built', 'merged')
    OR (t.delivery_stage = 'live' AND t.delivery_merge_commit = ?5
      AND t.delivery_pull_request IN (SELECT value FROM json_each(?2))))
ORDER BY t.id`;

/**
 * The tasks at merged whose change reached repository ?1: the one their
 * delivery records, or else the one their pull request ?2 starts with.
 */
const MERGED_IN_REPOSITORY = `SELECT * FROM tasks
WHERE delivery_stage = 'merged'
  AND (delivery_repository = ?1 OR (delivery_repository IS NULL AND substr(lower(delivery_pull_request), 1, length(?2)) = ?2))
ORDER BY id`;

/** The most times one write checks an epic as it climbs from the tasks it changes, so a parent chain that loops, as an import could leave, still ends. */
const EPIC_CHECKS = 8;

/** The open work in a Project, accounting for the placements a batch has yet to write. A parked task is not open work here. */
const OPEN_PROJECT_DESCENDANT = `EXISTS (
  WITH RECURSIVE under(id, settled) AS (
    VALUES (?1, 1)
    UNION
    SELECT child.id, child.status IN ('closed', 'deferred')
    FROM under CROSS JOIN tasks child INDEXED BY tasks_by_parent ON child.parent_id = under.id
    WHERE child.area_id = ?2 AND child.id NOT IN (SELECT value FROM json_each(?3))
    UNION
    SELECT json_extract(placed.value, '$.id'), json_extract(placed.value, '$.settled')
    FROM under CROSS JOIN json_each(?4) placed WHERE json_extract(placed.value, '$.parentId') = under.id
  )
  SELECT 1 FROM under WHERE id <> ?1 AND NOT settled
)`;

/** A task as a write leaves it, as far as the epic above it reads it. */
interface Placed {
  readonly parentId: string | null;
  readonly closed: boolean;
  readonly resolution: TaskResolution | null;
  /** Left with status `deferred`. */
  readonly parked: boolean;
}

/** A task a write changes or files: where it stood, null for a new task, and where the write leaves it. */
interface Moved extends Placed {
  readonly id: string;
  /** The id it had before the write, when a move gave it a new one. */
  readonly formerId?: string;
  readonly before: { readonly parentId: string | null; readonly closed: boolean; readonly parked: boolean } | null;
  /** Closed before and closed by this write too: a close that replaces Ntasks's own close of an epic. */
  readonly closedAgain?: boolean;
}

/** Whether `write` takes the keep-open label off `current`, an epic it leaves open. */
function unkeptBy(current: Task, write: check.CheckedWrite): boolean {
  return (
    (write.set.type ?? current.type) === 'epic' &&
    current.labels.includes(KEEP_OPEN) &&
    write.removeLabels.includes(KEEP_OPEN) &&
    !write.addLabels.includes(KEEP_OPEN) &&
    !movedBy(current, write).closed
  );
}

/** Where `write` leaves `current`. */
function movedBy(current: Task, write: check.CheckedWrite): Moved {
  const wasClosed = current.status === 'closed';
  const closed = write.close !== null || (wasClosed && !write.reopen);
  const status = closed ? 'closed' : (write.set.status ?? (wasClosed ? 'open' : current.status));
  return {
    id: current.id,
    before: { parentId: current.parentId, closed: wasClosed, parked: current.status === 'deferred' },
    parentId: write.set.parentId !== undefined ? write.set.parentId : current.parentId,
    closed,
    resolution: closed
      ? (write.close?.resolution ?? write.correctApprovalClose?.resolution ?? current.close?.resolution ?? null)
      : null,
    parked: status === 'deferred',
    closedAgain: wasClosed && write.close !== null,
  };
}

/** Field values as history events record them: every value the task carries, by key in order. */
function fieldMap(values: ReadonlyMap<string, FieldValue>): Json {
  return Object.fromEntries([...values].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Work details in WORK_DETAILS' order, then `touches`, so one set of details
 * is stored and recorded one way. An empty `touches` takes the list off. */
function workIn(details: TaskWork): TaskWork {
  return Object.fromEntries([
    ...WORK_DETAILS.flatMap((detail) => (details[detail] === undefined ? [] : [[detail, details[detail]]])),
    ...(details.touches === undefined || details.touches.length === 0 ? [] : [['touches', details.touches]]),
  ]) as TaskWork;
}

/**
 * How a new task starts: open; claimed by the actor, in progress; or closed as
 * done by the actor, held by nobody, with its delivery where startedDelivery
 * puts it when the close names a commit or a pull request; `brought` is the
 * push that brought its commit onto a default branch. The columns, and the
 * values its created event records.
 */
function filedState(fields: check.CreateFields, actor: Actor, at: string, brought: PushedCommit | null) {
  const close = fields.close;
  const held = fields.claim;
  const columns: Row = held ? { assignee: actor.name, assignee_model: actor.model ?? null } : {};
  if (fields.claim) columns.started_at = at;
  let delivery: JsonObject | null = null;
  if (close !== null) {
    Object.assign(columns, {
      closed_at: at,
      close_reason: close.reason,
      resolution: 'done',
      closed_by: actor.name,
      closed_model: actor.model ?? null,
      close_link: close.link,
    });
    if (close.commit !== null || close.pullRequest !== null) {
      const started = startedDelivery(close, brought, at);
      Object.assign(columns, deliveryColumns(started));
      delivery = deliveryJson(started);
    }
  }
  return {
    status: close !== null ? 'closed' : fields.claim ? 'in_progress' : 'open',
    columns,
    assignee: held ? actor.name : null,
    startedAt: fields.claim ? at : null,
    close:
      close === null
        ? null
        : {
            at,
            reason: close.reason,
            resolution: 'done',
            duplicateOf: null,
            by: actor.name,
            model: actor.model ?? null,
            link: close.link,
            acceptance: null,
          },
    delivery,
  } as const;
}

export class Writes {
  readonly #db: Database;
  readonly #reads: Reads;
  readonly #now: () => string;
  readonly #newKey: () => string;

  constructor(
    db: Database,
    reads: Reads,
    options: WriteOptions,
    private readonly maintenance: MaintenanceReviews,
  ) {
    this.#db = db;
    this.#reads = reads;
    this.#now = options.now;
    this.#newKey = options.newKey;
  }

  #insert(table: string, row: Row): Statement {
    const columns = Object.keys(row);
    return this.#db
      .prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map((_, index) => `?${index + 1}`).join(', ')})`,
      )
      .bind(...Object.values(row));
  }

  #event(
    task: { id: string; areaId: AreaId },
    version: number,
    kind: TaskEventKind,
    actor: Actor,
    at: string,
    changes: JsonObject,
    through: Through = THROUGH_NONE,
  ) {
    return this.#insert('task_events', {
      task_id: task.id,
      area_id: task.areaId,
      version,
      kind,
      actor: actor.name,
      model: actor.model ?? null,
      at,
      changes: JSON.stringify(changes),
      actor_for: through.actorFor,
      session: through.session,
    });
  }

  /**
   * The statements that add comment `id` to `task` with its history event,
   * pinned or not as `pins` says, and unpin the comments `pins` names. The
   * event records both, so the task's history says who pinned and unpinned
   * what, and when. The task's version stays as it is: the event records
   * `version` and `through`, or with null the version the task stands at
   * when the batch runs and, for a comment by its holder, the task's helper
   * and session then.
   */
  #comment(
    task: { id: string; areaId: AreaId },
    version: number | null,
    id: string,
    text: string,
    pins: check.CheckedPins | null,
    test: TaskTestResult | null,
    actor: Actor,
    at: string,
    through: Through = THROUGH_NONE,
  ): Statement[] {
    const unpin = pins?.unpin ?? [];
    const changes: JsonObject = {
      commentId: id,
      text,
      ...(pins?.pin === true ? { pinned: true } : {}),
      ...(unpin.length > 0 ? { unpinned: [...unpin] } : {}),
      ...(test === null ? {} : { test: { ...test } }),
    };
    const event =
      version === null
        ? this.#db
            .prepare(
              `INSERT INTO task_events (task_id, area_id, version, kind, actor, model, at, changes, actor_for, session)
               SELECT id, area_id, version, 'commented', ?2, ?3, ?4, ?5,
                 CASE WHEN assignee = ?2 THEN assignee_for END,
                 CASE WHEN assignee = ?2 THEN json_extract(work, '$.session') END
               FROM tasks WHERE id = ?1`,
            )
            .bind(task.id, actor.name, actor.model ?? null, at, JSON.stringify(changes))
        : this.#event(task, version, 'commented', actor, at, changes, through);
    return [
      this.#insert('task_comments', {
        id,
        task_id: task.id,
        author: actor.name,
        text,
        created_at: at,
        pinned: pins?.pin === true ? 1 : 0,
        test: test === null ? null : JSON.stringify(test),
      }),
      ...unpin.map((commentId) =>
        this.#db.prepare('UPDATE task_comments SET pinned = 0 WHERE id = ?1 AND task_id = ?2').bind(commentId, task.id),
      ),
      event,
    ];
  }

  /** Refuses pins that unpin a comment which is not a pinned comment of the task. */
  async #canUnpin(taskId: string, pins: check.CheckedPins | null): Promise<void> {
    const wanted = pins?.unpin ?? [];
    if (wanted.length === 0) return;
    const { results } = await this.#db
      .prepare(
        `SELECT m.id FROM json_each(?2) wanted CROSS JOIN task_comments m ON m.id = wanted.value
         WHERE m.task_id = ?1 AND m.pinned = 1`,
      )
      .bind(taskId, JSON.stringify(wanted))
      .all<{ id: string }>();
    const pinned = new Set(results.map((row) => row.id));
    const not = wanted.filter((id) => !pinned.has(id));
    if (not.length > 0) refuse('invalid', `${not.join(', ')} is not a pinned comment of ${taskId}`);
  }

  /** Adds an external link, or gives the one to the same URL this title and kind. */
  #externalLink(taskId: string, link: ExternalLink, actor: Actor, at: string): Statement {
    return this.#db
      .prepare(
        `INSERT INTO task_external_links (task_id, url, title, kind, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (task_id, url) DO UPDATE SET title = excluded.title, kind = excluded.kind`,
      )
      .bind(taskId, link.url, link.title, link.kind, at, actor.name);
  }

  /** Fails the batch with `version_conflict` when one of these fields was
   * retired since the write checked it, so the caller checks again. */
  #noneRetired(areaId: AreaId, keys: readonly string[]): Statement {
    return this.#db
      .prepare(
        `INSERT INTO write_guard (ok, refusal) SELECT NOT EXISTS (
           SELECT 1 FROM json_each(?2) k CROSS JOIN custom_fields f ON f.area_id = ?1 AND f.key = k.value
           WHERE f.retired_at IS NOT NULL
         ), 'version_conflict'`,
      )
      .bind(areaId, JSON.stringify(keys));
  }

  /** Fails the batch with `cycle` if `from` already waits, through blocks links, on `to`. */
  #noBlockingLoop(from: string, to: string): Statement {
    return this.#db
      .prepare(
        `INSERT INTO write_guard (ok, refusal) SELECT NOT EXISTS (
           WITH RECURSIVE reach(id) AS (
             SELECT ?1
             UNION
             SELECT e.depends_on_id FROM task_edges e JOIN reach ON e.task_id = reach.id WHERE e.type = 'blocks'
           )
           SELECT 1 FROM reach WHERE id = ?2
         ), 'cycle'`,
      )
      .bind(from, to);
  }

  /** A discovery can be filed without changing its source's version, so a close checks again in its batch. */
  #noUnclassifiedDiscoveries(areaId: AreaId, taskId: string): Statement {
    return this.#db
      .prepare(
        `INSERT INTO write_guard (ok, refusal) SELECT NOT EXISTS (${UNCLASSIFIED_DISCOVERY_IDS}), 'version_conflict'`,
      )
      .bind(areaId, taskId, 1);
  }

  /** Fails the batch with `cycle` if `taskId` is `parentId` or one of its ancestors. */
  #noParentLoop(parentId: string, taskId: string): Statement {
    return this.#db
      .prepare(
        `INSERT INTO write_guard (ok, refusal) SELECT NOT EXISTS (
           WITH RECURSIVE up(id) AS (
             SELECT ?1
             UNION
             SELECT t.parent_id FROM tasks t JOIN up ON t.id = up.id WHERE t.parent_id IS NOT NULL
           )
           SELECT 1 FROM up WHERE id = ?2
         ), 'cycle'`,
      )
      .bind(parentId, taskId);
  }

  /** A new approval: the gate task, its created event, and the link by which `taskId` waits on it. */
  #gate(
    gateId: string,
    taskId: string,
    areaId: AreaId,
    priority: number,
    { reason, title: given, pullRequest }: check.CheckedApproval,
    actor: Actor,
    at: string,
  ): Statement[] {
    // The reason holds a line that is not blank: validate.ts refuses one that does not.
    const title =
      given ??
      reason
        .replace(/\r/gu, '')
        .split('\n')
        .map((line) => line.trim())
        .find((line) => line !== '')!
        .slice(0, 512);
    const pull = pullRequest === null ? null : githubPullOf(pullRequest);
    const link: ExternalLink | null =
      pullRequest === null
        ? null
        : {
            url: pullRequest,
            title: pull === null ? 'Pull request' : `${pull.repository}#${pull.number}`,
            kind: 'pull-request',
          };
    return this.#request(
      gateId,
      taskId,
      areaId,
      priority,
      { title, description: reason, steps: null, link },
      actor,
      at,
    );
  }

  /** Reuse only an exact pending approval in the same Area. The batch checks the choice again before committing. */
  async #approval(
    area: Area,
    task: Pick<Task, 'id' | 'priority' | 'dependencies'>,
    request: check.CheckedApproval,
    actor: Actor,
    at: string,
  ): Promise<GateWrite> {
    const { title, reason, pullRequest } = request;
    const match =
      title !== null && pullRequest !== null && githubPullOf(pullRequest) !== null
        ? [area.id, task.id, title, reason, pullRequest]
        : null;
    const open =
      match === null
        ? null
        : await this.#db
            .prepare(`${MATCHING_APPROVAL} ORDER BY gate.created_at, gate.id LIMIT 1`)
            .bind(...match)
            .first<{ id: string; version: number; waiters: number }>();
    if (open === null) {
      const id = `${area.prefix}-${this.#newKey()}`;
      return {
        id,
        reused: false,
        statements: [
          ...(match === null
            ? []
            : [
                this.#db
                  .prepare(
                    `INSERT INTO write_guard (ok, refusal)
                    SELECT NOT EXISTS (${MATCHING_APPROVAL}), 'version_conflict'`,
                  )
                  .bind(...match),
              ]),
          ...this.#gate(id, task.id, area.id, task.priority, request, actor, at),
        ],
      };
    }
    const alreadyWaits = task.dependencies.some((link) => link.taskId === open.id && link.type === 'blocks');
    if (!alreadyWaits && open.waiters >= TASK_LIMITS.others)
      refuse('invalid', `This approval already has ${TASK_LIMITS.others} open tasks waiting on it.`);
    const guard = this.#db
      .prepare(
        `INSERT INTO write_guard (ok, refusal) SELECT EXISTS (
          SELECT 1 FROM tasks gate WHERE id = ?1 AND area_id = ?2 AND version = ?3
            AND (?4 OR (${APPROVAL_WAITERS}) < ?5)
        ), 'version_conflict'`,
      )
      .bind(open.id, area.id, open.version, alreadyWaits, TASK_LIMITS.others);
    return {
      id: open.id,
      reused: true,
      statements: alreadyWaits
        ? [guard]
        : [
            guard,
            this.#db.prepare('UPDATE tasks SET version = version + 1, updated_at = ?2 WHERE id = ?1').bind(open.id, at),
            // A decision prepared before this waiter linked must reread its waiting tasks.
            this.#event({ id: open.id, areaId: area.id }, open.version + 1, 'updated', actor, at, {
              approvalWaiterLinked: true,
            }),
            this.#waitFor(task.id, open.id, actor, at),
            this.#noBlockingLoop(open.id, task.id),
          ],
    };
  }

  /** The gate for a request that a person do steps. */
  #actionGate(
    area: Area,
    taskId: string,
    priority: number,
    { title, context, steps }: check.CheckedAction,
    actor: Actor,
    at: string,
  ): GateWrite {
    const id = `${area.prefix}-${this.#newKey()}`;
    return {
      id,
      reused: false,
      statements: this.#request(
        id,
        taskId,
        area.id,
        priority,
        { title, description: context, steps, link: null },
        actor,
        at,
      ),
    };
  }

  /** A new request to a person: the gate task, its created event, its link
   * to the pull request an approval gates, and the link by which `taskId`
   * waits on it. With steps, it asks them to do the steps; without, to
   * approve its description. */
  #request(
    gateId: string,
    taskId: string,
    areaId: AreaId,
    priority: number,
    ask: {
      readonly title: string;
      readonly description: string;
      readonly steps: readonly TaskStep[] | null;
      readonly link: ExternalLink | null;
    },
    actor: Actor,
    at: string,
  ): Statement[] {
    const { title, description: reason, steps, link } = ask;
    return [
      this.#insert('tasks', {
        id: gateId,
        area_id: areaId,
        type: 'gate',
        await_type: 'human',
        status: 'open',
        priority,
        title,
        description: reason,
        metadata: '{}',
        filed_by: actor.name,
        filed_model: actor.model ?? null,
        version: 1,
        created_at: at,
        updated_at: at,
        steps: steps === null ? null : JSON.stringify(steps),
      }),
      this.#event({ id: gateId, areaId }, 1, 'created', actor, at, {
        id: gateId,
        areaId,
        parentId: null,
        type: 'gate',
        awaitType: 'human',
        status: 'open',
        priority,
        title,
        description: reason,
        acceptance: '',
        notes: '',
        design: '',
        estimateMinutes: null,
        assignee: null,
        assigneeModel: null,
        assigneeFor: null,
        work: {},
        startedAt: null,
        deferUntil: null,
        dueAt: null,
        choices: null,
        choice: null,
        metadata: {},
        labels: [],
        dependencies: [],
        externalLinks: link === null ? [] : externalList(new Map([[link.url, link]])),
        fields: {},
        close: null,
        ...(steps === null ? {} : { steps: steps as unknown as Json }),
        filedBy: actor.name,
        filedModel: actor.model ?? null,
      }),
      ...(link === null ? [] : [this.#externalLink(gateId, link, actor, at)]),
      this.#waitFor(taskId, gateId, actor, at),
    ];
  }

  #waitFor(taskId: string, gateId: string, actor: Actor, at: string): Statement {
    return this.#db
      .prepare(
        `INSERT INTO task_edges (task_id, depends_on_id, type, created_at, created_by)
        VALUES (?1, ?2, 'blocks', ?3, ?4)
        ON CONFLICT (task_id, depends_on_id) DO UPDATE SET type = 'blocks'`,
      )
      .bind(taskId, gateId, at, actor.name);
  }

  #cutoff(hours = RECEIPT_DAYS * 24): string {
    return new Date(Date.parse(this.#now()) - hours * 3_600_000).toISOString();
  }

  /**
   * The recorded result of an earlier write with this key, or null; a key
   * reused for another request is refused. A derived key's stale record
   * answers nothing, so the write runs again (#staleReceipt clears it). A
   * record kept in another area answers when the task it wrote has moved
   * to this one, and with a null area wherever it was kept.
   */
  async #recorded(retry: Retry | undefined, areaId: AreaId | null): Promise<Record<string, Json> | null> {
    if (retry === undefined) return null;
    const row = await this.#db
      .prepare(
        `SELECT area_id, request_hash, result, ${STALE('?5')} AS stale FROM write_receipts
         WHERE principal = ?1 AND operation = ?2 AND idempotency_key = ?3 AND created_at >= ?4`,
      )
      .bind(retry.principal, retry.operation, retry.key, this.#cutoff(), this.#cutoff(DERIVED_NEW_TASK_HOURS))
      .first<{ area_id: AreaId; request_hash: string; result: string; stale: number }>();
    if (row === null) return null;
    if (row.request_hash !== retry.requestHash) refuse('retry_conflict');
    const recorded = JSON.parse(row.result) as Record<string, Json>;
    if (areaId !== null && row.area_id !== areaId) {
      const [moved] = typeof recorded.taskId === 'string' ? await this.#tasksNow([recorded.taskId]) : [];
      if (moved?.areaId !== areaId) refuse('retry_conflict');
    }
    if (retry.derived === true && row.stale) return null;
    return recorded;
  }

  /**
   * For a derived key, the statement that clears its record when stale. It
   * goes first in the write's batch, so it reads the task as the write found
   * it: a record that a racing identical write just made stands, and this
   * write's own record then collides with it and replays it.
   */
  #staleReceipt(retry: Retry | undefined): Statement[] {
    if (retry?.derived !== true) return [];
    return [
      this.#db
        .prepare(
          `DELETE FROM write_receipts WHERE principal = ?1 AND operation = ?2 AND idempotency_key = ?3 AND ${STALE('?4')}`,
        )
        .bind(retry.principal, retry.operation, retry.key, this.#cutoff(DERIVED_NEW_TASK_HOURS)),
    ];
  }

  /**
   * Clears this principal's expired records, then records this write's
   * result. A derived key's record also keeps the version the batch leaves
   * each task of `left` at, read as the record lands, and with `newTask`
   * marks a record of tasks the write created, which answers for a day.
   */
  #receipt(
    retry: Retry | undefined,
    areaId: AreaId,
    result: JsonObject,
    at: string,
    left: readonly string[] = [],
    newTask = false,
  ): Statement[] {
    if (retry === undefined) return [];
    return [
      this.#db
        .prepare('DELETE FROM write_receipts WHERE principal = ?1 AND created_at < ?2')
        .bind(retry.principal, this.#cutoff()),
      retry.derived === true
        ? this.#db
            .prepare(
              `INSERT INTO write_receipts (principal, operation, idempotency_key, area_id, request_hash, result, created_at)
               VALUES (?1, ?2, ?3, ?4, ?5, json_set(?6, '$.left', json((
                 SELECT json_group_array(json_object('taskId', id, 'version', version)) FROM tasks
                 WHERE area_id = ?4 AND id IN (SELECT value FROM json_each(?8))))), ?7)`,
            )
            .bind(
              retry.principal,
              retry.operation,
              retry.key,
              areaId,
              retry.requestHash,
              JSON.stringify(newTask ? { ...result, newTask: true } : result),
              at,
              JSON.stringify(left),
            )
        : this.#insert('write_receipts', {
            principal: retry.principal,
            operation: retry.operation,
            idempotency_key: retry.key,
            area_id: areaId,
            request_hash: retry.requestHash,
            result: JSON.stringify(result),
            created_at: at,
          }),
    ];
  }

  async #result(
    areaId: AreaId,
    taskId: string,
    created: readonly string[],
    replayed: boolean,
    epics: readonly string[] = [],
    reusedApproval?: string,
  ): Promise<WriteResult> {
    const approvals = reusedApproval === undefined ? [] : [reusedApproval];
    const tasks = (await this.#reads.taskRows(areaId, [taskId, ...created, ...epics, ...approvals])).map(toTask);
    const found = (id: string) => tasks.find((candidate) => candidate.id === id) ?? refuse('not_found');
    return {
      task: found(taskId),
      created: created.map(found),
      ...(reusedApproval === undefined ? {} : { reusedApproval: found(reusedApproval) }),
      ...(epics.length === 0 ? {} : { epics: epics.map(found) }),
      replayed,
    };
  }

  /** A recorded write's answer as it stands now, with the comment it added, if any; a task it wrote that moved since is read where it is now. */
  async #recordedResult(recorded: Record<string, Json>, taskId: string): Promise<WriteResult> {
    const epics = Array.isArray(recorded.epics) ? (recorded.epics as string[]) : [];
    const created = recorded.created as string[];
    const approvalId = typeof recorded.reusedApproval === 'string' ? recorded.reusedApproval : undefined;
    const ids = [taskId, ...created, ...epics, ...(approvalId === undefined ? [] : [approvalId])];
    const tasks = await this.#tasksNow(ids);
    const byId = new Map(ids.map((id, index) => [id, tasks[index]]));
    const found = (id: string) => byId.get(id) ?? refuse('not_found');
    const task = found(taskId);
    const result: WriteResult = {
      task,
      created: created.map(found),
      ...(approvalId === undefined ? {} : { reusedApproval: found(approvalId) }),
      ...(epics.length === 0 ? {} : { epics: epics.map(found) }),
      replayed: true,
    };
    if (typeof recorded.commentId !== 'string') return result;
    const comment = (await this.#reads.listComments(task.areaId, task.id)).find(
      (candidate) => candidate.id === recorded.commentId,
    );
    return comment === undefined ? result : { ...result, comment };
  }

  async #replay(retry: Retry | undefined, areaId: AreaId): Promise<WriteResult | null> {
    const recorded = await this.#recorded(retry, areaId);
    if (recorded === null) return null;
    return this.#recordedResult(recorded, recorded.taskId as string);
  }

  async recordedWrite(areaId: AreaId, retryInput: Retry): Promise<WriteResult | null> {
    const retry = check.retry(retryInput) ?? check.invalid('a retry identity is required');
    const recorded = await this.#recorded(retry, areaId);
    if (recorded === null) return null;
    // A comment's record names no task: its key was used for another kind of request.
    if (typeof recorded.taskId !== 'string') refuse('retry_conflict');
    return this.#recordedResult(recorded, recorded.taskId);
  }

  async recordUnchanged(
    areaId: AreaId,
    taskId: string,
    expectedVersion: number,
    retryInput: Retry,
  ): Promise<WriteResult> {
    const retry = check.retry(retryInput) ?? check.invalid('a retry identity is required');
    if (!Number.isInteger(expectedVersion) || expectedVersion < 1)
      check.invalid('expectedVersion must be the version you read, a whole number of 1 or more');
    const replayed = await this.#replay(retry, areaId);
    if (replayed !== null) return replayed;
    try {
      await this.#db.batch([
        ...this.#staleReceipt(retry),
        this.#db
          .prepare(
            `INSERT INTO write_guard (ok, refusal) SELECT EXISTS (
               SELECT 1 FROM tasks WHERE id = ?1 AND area_id = ?2
             ), 'not_found'`,
          )
          .bind(taskId, areaId),
        // The guard, not an earlier read, decides: the task must stand at the
        // version the caller planned from when the record lands.
        this.#db
          .prepare(
            `INSERT INTO write_guard (ok, refusal) SELECT EXISTS (
               SELECT 1 FROM tasks WHERE id = ?1 AND area_id = ?2 AND version = ?3
             ), 'version_conflict'`,
          )
          .bind(taskId, areaId, expectedVersion),
        ...this.#receipt(retry, areaId, { taskId, created: [] }, this.#now(), [taskId]),
      ]);
    } catch (error) {
      // The same retried request may have recorded its answer while this one ran.
      const replay = await this.#replay(retry, areaId);
      if (replay !== null) return replay;
      failureOf(error);
      refuse('retry_conflict');
    }
    return this.#result(areaId, taskId, [], false);
  }

  async #areaOf(areaId: AreaId): Promise<Area> {
    return (await this.#reads.area(areaId)) ?? refuse('not_found', 'The Area does not exist.');
  }

  /** The id the parent's next child takes: its id, a dot and one more than the highest child number used. */
  async #childId(parentId: string): Promise<string> {
    return `${parentId}.${await this.#childNumber(parentId)}`;
  }

  /** One more than the highest child number the parent's children, or their former ids, use. */
  async #childNumber(parentId: string): Promise<number> {
    const row = await this.#db
      // The pattern is one bound value, so SQLite reaches it through the primary key's index.
      .prepare(
        // A child number a moved child left behind stays its former id, so it is never given again.
        `SELECT coalesce(max(CAST(substr(id, length(?1) + 2) AS INTEGER)), 0) + 1 AS next FROM (
           SELECT id FROM tasks WHERE id GLOB ?2 UNION ALL SELECT alias FROM task_aliases WHERE alias GLOB ?2)`,
      )
      .bind(parentId, `${parentId}.[0-9]*`)
      .first<{ next: number }>();
    return row?.next ?? 1;
  }

  async #existing(areaId: AreaId | null, taskIds: readonly string[]): Promise<Map<string, StoredTaskRow>> {
    if (taskIds.length === 0) return new Map();
    const { results } = await this.#db
      .prepare(
        `SELECT t.* FROM (SELECT DISTINCT value AS id FROM json_each(?1)) wanted CROSS JOIN tasks t ON t.id = wanted.id` +
          (areaId === null ? '' : ' WHERE t.area_id = ?2'),
      )
      .bind(...(areaId === null ? [JSON.stringify(taskIds)] : [JSON.stringify(taskIds), areaId]))
      .all<StoredTaskRow>();
    const found = new Map(results.map((row) => [row.id, row]));
    for (const id of taskIds) if (!found.has(id)) refuse('not_found', `There is no task ${id}.`);
    return found;
  }

  /**
   * The statements that close or reopen, on their own, the epics a write
   * leaves with their acceptance met and every child closed, or with one
   * child open again (epicChange). Each is recorded as Ntasks's change,
   * climbing to the epic each one is under. An epic
   * the write changes itself is among them only when the write takes its
   * keep-open label off (`unkept`) or revises a Project brief. The statements go after the write's own, in its batch, and fail it
   * with version_conflict when the tasks under an epic changed since they
   * were read, so the caller decides again.
   */
  async #epicsAfter(
    moved: readonly Moved[],
    at: string,
    unkept: ReadonlyMap<string, string> = new Map(),
    recheckProject?: string,
  ): Promise<{ readonly statements: Statement[]; readonly epics: string[] }> {
    const formerIds = moved.flatMap((task) => (task.formerId === undefined ? [] : [task.formerId]));
    // A task this write moves to another Area is read by its old id, and the batch gives it its new one.
    const renamed = new Map(moved.flatMap((task) => (task.formerId === undefined ? [] : [[task.formerId, task.id]])));
    const written = new Set([...moved.map((task) => task.id), ...formerIds]);
    const left = new Map<string, Placed>(moved.map((task) => [task.id, task]));
    // Each epic waits in the queue at most once, with the first cause that reached it.
    const queue = new Map<string, EpicCause>([...unkept.keys()].map((epicId) => [epicId, { kind: 'unkept' }]));
    if (recheckProject) queue.set(recheckProject, { kind: 'project' });
    const visit = (epicId: string | null, cause: EpicCause) => {
      if (epicId !== null && (!written.has(epicId) || left.get(epicId)?.closed) && !queue.has(epicId))
        queue.set(epicId, cause);
    };
    /** The Project the task `parentId` names is in, itself included; null when it is in none. */
    const projectAbove = async (parentId: string) =>
      (
        await this.#db
          .prepare(
            `WITH RECURSIVE above(id, parent_id, area_id) AS (
               SELECT id, parent_id, area_id FROM tasks WHERE id = ?1
               UNION
               SELECT p.id, p.parent_id, p.area_id FROM above
               CROSS JOIN tasks p ON p.id = above.parent_id AND p.area_id = above.area_id
             )
             SELECT above.id FROM above CROSS JOIN projects p ON p.root_task_id = above.id LIMIT 1`,
          )
          .bind(parentId)
          .first<{ id: string }>()
      )?.id ?? null;
    // A closed phase can stay closed while its own work changes. Recheck its Project without reopening the phase.
    const visitProjectAbove = async (parentId: string | null, cause: EpicCause) => {
      if (parentId === null) return;
      const root = await projectAbove(parentId);
      if (root !== null && !written.has(root)) visit(root, cause);
    };
    for (const task of moved) {
      const { before } = task;
      const movedOut = before !== null && before.parentId !== task.parentId;
      if (
        before !== null &&
        !movedOut &&
        before.closed === task.closed &&
        before.parked === task.parked &&
        task.closedAgain !== true
      )
        continue;
      if (movedOut) visit(before.parentId, { kind: 'moved-out', child: task.id });
      // A task already closed that moves in closes nothing itself; it only completes the epic.
      const kind = movedOut && before.closed && task.closed ? 'moved-in' : task.parked ? 'parked' : 'closed';
      visit(task.parentId, { kind, child: task.id });
    }
    const checks = new Map<string, number>();
    type EpicRow = {
      readonly area_id: AreaId;
      readonly type: TaskType;
      readonly status: TaskStatus;
      readonly parent_id: string | null;
      readonly acceptance: string;
      readonly closed_by: string | null;
      readonly assignee_for: string | null;
      readonly work: string;
      readonly kept: number;
      readonly bounded: number;
      readonly delivered: number;
    };
    const read = new Map<string, EpicRow | null>();
    const decided = new Map<string, Placed & { readonly reason: string | null }>();
    // One per epic, from its last check, which saw every change this write makes under it.
    const guards = new Map<string, Statement>();
    const projectGuards = new Map<string, Statement>();
    for (const [epicId, cause] of queue) {
      queue.delete(epicId);
      const count = (checks.get(epicId) ?? 0) + 1;
      checks.set(epicId, count);
      if (count > EPIC_CHECKS) continue;
      if (written.has(epicId) && cause.kind !== 'unkept' && cause.kind !== 'project') {
        await visitProjectAbove(left.get(epicId)?.parentId ?? null, cause);
        continue;
      }
      if (!read.has(epicId)) {
        read.set(
          epicId,
          await this.#db
            .prepare(
              // A move leaves an epic of another area; any other write's epics are in its area.
              `SELECT area_id, type, status, parent_id, acceptance, closed_by, assignee_for, work,
                 delivery_stage IS NOT NULL OR unpushed_commit IS NOT NULL AS delivered,
                 EXISTS (SELECT 1 FROM task_labels WHERE task_id = ?1 AND label = ?2) AS kept,
                 EXISTS (SELECT 1 FROM projects WHERE root_task_id = ?1) AS bounded
               FROM tasks WHERE id = ?1`,
            )
            .bind(epicId, KEEP_OPEN)
            .first<EpicRow>(),
        );
      }
      const epic = read.get(epicId);
      if (epic === null || epic === undefined) continue;
      if (epic.type !== 'epic') {
        if (epic.status === 'closed') await visitProjectAbove(epic.parent_id, cause);
        continue;
      }
      const excluded = JSON.stringify([...left.keys(), ...formerIds]);
      const { results } = await this.#db
        .prepare(
          `SELECT status, resolution FROM tasks INDEXED BY tasks_by_parent
           WHERE parent_id = ?1 AND id NOT IN (SELECT value FROM json_each(?2))`,
        )
        .bind(epicId, excluded)
        .all<{ status: TaskStatus; resolution: TaskResolution | null }>();
      const placement = left.get(epicId);
      const parentId = placement === undefined ? epic.parent_id : placement.parentId;
      // Nesting a root epic removes its Project designation before these guards run.
      const project = parentId === null && (epic.bounded === 1 || epicId === recheckProject);
      const kept = cause.kind !== 'unkept' && epic.kept === 1;
      const acceptance = unkept.get(epicId) ?? epic.acceptance;
      // Check the children and the epic's own completion rules after the explicit changes in the batch.
      guards.set(
        epicId,
        this.#db
          .prepare(
            `INSERT INTO write_guard (ok, refusal)
             SELECT count(*) = ?3 AND coalesce(sum(status <> 'closed'), 0) = ?4
               AND coalesce(sum(resolution = 'done'), 0) = ?7
               AND coalesce(sum(resolution = 'already-handled'), 0) = ?12
               AND EXISTS (SELECT 1 FROM task_labels WHERE task_id = ?1 AND label = ?5) = ?6
               AND EXISTS (SELECT 1 FROM projects WHERE root_task_id = ?1) = ?9
               AND EXISTS (SELECT 1 FROM tasks WHERE id = ?1 AND (?9 OR acceptance = ?8)
                 AND (?10 IS NULL OR status = ?10))
               AND coalesce(sum(status = 'deferred'), 0) = ?11, 'version_conflict'
             FROM tasks INDEXED BY tasks_by_parent WHERE parent_id = ?1 AND id NOT IN (SELECT value FROM json_each(?2))`,
          )
          .bind(
            epicId,
            excluded,
            results.length,
            results.filter((row) => row.status !== 'closed').length,
            KEEP_OPEN,
            kept ? 1 : 0,
            results.filter((row) => row.resolution === 'done').length,
            acceptance,
            project ? 1 : 0,
            project && !written.has(epicId) ? epic.status : null,
            results.filter((row) => row.status === 'deferred').length,
            results.filter((row) => row.resolution === 'already-handled').length,
          ),
      );
      const children = [
        ...results.map((row) => ({
          closed: row.status === 'closed',
          resolution: row.resolution,
          parked: row.status === 'deferred',
        })),
        ...[...left.values()].filter((task) => task.parentId === epicId),
      ];
      const parked = children.some((child) => child.parked);
      // A parked task leaves the work of a Project, and of each epic in one, as complete as its other tasks.
      const inProject = project || (parked && parentId !== null && (await projectAbove(parentId)) !== null);
      const standing = decided.get(epicId);
      const status = standing === undefined ? epic.status : standing.closed ? 'closed' : 'open';
      const closedBy = standing === undefined ? epic.closed_by : standing.closed ? NTASKS_ACTOR : null;
      let change = epicChange(
        {
          type: 'epic',
          status,
          labels: kept ? [KEEP_OPEN] : [],
          closedBy,
          acceptance,
          project,
          inProject,
        },
        children,
      );
      projectGuards.delete(epicId);
      if (project && change !== 'reopen' && (change !== null || status === 'closed')) {
        const placements = [...left].map(([id, task]) => ({
          id,
          parentId: task.parentId,
          settled: task.closed || task.parked,
        }));
        const open = await this.#db
          .prepare(`SELECT ${OPEN_PROJECT_DESCENDANT} AS open`)
          .bind(epicId, epic.area_id, excluded, JSON.stringify(placements))
          .first<{ open: number }>();
        const hasOpen = open?.open === 1;
        if (hasOpen) change = status === 'closed' ? 'reopen' : null;
        projectGuards.set(
          epicId,
          this.#db
            .prepare(
              `INSERT INTO write_guard (ok, refusal) VALUES (${OPEN_PROJECT_DESCENDANT} = ?5, 'version_conflict')`,
            )
            .bind(epicId, epic.area_id, '[]', '[]', hasOpen ? 1 : 0),
        );
      }
      if (
        change !== null &&
        change !== 'reopen' &&
        (await this.#reads.unclassifiedDiscoveryIds(epic.area_id, epicId, 1)).length > 0
      ) {
        change = null;
      }
      if (change === null) {
        if (status === 'closed') await visitProjectAbove(parentId, cause);
        continue;
      }
      const placed = {
        parentId,
        closed: change !== 'reopen',
        resolution: change === 'reopen' ? null : change.close,
        parked: false,
        reason: change === 'reopen' ? null : epicCloseReason(cause, inProject && parked),
      };
      decided.set(epicId, placed);
      left.set(epicId, placed);
      visit(parentId, { kind: 'closed', child: epicId });
    }
    const statements: Statement[] = [...guards.values()];
    const epics: string[] = [];
    // An epic this batch closes, such as a child epic closing with its parent, is no open task to link to.
    // A task the write only comments on stays as it was, so it can still take a link.
    const unlinked = new Set([...written, ...[...decided].flatMap(([id, placed]) => (placed.closed ? [id] : []))]);
    for (const [epicId, placed] of decided) {
      const epic = read.get(epicId)!;
      // An epic closed and opened again in one write is left as it was.
      if (placed.closed === (epic.status === 'closed')) continue;
      epics.push(epicId);
      const actor: Actor = { name: NTASKS_ACTOR };
      if (placed.closed) {
        const work = JSON.parse(epic.work) as Record<string, unknown>;
        // An epic this write also changes is left without them: its links may change in the same batch.
        const named =
          placed.resolution !== null && DROPPED.includes(placed.resolution) && !written.has(epicId)
            ? await this.#namedLinksOf(epicId, actor, at, renamed, unlinked)
            : { statements: [], links: null };
        statements.push(
          this.#noUnclassifiedDiscoveries(epic.area_id, epicId),
          this.#db
            .prepare(
              `UPDATE tasks SET status = 'closed', closed_at = ?1, close_reason = ?2, resolution = ?3,
                 duplicate_of = NULL, closed_by = ?4, closed_model = NULL, close_link = NULL, close_acceptance = NULL, close_test = NULL,
                 assignee_for = NULL, work = '{}', version = version + 1, updated_at = ?1
               WHERE id = ?5 AND area_id = ?6 AND status <> 'closed'`,
            )
            .bind(at, placed.reason, placed.resolution, NTASKS_ACTOR, epicId, epic.area_id),
          this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
          this.#eventAtVersion(epicId, 'closed', actor, at, {
            status: 'closed',
            close: {
              at,
              reason: placed.reason,
              resolution: placed.resolution,
              duplicateOf: null,
              by: NTASKS_ACTOR,
              model: null,
              link: null,
              acceptance: null,
            },
            // An epic the write changes may have taken a helper or work details in it, so both are recorded cleared.
            ...(epic.assignee_for === null && !written.has(epicId) ? {} : { assigneeFor: null }),
            ...(Object.keys(work).length === 0 && !written.has(epicId) ? {} : { work: {} }),
            ...(named.links === null ? {} : { dependencies: named.links }),
          }),
          ...named.statements,
        );
      } else {
        statements.push(
          this.#db
            .prepare(
              `UPDATE tasks SET status = 'open', closed_at = NULL, close_reason = NULL, resolution = NULL,
                 duplicate_of = NULL, closed_by = NULL, closed_model = NULL, close_link = NULL, close_acceptance = NULL, close_test = NULL,
                 ${DELIVERY_COLUMNS.map((column) => `${column} = NULL`).join(', ')},
                 version = version + 1, updated_at = ?1
               WHERE id = ?2 AND area_id = ?3 AND status = 'closed'
                 AND (closed_by = ?4 OR EXISTS (SELECT 1 FROM projects WHERE root_task_id = ?2))`,
            )
            .bind(at, epicId, epic.area_id, NTASKS_ACTOR),
          this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
          this.#eventAtVersion(epicId, 'reopened', actor, at, {
            status: 'open',
            close: null,
            ...(epic.delivered === 0 ? {} : { delivery: null }),
          }),
        );
      }
    }
    return { statements: [...statements, ...projectGuards.values()], epics };
  }

  /** A history event of `taskId` at the version the batch leaves it at when the statement runs. */
  #eventAtVersion(taskId: string, kind: TaskEventKind, actor: Actor, at: string, changes: JsonObject): Statement {
    return this.#db
      .prepare(
        `INSERT INTO task_events (task_id, area_id, version, kind, actor, model, at, changes)
         SELECT id, area_id, version, ?2, ?3, ?4, ?5, ?6 FROM tasks WHERE id = ?1`,
      )
      .bind(taskId, kind, actor.name, actor.model ?? null, at, JSON.stringify(changes));
  }

  async createArea(input: CreateAreaInput): Promise<Area> {
    const id = check.text(input?.id, 'id', 64, true);
    const key = check.text(input.key, 'key', 128, true);
    const name = check.text(input.name, 'name', 128, true);
    if (input.prefix === 'rule') check.invalid('The rule prefix is reserved for workspace rules.');
    if (typeof input.prefix !== 'string' || !/^[a-z0-9]{1,32}$/u.test(input.prefix)) {
      check.invalid('prefix must be 1 to 32 lowercase letters or digits, with no hyphen');
    }
    try {
      await this.#insert('areas', { id, key, name, prefix: input.prefix, created_at: this.#now() }).run();
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed'))
        check.invalid('another Area already uses this id, key or prefix');
      throw error;
    }
    return this.#areaOf(id as AreaId);
  }

  async updateArea(areaId: AreaId, change: AreaChange): Promise<Area> {
    await this.#areaOf(areaId);
    const set = (column: string, value: Bindable) =>
      this.#db.prepare(`UPDATE areas SET ${column} = ?2 WHERE id = ?1`).bind(areaId, value);
    const statements: Statement[] = [];
    if (change.name !== undefined) {
      const name = check.text(change.name, 'name', 128, true).trim();
      if (/[\r\n]/u.test(name)) check.invalid('name must be one line');
      statements.push(set('name', name));
    }
    if (change.deploys !== undefined) {
      if (typeof change.deploys !== 'boolean') check.invalid('deploys must be true or false');
      statements.push(set('deploys', change.deploys ? 1 : 0));
    }
    if (change.disabled !== undefined) {
      if (typeof change.disabled !== 'boolean') check.invalid('disabled must be true or false');
      // Disabling a disabled area keeps the time it was first disabled.
      statements.push(
        this.#db
          .prepare('UPDATE areas SET disabled_at = CASE WHEN ?2 THEN coalesce(disabled_at, ?3) END WHERE id = ?1')
          .bind(areaId, change.disabled, this.#now()),
      );
    }
    if (change.website !== undefined) {
      const url = change.website === null ? null : check.httpUrl(change.website.url);
      if (change.website !== null && url === null) check.invalid('website must be an http or https URL');
      statements.push(set('website_url', url));
      // The icons belong to the website they were read from: a new website, or none, replaces them.
      statements.push(this.#db.prepare('DELETE FROM area_icons WHERE area_id = ?1').bind(areaId));
      for (const scheme of ICON_SCHEMES) {
        const icon = change.website?.icons[scheme] ?? null;
        if (icon !== null) statements.push(this.#iconInsert(areaId, scheme, icon));
      }
    }
    if (statements.length > 0) await this.#db.batch(statements);
    return this.#areaOf(areaId);
  }

  #iconInsert(areaId: AreaId, scheme: IconScheme, icon: AreaIcon): Statement {
    const sourceUrl = check.httpUrl(icon.sourceUrl) ?? check.invalid('icon.sourceUrl must be an http or https URL');
    if (!(AREA_ICON_TYPES as readonly string[]).includes(icon.contentType))
      check.invalid(`icon.contentType must be one of ${AREA_ICON_TYPES.join(', ')}`);
    if (
      !(icon.bytes instanceof ArrayBuffer) ||
      icon.bytes.byteLength === 0 ||
      icon.bytes.byteLength > AREA_ICON_MAX_BYTES
    )
      check.invalid(`icon.bytes must hold 1 to ${AREA_ICON_MAX_BYTES} bytes`);
    return this.#db
      .prepare(
        'INSERT INTO area_icons (area_id, scheme, source_url, content_type, bytes, read_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6)',
      )
      .bind(areaId, scheme, sourceUrl, icon.contentType, icon.bytes, this.#now());
  }

  async reportDelivery(
    areaIdsInput: readonly string[],
    signalInput: DeliverySignal,
    actorInput: Actor,
    options: DeliveryOptions = {},
  ): Promise<DeliveryMove[]> {
    const actor = check.actor(actorInput);
    const signal = check.deliverySignal(signalInput);
    if (!Array.isArray(areaIdsInput) || !areaIdsInput.every((id) => typeof id === 'string'))
      check.invalid('areaIds must be Area IDs');
    if (areaIdsInput.length === 0) return [];
    const turnOn = signal.stage === 'live' ? options.turnOnDeploys : undefined;
    const kept = new Set(turnOn?.except ?? []);
    // Only a merge names its merge commit: the one it says brought the work in, or else its only commit.
    const mergeCommit =
      signal.stage !== 'merged'
        ? null
        : (signal.mergeCommit ?? (signal.commits.length === 1 ? signal.commits[0]! : null));
    // The newest commit of the push that brought it, when that is another commit.
    const pushHead =
      mergeCommit === null
        ? undefined
        : (await this.pushHeads([mergeCommit])).find((push) => push.head !== mergeCommit);
    const commits = signal.stage === 'live' ? await this.#shippedBy(signal.commits) : signal.commits;
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const { results } = await this.#db
        .prepare(DELIVERY_CANDIDATES)
        .bind(
          JSON.stringify([...new Set(areaIdsInput)]),
          JSON.stringify(signal.pullRequests),
          JSON.stringify(commits),
          JSON.stringify(signal.taskIds ?? []),
          pushHead?.head ?? null,
        )
        .all<
          StoredTaskRow & {
            readonly deploys: number;
            readonly former_ids: string;
            readonly work_branch: string | null;
          }
        >();
      const at = this.#now();
      // The time the change reached the stage, as the sender knows it, but never later than now.
      const reached = signal.at !== undefined && signal.at < at ? signal.at : at;
      const statements: Statement[] = [];
      const moves: DeliveryMove[] = [];
      const turnedOn = new Set<string>();
      // A task it moves adds its repository to this list itself, by a trigger (store migration 0014).
      const repositories = results.length === 0 ? new Map<string, boolean>() : await this.#repositories();
      for (const row of results) {
        const current = deliveryOf(row);
        if (current === null) continue;
        // A deploy that started before the merge was a preview of the change, not the deploy that shipped it.
        // One in the same second counts: GitHub gives both times to the second, and a merge queue merges
        // only after its checks pass on its branch, so a preview there starts minutes before the merge.
        if (signal.mergedBy !== undefined && (current.mergedAt === null || current.mergedAt > signal.mergedBy))
          continue;
        // Its own commit is still only on the machine that made it, as far as this signal says.
        const byIdAlone =
          row.unpushed_commit !== null && !commits.some((commit) => sameCommit(commit, row.unpushed_commit!));
        // A commit message that names the task may belong to other work for it. A push to the branch its work named is
        // what tells a rebase of its own commit from that.
        if (byIdAlone && signal.branch !== undefined && signal.branch !== row.work_branch) continue;
        const recorded = current.repository ?? signal.repository ?? null;
        const repository = repositoryOf({ ...current, repository: recorded });
        // A repository whose merges go live has no deploy: nothing waits between its merge and live.
        const mergesLive = repository !== null && repositories.get(repository) === true;
        const turnsOn = turnOn !== undefined && row.deploys !== 1 && !kept.has(row.area_id);
        if (turnsOn && !turnedOn.has(row.area_id)) {
          turnedOn.add(row.area_id);
          statements.push(
            this.#db.prepare('UPDATE areas SET deploys = 1 WHERE id = ?1 AND deploys = 0').bind(row.area_id),
          );
        }
        // An Area that does not deploy has nothing after merged. A pushed commit has not merged anywhere.
        const stage: DeliveryStage =
          signal.stage === 'built'
            ? 'built'
            : mergesLive
              ? 'live'
              : signal.stage === 'live' && row.deploys !== 1 && !turnsOn
                ? 'merged'
                : signal.stage;
        // The pull request that shows the commit is the one whose merge moves the task on. It opens after its branch
        // is pushed, so it also completes a task that push already moved to built.
        const pullRequest =
          current.pullRequest ??
          (signal.stage === 'built' && signal.pullRequests.length === 1 ? signal.pullRequests[0]! : null);
        // The commit that names the task is its own under a new name, which is the only one the repository and its pull
        // request know. The close's history event keeps the old one.
        const ids = [row.id, ...(JSON.parse(row.former_ids) as string[])];
        const named = byIdAlone ? signal.taskIds?.find((id) => ids.includes(id)) : undefined;
        const renamed = named === undefined ? undefined : signal.taskCommits?.[named];
        const opens = stage === 'built' && current.stage === 'built' && pullRequest !== current.pullRequest;
        // A merge reported before GitHub's own word, such as by an agent naming only its pull request, records no
        // merge commit for a deploy to name: a later merge that names one completes it, with the earlier time.
        const completes =
          stage === 'merged' && current.stage === 'merged' && current.mergeCommit === null && mergeCommit !== null;
        // A push that lands several pull requests records its newest commit on each task it moves. The merge of the
        // task's own pull request then names which of the push's commits is its own.
        const advances = STAGE_ORDER[stage] > STAGE_ORDER[current.stage];
        const corrects =
          !advances &&
          pushHead !== undefined &&
          current.mergeCommit === pushHead.head &&
          current.pullRequest !== null &&
          signal.pullRequests.includes(current.pullRequest);
        if (!advances && !completes && !corrects && !opens) continue;
        const next: TaskDelivery = opens
          ? { ...current, pullRequest }
          : completes || corrects
            ? {
                ...current,
                mergeCommit,
                repository: recorded,
                mergedAt: current.mergedAt !== null && current.mergedAt < reached ? current.mergedAt : reached,
              }
            : {
                ...current,
                stage,
                commit: renamed ?? current.commit,
                pullRequest,
                mergeCommit: current.mergeCommit ?? mergeCommit,
                // The repository is where a merge or a deploy reached, so a built task names none.
                repository: stage === 'built' ? null : recorded,
                builtAt: stage === 'built' ? reached : current.builtAt,
                mergedAt: stage === 'merged' || signal.stage === 'merged' ? reached : current.mergedAt,
                liveAt: stage === 'live' ? reached : null,
              };
        statements.push(...this.#delivered(row, next, actor, at));
        moves.push({ taskId: row.id, areaId: row.area_id, stage: next.stage });
      }
      statements.push(...this.#pushed(signal, reached, at));
      if (statements.length === 0) return [];
      try {
        await this.#db.batch(statements);
        return moves;
      } catch (error) {
        // Another write changed a task this signal moves: read the tasks again and decide again.
        if (guardRefusalOf(messageOf(error)) === 'version_conflict') continue;
        throw error;
      }
    }
    refuse('version_conflict', 'The tasks this signal moves kept changing; send it again.');
  }

  /** Each repository whose changes moved a task, and whether its merges go live. */
  async #repositories(): Promise<Map<string, boolean>> {
    const { results } = await this.#db
      .prepare('SELECT name, merges_live FROM repositories')
      .all<{ readonly name: string; readonly merges_live: number }>();
    return new Map(results.map((row) => [row.name, row.merges_live === 1]));
  }

  /**
   * The statements that move `row`'s delivery to `next`: the versioned update,
   * its guard and its history event. It sets the stage, whose trigger lists
   * the task's repository, and only the other columns that change, since each
   * indexed column it sets writes its index entry again.
   */
  #delivered(row: StoredTaskRow, next: TaskDelivery, actor: Actor, at: string): Statement[] {
    const changed = Object.entries(deliveryColumns(next)).filter(
      ([column, value]) => column === 'delivery_stage' || row[column as keyof StoredTaskRow] !== value,
    );
    return [
      this.#db
        .prepare(
          `UPDATE tasks SET ${changed.map(([column], index) => `${column} = ?${index + 4}`).join(', ')},
             version = version + 1, updated_at = ?1
           WHERE id = ?2 AND version = ?3`,
        )
        .bind(at, row.id, row.version, ...changed.map(([, value]) => value)),
      this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
      this.#event({ id: row.id, areaId: row.area_id }, row.version + 1, 'updated', actor, at, {
        delivery: deliveryJson(next),
      }),
    ];
  }

  async setRepository(nameInput: string, mergesLive: boolean, actorInput: Actor): Promise<RepositoryResult> {
    const actor = check.actor(actorInput);
    const name = check.repositoryName(nameInput);
    if (typeof mergesLive !== 'boolean') check.invalid('mergesLive must be true or false');
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const known = await this.#db.prepare('SELECT 1 FROM repositories WHERE name = ?1').bind(name).first();
      if (known === null) refuse('not_found', `No change in ${name} moved a task here.`);
      const at = this.#now();
      const statements: Statement[] = [
        this.#db.prepare('UPDATE repositories SET merges_live = ?2 WHERE name = ?1').bind(name, mergesLive ? 1 : 0),
      ];
      const moves: DeliveryMove[] = [];
      if (mergesLive) {
        const { results } = await this.#db
          .prepare(MERGED_IN_REPOSITORY)
          .bind(name, `https://github.com/${name}/pull/`)
          .all<StoredTaskRow>();
        for (const row of results) {
          const current = deliveryOf(row);
          if (current?.stage !== 'merged' || repositoryOf(current) !== name) continue;
          // It went live when it merged: the repository has no deploy.
          statements.push(
            ...this.#delivered(row, { ...current, stage: 'live', liveAt: current.mergedAt ?? at }, actor, at),
          );
          moves.push({ taskId: row.id, areaId: row.area_id, stage: 'live' });
        }
      }
      try {
        await this.#db.batch(statements);
        return { repository: { name, mergesLive }, moved: moves };
      } catch (error) {
        // Another write changed a task this moves: read the tasks again and decide again.
        if (guardRefusalOf(messageOf(error)) === 'version_conflict') continue;
        throw error;
      }
    }
    refuse('version_conflict', `The tasks of ${name} kept changing; turn it on again.`);
  }

  /**
   * A push's commits, kept for PUSH_KEPT_MS with its newest commit and its
   * time, and the commits older than that removed; nothing for any other
   * signal. Only a push names its merge commit apart from its commits
   * (src/github.ts), and every signal names its repository.
   */
  #pushed(signal: DeliverySignal, pushedAt: string, at: string): Statement[] {
    if (signal.stage !== 'merged' || signal.mergeCommit === undefined || signal.repository === undefined) return [];
    const since = new Date(Date.parse(at) - PUSH_KEPT_MS).toISOString();
    // Store the head with the first part. Later parts and redeliveries use its time for the indexed deploy lookup.
    const commits = new Set([signal.mergeCommit, ...signal.commits]);
    return [
      this.#db.prepare('DELETE FROM pushed_commits WHERE pushed_at < ?1').bind(since),
      this.#db
        .prepare(
          `INSERT INTO pushed_commits (commit_sha, repository, head, pushed_at)
           SELECT value, ?2, ?3, coalesce(
             (SELECT pushed_at FROM pushed_commits WHERE commit_sha = ?3 AND repository = ?2 AND head = ?3), ?4
           ) FROM json_each(?1) WHERE true
           ON CONFLICT (commit_sha, repository) DO NOTHING`,
        )
        .bind(JSON.stringify([...commits]), signal.repository, signal.mergeCommit, pushedAt),
    ];
  }

  /**
   * The push that brought this commit onto a default branch within
   * PUSH_KEPT_MS, the first one when several did; null when none did. Two
   * commits match when one starts with the other, as a signal matches them.
   */
  async #pushOf(commit: string, at: string): Promise<PushedCommit | null> {
    const since = new Date(Date.parse(at) - PUSH_KEPT_MS).toISOString();
    const row = await this.#db
      .prepare(
        `SELECT c.repository, c.head, c.pushed_at, coalesce(r.merges_live, 0) AS merges_live
         FROM pushed_commits c LEFT JOIN repositories r ON r.name = c.repository
         WHERE c.commit_sha >= substr(?1, 1, 7) AND c.commit_sha < substr(?1, 1, 7) || 'g'
           AND (substr(?1, 1, length(c.commit_sha)) = c.commit_sha OR substr(c.commit_sha, 1, length(?1)) = ?1)
           AND c.pushed_at >= ?2
         ORDER BY c.pushed_at LIMIT 1`,
      )
      .bind(commit, since)
      .first<{ repository: string; head: string; pushed_at: string; merges_live: number }>();
    return row === null
      ? null
      : { repository: row.repository, head: row.head, pushedAt: row.pushed_at, mergesLive: row.merges_live === 1 };
  }

  /** These deployed commits, with the rest of each push whose newest commit is one of them: its deploy shipped them all. */
  async #shippedBy(commits: readonly string[]): Promise<readonly string[]> {
    const { results } = await this.#db
      .prepare(
        // A push's commits are kept with one time, whose index finds them.
        `SELECT c.commit_sha AS "commit" FROM json_each(?1) w
         CROSS JOIN pushed_commits newest
           ON newest.commit_sha >= substr(w.value, 1, 7) AND newest.commit_sha < substr(w.value, 1, 7) || 'g'
         CROSS JOIN pushed_commits c INDEXED BY pushed_commits_by_age
           ON c.pushed_at = newest.pushed_at AND c.repository = newest.repository AND c.head = newest.head
         WHERE newest.head = newest.commit_sha AND c.commit_sha <> newest.commit_sha
           AND (substr(w.value, 1, length(newest.commit_sha)) = newest.commit_sha
             OR substr(newest.commit_sha, 1, length(w.value)) = w.value)`,
      )
      .bind(JSON.stringify(commits))
      .all<{ commit: string }>();
    return [...new Set([...commits, ...results.map((row) => row.commit)])];
  }

  /** The newest commit of the push that brought each of these exact commits, for those a push within PUSH_KEPT_MS brought. */
  async pushHeads(commits: readonly string[]): Promise<PushHead[]> {
    const { results } = await this.#db
      .prepare(
        `SELECT c.commit_sha AS "commit", c.repository, c.head
         FROM json_each(?1) w CROSS JOIN pushed_commits c ON c.commit_sha = w.value`,
      )
      .bind(JSON.stringify(commits))
      .all<PushHead>();
    return results;
  }

  /** A page of open tasks awaiting a deployment of these exact commits. The trusted
   * event is committed with the merge comment, so a partial webhook retry cannot miss it. */
  async openGitHubMerges(
    areaIds: readonly AreaId[],
    repository: string,
    commits: readonly string[],
    after: number,
  ): Promise<OpenGitHubMerge[]> {
    const { results } = await this.#db
      .prepare(
        `${OPEN_GITHUB_MERGES}
         SELECT seq, task_id, area_id, merge FROM recorded
         WHERE live_at IS NULL AND repository = ?3 AND merge_commit IN (SELECT value FROM json_each(?4)) AND seq > ?5
         ORDER BY seq LIMIT ?6`,
      )
      .bind(
        JSON.stringify(areaIds),
        GITHUB_DELIVERY_ACTOR,
        repository,
        JSON.stringify(commits),
        after,
        TASK_LIMITS.page,
      )
      .all<{ seq: number; task_id: string; area_id: AreaId; merge: string }>();
    return results.map(({ seq, task_id, area_id, merge }) => ({
      seq,
      taskId: task_id,
      areaId: area_id,
      merge: JSON.parse(merge) as OpenGitHubMerge['merge'],
    }));
  }

  /** Pending deploys in the order the GitHub alarm scans commits. */
  async openGitHubDeploys(
    areaIds: readonly AreaId[],
    owners: readonly string[],
    observedSince: string,
    scan: { readonly next: string; readonly since: string } | undefined,
    limit: number,
  ): Promise<{ changes: OpenGitHubDeploy[]; rescan: boolean }> {
    const sql = `${OPEN_GITHUB_MERGES}, commits AS (
      SELECT repository, merge_commit, max(merged_at) AS merged_at, max(observed_at) AS observed_at, max(live_at) AS live_at
      FROM recorded WHERE observed_at >= ?4
        AND substr(repository, 1, instr(repository, '/') - 1) IN (SELECT value FROM json_each(?3))
      GROUP BY repository, merge_commit
    ), positions AS (
      SELECT *, merged_at || ' ' || repository || ' ' || merge_commit AS position FROM commits
    )`;
    const areas = JSON.stringify(areaIds);
    const accounts = JSON.stringify(owners);
    // The latest deployed merge in each repository can prove an earlier one shipped.
    // Deployed commits do not take a place in the page of commits to check.
    const { results } = await this.#db
      .prepare(
        `${sql}, page AS (
        SELECT * FROM positions WHERE live_at IS NULL AND (?5 IS NULL OR position <= ?5)
        ORDER BY position DESC LIMIT ?6
      ), deployed AS (
        SELECT *, row_number() OVER (PARTITION BY repository ORDER BY position DESC) AS rank
        FROM positions WHERE live_at IS NOT NULL
      )
      SELECT * FROM page UNION ALL
      SELECT repository, merge_commit, merged_at, observed_at, live_at, position FROM deployed WHERE rank = 1
      ORDER BY position DESC`,
      )
      .bind(areas, GITHUB_DELIVERY_ACTOR, accounts, observedSince, scan?.next ?? null, limit)
      .all<{
        repository: string;
        merge_commit: string;
        merged_at: string;
        observed_at: string;
        live_at: string | null;
        position: string;
      }>();
    const newer =
      scan === undefined
        ? null
        : await this.#db
            .prepare(`${sql} SELECT 1 FROM positions WHERE position > ?5 AND observed_at > ?6 LIMIT 1`)
            .bind(areas, GITHUB_DELIVERY_ACTOR, accounts, observedSince, scan.next, scan.since)
            .first();
    return {
      changes: results.map(({ repository, merge_commit, merged_at, observed_at, live_at, position }) => ({
        liveAt: live_at,
        repository,
        mergeCommit: merge_commit,
        mergedAt: merged_at,
        updatedAt: observed_at,
        position,
      })),
      rescan: newer !== null,
    };
  }

  /** A merge GitHub reported while this task still needed acceptance evidence. */
  async #githubMergeOf(taskId: string, value: string): Promise<RecordedGitHubMerge | null> {
    const pullRequest = pullRequestUrl(value);
    const pull = pullRequest === null ? null : githubPullOf(pullRequest);
    if (pull === null) return null;
    const row = await this.#db
      .prepare(
        `SELECT json_extract(e.changes, '$.githubMerge.commit') AS head,
          json_extract(e.changes, '$.githubMerge.at') AS merged_at,
          json_extract(e.changes, '$.githubMerge.deployedAt') AS deployed_at,
          json_extract(e.changes, '$.githubMerge.headCommit') AS head_commit,
          json_extract(e.changes, '$.githubMerge.workCommit') AS work_commit,
          coalesce(r.merges_live, 0) AS merges_live
         FROM task_events e INDEXED BY task_events_by_actor
         LEFT JOIN repositories r ON r.name = ?3
         WHERE e.task_id = ?1 AND e.actor = ?2 AND e.kind = 'updated'
           AND json_extract(e.changes, '$.githubMerge.pullRequest') = ?4
         ORDER BY e.at DESC, e.seq DESC LIMIT 1`,
      )
      .bind(taskId, GITHUB_DELIVERY_ACTOR, pull.repository, pullRequest)
      .first<{
        head: string;
        merged_at: string;
        deployed_at: string | null;
        head_commit: string | null;
        work_commit: string | null;
        merges_live: number;
      }>();
    return row === null
      ? null
      : {
          repository: pull.repository,
          head: row.head,
          pushedAt: row.merged_at,
          mergesLive: row.merges_live === 1,
          deployedAt: row.deployed_at,
          headCommit: row.head_commit,
          workCommit: row.work_commit,
        };
  }

  async setGoalPlacement(
    areaId: AreaId,
    taskId: string,
    goalId: GoalId | null,
    actorInput: Actor,
    retryInput?: Retry,
  ): Promise<WriteResult> {
    const actor = check.actor(actorInput);
    const retry = check.retry(retryInput);
    const recorded = { taskId, created: [] };
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const replayed = await this.#replay(retry, areaId);
      if (replayed !== null) return replayed;
      const current = await this.#db
        .prepare(
          'SELECT t.version, t.parent_id, gp.goal_id FROM tasks t LEFT JOIN goal_placements gp ON gp.root_task_id = t.id WHERE t.id = ?2 AND t.area_id = ?1',
        )
        .bind(areaId, taskId)
        .first<{ version: number; parent_id: string | null; goal_id: GoalId | null }>();
      if (current === null) refuse('not_found', 'This Area does not hold that task.');
      if (current.parent_id !== null)
        refuse('invalid', 'Set the Goal on the root task. Other tasks inherit that Goal.');
      if (goalId === current.goal_id) {
        return retry === undefined
          ? this.#result(areaId, taskId, [], false)
          : this.recordUnchanged(areaId, taskId, current.version, retry);
      }
      if (
        goalId !== null &&
        (await this.#db.prepare('SELECT id FROM goals WHERE id = ?2 AND area_id = ?1').bind(areaId, goalId).first()) ===
          null
      )
        refuse('not_found', 'This Area does not hold that Goal.');
      const placement =
        goalId === null
          ? this.#db.prepare('DELETE FROM goal_placements WHERE root_task_id = ?1').bind(taskId)
          : this.#db
              .prepare(
                'INSERT INTO goal_placements (root_task_id, goal_id) VALUES (?1, ?2) ON CONFLICT (root_task_id) DO UPDATE SET goal_id = excluded.goal_id',
              )
              .bind(taskId, goalId);
      const at = this.#now();
      try {
        await this.#db.batch([
          ...this.#staleReceipt(retry),
          this.#db
            .prepare(
              'UPDATE tasks SET version = version + 1, updated_at = ?1 WHERE id = ?2 AND area_id = ?3 AND version = ?4',
            )
            .bind(at, taskId, areaId, current.version),
          this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
          placement,
          this.#event({ id: taskId, areaId }, current.version + 1, 'updated', actor, at, {
            primaryGoalId: goalId,
          }),
          ...this.#receipt(retry, areaId, recorded, at, [taskId]),
        ]);
        return await this.#result(areaId, taskId, [], false);
      } catch (error) {
        if (guardRefusalOf(messageOf(error)) === 'version_conflict') continue;
        failureOf(error);
        return (await this.#replay(retry, areaId)) ?? refuse('retry_conflict');
      }
    }
    return refuse('version_conflict');
  }

  async #designatesProject(taskId: string): Promise<boolean> {
    return (await this.#db.prepare('SELECT 1 FROM projects WHERE root_task_id = ?1').bind(taskId).first()) !== null;
  }

  async createBoundedProject(
    areaId: AreaId,
    input: NewProjectInput,
    actorInput: Actor,
    retryInput?: Retry,
  ): Promise<WriteResult> {
    if (!('epicId' in input)) {
      return this.createTask(areaId, { ...input, type: 'epic' }, actorInput, retryInput, true);
    }
    const actor = check.actor(actorInput);
    const retry = check.retry(retryInput);
    const taskId = input.epicId;
    const recorded = { taskId, created: [] };
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const replayed = await this.#replay(retry, areaId);
      if (replayed !== null) return replayed;
      const current = await this.#db
        .prepare(
          'SELECT t.version, t.type, t.parent_id, p.root_task_id FROM tasks t LEFT JOIN projects p ON p.root_task_id = t.id WHERE t.id = ?2 AND t.area_id = ?1',
        )
        .bind(areaId, taskId)
        .first<{ version: number; type: string; parent_id: string | null; root_task_id: string | null }>();
      if (current === null) refuse('not_found', 'The epic does not exist in this Area.');
      if (current.type !== 'epic' || current.parent_id !== null)
        refuse('invalid', 'Choose a root epic to make it a Project.');
      if (current.root_task_id !== null) {
        return retry === undefined
          ? this.#result(areaId, taskId, [], false)
          : this.recordUnchanged(areaId, taskId, current.version, retry);
      }
      const at = this.#now();
      const settled = await this.#epicsAfter([], at, undefined, taskId);
      try {
        await this.#db.batch([
          ...this.#staleReceipt(retry),
          this.#db
            .prepare(
              'UPDATE tasks SET version = version + 1, updated_at = ?1 WHERE id = ?2 AND area_id = ?3 AND version = ?4',
            )
            .bind(at, taskId, areaId, current.version),
          this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
          this.#insert('projects', { root_task_id: taskId }),
          this.#event({ id: taskId, areaId }, current.version + 1, 'updated', actor, at, {
            boundedProject: true,
          }),
          ...settled.statements,
          ...this.#receipt(retry, areaId, recorded, at, [taskId]),
        ]);
        return await this.#result(areaId, taskId, [], false);
      } catch (error) {
        if (guardRefusalOf(messageOf(error)) === 'version_conflict') continue;
        failureOf(error);
        return (await this.#replay(retry, areaId)) ?? refuse('retry_conflict');
      }
    }
    return refuse('version_conflict');
  }

  async createTask(
    areaId: AreaId,
    input: CreateTaskInput,
    actorInput: Actor,
    retryInput?: Retry,
    boundedProject = false,
    review?: { id: number; disposition: MaintenanceDisposition },
    onCreate?: (taskId: string) => readonly Statement[],
  ): Promise<WriteResult> {
    const actor = check.actor(actorInput);
    const retry = check.retry(retryInput);
    const fields = check.createInput(input);
    const area = await this.#areaOf(areaId);
    const replayed = await this.#replay(retry, areaId);
    if (replayed !== null) return replayed;
    check.keepOpenWorkInTasks('notes', fields.notes);
    if (fields.close !== null && hasOutstandingAcceptance(fields.acceptance))
      refuse(
        'invalid',
        'The new task has unchecked acceptance criteria. File it open, or mark criteria you already verified with [x].',
      );
    if ((boundedProject || review !== undefined) && area.disabledAt !== null)
      refuse('invalid', 'This Area is disabled and takes no new tasks.');
    if (fields.parentId !== null) await this.#existing(areaId, [fields.parentId]);
    await this.#existing(
      null,
      fields.links.map((link) => link.taskId),
    );
    // A `blocks`-direction link changes the other task too: its version, and its history.
    const changedOthers = [
      ...new Set(fields.links.filter((link) => link.direction === 'blocks').map((link) => link.taskId)),
    ];

    let lastFailure: 'id_taken' | 'version_conflict' = 'id_taken';
    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      // Read again on every attempt: the caller named no version for these
      // tasks, so a change to one of them since is retried, not refused.
      const others = (await this.#reads.taskRows(areaId, changedOthers)).map(toTask);
      if (others.length !== changedOthers.length)
        refuse('not_found', 'A task this new one blocks is not in this Area.');
      const id = fields.parentId === null ? `${area.prefix}-${this.#newKey()}` : await this.#childId(fields.parentId);
      const at = this.#now();
      const gate =
        fields.requestApproval === null
          ? null
          : await this.#approval(
              area,
              { id, priority: fields.priority, dependencies: [] },
              fields.requestApproval,
              actor,
              at,
            );
      const created = gate === null || gate.reused ? [] : [gate.id];
      const reusedApproval = gate?.reused ? gate.id : undefined;
      const dependencies = new Map<string, DependencyType>();
      if (gate !== null) dependencies.set(gate.id, 'blocks');
      // Checked on every attempt: a field retired since the last one takes no value.
      const values = new Map<string, FieldValue>();
      if (fields.fields !== null) {
        const checked = check.fieldValues(await this.#reads.listFields(areaId), fields.fields, false);
        for (const [key, value] of Object.entries(checked)) if (value !== null) values.set(key, value);
      }
      const close = fields.close;
      const pushed =
        close !== null && close.commit !== null && close.pullRequest === null
          ? await this.#pushOf(close.commit, at)
          : null;
      const filed = filedState(fields, actor, at, pushed);
      const placed: Moved = {
        id,
        before: null,
        parentId: fields.parentId,
        closed: filed.close !== null,
        resolution: filed.close === null ? null : 'done',
        parked: false,
      };
      const epicsAfter = fields.parentId === null ? null : await this.#epicsAfter([placed], at);
      const epics = epicsAfter?.epics ?? [];
      const statements: Statement[] = [
        ...this.#staleReceipt(retry),
        this.#insert('tasks', {
          id,
          area_id: areaId,
          parent_id: fields.parentId,
          type: fields.type,
          status: filed.status,
          ...filed.columns,
          priority: fields.priority,
          title: fields.title,
          description: fields.description,
          acceptance: fields.acceptance,
          notes: fields.notes,
          design: fields.design,
          estimate_minutes: fields.estimateMinutes,
          field_values: JSON.stringify(fieldMap(values)),
          defer_until: fields.deferUntil,
          due_at: fields.dueAt,
          choices: fields.choices === null ? null : JSON.stringify(fields.choices),
          metadata: JSON.stringify(fields.metadata),
          filed_by: actor.name,
          filed_model: actor.model ?? null,
          version: 1,
          created_at: at,
          updated_at: at,
        }),
        ...(onCreate?.(id) ?? []),
        ...(boundedProject ? [this.#insert('projects', { root_task_id: id })] : []),
        ...fields.labels.map((label) => this.#insert('task_labels', { task_id: id, label })),
        ...fields.externalLinks.map((link) => this.#externalLink(id, link, actor, at)),
        ...(values.size === 0 ? [] : [this.#noneRetired(areaId, [...values.keys()])]),
      ];
      if (gate !== null) statements.push(...gate.statements);
      for (const link of fields.links) {
        if (link.taskId === id) refuse('invalid', 'A task cannot link to itself.');
        if (link.direction === 'depends-on' && link.taskId === gate?.id) continue;
        const [from, to] = link.direction === 'depends-on' ? [id, link.taskId] : [link.taskId, id];
        if (link.direction === 'depends-on') dependencies.set(link.taskId, link.type);
        statements.push(
          this.#insert('task_edges', {
            task_id: from,
            depends_on_id: to,
            type: link.type,
            created_at: at,
            created_by: actor.name,
          }),
        );
        if (link.type === 'blocks') statements.push(this.#noBlockingLoop(to, from));
      }
      for (const other of others) {
        const otherLinks = new Map(other.dependencies.map((dependency) => [dependency.taskId, dependency.type]));
        for (const link of fields.links)
          if (link.direction === 'blocks' && link.taskId === other.id) otherLinks.set(id, link.type);
        statements.push(
          this.#db
            .prepare('UPDATE tasks SET version = version + 1, updated_at = ?1 WHERE id = ?2 AND version = ?3')
            .bind(at, other.id, other.version),
          this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
          this.#event(
            other,
            other.version + 1,
            'updated',
            actor,
            at,
            { dependencies: linkList(otherLinks) },
            heldThrough(actor, other),
          ),
        );
      }
      statements.push(
        this.#event({ id, areaId }, 1, 'created', actor, at, {
          id,
          areaId,
          parentId: fields.parentId,
          type: fields.type,
          awaitType: null,
          status: filed.status,
          priority: fields.priority,
          title: fields.title,
          description: fields.description,
          acceptance: fields.acceptance,
          notes: fields.notes,
          design: fields.design,
          estimateMinutes: fields.estimateMinutes,
          assignee: filed.assignee,
          assigneeModel: filed.assignee === null ? null : (actor.model ?? null),
          assigneeFor: null,
          work: {},
          startedAt: filed.startedAt,
          deferUntil: fields.deferUntil,
          dueAt: fields.dueAt,
          choices: fields.choices,
          choice: null,
          metadata: fields.metadata,
          labels: [...fields.labels].sort(),
          dependencies: linkList(dependencies),
          externalLinks: externalList(new Map(fields.externalLinks.map((link) => [link.url, link]))),
          fields: fieldMap(values),
          close: filed.close,
          ...(filed.delivery === null ? {} : { delivery: filed.delivery }),
          ...(boundedProject ? { boundedProject: true } : {}),
          filedBy: actor.name,
          filedModel: actor.model ?? null,
        }),
        ...(epicsAfter?.statements ?? []),
        ...(review === undefined ? [] : this.maintenance.finish(areaId, review.id, review.disposition, actor, at, id)),
        ...this.#receipt(
          retry,
          areaId,
          {
            taskId: id,
            created,
            ...(reusedApproval === undefined ? {} : { reusedApproval }),
            ...(epics.length === 0 ? {} : { epics }),
          },
          at,
          gate === null ? [id] : [id, gate.id],
          true,
        ),
      );
      try {
        await this.#db.batch(statements);
        return await this.#result(areaId, id, created, false, epics, reusedApproval);
      } catch (error) {
        if (guardRefusalOf(messageOf(error)) === 'version_conflict') {
          if (review !== undefined) refuse('version_conflict', 'The maintenance review changed.');
          lastFailure = 'version_conflict';
          continue;
        }
        const failure = failureOf(error);
        if (failure === 'id_taken') {
          lastFailure = 'id_taken';
          continue;
        }
        return (await this.#replay(retry, areaId)) ?? refuse('retry_conflict');
      }
    }
    if (lastFailure === 'version_conflict')
      refuse('version_conflict', 'A task this new one blocks kept changing; try again.');
    throw new Error(`No free task id in Area ${areaId} after ${ATTEMPTS} attempts.`);
  }

  async resolveMaintenance(
    areaId: AreaId,
    id: number,
    input: MaintenanceDisposition,
    actorInput: Actor,
  ): Promise<MaintenanceReceipt> {
    const disposition = checkedDisposition(id, input);
    const actor = check.actor(actorInput);
    const recorded = await this.maintenance.receipt(areaId, id);
    if (recorded !== null) return recorded;
    const source = await this.maintenance.pending(areaId, id);
    if (source === null) {
      return (
        (await this.maintenance.receipt(areaId, id)) ??
        refuse('not_found', 'This Area has no current maintenance review with that number.')
      );
    }

    try {
      if (disposition.outcome === 'follow_up') {
        const decision = source.kind === 'decision';
        const reference = decision
          ? `decision ${source.taskId}, answer revision ${source.revision}`
          : `Goal ${source.goalId}, criterion revision ${source.criterionVersion}`;
        await this.createTask(
          areaId,
          {
            title: decision
              ? `Review work after decision ${source.taskId}`
              : 'Review work after a Goal criterion change',
            description: `Review the work affected by ${reference}.\n\n${disposition.reason}`,
            acceptance:
              'Confirm the answer or Goal criterion is current. Record the evidence on the affected tasks. Ask the owner for any decision or approval still required.',
            metadata: {
              maintenanceReview: decision
                ? { id, taskId: source.taskId, revision: source.revision }
                : { id, goalId: source.goalId, criterionVersion: source.criterionVersion },
            },
            ...(decision ? { links: [{ direction: 'depends-on', taskId: source.taskId, type: 'related' }] } : {}),
          },
          actor,
          undefined,
          false,
          { id, disposition },
        );
      } else {
        await this.#db.batch(this.maintenance.finish(areaId, id, disposition, actor, this.#now(), null));
      }
    } catch (error) {
      const receipt = await this.maintenance.receipt(areaId, id);
      if (receipt !== null) return receipt;
      if (guardRefusalOf(messageOf(error)) === 'version_conflict')
        refuse('version_conflict', 'The maintenance review changed. Read it again.');
      throw error;
    }
    return (
      (await this.maintenance.receipt(areaId, id)) ??
      refuse('not_found', 'The maintenance review moved to another Area.')
    );
  }

  async #includesPendingRuleReview(ids: readonly string[]): Promise<boolean> {
    if (!ids.length) return false;
    return !!(await this.#db
      .prepare(
        `SELECT 1 FROM rules r JOIN tasks t ON t.id=r.task_id
         WHERE r.task_id IN (SELECT value FROM json_each(?))
           AND r.status IN ('draft','paused') AND t.status <> 'closed' LIMIT 1`,
      )
      .bind(JSON.stringify(ids))
      .first());
  }

  async writeTask(
    areaId: AreaId,
    taskId: string,
    writeInput: TaskWrite,
    actorInput: Actor,
    retryInput?: Retry,
    ruleChange?: readonly Statement[],
  ): Promise<WriteResult> {
    const actor = check.actor(actorInput);
    const retry = check.retry(retryInput);
    const write = check.write(writeInput);
    if (write.others.some((other) => other.taskId === taskId))
      refuse('invalid', 'others names other tasks than the one written');
    const area = await this.#areaOf(areaId);
    const rows = await this.#reads.taskRows(areaId, [taskId, ...write.others.map((other) => other.taskId)]);
    const row = rows.find((candidate) => candidate.id === taskId);
    if (row === undefined) refuse('not_found');
    const replayed = await this.#replay(retry, areaId);
    if (replayed !== null) return replayed;
    if (row.version !== write.expectedVersion) refuse('version_conflict');
    const at = this.#now();
    const commentId = write.comment === null ? null : crypto.randomUUID();
    const current = toTask(row);
    const observed = writeInput.githubMerge;
    let observedRevision: ObservedGitHubMerge | undefined;
    if (observed !== undefined) {
      if (
        actor.name !== GITHUB_DELIVERY_ACTOR ||
        current.status === 'closed' ||
        write.comment === null ||
        write.close !== null
      )
        refuse('invalid', 'Only a trusted GitHub report can record a merge on an open task.');
      if (
        githubPullOf(observed.pullRequest) === null ||
        !COMMIT_SHA.test(observed.commit) ||
        (observed.headCommit !== undefined && !COMMIT_SHA.test(observed.headCommit))
      )
        refuse('invalid', 'A trusted merge must identify a GitHub pull request and merge commit.');
      check.instant(observed.at, 'GitHub merge time');
      const prior = await this.#githubMergeOf(taskId, observed.pullRequest);
      if (prior !== null && prior.head !== observed.commit)
        refuse('invalid', 'GitHub already reported a different merge commit for this pull request.');
      if (observed.deployedAt !== undefined) {
        const deployed = check.instant(observed.deployedAt, 'GitHub deployment time');
        if (
          prior === null ||
          prior.head !== observed.commit ||
          prior.pushedAt !== observed.at ||
          deployed < prior.pushedAt
        )
          refuse('invalid', 'A trusted deployment must follow its recorded merge.');
      }
      if (prior !== null && (observed.deployedAt === undefined || prior.deployedAt))
        return { task: current, created: [], replayed: true };
      // A deployment confirms the same merge. A later edit to the task's work does not change that proof.
      const workCommit = observed.deployedAt === undefined ? current.work.commit?.toLowerCase() : prior?.workCommit;
      const headCommit = observed.deployedAt === undefined ? observed.headCommit : prior?.headCommit;
      observedRevision = {
        pullRequest: observed.pullRequest,
        commit: observed.commit,
        at: observed.at,
        ...(observed.deployedAt === undefined ? {} : { deployedAt: observed.deployedAt }),
        ...(headCommit ? { headCommit } : {}),
        ...(workCommit && COMMIT_SHA.test(workCommit) ? { workCommit } : {}),
      };
    }
    if (!ruleChange) {
      const closing = [{ taskId, write }, ...write.others]
        .filter((item) => item.write.close !== null || item.write.set.type !== undefined)
        .map((item) => item.taskId);
      if (await this.#includesPendingRuleReview(closing))
        refuse('invalid', 'Use review_rule for a draft. The owner can resume a paused rule or remove it.');
    }
    const change = await this.#prepare(areaId, current, write, actor, at, false, commentId, observedRevision);
    const others = await Promise.all(
      write.others.map(async (other) => {
        const found = rows.find((candidate) => candidate.id === other.taskId);
        if (found === undefined) refuse('not_found', `There is no task ${other.taskId}.`);
        if (found.version !== other.write.expectedVersion) refuse('version_conflict');
        const otherComment = other.write.comment === null ? null : crypto.randomUUID();
        const task = toTask(found);
        const plan = await this.#prepare(areaId, task, other.write, actor, at, true, otherComment);
        return { task, write: other.write, plan };
      }),
    );
    // Only versioned changes decide their own epic and clear that task's dropped links.
    const edited = [{ task: current, write, plan: change }, ...others].filter(({ plan }) => !plan.commentOnly);
    const completing = edited
      .filter(
        ({ task, write }) => write.close?.resolution === 'done' && task.type !== 'gate' && task.type !== 'decision',
      )
      .map(({ task }) => task.id);
    for (const id of completing) {
      const findings = await this.#reads.unclassifiedDiscoveryIds(areaId, id, 5);
      if (findings.length > 0)
        refuse(
          'unclassified_discoveries',
          `Decide where discovered work goes before closing ${id}. Review ${findings.join(', ')}. Put required work under ${id}. Add the independent label to a separate finding.`,
        );
    }
    const written = new Set(edited.map(({ task }) => task.id));
    const moved = edited.map(({ task, write }) => movedBy(task, write));
    const unkept = new Map(
      edited.flatMap(({ task, write }) =>
        unkeptBy(task, write) ? [[task.id, write.set.acceptance ?? task.acceptance]] : [],
      ),
    );
    // An older Project may already have finished its tasks before its brief was revised.
    const revisingProject =
      current.type === 'epic' &&
      current.parentId === null &&
      current.status !== 'closed' &&
      write.close === null &&
      (write.set.description !== undefined || write.set.acceptance !== undefined) &&
      write.set.parentId === undefined &&
      write.set.type === undefined &&
      !write.addLabels.includes(KEEP_OPEN) &&
      !unkept.has(taskId) &&
      (await this.#designatesProject(taskId));
    const { statements: settled, epics } = await this.#epicsAfter(
      moved,
      at,
      unkept,
      revisingProject ? taskId : undefined,
    );
    const beside = await Promise.all(others.map(({ plan }) => plan.statements(null, written)));

    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const gate =
        write.requestApproval !== null
          ? await this.#approval(area, current, write.requestApproval, actor, at)
          : write.requestAction === null
            ? null
            : this.#actionGate(area, taskId, current.priority, write.requestAction, actor, at);
      const reusedApproval = gate?.reused ? gate.id : undefined;
      const recorded = {
        taskId,
        created: gate === null || gate.reused ? [] : [gate.id],
        ...(reusedApproval === undefined ? {} : { reusedApproval }),
        ...(commentId === null ? {} : { commentId }),
        ...(epics.length === 0 ? {} : { epics }),
      };
      const statements: Statement[] = [
        ...this.#staleReceipt(retry),
        ...(await change.statements(gate, written)),
        ...(writeInput.reviewOwnerAnswer === true ? ownerAnswerReview(this.#db, areaId, taskId, row.version + 1) : []),
        ...(writeInput.answered === undefined ? [] : [keepUntold(this.#db, areaId, taskId, at, writeInput.answered)]),
        ...(ruleChange ?? []),
        ...beside.flat(),
        ...settled,
        ...completing.map((id) => this.#noUnclassifiedDiscoveries(areaId, id)),
        // A new child can arrive without changing its parent's version between preflight and commit.
        ...edited.flatMap(({ task, write }) =>
          write.close && task.type === 'epic' && task.parentId === null
            ? [
                this.#db
                  .prepare(
                    `INSERT INTO write_guard (ok, refusal)
                 SELECT NOT EXISTS (SELECT 1 FROM projects WHERE root_task_id = ?1) OR NOT ${OPEN_PROJECT_DESCENDANT}, 'version_conflict'`,
                  )
                  .bind(task.id, areaId, '[]', '[]'),
              ]
            : [],
        ),
        ...this.#receipt(retry, areaId, recorded, at, [
          taskId,
          ...(gate === null ? [] : [gate.id]),
          ...write.others.map((other) => other.taskId),
        ]),
      ];
      try {
        await this.#db.batch(statements);
        const result = await this.#result(areaId, taskId, recorded.created, false, epics, reusedApproval);
        if (commentId === null || write.comment === null) return result;
        const comment: TaskComment = {
          id: commentId,
          taskId,
          author: actor.name,
          text: write.comment,
          createdAt: at,
          pinned: write.pins?.pin === true,
          test: write.test,
        };
        return { ...result, comment };
      } catch (error) {
        // The same retried request may have committed while this attempt ran;
        // its version then moved on, and the recorded result is the answer.
        if (guardRefusalOf(messageOf(error)) === 'version_conflict') {
          const replay = await this.#replay(retry, areaId);
          if (replay !== null) return replay;
        }
        const failure = failureOf(error);
        if (failure === 'id_taken') continue;
        return (await this.#replay(retry, areaId)) ?? refuse('retry_conflict');
      }
    }
    throw new Error(`No free task id in Area ${areaId} after ${ATTEMPTS} attempts.`);
  }

  /** The task with each of these ids, or the id it moved to, read in the area it is in now: one entry for each id, undefined for an id that names no task. */
  async #tasksNow(taskIds: readonly string[]): Promise<(Task | undefined)[]> {
    if (taskIds.length === 0) return [];
    const now = new Map(taskIds.map((id) => [id, id]));
    for (const former of await this.#reads.formerIds(taskIds)) now.set(former.formerId, former.taskId);
    const { results } = await this.#db
      .prepare('SELECT t.id, t.area_id FROM json_each(?1) w CROSS JOIN tasks t ON t.id = w.value')
      .bind(JSON.stringify([...new Set(now.values())]))
      .all<{ id: string; area_id: AreaId }>();
    const byArea = new Map<AreaId, string[]>();
    for (const row of results) byArea.set(row.area_id, [...(byArea.get(row.area_id) ?? []), row.id]);
    const tasks = new Map<string, Task>();
    for (const [areaId, ids] of byArea)
      for (const row of await this.#reads.taskRows(areaId, ids)) tasks.set(row.id, toTask(row));
    return taskIds.map((id) => tasks.get(now.get(id)!));
  }

  /** A move's answer from its record, its tasks as they stand now. */
  async #moveResult(recorded: Record<string, Json>, replayed: boolean): Promise<MoveResult> {
    const epics = Array.isArray(recorded.epics) ? (recorded.epics as string[]) : [];
    const moved = (recorded.moved as [string, string][]).map(([from, to]): MovedId => ({ from, to }));
    const present = (tasks: readonly (Task | undefined)[]) => tasks.filter((task) => task !== undefined);
    const [tasks, closed] = await Promise.all([this.#tasksNow(recorded.tasks as string[]), this.#tasksNow(epics)]);
    return { tasks: present(tasks), moved, ...(epics.length === 0 ? {} : { epics: present(closed) }), replayed };
  }

  /** A move's record answers wherever its tasks went since: the tasks it placed may have moved on. */
  async #replayMove(retry: Retry | undefined): Promise<MoveResult | null> {
    const recorded = await this.#recorded(retry, null);
    if (recorded === null) return null;
    // Another write's record names no moved tasks: its key was used for another kind of request.
    if (!Array.isArray(recorded.tasks)) refuse('retry_conflict');
    return this.#moveResult(recorded, true);
  }

  async recordedMove(retryInput: Retry): Promise<MoveResult | null> {
    const retry = check.retry(retryInput) ?? check.invalid('a retry identity is required');
    return this.#replayMove(retry);
  }

  /** A new key in the area that is no task's id or former id, nor one of `taken`. */
  async #freeId(prefix: string, taken: ReadonlySet<string>): Promise<string> {
    for (let tries = 0; ; tries += 1) {
      const id = `${prefix}-${this.#newKey()}`;
      if (taken.has(id) && tries < ATTEMPTS) continue;
      const used = await this.#db
        .prepare(
          'SELECT EXISTS (SELECT 1 FROM tasks WHERE id = ?1) OR EXISTS (SELECT 1 FROM task_aliases WHERE alias = ?1) AS used',
        )
        .bind(id)
        .first<{ used: number }>();
      // A key still taken after a few tries goes to the batch, which fails on it and starts again.
      if (used?.used !== 1 || tries >= ATTEMPTS) return id;
    }
  }

  async moveTasks(
    areaId: AreaId,
    placementsInput: readonly TaskPlacement[],
    actorInput: Actor,
    retryInput?: Retry,
  ): Promise<MoveResult> {
    const actor = check.actor(actorInput);
    const retry = check.retry(retryInput);
    const placements = check.placements(placementsInput);
    const area = await this.#areaOf(areaId);
    const replayed = await this.#replayMove(retry);
    if (replayed !== null) return replayed;

    const rows = await this.#existing(
      null,
      placements.map((placement) => placement.taskId),
    );
    for (const placement of placements)
      if (rows.get(placement.taskId)!.version !== placement.expectedVersion) refuse('version_conflict');
    const placing = new Map(placements.map((placement) => [placement.taskId, placement]));
    await this.#existing(areaId, [
      ...new Set(placements.flatMap(({ parentId }) => (parentId === null || placing.has(parentId) ? [] : [parentId]))),
    ]);
    // Parents before their children, so a child takes its new parent's id; a loop among them is refused.
    const ordered: TaskPlacement[] = [];
    const placed = new Set<string>();
    while (ordered.length < placements.length) {
      const ready = placements.filter(
        ({ taskId, parentId }) =>
          !placed.has(taskId) && (parentId === null || !placing.has(parentId) || placed.has(parentId)),
      );
      if (ready.length === 0) refuse('cycle');
      for (const placement of ready) {
        ordered.push(placement);
        placed.add(placement.taskId);
      }
    }
    const leaving = placements.filter(({ taskId }) => rows.get(taskId)!.area_id !== areaId);
    if (leaving.length > 0) {
      const leavingIds = leaving.map(({ taskId }) => taskId);
      if (await this.#includesPendingRuleReview(leavingIds))
        refuse('invalid', 'An open rule review must stay in its original Area.');
      const { results } = await this.#db
        .prepare(
          `SELECT c.id, c.parent_id FROM json_each(?1) w CROSS JOIN tasks c INDEXED BY tasks_by_parent
           ON c.parent_id = w.value ORDER BY c.id`,
        )
        .bind(JSON.stringify(leavingIds))
        .all<{ id: string; parent_id: string }>();
      const behind = results.find((child) => !placing.has(child.id));
      if (behind !== undefined)
        refuse('invalid', `${behind.parent_id} moves to another Area only with ${behind.id}, a task under it`);
    }

    for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
      const at = this.#now();
      const newIds = new Map<string, string>();
      const children = new Map<string, number>();
      for (const { taskId, parentId } of ordered) {
        if (rows.get(taskId)!.area_id === areaId) continue;
        const parent = parentId === null ? null : (newIds.get(parentId) ?? parentId);
        if (parent === null) {
          newIds.set(taskId, await this.#freeId(area.prefix, new Set(newIds.values())));
          continue;
        }
        const next = children.get(parent) ?? (await this.#childNumber(parent));
        children.set(parent, next + 1);
        newIds.set(taskId, `${parent}.${next}`);
      }
      const after = (id: string) => newIds.get(id) ?? id;

      const statements: Statement[] = [...this.#staleReceipt(retry)];
      // Other tasks name a moved task as their parent or duplicate until their own statements below follow it.
      if (newIds.size > 0) statements.push(this.#db.prepare('PRAGMA defer_foreign_keys = ON'));
      const moved: Moved[] = [];
      const loops: Statement[] = [];
      for (const { taskId, parentId } of ordered) {
        const row = rows.get(taskId)!;
        const id = after(taskId);
        const parent = parentId === null ? null : after(parentId);
        const duplicateOf = row.duplicate_of === null ? null : after(row.duplicate_of);
        if (id === taskId && parent === row.parent_id && duplicateOf === row.duplicate_of) {
          // It stays where it is only as it was read: a write since moves the batch to plan again.
          statements.push(
            this.#db
              .prepare(
                `INSERT INTO write_guard (ok, refusal) SELECT EXISTS (
                   SELECT 1 FROM tasks WHERE id = ?1 AND version = ?2
                 ), 'version_conflict'`,
              )
              .bind(taskId, row.version),
          );
          continue;
        }
        const changes: Record<string, Json> = {};
        const through = heldThrough(actor, {
          assignee: row.assignee,
          assigneeFor: row.assignee_for,
          work: JSON.parse(row.work) as TaskWork,
        });
        if (id !== taskId) Object.assign(changes, { id, areaId });
        if (
          row.parent_id === null &&
          (parent !== null || id !== taskId) &&
          (await this.#reads.goalPlacement(row.area_id, taskId)) !== null
        )
          changes.primaryGoalId = null;
        if (parent !== row.parent_id) {
          changes.parentId = parent;
          if (row.parent_id === null && row.type === 'epic' && (await this.#designatesProject(taskId)))
            changes.boundedProject = false;
        }
        if (duplicateOf !== row.duplicate_of) {
          changes.close = {
            at: row.closed_at,
            reason: row.close_reason,
            resolution: row.resolution,
            duplicateOf,
            by: row.closed_by,
            model: row.closed_model,
            link: row.close_link,
            acceptance: row.close_acceptance === null ? null : (JSON.parse(row.close_acceptance) as JsonObject),
          };
        }
        statements.push(
          this.#db
            .prepare(
              `UPDATE tasks SET id = ?1, area_id = ?2, parent_id = ?3, duplicate_of = ?4, version = version + 1,
                 updated_at = ?5 WHERE id = ?6 AND version = ?7`,
            )
            .bind(id, areaId, parent, duplicateOf, at, taskId, row.version),
          this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
          // A client that reads one area's changes sees the task leave it, by the id it had there, as well as
          // arrive in the other.
          ...(id === taskId
            ? []
            : [
                this.#event(
                  { id, areaId: row.area_id },
                  row.version + 1,
                  'updated',
                  actor,
                  at,
                  { ...changes, formerId: taskId },
                  through,
                ),
              ]),
          this.#event({ id, areaId }, row.version + 1, 'updated', actor, at, changes, through),
        );
        if (parent !== null) loops.push(this.#noParentLoop(parent, id));
        const closed = row.status === 'closed';
        const parked = row.status === 'deferred';
        moved.push({
          id,
          ...(id === taskId ? {} : { formerId: taskId }),
          before: { parentId: row.parent_id, closed, parked },
          parentId: parent,
          closed,
          resolution: row.resolution,
          parked,
        });
      }
      const placedIds = JSON.stringify(ordered.map(({ taskId }) => after(taskId)));
      for (const [from, to] of newIds) {
        statements.push(
          this.#db
            .prepare(
              'UPDATE tasks SET duplicate_of = ?1, version = version + 1, updated_at = ?2 WHERE duplicate_of = ?3',
            )
            .bind(to, at, from),
          this.#db
            .prepare(
              `INSERT INTO task_events (task_id, area_id, version, kind, actor, model, at, changes)
               SELECT id, area_id, version, 'updated', ?2, ?3, ?4, json_object('close', json_object(
                 'at', closed_at, 'reason', close_reason, 'resolution', resolution, 'duplicateOf', duplicate_of,
                 'by', closed_by, 'model', closed_model, 'link', close_link, 'acceptance', json(close_acceptance)))
               FROM tasks WHERE duplicate_of = ?1 AND id NOT IN (SELECT value FROM json_each(?5))`,
            )
            .bind(to, actor.name, actor.model ?? null, at, placedIds),
          // A task filed under a moved task since the move was planned would be left in the old area.
          this.#db
            .prepare(
              `INSERT INTO write_guard (ok, refusal) SELECT NOT EXISTS (
                 SELECT 1 FROM tasks INDEXED BY tasks_by_parent WHERE parent_id = ?1
               ), 'version_conflict'`,
            )
            .bind(from),
        );
      }
      statements.push(...loops);
      const { statements: settled, epics } = await this.#epicsAfter(moved, at);
      const recorded = {
        taskId: after(placements[0]!.taskId),
        created: [],
        tasks: placements.map(({ taskId }) => after(taskId)),
        moved: [...newIds],
        ...(epics.length === 0 ? {} : { epics }),
      };
      statements.push(
        ...settled,
        ...this.#receipt(retry, areaId, recorded as unknown as JsonObject, at, recorded.tasks),
      );
      try {
        await this.#db.batch(statements);
        return this.#moveResult(recorded as unknown as Record<string, Json>, false);
      } catch (error) {
        if (guardRefusalOf(messageOf(error)) === 'version_conflict') {
          const replay = await this.#replayMove(retry);
          if (replay !== null) return replay;
        }
        const failure = failureOf(error);
        if (failure === 'id_taken') continue;
        return (await this.#replayMove(retry)) ?? refuse('retry_conflict');
      }
    }
    throw new Error(`No free task id in Area ${areaId} after ${ATTEMPTS} attempts.`);
  }

  /**
   * The statements that make `write` to `current`, as of `at`, given the id a
   * requested approval's gate takes, and the id its comment takes. A write
   * that only adds a comment to a task it rides beside (`others`), or a
   * comment with a helper and work details that change nothing, leaves the
   * task's version as it is.
   */
  async #prepare(
    areaId: AreaId,
    current: Task,
    write: check.CheckedWrite,
    actor: Actor,
    at: string,
    beside: boolean,
    commentId: string | null,
    githubMerge?: ObservedGitHubMerge,
  ): Promise<{
    commentOnly: boolean;
    statements: (gate: GateWrite | null, written: ReadonlySet<string>) => Promise<Statement[]>;
  }> {
    const taskId = current.id;
    const set = write.set;
    const claimsFollowUp =
      current.metadata.maintenanceReview !== undefined &&
      ((set.assignee != null && set.assignee !== current.assignee) ||
        (set.status === 'in_progress' && current.status !== 'in_progress'));
    if (claimsFollowUp) await this.maintenance.checkFollowUpClaim(taskId);
    const columns: Row = {};
    const changes: Record<string, Json> = {};
    if (githubMerge !== undefined) {
      changes.githubMerge = {
        pullRequest: githubMerge.pullRequest,
        commit: githubMerge.commit,
        at: githubMerge.at,
        ...(githubMerge.deployedAt === undefined ? {} : { deployedAt: githubMerge.deployedAt }),
        ...(githubMerge.headCommit === undefined ? {} : { headCommit: githubMerge.headCommit }),
        ...(githubMerge.workCommit === undefined ? {} : { workCommit: githubMerge.workCommit }),
      };
    }
    const change = (column: string, field: string, value: string | number | null, recorded: Json = value) => {
      columns[column] = value;
      changes[field] = recorded;
    };
    const closed = current.status === 'closed';
    const correction = write.correctApprovalClose;
    if (correction !== null) {
      if (current.close === null || approvalReviewReason(current) === undefined)
        refuse('invalid', 'Only a historical approval mismatch can be corrected.');
      columns.close_reason = correction.reason;
      columns.resolution = correction.resolution;
      // Snapshot reconstruction reads the same close field as the original event.
      changes.close = { ...current.close, ...correction } as unknown as JsonObject;
    }
    // An epic Ntasks closed on its own takes a close by whoever closes it now, with their reason.
    if (write.close !== null && closed && !closedByNtasks(current)) refuse('invalid', 'The task is already closed.');
    if (write.reopen && !closed) refuse('invalid', 'Only a closed task can be reopened.');
    if (closed && !write.reopen && set.status !== undefined)
      refuse('invalid', 'Reopen a closed task before changing its status.');
    if (current.type === 'gate' && set.type !== undefined) refuse('invalid', "A gate's type cannot change.");
    await this.#canUnpin(taskId, write.pins);

    if (set.title !== undefined) change('title', 'title', set.title);
    if (set.description !== undefined) change('description', 'description', set.description);
    if (set.acceptance !== undefined) change('acceptance', 'acceptance', set.acceptance);
    if (set.notes !== undefined && set.notes !== current.notes) {
      check.keepOpenWorkInTasks('notes', set.notes);
      change('notes', 'notes', set.notes);
    }
    if (set.design !== undefined) change('design', 'design', set.design);
    if (set.estimateMinutes !== undefined) change('estimate_minutes', 'estimateMinutes', set.estimateMinutes);
    if (set.type !== undefined) change('type', 'type', set.type);
    if (set.priority !== undefined) change('priority', 'priority', set.priority);
    if (set.deferUntil !== undefined) change('defer_until', 'deferUntil', set.deferUntil);
    if (set.dueAt !== undefined) change('due_at', 'dueAt', set.dueAt);
    if (set.choices !== undefined)
      change('choices', 'choices', set.choices === null ? null : JSON.stringify(set.choices), set.choices);
    if (set.choice !== undefined)
      change('choice', 'choice', set.choice === null ? null : JSON.stringify(set.choice), set.choice);
    const choices = set.choices !== undefined ? set.choices : current.choices;
    const choice = set.choice !== undefined ? set.choice : current.choice;
    if (choice !== null && choices === null) refuse('invalid', 'A choice needs choices to pick from.');
    if (set.steps !== undefined) {
      const filed = current.steps;
      if (filed === null) refuse('invalid', 'Only a request that a person do steps has steps.');
      const kept =
        set.steps.length === filed.length &&
        set.steps.every((step, index) => step.text === filed[index]!.text && step.command === filed[index]!.command);
      if (!kept) refuse('invalid', "A request's steps keep the text and commands it was filed with.");
      change('steps', 'steps', JSON.stringify(set.steps), set.steps as unknown as Json);
    }

    if (set.parentId !== undefined && set.parentId !== current.parentId) {
      if (set.parentId === taskId) refuse('cycle');
      if (set.parentId !== null) await this.#existing(areaId, [set.parentId]);
      change('parent_id', 'parentId', set.parentId);
      if (
        current.parentId === null &&
        set.parentId !== null &&
        (await this.#reads.goalPlacement(areaId, taskId)) !== null
      )
        changes.primaryGoalId = null;
    }
    if (
      current.parentId === null &&
      current.type === 'epic' &&
      ((set.type !== undefined && set.type !== 'epic') || typeof set.parentId === 'string') &&
      (await this.#designatesProject(taskId))
    )
      changes.boundedProject = false;

    if (set.assignee !== undefined && set.assignee !== current.assignee) {
      const claim = set.assignee === actor.name;
      if (claim && current.assignee !== null) refuse('held', `${current.assignee} holds this task.`);
      change('assignee', 'assignee', set.assignee);
      change('assignee_model', 'assigneeModel', claim ? (actor.model ?? null) : null);
    }

    // The helper and the work details are the holder's: a write that ends its
    // hold, by a release, a hand-on or a close, starts them over from none.
    const holder = set.assignee !== undefined ? set.assignee : current.assignee;
    const closedAfter = write.close !== null || (closed && !write.reopen);
    const ended = write.close !== null || (set.assignee !== undefined && set.assignee !== current.assignee);
    const helper = set.assigneeFor !== undefined ? set.assigneeFor : ended ? null : current.assigneeFor;
    const next = set.work?.next;
    if (next !== undefined && next !== current.work.next) check.keepOpenWorkInTasks('next', next);
    const work = workIn({ ...(ended ? {} : current.work), ...set.work });
    if ((helper !== null || Object.keys(work).length > 0) && (holder === null || closedAfter))
      refuse('invalid', "A helper and work details belong to the task's holder: the task needs one, and to be open.");
    if (helper !== current.assigneeFor) change('assignee_for', 'assigneeFor', helper);
    if (JSON.stringify(work) !== JSON.stringify(workIn(current.work)))
      change('work', 'work', JSON.stringify(work), work);
    // A change by the holder was made through its helper and session: as the
    // write leaves them while it keeps the hold, or as they stood when the
    // write ends it, whatever it names for the next holder.
    // A comment from outside the hold names its own helper and session.
    const through: Through =
      write.commentThrough ??
      (current.assignee === actor.name
        ? ended
          ? heldThrough(actor, current)
          : { actorFor: helper ?? current.assigneeFor, session: work.session ?? current.work.session ?? null }
        : holder === actor.name
          ? { actorFor: helper, session: work.session ?? null }
          : THROUGH_NONE);
    // A pause request is asked of one hold, so it ends with that hold.
    const dropsPause = ended && current.metadata[PAUSE_METADATA] !== undefined;

    let kind: TaskEventKind = 'updated';
    if (write.close !== null) {
      kind = 'closed';
      if (write.close.duplicateOf !== null) {
        if (/^(?:agent|service):/u.test(actor.name)) {
          await checkDuplicateRetirement(this.#db, areaId, taskId, write.close.duplicateOf);
        }
        if (write.close.duplicateOf === taskId) refuse('invalid', 'A task cannot duplicate itself.');
        await this.#existing(areaId, [write.close.duplicateOf]);
      }
      columns.status = 'closed';
      columns.closed_at = at;
      columns.close_reason = write.close.reason;
      columns.resolution = write.close.resolution;
      columns.duplicate_of = write.close.duplicateOf;
      columns.closed_by = actor.name;
      columns.closed_model = actor.model ?? null;
      columns.close_link = write.close.link;
      const { acceptance, test } = write.close;
      columns.close_acceptance = acceptance === null ? null : JSON.stringify(acceptance);
      columns.close_test = test === null ? null : JSON.stringify(test);
      changes.status = 'closed';
      changes.close = {
        at,
        reason: write.close.reason,
        resolution: write.close.resolution,
        duplicateOf: write.close.duplicateOf,
        by: actor.name,
        model: actor.model ?? null,
        link: write.close.link,
        acceptance: acceptance as unknown as JsonObject | null,
        test: test as unknown as JsonObject | null,
      };
      const { commit, pullRequest } = write.close;
      if (commit !== null || pullRequest !== null) {
        // A previously reported merge or default-branch push can predate the close.
        // A trusted merge recorded while the task is open always adds a comment in the same write.
        const reported =
          pullRequest !== null && current.commentCount > 0 ? await this.#githubMergeOf(current.id, pullRequest) : null;
        if (
          reported !== null &&
          commit !== null &&
          ![reported.head, reported.headCommit, reported.workCommit].some(
            (recorded) => recorded !== null && sameCommit(recorded, commit),
          )
        ) {
          refuse(
            'invalid',
            'The commit does not match this pull request’s recorded merge or work. Use the matching pull request for that commit, or clear the old pull request from the task’s work.',
          );
        }
        const brought = pullRequest !== null || commit === null ? reported : await this.#pushOf(commit, at);
        const started = startedDelivery(write.close, brought, at);
        Object.assign(columns, deliveryColumns(started));
        changes.delivery = deliveryJson(started);
      }
    } else if (write.reopen) {
      kind = 'reopened';
      for (const column of [
        'closed_at',
        'close_reason',
        'resolution',
        'duplicate_of',
        'closed_by',
        'closed_model',
        'close_link',
        'close_acceptance',
        'close_test',
        ...DELIVERY_COLUMNS,
      ])
        columns[column] = null;
      change('status', 'status', set.status ?? 'open');
      changes.close = null;
      if (current.delivery !== null) changes.delivery = null;
    } else if (set.status !== undefined) {
      change('status', 'status', set.status);
    }
    const status = (columns.status as string | undefined) ?? current.status;
    if (status === 'in_progress' && current.startedAt === null) change('started_at', 'startedAt', at);

    // Claiming or closing consumes the queue entry in the same write.
    const leavesNext = write.close !== null || (status === 'in_progress' && current.status !== 'in_progress');
    // A place in Next ends with the label, so a later add starts with no end and no source.
    const dropsNext =
      current.metadata[NEXT_METADATA] !== undefined && (leavesNext || write.removeLabels.includes(NEXT_LABEL));

    const revisedChecks = guardVerification(current, write);
    if (write.metadata !== null || revisedChecks || dropsPause || dropsNext) {
      const metadata: Record<string, Json> = { ...current.metadata };
      if (dropsPause) delete metadata[PAUSE_METADATA];
      if (dropsNext) delete metadata[NEXT_METADATA];
      if (revisedChecks) {
        metadata[VERIFICATION] = revisedChecks;
        if (write.reopen) {
          const acceptance = set.acceptance ?? current.acceptance;
          const reopened = reopenChecks(acceptance, revisedChecks.required);
          if (reopened !== acceptance) change('acceptance', 'acceptance', reopened);
        }
      }
      for (const [key, value] of Object.entries(write.metadata ?? {})) {
        if (value === null) delete metadata[key];
        else metadata[key] = value;
      }
      change('metadata', 'metadata', JSON.stringify(metadata), metadata);
    }

    const labels = new Set(current.labels);
    const addLabels = write.addLabels.filter((label) => !labels.has(label) && !(leavesNext && label === NEXT_LABEL));
    const removeLabels = [...labels].filter(
      (label) => write.removeLabels.includes(label) || (leavesNext && label === NEXT_LABEL),
    );
    for (const label of addLabels) labels.add(label);
    for (const label of removeLabels) labels.delete(label);
    if (addLabels.length > 0 || removeLabels.length > 0) changes.labels = [...labels].sort();

    const links = new Map(current.dependencies.map((dependency) => [dependency.taskId, dependency.type]));
    const removeLinks = write.removeLinks.filter((id) => links.has(id));
    for (const id of removeLinks) links.delete(id);
    for (const link of write.addLinks) if (link.taskId === taskId) refuse('invalid', 'A task cannot link to itself.');
    await this.#existing(
      null,
      write.addLinks.map((link) => link.taskId),
    );
    const addLinks = write.addLinks.filter((link) => links.get(link.taskId) !== link.type);
    for (const link of addLinks) links.set(link.taskId, link.type);
    const values = new Map(Object.entries(current.fields));
    const setValues: [string, FieldValue][] = [];
    const clearValues: string[] = [];
    if (write.setFields !== null) {
      const checked = check.fieldValues(await this.#reads.listFields(areaId), write.setFields, true);
      for (const [key, value] of Object.entries(checked)) {
        const standing = values.get(key);
        if (value === null) {
          if (standing === undefined) continue;
          values.delete(key);
          clearValues.push(key);
        } else if (JSON.stringify(standing) !== JSON.stringify(value)) {
          values.set(key, value);
          setValues.push([key, value]);
        }
      }
      if (setValues.length > 0 || clearValues.length > 0)
        change('field_values', 'fields', JSON.stringify(fieldMap(values)), fieldMap(values));
    }

    const external = new Map(current.externalLinks.map((link) => [link.url, link]));
    const removeExternal = write.removeExternalLinks.filter((url) => external.has(url));
    for (const url of removeExternal) external.delete(url);
    const addExternal = write.addExternalLinks.filter((link) => {
      const standing = external.get(link.url);
      return standing?.title !== link.title || standing.kind !== link.kind;
    });
    // The pull request an approval gates is part of what a person approves,
    // and stays as the approval was asked for, so no answer comes to cover another.
    if (
      current.type === 'gate' &&
      current.steps === null &&
      [...removeExternal.map((url) => current.externalLinks.find((link) => link.url === url)), ...addExternal].some(
        (link) =>
          link?.kind === 'pull-request' ||
          current.externalLinks.some((had) => had.url === link?.url && had.kind === 'pull-request'),
      )
    )
      refuse(
        'invalid',
        "An approval's pull request stays as the approval was asked for; ask for a new approval instead.",
      );
    for (const link of addExternal) external.set(link.url, link);
    // Only a write that adds is held to the limit, so a task imported with more can still lose some.
    if (addExternal.length > 0 && external.size > TASK_LIMITS.externalLinks)
      refuse('invalid', `a task links to at most ${TASK_LIMITS.externalLinks} pages outside Ntasks`);
    if (addExternal.length > 0 || removeExternal.length > 0) changes.externalLinks = externalList(external);

    // A comment riding beside another task's write, or one whose helper and
    // work details change nothing, is a plain comment: the version stays.
    const keys = Object.keys(set);
    const detailsOnly = keys.length > 0 && keys.every((key) => key === 'assigneeFor' || key === 'work');
    const commentOnly =
      (beside || detailsOnly || write.commentThrough !== null) &&
      write.comment !== null &&
      write.requestApproval === null &&
      write.requestAction === null &&
      Object.keys(columns).length === 0 &&
      addLabels.length === 0 &&
      removeLabels.length === 0 &&
      addLinks.length === 0 &&
      removeLinks.length === 0 &&
      addExternal.length === 0 &&
      removeExternal.length === 0;
    const statements = async (gate: GateWrite | null, written: ReadonlySet<string>): Promise<Statement[]> => {
      const comment = (version: number): Statement[] => {
        if (write.comment === null || commentId === null) return [];
        return this.#comment(current, version, commentId, write.comment, write.pins, write.test, actor, at, through);
      };
      if (commentOnly) {
        // The write was planned from this version of the task; the batch fails whole if it moved since.
        return [
          this.#db
            .prepare(
              `INSERT INTO write_guard (ok, refusal) SELECT EXISTS (
                 SELECT 1 FROM tasks WHERE id = ?1 AND area_id = ?2 AND version = ?3
               ), 'version_conflict'`,
            )
            .bind(taskId, areaId, current.version),
          ...comment(current.version),
        ];
      }
      const taskLinks = new Map(links);
      const added = [...addLinks];
      // A drop relates to the open tasks that name it, leaving removed links removed.
      if (write.close !== null && DROPPED.includes(write.close.resolution)) {
        const linked = new Set([
          ...links.keys(),
          ...current.dependents.map((link) => link.taskId),
          ...written,
          ...write.removeLinks,
        ]);
        for (const naming of await this.#namedBy(taskId, linked)) {
          added.push({ taskId: naming, type: 'related' });
          taskLinks.set(naming, 'related');
        }
      }
      if (gate !== null) taskLinks.set(gate.id, 'blocks');
      if (gate !== null || added.length > 0 || removeLinks.length > 0) changes.dependencies = linkList(taskLinks);
      const version = current.version + 1;
      const assignments = Object.keys(columns).map((column, index) => `${column} = ?${index + 1}`);
      const values = Object.values(columns);
      const statements: Statement[] = [
        this.#db
          .prepare(
            `UPDATE tasks SET ${[...assignments, 'version = version + 1', `updated_at = ?${values.length + 1}`].join(', ')}
             WHERE id = ?${values.length + 2} AND area_id = ?${values.length + 3} AND version = ?${values.length + 4}`,
          )
          .bind(...values, at, taskId, areaId, current.version),
        this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
      ];
      if (claimsFollowUp) statements.push(this.maintenance.guardFollowUpClaim(taskId));
      if (set.parentId !== undefined && set.parentId !== null && set.parentId !== current.parentId) {
        statements.push(this.#noParentLoop(set.parentId, taskId));
      }
      if (gate !== null) statements.push(...gate.statements);
      for (const label of removeLabels) {
        statements.push(
          this.#db.prepare('DELETE FROM task_labels WHERE task_id = ?1 AND label = ?2').bind(taskId, label),
        );
      }
      for (const label of addLabels) statements.push(this.#insert('task_labels', { task_id: taskId, label }));
      for (const id of removeLinks) {
        if (id === gate?.id) continue;
        statements.push(
          this.#db.prepare('DELETE FROM task_edges WHERE task_id = ?1 AND depends_on_id = ?2').bind(taskId, id),
        );
      }
      for (const link of added) {
        if (link.taskId === gate?.id) continue;
        statements.push(
          this.#db
            .prepare(
              `INSERT INTO task_edges (task_id, depends_on_id, type, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5)
               ON CONFLICT (task_id, depends_on_id) DO UPDATE SET type = excluded.type`,
            )
            .bind(taskId, link.taskId, link.type, at, actor.name),
        );
        if (link.type === 'blocks') statements.push(this.#noBlockingLoop(link.taskId, taskId));
      }
      for (const url of removeExternal) {
        statements.push(
          this.#db.prepare('DELETE FROM task_external_links WHERE task_id = ?1 AND url = ?2').bind(taskId, url),
        );
      }
      for (const link of addExternal) statements.push(this.#externalLink(taskId, link, actor, at));
      if (setValues.length > 0)
        statements.push(
          this.#noneRetired(
            areaId,
            setValues.map(([key]) => key),
          ),
        );
      statements.push(...comment(version), this.#event(current, version, kind, actor, at, changes, through));
      return statements;
    };
    return { commentOnly, statements };
  }

  /**
   * The open tasks, in any area, whose description, acceptance, notes or
   * design name this task by its id or a former id, as a whole id, newest
   * change first, at most NAMED_LINKS of them, leaving out those in `linked`.
   * It reads one index entry and one row for each task that is not closed.
   */
  async #namedBy(taskId: string, linked: ReadonlySet<string>): Promise<string[]> {
    const { results: aliases } = await this.#db
      .prepare('SELECT alias FROM task_aliases INDEXED BY task_aliases_by_task WHERE task_id = ?1')
      .bind(taskId)
      .all<{ alias: string }>();
    const ids = [taskId, ...aliases.map((row) => row.alias)];
    // One condition per id, bound as ?1, ?2…: a json_each over the ids would read a row more for each task.
    const names = ids
      .map((_, index) =>
        ['description', 'acceptance', 'notes', 'design'].map((column) => `instr(t.${column}, ?${index + 1}) > 0`),
      )
      .flat()
      .join(' OR ');
    const { results } = await this.#db
      .prepare(
        `SELECT t.id, t.description, t.acceptance, t.notes, t.design FROM areas p
           CROSS JOIN tasks t INDEXED BY tasks_by_area_status
             ON t.area_id = p.id AND t.status IN ('open', 'in_progress', 'blocked', 'deferred')
         WHERE t.id <> ?1 AND (${names})
         ORDER BY t.updated_at DESC, t.id`,
      )
      .bind(...ids)
      .all<{ id: string; description: string; acceptance: string; notes: string; design: string }>();
    const named = ids.map(namesTask);
    return results
      .filter(
        (row) =>
          !linked.has(row.id) &&
          [row.description, row.acceptance, row.notes, row.design].some((text) => named.some((test) => test(text))),
      )
      .slice(0, NAMED_LINKS)
      .map((row) => row.id);
  }

  /**
   * The related links an epic Ntasks drops takes to the open tasks that name
   * it, as a close that drops a task adds them (#prepare), and its links once
   * they are added, for its history; none when no open task names it.
   */
  async #namedLinksOf(
    epicId: string,
    actor: Actor,
    at: string,
    renamed: ReadonlyMap<string, string>,
    written: ReadonlySet<string>,
  ): Promise<{ statements: Statement[]; links: Json | null }> {
    const { results } = await this.#db
      .prepare(
        `SELECT depends_on_id AS id, type FROM task_edges WHERE task_id = ?1
         UNION ALL SELECT task_id AS id, NULL AS type FROM task_edges INDEXED BY task_edges_by_dependency WHERE depends_on_id = ?1`,
      )
      .bind(epicId)
      .all<{ id: string; type: DependencyType | null }>();
    const naming = await this.#namedBy(epicId, new Set([...results.map((row) => row.id), ...written]));
    if (naming.length === 0) return { statements: [], links: null };
    const links = new Map(
      results.flatMap((row) => (row.type === null ? [] : [[renamed.get(row.id) ?? row.id, row.type] as const])),
    );
    for (const id of naming) links.set(id, 'related');
    const statements = naming.map((id) =>
      this.#db
        .prepare(
          `INSERT INTO task_edges (task_id, depends_on_id, type, created_at, created_by) VALUES (?1, ?2, 'related', ?3, ?4)
           ON CONFLICT (task_id, depends_on_id) DO NOTHING`,
        )
        .bind(epicId, id, at, actor.name),
    );
    return { statements, links: linkList(links) };
  }

  /** The Area's field with this key, or null. */
  async #field(areaId: AreaId, key: string): Promise<CustomField | null> {
    const row = await this.#db
      .prepare('SELECT * FROM custom_fields WHERE area_id = ?1 AND key = ?2')
      .bind(areaId, key)
      .first<FieldRow>();
    return row === null ? null : toField(row);
  }

  /** The answer of an earlier define or retire with this retry identity, or null. */
  async #recordedField(retry: Retry | undefined, areaId: AreaId): Promise<FieldResult | null> {
    const recorded = await this.#recorded(retry, areaId);
    if (recorded === null) return null;
    // A task write's record names no field: its key was used for another kind of request.
    if (typeof recorded.fieldKey !== 'string') refuse('retry_conflict');
    const field = (await this.#field(areaId, recorded.fieldKey)) ?? refuse('not_found');
    return { field, replayed: true };
  }

  async defineField(
    areaId: AreaId,
    input: DefineFieldInput,
    actorInput: Actor,
    retryInput?: Retry,
  ): Promise<FieldResult> {
    const actor = check.actor(actorInput);
    const retry = check.retry(retryInput);
    const definition = check.fieldDefinition(input);
    await this.#areaOf(areaId);
    const replayed = await this.#recordedField(retry, areaId);
    if (replayed !== null) return replayed;
    const at = this.#now();
    try {
      await this.#db.batch([
        // The limit is checked in the batch, so two defines at once cannot pass it together; the
        // guard reports a field the limit kept out as not_found, which the catch below reads as the limit.
        this.#db
          .prepare(
            `INSERT INTO custom_fields (area_id, key, name, type, options, created_at, created_by)
             SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
             WHERE (SELECT count(*) FROM custom_fields WHERE area_id = ?1) < ?8`,
          )
          .bind(
            areaId,
            definition.key,
            definition.name,
            definition.type,
            definition.options === null ? null : JSON.stringify(definition.options),
            at,
            actor.name,
            TASK_LIMITS.fields,
          ),
        this.#db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'not_found')"),
        ...this.#receipt(retry, areaId, { fieldKey: definition.key }, at),
      ]);
    } catch (error) {
      const message = messageOf(error);
      const replay = await this.#recordedField(retry, areaId);
      if (replay !== null) return replay;
      if (message.includes('UNIQUE constraint failed: custom_fields'))
        refuse('invalid', `the Area already has a field ${definition.key}; a key names one field, retired or not`);
      if (guardRefusalOf(message) === 'not_found')
        refuse('invalid', `an Area defines at most ${TASK_LIMITS.fields} fields, retired ones included`);
      failureOf(error);
      refuse('retry_conflict');
    }
    return { field: (await this.#field(areaId, definition.key)) ?? refuse('not_found'), replayed: false };
  }

  async retireField(areaId: AreaId, key: string, actorInput: Actor, retryInput?: Retry): Promise<FieldResult> {
    const actor = check.actor(actorInput);
    const retry = check.retry(retryInput);
    if (!check.isFieldKey(key)) check.invalid('key must be a field key, such as severity');
    await this.#areaOf(areaId);
    const replayed = await this.#recordedField(retry, areaId);
    if (replayed !== null) return replayed;
    const at = this.#now();
    try {
      await this.#db.batch([
        this.#db
          .prepare(
            `INSERT INTO write_guard (ok, refusal) SELECT EXISTS (
               SELECT 1 FROM custom_fields WHERE area_id = ?1 AND key = ?2
             ), 'not_found'`,
          )
          .bind(areaId, key),
        // Retiring a retired field changes nothing; its key is still recorded for a retry.
        this.#db
          .prepare(
            `UPDATE custom_fields SET retired_at = ?3, retired_by = ?4
             WHERE area_id = ?1 AND key = ?2 AND retired_at IS NULL`,
          )
          .bind(areaId, key, at, actor.name),
        ...this.#receipt(retry, areaId, { fieldKey: key }, at),
      ]);
    } catch (error) {
      const replay = await this.#recordedField(retry, areaId);
      if (replay !== null) return replay;
      if (guardRefusalOf(messageOf(error)) === 'not_found') refuse('not_found', `The Area has no field ${key}.`);
      failureOf(error);
      refuse('retry_conflict');
    }
    return { field: (await this.#field(areaId, key)) ?? refuse('not_found'), replayed: false };
  }

  async addComment(
    areaId: AreaId,
    taskId: string,
    textInput: string,
    actorInput: Actor,
    retryInput?: Retry,
    pinsInput?: CommentPins,
    testInput?: TaskTestResult,
  ): Promise<CommentResult> {
    const actor = check.actor(actorInput);
    const retry = check.retry(retryInput);
    const text = check.text(textInput, 'comment', 4096, true);
    const pins = check.pins(pinsInput);
    const test = testInput === undefined ? null : check.testResult(testInput, 'test');
    const [row] = await this.#reads.taskRows(areaId, [taskId]);
    if (row === undefined) refuse('not_found');
    const replayComment = async (): Promise<CommentResult | null> => {
      const recorded = await this.#recorded(retry, areaId);
      if (recorded === null) return null;
      const comment = (await this.#reads.listComments(areaId, taskId)).find(
        (candidate) => candidate.id === recorded.commentId,
      );
      return comment === undefined ? refuse('not_found') : { comment, replayed: true };
    };
    const replayed = await replayComment();
    if (replayed !== null) return replayed;
    check.keepOpenWorkInTasks('comment', text);
    await this.#canUnpin(taskId, pins);
    const id = crypto.randomUUID();
    const at = this.#now();
    try {
      await this.#db.batch([
        ...this.#staleReceipt(retry),
        // A write may land between the read above and this batch: the event records the version then.
        ...this.#comment({ id: taskId, areaId: row.area_id }, null, id, text, pins, test, actor, at),
        ...this.#receipt(retry, areaId, { commentId: id }, at, [taskId]),
      ]);
    } catch (error) {
      failureOf(error);
      return (await replayComment()) ?? refuse('retry_conflict');
    }
    return {
      comment: { id, taskId, author: actor.name, text, createdAt: at, pinned: pins?.pin === true, test },
      replayed: false,
    };
  }
}
