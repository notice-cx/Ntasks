import {
  actorIdentity,
  COMMIT_SHA,
  REPOSITORY_NAME,
  type AreaId,
  type DecisionImpactPage,
  type DeliveryStage,
  type GoalId,
  type HomeAsk,
  type HomeOutcome,
  type HomeRead,
  type HomeTask,
  type JsonObject,
  type ProjectId,
  type ProjectProgress,
  type TaskResolution,
  type TaskStatus,
  type TaskType,
} from '@ntasks/domain';
import { gatedPullRequest } from '../delivery.ts';
import { EXTERNAL_LINKS, externalLinks } from './rows.ts';
import { choicesOf } from '../noticeos-fields.ts';
import type { Database } from './database.ts';
import type { Goals } from './goals.ts';
import { httpUrl } from './validate.ts';

const ASKS = 3;
const AREA_CARDS = 12;
const OUTCOMES = 3;
const EVENTS_PER_AREA = 24;
// The same statuses as the pending gate index.
const PENDING_GATE_STATUSES = "('open', 'in_progress', 'blocked')";

interface AskRow {
  readonly id: string;
  readonly area_id: AreaId;
  readonly area_key: string;
  readonly area_name: string;
  readonly title: string;
  readonly description: string;
  readonly type: TaskType;
  readonly steps: boolean | number;
  readonly links: string | null;
  readonly other_blocker: string | null;
  readonly choices: string | null;
  readonly created_at: string;
  readonly filed_by: string | null;
  readonly project: string | null;
}

/**
 * A request the reader (?3, null for none) set aside that has not come back:
 * its time and any due date are still ahead (?2 is now). The store deletes a
 * review time once its request changes in a way that brings it back
 * (migration 0024_review_times), so a row that stands is still in force.
 */
const NOT_SET_ASIDE = `NOT EXISTS (
  SELECT 1 FROM review_times r
  WHERE r.person = ?3 AND r.task_id = t.id AND r.at > ?2 AND (t.due_at IS NULL OR t.due_at > ?2)
)`;

function askSql(readyHuman: string) {
  // Task IDs lie between their Area's prefix plus '-' and that prefix plus '.'.
  return `WITH RECURSIVE scope AS MATERIALIZED (
      SELECT a.id, a.prefix || '-' AS low, a.prefix || '.' AS high
      FROM json_each(?1) allowed CROSS JOIN areas a ON a.id = allowed.value
    ),
    gates AS (
      SELECT candidate.value AS id FROM scope
      CROSS JOIN json_each((
        SELECT json_group_array(id) FROM (
          SELECT t.id FROM tasks t INDEXED BY tasks_pending_gates_by_area
          WHERE t.area_id = scope.id AND t.type = 'gate' AND t.status IN ${PENDING_GATE_STATUSES}
            AND coalesce(t.await_type, 'human') = 'human' AND ${NOT_SET_ASIDE}
            AND NOT EXISTS (
              SELECT 1 FROM task_edges edge CROSS JOIN tasks blocker ON blocker.id = edge.depends_on_id
              WHERE edge.task_id = t.id AND edge.type = 'blocks'
                AND blocker.area_id = t.area_id AND blocker.type = 'gate'
                AND blocker.status IN ${PENDING_GATE_STATUSES}
                AND coalesce(blocker.await_type, 'human') = 'human'
            )
          ORDER BY t.priority, t.created_at, t.id LIMIT ${ASKS + 1}
        )
      )) candidate
    ),
    picked AS MATERIALIZED (
      SELECT id FROM (
        SELECT t.id, t.priority, t.created_at
        FROM scope CROSS JOIN task_labels label INDEXED BY task_labels_by_label
        CROSS JOIN tasks t ON t.id = label.task_id
        WHERE label.label = 'human' AND label.task_id > scope.low AND label.task_id < scope.high
          AND t.area_id = scope.id AND t.type <> 'epic' AND t.choice IS NULL AND ${readyHuman} AND ${NOT_SET_ASIDE}
        UNION ALL
        SELECT t.id, t.priority, t.created_at FROM gates CROSS JOIN tasks t ON t.id = gates.id
      )
      ORDER BY priority, created_at, id LIMIT ${ASKS + 1}
    ),
    ancestors(ask_id, id, parent_id, area_id) AS (
      SELECT t.id, t.id, t.parent_id, t.area_id FROM picked JOIN tasks t ON t.id = picked.id
      UNION
      SELECT ancestors.ask_id, p.id, p.parent_id, p.area_id
      FROM ancestors JOIN tasks p ON p.id = ancestors.parent_id AND p.area_id = ancestors.area_id
    )
    SELECT t.id, t.area_id, a.key AS area_key, a.name AS area_name, t.title, t.type,
      CASE WHEN t.type = 'gate' AND t.steps IS NULL THEN ${EXTERNAL_LINKS} END AS links,
      CASE WHEN t.type = 'gate' THEN (
        SELECT json_object('id', b.id, 'title', b.title, 'assignee', b.assignee)
        FROM task_edges request INDEXED BY task_edges_by_dependency
        CROSS JOIN tasks work ON work.id = request.task_id
        CROSS JOIN task_edges edge ON edge.task_id = work.id
        CROSS JOIN tasks b ON b.id = edge.depends_on_id
        WHERE request.depends_on_id = t.id AND request.type = 'blocks'
          AND work.area_id = t.area_id AND work.status <> 'closed'
          AND edge.type = 'blocks' AND b.id <> t.id AND b.status <> 'closed' AND b.area_id = t.area_id
        LIMIT 1
      ) END AS other_blocker,
      t.steps IS NOT NULL AS steps, t.choices, t.created_at, t.filed_by, substr(t.description, 1, 481) AS description,
      (SELECT json_object('id', p.root_task_id, 'title', root.title)
       FROM ancestors JOIN projects p ON p.root_task_id = ancestors.id
       JOIN tasks root ON root.id = p.root_task_id
       WHERE ancestors.ask_id = t.id LIMIT 1) AS project
    FROM picked JOIN tasks t ON t.id = picked.id JOIN areas a ON a.id = t.area_id
    ORDER BY t.priority, t.created_at, t.id`;
}

function excerpt(value: unknown, limit = 480): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return text.length > limit ? `${text.slice(0, limit).trimEnd()}…` : text || null;
}

function object(value: unknown): JsonObject | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as JsonObject) : null;
}

function homeAsk(row: AskRow, impact: DecisionImpactPage | null): HomeRead['asks'][number] {
  const stored = row.choices === null ? null : (JSON.parse(row.choices) as unknown);
  const choices = choicesOf(stored);
  const option = Array.isArray(choices?.options)
    ? choices.options.map(object).find((item) => item?.recommended === true)
    : null;
  let kind: HomeAsk['kind'] = 'done';
  if (row.type === 'gate') kind = row.steps ? 'do' : 'approve';
  else if (choices !== null) kind = 'choose';
  else if (row.type === 'decision') kind = 'answer';
  const pullRequest = row.links
    ? gatedPullRequest({ type: row.type, steps: null, externalLinks: externalLinks(row.links) })
    : null;
  return {
    ...(pullRequest ? { pullRequest } : {}),
    ...(row.other_blocker ? { otherBlocker: JSON.parse(row.other_blocker) as HomeAsk['otherBlocker'] } : {}),
    taskId: row.id,
    areaKey: row.area_key,
    areaName: row.area_name,
    title: row.title,
    kind,
    question: typeof choices?.question === 'string' ? choices.question : row.title,
    ...(row.filed_by ? { filedBy: row.filed_by } : {}),
    context: excerpt(row.description),
    recommendation:
      typeof option?.key === 'string' && typeof option.label === 'string'
        ? { key: option.key, label: option.label, detail: excerpt(option.detail) }
        : null,
    impact: impact?.tasks ?? [],
    createdAt: row.created_at,
    project: row.project === null ? null : (JSON.parse(row.project) as HomeAsk['project']),
  };
}

interface AreaRow {
  readonly id: AreaId;
  readonly key: string;
  readonly name: string;
  readonly prefix: string;
  readonly goal_id: GoalId | null;
  readonly project_id: ProjectId | null;
  readonly project_title: string | null;
  readonly project_status: TaskStatus | null;
  readonly phases: string;
  readonly standalone: string | null;
  readonly has_tasks: number;
}
type Phase = Pick<HomeTask, 'id' | 'title' | 'status'>;

function standaloneAt(status: 'in_progress' | 'open' | 'blocked') {
  // The index orders this status by priority and age. Its rowid breaks ties
  // without sorting a busy Area's backlog before taking one root.
  return `(SELECT json_object('id', t.id, 'title', t.title, 'status', t.status, 'assignee', t.assignee)
    FROM tasks t INDEXED BY tasks_by_area_status WHERE t.area_id = shown.id
      AND t.status = '${status}' AND t.parent_id IS NULL AND t.type NOT IN ('gate', 'decision')
    ORDER BY t.priority, t.created_at, t.rowid LIMIT 1)`;
}

const AREAS = `WITH shown AS MATERIALIZED (
  SELECT a.id, a.key, a.name, a.prefix FROM json_each(?1) scope CROSS JOIN areas a ON a.id = scope.value
  LIMIT ${AREA_CARDS}
), selected_projects AS MATERIALIZED (
  SELECT id, area_id, title, status FROM (
    SELECT t.id, t.area_id, t.title, t.status, row_number() OVER (
      PARTITION BY t.area_id
      ORDER BY (EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id)
        AND NOT EXISTS (SELECT 1 FROM tasks c WHERE c.parent_id = t.id AND c.status <> 'closed')),
        CASE t.status WHEN 'in_progress' THEN 0 WHEN 'open' THEN 1 ELSE 2 END,
        t.priority, t.created_at, t.id
    ) AS preference
    FROM projects project CROSS JOIN tasks t ON t.id = project.root_task_id
    WHERE t.area_id IN (SELECT id FROM shown) AND t.status IN ('in_progress', 'open', 'blocked')
  ) WHERE preference = 1
), cards AS MATERIALIZED (
  SELECT shown.*, p.id AS project_id, p.title AS project_title, p.status AS project_status,
    (SELECT json_group_array(json_object('id', id, 'title', title, 'status', status)) FROM (
      SELECT t.id, t.title, t.status FROM tasks t INDEXED BY tasks_by_parent
      WHERE t.parent_id = p.id AND t.area_id = shown.id AND t.type = 'epic'
      ORDER BY t.id LIMIT 2
    )) AS phases,
    CASE WHEN p.id IS NULL THEN coalesce(
      ${standaloneAt('in_progress')}, ${standaloneAt('open')}, ${standaloneAt('blocked')}
    ) END AS standalone
  FROM shown LEFT JOIN selected_projects p ON p.area_id = shown.id
)
SELECT cards.*,
  EXISTS (SELECT 1 FROM json_each(?1) scope CROSS JOIN tasks t INDEXED BY tasks_by_area_status
    ON t.area_id = scope.value) AS has_tasks,
  CASE WHEN project_id IS NULL AND standalone IS NULL
    THEN (SELECT g.id FROM goals g WHERE g.area_id = cards.id ORDER BY g.id LIMIT 1)
    ELSE linked.id
  END AS goal_id
FROM cards
LEFT JOIN goal_placements gp ON gp.root_task_id = coalesce(project_id, json_extract(standalone, '$.id'))
LEFT JOIN goals linked ON linked.id = gp.goal_id AND linked.area_id = cards.id
ORDER BY cards.key`;

interface OutcomeRow {
  readonly seq: number;
  readonly id: string;
  readonly area_key: string;
  readonly area_name: string;
  readonly title: string;
  readonly kind: string;
  readonly at: string;
  readonly actor: string;
  readonly model: string | null;
  readonly changes: string;
  readonly closed_resolution: TaskResolution | null;
  readonly delivery_stage: DeliveryStage | null;
}

// Seek backwards within each readable Area. Check a moved task's current Area
// too before exposing the event or attaching a link.
const EVENTS = `WITH scope AS (SELECT value AS id FROM json_each(?1))
  SELECT e.seq, t.id, a.key AS area_key, a.name AS area_name, t.title, e.kind, e.at, e.actor, e.model, e.changes,
    t.resolution AS closed_resolution,
    CASE WHEN t.delivery_stage IS NOT NULL AND e.kind IN ('closed', 'created')
      AND e.actor = t.closed_by AND json_extract(e.changes, '$.close.at') = t.closed_at
      AND NOT EXISTS (
        SELECT 1 FROM task_events later INDEXED BY task_events_by_actor
        WHERE later.task_id = t.id AND later.actor = t.closed_by AND later.at = t.closed_at
          AND later.seq > e.seq AND later.kind = 'closed'
      ) THEN t.delivery_stage END AS delivery_stage
  FROM scope
  CROSS JOIN task_events e INDEXED BY task_events_by_area ON e.area_id = scope.id
     AND e.seq >= coalesce((
       SELECT seq FROM task_events INDEXED BY task_events_by_area
       WHERE area_id = scope.id ORDER BY seq DESC LIMIT 1 OFFSET ${EVENTS_PER_AREA - 1}
     ), 0)
  CROSS JOIN tasks t ON t.id = e.task_id
  CROSS JOIN areas a ON a.id = t.area_id
  WHERE e.kind IN ('closed', 'created', 'updated', 'commented') AND t.area_id IN (SELECT id FROM scope)
  ORDER BY e.seq DESC LIMIT 72`;

function outcome(row: OutcomeRow): HomeOutcome | null {
  if (actorIdentity(row.actor).kind !== 'agent') return null;
  const changes = JSON.parse(row.changes) as JsonObject;
  const close = object(changes.close);
  const delivered = close?.by === row.actor && close.resolution === 'done' && row.closed_resolution === 'done';
  const retired =
    row.kind === 'closed' &&
    close?.by === row.actor &&
    close.resolution === row.closed_resolution &&
    row.closed_resolution !== 'done'
      ? row.closed_resolution
      : null;
  let kind: HomeOutcome['kind'];
  let summary: string | null;
  let proof: HomeOutcome['proof'] = null;
  if (retired !== null) {
    kind = 'closed';
    summary = excerpt(close?.reason);
  } else if ((row.kind === 'closed' || row.kind === 'created') && delivered) {
    kind = 'closed';
    summary = excerpt(close.reason);
    const delivery = object(changes.delivery);
    const pull = httpUrl(delivery?.pullRequest);
    const link = httpUrl(close.link);
    if (pull !== null) proof = { url: pull, label: 'Pull request' };
    else if (link !== null) proof = { url: link, label: 'Evidence' };
    else {
      const { repository, commit } = delivery ?? {};
      if (
        typeof repository === 'string' &&
        REPOSITORY_NAME.test(repository) &&
        typeof commit === 'string' &&
        COMMIT_SHA.test(commit)
      ) {
        proof = { url: `https://github.com/${repository}/commit/${commit}`, label: 'Commit' };
      }
    }
  } else if (row.kind === 'commented') {
    kind = 'commented';
    summary = excerpt(changes.text);
  } else if (row.kind === 'updated') {
    kind = 'updated';
    summary = excerpt(changes.notes ?? changes.description ?? changes.acceptance ?? changes.title);
  } else return null;
  if (summary === null && proof === null) return null;
  return {
    seq: row.seq,
    taskId: row.id,
    areaKey: row.area_key,
    areaName: row.area_name,
    title: row.title,
    actor: row.actor,
    model: row.model,
    at: row.at,
    kind,
    ...(retired === null ? {} : { resolution: retired }),
    ...(kind === 'closed' && delivered && row.delivery_stage !== null ? { deliveryStage: row.delivery_stage } : {}),
    summary,
    proof,
  };
}

export async function readHome(
  db: Database,
  goals: Goals,
  areaIds: readonly AreaId[],
  reader: string | null,
  now: string,
  readyHuman: string,
  decisionImpact: (areaId: AreaId, taskId: string) => Promise<DecisionImpactPage | null>,
  projectProgress: (ids: readonly string[]) => Promise<ReadonlyMap<string, ProjectProgress>>,
): Promise<HomeRead> {
  if (areaIds.length === 0) return { asks: [], areas: [], outcomes: [], moreAsks: false, hasTasks: false };
  const scope = JSON.stringify(areaIds);
  const [askRows, areaRows, eventRows] = await Promise.all([
    db.prepare(askSql(readyHuman)).bind(scope, now, reader).all<AskRow>(),
    db.prepare(AREAS).bind(scope).all<AreaRow>(),
    db.prepare(EVENTS).bind(scope).all<OutcomeRow>(),
  ]);
  const cards = areaRows.results.map((row) => ({ row, phases: JSON.parse(row.phases) as Phase[] }));
  const progressIds = cards.flatMap(({ row, phases }) =>
    row.project_id === null ? [] : [row.project_id, ...phases.map(({ id }) => id)],
  );
  const [asks, selectedGoals, progress] = await Promise.all([
    Promise.all(
      askRows.results
        .slice(0, ASKS)
        .map(async (row) => homeAsk(row, row.type === 'decision' ? await decisionImpact(row.area_id, row.id) : null)),
    ),
    goals.selected(areaRows.results.flatMap(({ goal_id }) => (goal_id === null ? [] : [goal_id]))),
    progressIds.length === 0 ? new Map<string, ProjectProgress>() : projectProgress(progressIds),
  ]);
  const areas: HomeRead['areas'] = cards.map(({ row, phases }) => {
    const selected = row.project_id === null ? undefined : progress.get(row.project_id);
    return {
      id: row.id,
      key: row.key,
      name: row.name,
      prefix: row.prefix,
      goal: row.goal_id === null ? null : (selectedGoals.get(row.goal_id) ?? null),
      project:
        row.project_id === null || row.project_title === null || row.project_status === null || selected === undefined
          ? null
          : {
              id: row.project_id,
              title: row.project_title,
              status: row.project_status,
              progress: selected,
              phases: phases.flatMap((phase) => {
                const counts = progress.get(phase.id);
                return counts === undefined ? [] : [{ ...phase, progress: counts }];
              }),
            },
      standalone: row.standalone === null ? null : (JSON.parse(row.standalone) as HomeTask),
    };
  });
  const outcomes = new Map<string, HomeOutcome>();
  for (const row of eventRows.results) {
    if (outcomes.has(row.id)) continue;
    const item = outcome(row);
    if (item !== null) outcomes.set(row.id, item);
    if (outcomes.size === OUTCOMES) break;
  }
  return {
    asks,
    areas,
    outcomes: [...outcomes.values()],
    moreAsks: askRows.results.length > ASKS,
    hasTasks: areaRows.results[0]?.has_tasks === 1,
  };
}
