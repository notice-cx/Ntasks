import {
  goalIdOf,
  isProjectId,
  isTaskId,
  TaskRefused,
  type AreaId,
  type AreaOverview,
  type AreaOverviewQuery,
  type AreaRoot,
  type AreaRootsPage,
  type GoalId,
  type GoalListPage,
  type ProjectProgress,
} from '@ntasks/domain';
import type { Database } from './database.ts';
import type { Goals } from './goals.ts';

type RootRow = Omit<AreaRoot, 'project'> & { readonly project: number };
type ScopedProgress = (areaId: AreaId, epics: readonly string[]) => Promise<ReadonlyMap<string, ProjectProgress>>;

const PREVIEW = 4;
const ACTIVE = "'open', 'in_progress', 'blocked'";

const JSON_ROOT = `json_object('id', id, 'title', title, 'type', type, 'status', status,
  'resolution', resolution, 'project', project)`;

const ROOT_COLUMNS = 't.id, t.title, t.type, t.status, t.resolution, (p.root_task_id IS NOT NULL) AS project';

const ROOTS_WITH_GOAL = `FROM goal_placements placement INDEXED BY goal_placements_by_goal
  CROSS JOIN tasks t ON t.id = placement.root_task_id`;

const LOOSE_ROOTS = `FROM tasks t INDEXED BY tasks_roots_by_area`;
const LOOSE_WHERE = `t.area_id = ?1 AND t.parent_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM goal_placements placement WHERE placement.root_task_id = t.id)`;

type RootPosition = { readonly bucket: 'active' | 'history' | 'legacy'; readonly id: string };

function rootPosition(cursor: string | undefined): RootPosition {
  if (cursor === undefined) return { bucket: 'active', id: '' };
  const [bucket, id] = cursor.split(':');
  if ((bucket === 'active' || bucket === 'history') && id !== undefined && cursor === `${bucket}:${id}` && isTaskId(id))
    return { bucket, id };
  if (isTaskId(cursor)) return { bucket: 'legacy', id: cursor };
  throw new TaskRefused('invalid', 'Use a cursor from the same Area overview group.');
}

function rootCursor(row: RootRow, position: RootPosition) {
  if (position.bucket === 'legacy') return row.id;
  const bucket = row.status === 'closed' || row.status === 'deferred' ? 'history' : 'active';
  return `${bucket}:${row.id}`;
}

function statusIn(bucket: RootPosition['bucket']) {
  return bucket === 'legacy' ? '' : `AND t.status ${bucket === 'active' ? 'IN' : 'NOT IN'} (${ACTIVE})`;
}

async function loosePage(db: Database, areaId: AreaId, bucket: RootPosition['bucket'], after: string, count: number) {
  const roots = bucket === 'active' ? 'FROM tasks t INDEXED BY tasks_by_area_status' : LOOSE_ROOTS;
  const { results } = await db
    .prepare(
      `SELECT ${ROOT_COLUMNS} ${roots}
      LEFT JOIN projects p ON p.root_task_id = t.id
      WHERE ${LOOSE_WHERE} ${statusIn(bucket)} AND t.id > ?2 ORDER BY t.id LIMIT ?3`,
    )
    .bind(areaId, after, count)
    .all<RootRow>();
  return results;
}

async function looseRows(db: Database, areaId: AreaId, position: RootPosition, count: number) {
  const first = await loosePage(db, areaId, position.bucket, position.id, count);
  return position.bucket !== 'active' || first.length === count
    ? first
    : [...first, ...(await loosePage(db, areaId, 'history', '', count - first.length))];
}

async function goalPage(
  db: Database,
  areaId: AreaId,
  goalIds: readonly GoalId[],
  bucket: RootPosition['bucket'],
  after: string,
  count: number,
): Promise<ReadonlyMap<GoalId, readonly RootRow[]>> {
  if (goalIds.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT wanted.value AS goalId,
      (SELECT json_group_array(${JSON_ROOT}) FROM (
        SELECT ${ROOT_COLUMNS} ${ROOTS_WITH_GOAL}
        LEFT JOIN projects p ON p.root_task_id = t.id
        WHERE placement.goal_id = wanted.value AND placement.root_task_id > ?3 AND t.area_id = ?1
          ${statusIn(bucket)}
        ORDER BY placement.root_task_id LIMIT ?4
      )) AS items
     FROM json_each(?2) wanted`,
    )
    .bind(areaId, JSON.stringify(goalIds), after, count)
    .all<{ goalId: GoalId; items: string }>();
  return new Map(results.map(({ goalId, items }) => [goalId, JSON.parse(items) as RootRow[]]));
}

async function goalRoots(
  db: Database,
  areaId: AreaId,
  goalIds: readonly GoalId[],
  position: RootPosition,
  count: number,
): Promise<ReadonlyMap<GoalId, readonly RootRow[]>> {
  const first = await goalPage(db, areaId, goalIds, position.bucket, position.id, count);
  if (position.bucket !== 'active') return first;
  const needed = goalIds.filter((id) => (first.get(id)?.length ?? 0) < count);
  const history = await goalPage(db, areaId, needed, 'history', '', count);
  return new Map(goalIds.map((id) => [id, [...(first.get(id) ?? []), ...(history.get(id) ?? [])].slice(0, count)]));
}

function projectId(row: RootRow) {
  return row.project === 1 && isProjectId(row.id) ? row.id : null;
}

function pageOf(
  rows: readonly RootRow[],
  areaId: AreaId,
  limit: number,
  progress: ReadonlyMap<string, ProjectProgress>,
  position: RootPosition,
): AreaRootsPage {
  const shown = rows.slice(0, limit);
  return {
    items: shown.map((row) => {
      const { id, title, type, status, resolution } = row;
      const project = projectId(row);
      const counts = progress.get(id);
      return {
        id,
        title,
        type,
        status,
        resolution,
        project:
          project === null || counts === undefined ? null : { id: project, areaId, title, status, progress: counts },
      };
    }),
    nextCursor: rows.length > limit ? rootCursor(shown.at(-1)!, position) : null,
  };
}

async function findGoals(goals: Goals, areaId: AreaId, query: AreaOverviewQuery): Promise<GoalListPage> {
  if (query.goalId === undefined) {
    const after = goalIdOf(query.cursor);
    if (query.cursor !== undefined && after === null) throw new TaskRefused('invalid', 'Use a Goal page cursor.');
    return goals.list(areaId, { limit: query.limit, ...(after === null ? {} : { after }) });
  }
  if (query.goalId === 'loose') return { goals: [], next: null };
  const goal = await goals.get(areaId, query.goalId);
  if (goal === null) throw new TaskRefused('not_found', 'This Area has no Goal with that ID.');
  return { goals: [goal], next: null };
}

export async function readAreaOverview(
  db: Database,
  goals: Goals,
  progressUnder: ScopedProgress,
  areaId: AreaId,
  query: AreaOverviewQuery,
): Promise<AreaOverview> {
  const rootLimit = query.goalId === undefined ? PREVIEW : query.limit;
  const position = rootPosition(query.goalId === undefined ? undefined : query.cursor);
  const showLoose = query.goalId === 'loose' || (query.goalId === undefined && query.cursor === undefined);
  const [goalPage, loose, updated] = await Promise.all([
    findGoals(goals, areaId, query),
    showLoose ? looseRows(db, areaId, position, rootLimit + 1) : [],
    db
      .prepare(
        `SELECT (SELECT seq FROM task_events INDEXED BY task_events_by_area
        WHERE area_id = ?1 ORDER BY seq DESC LIMIT 1) AS lastSeq,
        (SELECT max(updated_at) FROM goals INDEXED BY goals_by_area WHERE area_id = ?1) AS updatedAt`,
      )
      .bind(areaId)
      .first<{ lastSeq: number | null; updatedAt: string | null }>(),
  ]);
  const grouped = await goalRoots(
    db,
    areaId,
    goalPage.goals.map(({ id }) => id),
    position,
    rootLimit + 1,
  );
  const epics = [...loose.slice(0, rootLimit), ...[...grouped.values()].flatMap((rows) => rows.slice(0, rootLimit))]
    .map(projectId)
    .filter((id) => id !== null);
  const progress = epics.length === 0 ? new Map<string, ProjectProgress>() : await progressUnder(areaId, epics);
  return {
    areaId,
    goals: goalPage.goals.map((goal) => ({
      goal,
      roots: pageOf(grouped.get(goal.id) ?? [], areaId, rootLimit, progress, position),
    })),
    nextCursor: goalPage.next,
    loose: showLoose ? pageOf(loose, areaId, rootLimit, progress, position) : null,
    lastSeq: updated?.lastSeq ?? 0,
    updatedAt: updated?.updatedAt ?? null,
  };
}
