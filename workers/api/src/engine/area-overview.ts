import {
  goalIdOf,
  isProjectId,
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

const JSON_ROOT = `json_object('id', id, 'title', title, 'type', type, 'status', status,
  'resolution', resolution, 'project', project)`;

const ROOT_COLUMNS = 't.id, t.title, t.type, t.status, t.resolution, (p.root_task_id IS NOT NULL) AS project';

const ROOTS_WITH_GOAL = `FROM goal_placements placement INDEXED BY goal_placements_by_goal
  CROSS JOIN tasks t ON t.id = placement.root_task_id`;

const LOOSE_ROOTS = `FROM tasks t INDEXED BY tasks_roots_by_area`;
const LOOSE_WHERE = `t.area_id = ?1 AND t.parent_id IS NULL
  AND NOT EXISTS (SELECT 1 FROM goal_placements placement WHERE placement.root_task_id = t.id)`;

async function looseRows(db: Database, areaId: AreaId, cursor: string | undefined, limit: number) {
  const { results } = await db
    .prepare(
      `SELECT ${ROOT_COLUMNS} ${LOOSE_ROOTS}
      LEFT JOIN projects p ON p.root_task_id = t.id
      WHERE ${LOOSE_WHERE} AND t.id > ?2 ORDER BY t.id LIMIT ?3`,
    )
    .bind(areaId, cursor ?? '', limit + 1)
    .all<RootRow>();
  return results;
}

async function goalRoots(
  db: Database,
  areaId: AreaId,
  goalIds: readonly GoalId[],
  cursor: string | undefined,
  limit: number,
): Promise<ReadonlyMap<GoalId, readonly RootRow[]>> {
  if (goalIds.length === 0) return new Map();
  const { results } = await db
    .prepare(
      `SELECT wanted.value AS goalId,
      (SELECT json_group_array(${JSON_ROOT}) FROM (
        SELECT ${ROOT_COLUMNS} ${ROOTS_WITH_GOAL}
        LEFT JOIN projects p ON p.root_task_id = t.id
        WHERE placement.goal_id = wanted.value AND placement.root_task_id > ?3 AND t.area_id = ?1
        ORDER BY placement.root_task_id LIMIT ?4
      )) AS items
     FROM json_each(?2) wanted`,
    )
    .bind(areaId, JSON.stringify(goalIds), cursor ?? '', limit + 1)
    .all<{ goalId: GoalId; items: string }>();
  return new Map(results.map(({ goalId, items }) => [goalId, JSON.parse(items) as RootRow[]]));
}

function projectId(row: RootRow) {
  return row.project === 1 && isProjectId(row.id) ? row.id : null;
}

function pageOf(
  rows: readonly RootRow[],
  areaId: AreaId,
  limit: number,
  progress: ReadonlyMap<string, ProjectProgress>,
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
    nextCursor: rows.length > limit ? shown.at(-1)!.id : null,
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
  const showLoose = query.goalId === 'loose' || (query.goalId === undefined && query.cursor === undefined);
  const [goalPage, loose, updated] = await Promise.all([
    findGoals(goals, areaId, query),
    showLoose ? looseRows(db, areaId, query.cursor, rootLimit) : [],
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
    query.goalId === undefined ? undefined : query.cursor,
    rootLimit,
  );
  const epics = [...loose.slice(0, rootLimit), ...[...grouped.values()].flatMap((rows) => rows.slice(0, rootLimit))]
    .map(projectId)
    .filter((id) => id !== null);
  const progress = epics.length === 0 ? new Map<string, ProjectProgress>() : await progressUnder(areaId, epics);
  return {
    areaId,
    goals: goalPage.goals.map((goal) => ({
      goal,
      roots: pageOf(grouped.get(goal.id) ?? [], areaId, rootLimit, progress),
    })),
    nextCursor: goalPage.next,
    loose: showLoose ? pageOf(loose, areaId, rootLimit, progress) : null,
    lastSeq: updated?.lastSeq ?? 0,
    updatedAt: updated?.updatedAt ?? null,
  };
}
