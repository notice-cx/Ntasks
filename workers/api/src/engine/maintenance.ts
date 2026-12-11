import {
  MAINTENANCE_OUTCOMES,
  NEXT_LABEL,
  PROVED_TYPES,
  TASK_LIMITS,
  TaskRefused,
  type Actor,
  type AreaId,
  type MaintenanceDisposition,
  type MaintenanceInbox,
  type MaintenanceReceipt,
  type MaintenanceReview,
  type Goal,
  type GoalId,
} from '@ntasks/domain';
import type { Database, Statement } from './database.ts';

const ANSWER = "json_extract(e.changes, '$.metadata.noticeos_maintenance')";
const DIRECT = `json_extract(${ANSWER}, '$.verification') = 'person'`;
const RELAYED = `json_extract(${ANSWER}, '$.verification') = 'agent-recorded'
  AND json_extract(${ANSWER}, '$.answerMode') = 'relayed'
  AND json_type(${ANSWER}, '$.owner') = 'text' AND json_type(${ANSWER}, '$.source') = 'text'
  AND json_type(${ANSWER}, '$.response') = 'text'`;
const OWNER_ANSWER = `(${DIRECT} OR (${RELAYED}))
  AND json_extract(${ANSWER}, '$.action') = 'answer' AND json_extract(${ANSWER}, '$.permission') = 'none'
  AND json_type(${ANSWER}, '$.proposalVersion') = 'text' AND json_type(${ANSWER}, '$.disputed') IS NULL`;
const SOURCE_LINKS = `LEFT JOIN task_events e ON e.seq = r.decision_event_seq
  LEFT JOIN tasks task ON task.id = e.task_id
  LEFT JOIN goals goal ON goal.id = r.goal_id
  LEFT JOIN goal_criteria c ON c.goal_id = r.goal_id AND c.criterion_version = r.criterion_version`;
const SOURCES = `FROM maintenance_reviews r ${SOURCE_LINKS}`;

function currentAnswer(area: string): string {
  return `(task.area_id = ${area} AND task.type <> 'gate'
    AND (task.type <> 'decision' OR task.status = 'closed' OR NOT (${DIRECT}))
    AND ${OWNER_ANSWER} AND json_extract(task.metadata, '$.noticeos_maintenance') = ${ANSWER})`;
}

function currentSource(area: string): string {
  return `(${currentAnswer(area)}
  OR (goal.area_id = ${area} AND c.criterion_version = goal.criterion_version)
)`;
}

const CURRENT = currentSource('r.area_id');

const RECEIPT_FIELDS = `r.seq AS id, r.outcome, r.reason, r.handled_by AS by, r.handled_at AS at, t.id AS taskId`;
const FOLLOW_UP = 'LEFT JOIN tasks t ON t.id = r.follow_up AND t.area_id = r.area_id';

/** Start with this decision's history. A receipt belongs to its original Area even when a task moves. */
export async function decisionReview(db: Database, areaId: string, taskId: string) {
  const row = await db
    .prepare(
      `SELECT ${RECEIPT_FIELDS}
    FROM task_events e CROSS JOIN maintenance_reviews r ON r.decision_event_seq = e.seq
    JOIN tasks task ON task.id = e.task_id
    ${FOLLOW_UP}
    WHERE e.task_id = ?2 AND r.area_id = ?1 AND ${currentAnswer('r.area_id')}
    ORDER BY e.seq DESC LIMIT 1`,
    )
    .bind(areaId, taskId)
    .first<MaintenanceReceipt | { outcome: null }>();
  if (row === null) return undefined;
  return row.outcome === null ? null : row;
}

/** Retain the handoff and its history after a new answer or criterion replaces it. */
export function currentFollowUp(task: string): string {
  return `NOT EXISTS (SELECT 1 ${SOURCES}
    WHERE r.seq = json_extract(${task}.metadata, '$.maintenanceReview.id')
      AND r.follow_up = ${task}.id AND ${currentSource(`${task}.area_id`)} IS NOT TRUE)`;
}

const CLAIMABLE_FOLLOW_UP = `SELECT ${currentFollowUp('work')} AS current FROM tasks work WHERE work.id = ?1`;
const FIELDS = `r.seq AS id, r.area_id AS areaId, task.id AS taskId, r.goal_id AS goalId, r.criterion_version AS criterionVersion,
  coalesce(e.seq, c.version) AS revision, coalesce(e.actor, c.actor) AS by, coalesce(e.at, c.recorded_at) AS at,
  json_extract(${ANSWER}, '$.question') AS question, json_extract(${ANSWER}, '$.option') AS option,
  json_extract(${ANSWER}, '$.scope') AS scope,
  json_extract(${ANSWER}, '$.owner') AS owner, json_extract(${ANSWER}, '$.source') AS source,
  json_extract(${ANSWER}, '$.proposalVersion') AS proposalVersion,
  json_extract(${ANSWER}, '$.verification') AS verification,
  coalesce(json_extract(${ANSWER}, '$.response'), json_extract(${ANSWER}, '$.scope')) AS answer`;

interface SourceRow {
  id: number;
  areaId: AreaId;
  taskId: string | null;
  goalId: GoalId | null;
  criterionVersion: number | null;
  revision: number;
  by: string;
  at: string;
  question: string | null;
  answer: string | null;
  option: string | null;
  scope: string | null;
  owner: string | null;
  source: string | null;
  proposalVersion: string | null;
  verification: 'person' | 'agent-recorded' | null;
}

function pendingIn(area: '?1' | 'allowed.value') {
  return `FROM maintenance_reviews r INDEXED BY maintenance_reviews_pending ${SOURCE_LINKS}
    WHERE r.area_id = ${area} AND r.outcome IS NULL AND r.seq > ?2 AND ${CURRENT}
    ORDER BY r.seq LIMIT ?3`;
}

// Only an Area's first page can contribute to the workspace's first page after this cursor.
const WORKSPACE_PAGE = `WITH picked AS MATERIALIZED (
  SELECT candidate.value AS id FROM json_each(?1) allowed
  CROSS JOIN json_each((
    SELECT json_group_array(seq) FROM (SELECT r.seq ${pendingIn('allowed.value')})
  )) candidate
  ORDER BY id LIMIT ?3
)
SELECT ${FIELDS} FROM picked CROSS JOIN maintenance_reviews r ON r.seq = picked.id ${SOURCE_LINKS}
ORDER BY r.seq`;

const DAY_MS = 24 * 60 * 60 * 1000;
const RECHECK_AGE_DAYS = 30;
const RECHECK_TYPES = PROVED_TYPES.map((type) => `'${type}'`).join(', ');

// A comment does not update the task row. Seek the latest comment and event
// in their per-task indexes, including comments imported without events.
const RECHECK_ACTIVITY = `max(
  t.updated_at,
  coalesce((SELECT e.at FROM task_events e INDEXED BY task_events_by_task
            WHERE e.task_id = t.id ORDER BY e.seq DESC LIMIT 1), ''),
  coalesce((SELECT max(c.created_at) FROM task_comments c WHERE c.task_id = t.id), '')
)`;

// Seek old open tasks at each priority within a readable Area. Stop at the
// first eligible result without sorting or examining any closed history.
const RECHECK = `
SELECT t.id AS taskId, t.area_id AS areaId, t.title, ${RECHECK_ACTIVITY} AS lastActivityAt
FROM json_each(?1) allowed CROSS JOIN areas a ON a.id = allowed.value
CROSS JOIN json_each('[0,1,2,3,4]') priority
CROSS JOIN tasks t INDEXED BY tasks_by_area_status
  ON t.area_id = a.id AND t.status = 'open' AND t.priority = priority.value AND t.created_at < ?2
LEFT JOIN tasks parent ON parent.id = t.parent_id AND parent.area_id = t.area_id
WHERE a.disabled_at IS NULL AND t.type IN (${RECHECK_TYPES}) AND t.choices IS NULL AND t.assignee IS NULL
  AND (t.defer_until IS NULL OR t.defer_until <= ?3) AND (t.due_at IS NULL OR t.due_at <= ?3)
  AND (t.parent_id IS NULL OR parent.id IS NOT NULL)
  AND (parent.defer_until IS NULL OR parent.defer_until <= ?3) AND parent.status IS NOT 'deferred'
  AND t.updated_at < ?2
  AND NOT EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = t.id AND l.label IN ('human', '${NEXT_LABEL}'))
  AND NOT EXISTS (
    SELECT 1 FROM task_edges edge
    JOIN tasks blocker ON blocker.id = edge.depends_on_id
    WHERE edge.task_id = t.id AND edge.type = 'blocks' AND blocker.status <> 'closed'
      AND (blocker.type IN ('gate', 'decision')
        OR EXISTS (SELECT 1 FROM task_labels l WHERE l.task_id = blocker.id AND l.label = 'human'))
  )
  AND ${currentFollowUp('t')}
  AND ${RECHECK_ACTIVITY} < ?2
LIMIT 1`;

function toReview(row: SourceRow): MaintenanceReview {
  const { id, revision, by, at } = row;
  if (row.taskId !== null) {
    return {
      id,
      kind: 'decision',
      taskId: row.taskId,
      revision,
      by,
      at,
      question: row.question ?? '',
      answer: row.answer ?? '',
      owner: row.verification === 'person' ? by : row.owner!,
      recordedBy: by,
      relayed: row.verification === 'agent-recorded',
      source: row.source,
      proposalVersion: row.proposalVersion!,
      ...(row.option === null || row.scope === null ? {} : { choice: { option: row.option, label: row.scope } }),
    };
  }
  return { id, kind: 'goal', goalId: row.goalId!, criterionVersion: row.criterionVersion!, revision, by, at };
}

export function checkedDisposition(id: number, disposition: MaintenanceDisposition): MaintenanceDisposition {
  if (!Number.isSafeInteger(id) || id < 1) throw new TaskRefused('invalid', 'review must be a positive number');
  if (!MAINTENANCE_OUTCOMES.includes(disposition.outcome))
    throw new TaskRefused('invalid', 'Choose routine, reviewed or follow_up.');
  const reason = disposition.reason.trim();
  if (reason === '' || reason.length > TASK_LIMITS.reason)
    throw new TaskRefused('invalid', `Give a reason of 1 to ${TASK_LIMITS.reason} characters.`);
  return { outcome: disposition.outcome, reason };
}

/** As part of the same transaction as the owner's answer. */
export function ownerAnswerReview(db: Database, areaId: string, taskId: string, version: number): Statement[] {
  return [
    db
      .prepare(
        `INSERT INTO maintenance_reviews (area_id, decision_event_seq)
      SELECT ?1, e.seq FROM task_events e
      WHERE e.task_id = ?2 AND e.version = ?3 AND e.kind IN ('updated', 'closed') AND ${OWNER_ANSWER}
      ORDER BY e.seq DESC LIMIT 1`,
      )
      .bind(areaId, taskId, version),
    db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
  ];
}

/** Goal creation and measurements do not put work in the maintenance inbox. */
export function criterionReview(db: Database, goal: Goal, actor: Actor): Statement[] {
  // A replaced handoff stops being ready. Publish that change to open boards in the same transaction.
  const previous = `area_id = ?1 AND status <> 'closed' AND id = (
      SELECT follow_up FROM maintenance_reviews WHERE goal_id = ?2 AND criterion_version = ?3)`;
  const scope = [goal.areaId, goal.id, goal.criterionVersion - 1] as const;
  return [
    db
      .prepare(`UPDATE tasks SET version = version + 1, updated_at = ?4 WHERE ${previous}`)
      .bind(...scope, goal.updatedAt),
    db
      .prepare(
        `INSERT INTO task_events (task_id, area_id, version, kind, actor, model, at, changes)
      SELECT id, area_id, version, 'updated', ?4, ?5, updated_at, json_object('ready', json('false'))
      FROM tasks WHERE ${previous}`,
      )
      .bind(...scope, actor.name, actor.model ?? null),
    db
      .prepare(`INSERT INTO maintenance_reviews (area_id, goal_id, criterion_version) VALUES (?1, ?2, ?3)`)
      .bind(goal.areaId, goal.id, goal.criterionVersion),
  ];
}

export class MaintenanceReviews {
  constructor(
    private readonly db: Database,
    private readonly now: () => string,
  ) {}

  async checkFollowUpClaim(taskId: string): Promise<void> {
    const row = await this.db.prepare(CLAIMABLE_FOLLOW_UP).bind(taskId).first<{ current: number }>();
    if (row?.current === 0)
      throw new TaskRefused(
        'invalid',
        'The answer or Goal criterion for this follow-up was replaced or belongs to another Area. Check the current maintenance review.',
      );
  }

  guardFollowUpClaim(taskId: string): Statement {
    return this.db
      .prepare(`INSERT INTO write_guard (ok, refusal) VALUES ((${CLAIMABLE_FOLLOW_UP}), 'version_conflict')`)
      .bind(taskId);
  }

  async list(
    area: AreaId | readonly AreaId[],
    { after, limit }: { after: number; limit: number },
  ): Promise<MaintenanceInbox> {
    if (
      !Number.isSafeInteger(after) ||
      after < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > TASK_LIMITS.page
    ) {
      throw new TaskRefused('invalid', `after starts at 0 and limit is 1 to ${TASK_LIMITS.page}`);
    }
    const workspace = typeof area !== 'string';
    if (workspace && area.length === 0) return { reviews: [], next: null };
    const { results } = await this.db
      .prepare(workspace ? WORKSPACE_PAGE : `SELECT ${FIELDS} ${pendingIn('?1')}`)
      .bind(workspace ? JSON.stringify(area) : area, after, limit + 1)
      .all<SourceRow>();
    const reviews = results.slice(0, limit).map((row) => {
      const review = toReview(row);
      return workspace ? { ...review, areaId: row.areaId } : review;
    });
    const next = results.length > limit ? (reviews.at(-1)?.id ?? null) : null;
    if (after > 0 || reviews.length > 0) return { reviews, next };
    const now = this.now();
    const cutoff = new Date(Date.parse(now) - RECHECK_AGE_DAYS * DAY_MS).toISOString();
    const recheck = await this.db
      .prepare(RECHECK)
      .bind(JSON.stringify(workspace ? area : [area]), cutoff, now)
      .first<NonNullable<MaintenanceInbox['recheck']>>();
    return recheck === null ? { reviews, next } : { reviews, next, recheck };
  }

  async pending(areaId: string, id: number): Promise<MaintenanceReview | null> {
    const row = await this.db
      .prepare(
        `SELECT ${FIELDS} ${SOURCES}
      WHERE r.area_id = ?1 AND r.seq = ?2 AND r.outcome IS NULL AND ${CURRENT}`,
      )
      .bind(areaId, id)
      .first<SourceRow>();
    return row === null ? null : toReview(row);
  }

  async receipt(areaId: string, id: number): Promise<MaintenanceReceipt | null> {
    return this.db
      .prepare(
        `SELECT ${RECEIPT_FIELDS} FROM maintenance_reviews r ${FOLLOW_UP}
      WHERE r.area_id = ?1 AND r.seq = ?2 AND r.outcome IS NOT NULL`,
      )
      .bind(areaId, id)
      .first<MaintenanceReceipt>();
  }

  /** The guard rolls back the follow-up if another agent recorded the receipt first. */
  finish(
    areaId: string,
    id: number,
    disposition: MaintenanceDisposition,
    actor: Actor,
    at: string,
    followUp: string | null,
  ): Statement[] {
    return [
      this.db
        .prepare(
          `UPDATE maintenance_reviews SET outcome = ?3, reason = ?4, handled_by = ?5, handled_at = ?6, follow_up = ?7
        WHERE seq IN (SELECT r.seq ${SOURCES}
          WHERE r.area_id = ?1 AND r.seq = ?2 AND r.outcome IS NULL AND ${CURRENT})`,
        )
        .bind(areaId, id, disposition.outcome, disposition.reason, actor.name, at, followUp),
      this.db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
    ];
  }
}
