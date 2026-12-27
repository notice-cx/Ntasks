/**
 * The reads the MCP tools and the HTTP routes share: a board, its tasks in
 * progress by activity, decision impact, and a task's whole history.
 */
import {
  activityOf,
  addDays,
  isActivity,
  TASK_LIMITS,
  type Activity,
  type AreaId,
  type BoardQuery,
  type DecisionImpactPage,
  type DecisionImpactQuery,
  type Task,
  type TaskEngine,
  type TaskEvent,
  type TaskStatus,
} from '@ntasks/domain';

import { Refused } from './refused.ts';

export const DECISION_IMPACT_PAGE_SIZE = 6;

/** Both clients read the same preview or recorded readiness in an Area they may read. */
export async function readDecisionImpact(
  engine: TaskEngine,
  areaId: AreaId,
  taskId: string,
  query: DecisionImpactQuery,
): Promise<DecisionImpactPage> {
  const page = await engine.decisionImpact(areaId, taskId, query);
  if (page === null)
    throw new Refused(
      'not_found',
      `refused: no decision ${taskId} in this Area.`,
      `no decision ${taskId} in project ${areaId}`,
    );
  return page;
}

/** How many days of closed tasks a board shows, and the most a reader may ask for. */
export const CLOSED_DAYS = 7;
export const CLOSED_HISTORY_DAYS = 56;

/** The first day of the closed tasks a read at `readAt` holds, as YYYY-MM-DD, in UTC. */
export function closedSinceOf(readAt: string, closedDays: number): string {
  return addDays(new Date(readAt).toISOString().slice(0, 10), -closedDays);
}

export interface Board {
  readonly readAt: string;
  /** The first day whose closed tasks the board holds, as YYYY-MM-DD; null
   * when it holds the closed tasks at a stage whenever they closed. */
  readonly closedSince: string | null;
  readonly tasks: readonly Task[];
}

/**
 * A board, in one Area or, with `areaId` null, in every Area: the
 * tasks in the given statuses that are not closed, and those closed from
 * `closedDays` days before now, most urgent first, or for a search the best
 * match first. `filters` narrows both, in the database. With `filters.stages`, it holds the closed tasks at those
 * stages alone. A null `closedDays` leaves the date unrestricted.
 */
export async function board(
  engine: TaskEngine,
  areaId: AreaId | null,
  statuses: readonly TaskStatus[],
  closedDays: number | null,
  filters: Omit<BoardQuery, 'statuses' | 'closedSince'>,
  now: () => string,
): Promise<Board> {
  const readAt = now();
  const closedSince = closedDays === null ? null : closedSinceOf(readAt, closedDays);
  const open = statuses.filter((status): status is Exclude<TaskStatus, 'closed'> => status !== 'closed');
  const tasks = await engine.listBoard(areaId, {
    ...filters,
    statuses: open,
    ...(statuses.includes('closed')
      ? { closedSince: closedSince === null ? null : `${closedSince}T00:00:00.000Z` }
      : {}),
  });
  return { readAt, closedSince, tasks };
}

/** How many tasks in progress are in each group of activity. */
export type ActivityCounts = Readonly<Record<Activity, number>>;

/**
 * The tasks of a board in the groups of activity `wanted` names at `now`, the
 * time of the read, or all of them when it names none; and how many of the
 * board's tasks in progress are in each group, before that narrowing, so a
 * reader asking for some groups still sees the size of the others. Activity
 * depends on the time of the read, so it narrows a board after the board is
 * read, never in the read.
 */
export function byActivity(
  tasks: readonly Task[],
  wanted: readonly Activity[] | undefined,
  now: string,
): { readonly tasks: readonly Task[]; readonly activities: ActivityCounts } {
  const activities: Record<Activity, number> = { active: 0, quiet: 0, stalled: 0 };
  const kept: Task[] = [];
  for (const task of tasks) {
    const activity = activityOf(task, now);
    if (activity !== null) activities[activity] += 1;
    if (wanted === undefined || (activity !== null && wanted.includes(activity))) kept.push(task);
  }
  return { tasks: kept, activities };
}

/** Whether `list` names groups of activity, at least one and each once. */
export function isActivityList(list: unknown): list is Activity[] {
  return Array.isArray(list) && list.length > 0 && new Set(list).size === list.length && list.every(isActivity);
}

/** These tasks, read from a board without their external links, with their
 * external links: one read of these tasks' links alone, so a page of a board
 * costs the links it shows and no other task's. */
export async function withExternalLinks(engine: TaskEngine, tasks: readonly Task[]): Promise<Task[]> {
  if (tasks.length === 0) return [];
  const read = await engine.listExternalLinks(tasks.map((task) => task.id));
  const links = new Map(read.map((entry) => [entry.taskId, entry.externalLinks]));
  return tasks.map((task) => ({ ...task, externalLinks: links.get(task.id) ?? [] }));
}

/** These tasks, read from a board without their external links, with each open
 * approval's pull-request links: its pull request is part of what it asks and of
 * its proposal version. One read of those approvals' pull-request links alone,
 * and none when the tasks hold no open approval. */
export async function withApprovalPullRequests(engine: TaskEngine, tasks: readonly Task[]): Promise<readonly Task[]> {
  const approvals = tasks.filter((task) => task.type === 'gate' && task.steps === null && task.status !== 'closed');
  if (approvals.length === 0) return tasks;
  const read = await engine.listExternalLinks(
    approvals.map((task) => task.id),
    'pull-request',
  );
  const links = new Map(read.map((entry) => [entry.taskId, entry.externalLinks]));
  return tasks.map((task) => {
    const pullRequests = links.get(task.id);
    return pullRequests === undefined ? task : { ...task, externalLinks: pullRequests };
  });
}

/** Every event of a task, oldest first. */
export async function allEvents(engine: TaskEngine, areaId: AreaId, taskId: string): Promise<TaskEvent[]> {
  const events: TaskEvent[] = [];
  let beforeSeq: number | undefined;
  for (;;) {
    const page = await engine.listHistory(areaId, taskId, {
      limit: TASK_LIMITS.page,
      ...(beforeSeq === undefined ? {} : { beforeSeq }),
    });
    events.push(...page);
    if (page.length < TASK_LIMITS.page) break;
    beforeSeq = page.at(-1)!.seq;
  }
  return events.reverse();
}
