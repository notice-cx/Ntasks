/**
 * The Area and tasks a call names, among those its sender reaches.
 * A sender learns only about Areas they can reach. The MCP tools and the HTTP
 * writes share these, and their refusals.
 */
import {
  isTaskId,
  TASK_LIMITS,
  type FormerId,
  type Json,
  type Area,
  type Task,
  type TaskEngine,
  type TaskEvent,
} from '@ntasks/domain';
import { mayReachArea, reachable, type AreaAccess, type Principal } from './auth.ts';
import { Refused } from './refused.ts';

export interface Reader {
  readonly engine: TaskEngine;
  readonly principal: Principal;
}

/** HTTP uses an exact Area ID. Tools may also name a key or prefix the caller can reach. */
export async function areaOf(
  { engine, principal }: Reader,
  named: string,
  by: 'id' | 'name',
  need: AreaAccess = 'read',
  legacyRefusals = false,
): Promise<Area> {
  const areas = reachable(principal, await engine.listAreas());
  let area = areas.find((candidate) => candidate.id === named);
  if (!area && by === 'name') {
    const key = areas.find((candidate) => candidate.key === named);
    const prefix = areas.find((candidate) => candidate.prefix === named);
    if (key && prefix && key.id !== prefix.id)
      throw new Refused(
        'invalid',
        'invalid arguments: area (this key matches another Area’s prefix. Use the Area ID from list_areas.)',
        'This key matches another Area’s prefix. Use the Area ID from /api/areas.',
      );
    area = key ?? prefix;
  }
  if (!area) {
    if (!legacyRefusals) throw new Refused('not_found', 'refused: no Area with that ID or name.');
    throw new Refused(
      'not_found',
      `refused: no accessible Area matches ${named}. Use an Area ID, key or prefix from list_areas.`,
      `no accessible Area matches ${named}; /api/areas lists them`,
    );
  }
  if (!mayReachArea(principal, area.id, need)) {
    if (!legacyRefusals) throw new Refused('forbidden', 'refused: this operation needs write access to the Area.');
    throw new Refused(
      'forbidden',
      `refused: this call needs tasks:write in ${areaNamed(area)}, where you have tasks:read.`,
      `This sign-in may read ${area.name} but not change its tasks.`,
    );
  }
  return area;
}

export const areaNamed = (area: Area) => `Area ${area.name} (${area.key}, prefix ${area.prefix})`;

/** The original task tools and writes keep their published refusal messages. */
export const namedAreaOf = (reader: Reader, named: string, need?: AreaAccess): Promise<Area> =>
  areaOf(reader, named, 'name', need, true);

/** The refusal for a task id the Area does not hold: it names the Area
 * whose prefix the id starts with, when that is another one the sender reaches. */
async function missing({ engine, principal }: Reader, area: Area, taskId: string): Promise<Refused> {
  const prefix = taskId.slice(0, taskId.indexOf('-'));
  const owner =
    prefix === area.prefix
      ? undefined
      : reachable(principal, await engine.listAreas()).find((candidate) => candidate.prefix === prefix);
  return owner
    ? new Refused(
        'not_found',
        `refused: ${taskId} is not in ${areaNamed(area)}, whose tasks start ${area.prefix}-; tasks with prefix ${owner.prefix} are in ${areaNamed(owner)}.`,
        `${taskId} is not in ${area.name}; tasks starting ${owner.prefix}- are in ${owner.name}.`,
      )
    : new Refused(
        'not_found',
        `refused: ${taskId} is not a task in ${areaNamed(area)}; list_tasks lists its tasks.`,
        `${taskId} is not a task in ${area.name}.`,
      );
}

/** The task a call names, or a refusal that says where to look. */
export async function taskOf(reader: Reader, area: Area, taskId: string): Promise<Task> {
  const task = await reader.engine.getTask(area.id, taskId);
  if (task) return task;
  throw await missing(reader, area, taskId);
}

/** Refuses the first of these task ids the Area does not hold. */
export async function tasksIn(reader: Reader, area: Area, taskIds: readonly string[]): Promise<void> {
  if (taskIds.length === 0) return;
  const found = new Set(await reader.engine.findTasks(area.id, taskIds));
  const absent = taskIds.find((id) => !found.has(id));
  if (absent !== undefined) throw await missing(reader, area, absent);
}

/** The Area a task id's prefix names among those the sender reaches, or undefined. */
export async function findTaskArea({ engine, principal }: Reader, taskId: string): Promise<Area | undefined> {
  const prefix = taskId.slice(0, taskId.indexOf('-'));
  return reachable(principal, await engine.listAreas()).find((candidate) => candidate.prefix === prefix);
}

/** The Area a task id's prefix names, or the refusal of a task the sender
 * cannot reach, which says no more than one that does not exist. */
export async function areaOfTask(reader: Reader, taskId: string): Promise<Area> {
  const owner = await findTaskArea(reader, taskId);
  if (owner) return owner;
  const prefix = taskId.slice(0, taskId.indexOf('-'));
  throw new Refused(
    'not_found',
    `refused: no accessible Area has prefix ${prefix}, so ${taskId} names no task. Use list_areas to see the prefixes.`,
    `no task ${taskId}`,
  );
}

/**
 * The moved tasks among these ids: each former id the sender may follow, with
 * the task's id and Area now. A task in an Area the sender cannot reach
 * is left out, so its former id answers as an id that names no task.
 */
export async function formerIdsOf(
  { engine, principal }: Reader,
  taskIds: readonly unknown[],
): Promise<ReadonlyMap<string, FormerId>> {
  const named = [...new Set(taskIds.filter(isTaskId))].slice(0, TASK_LIMITS.page);
  if (named.length === 0) return new Map();
  const found = await engine.formerIds(named);
  return new Map(
    found.filter((former) => mayReachArea(principal, former.areaId)).map((former) => [former.formerId, former]),
  );
}

/** What a sender may see of the links between tasks. */
export interface LinkView {
  /** The task without its links to and from tasks in Areas the sender cannot reach. */
  task(task: Task): Task;
  /** The event without such links in the dependencies it records. */
  event(event: TaskEvent): TaskEvent;
}

const EVERY_LINK: LinkView = Object.freeze({ task: (task: Task) => task, event: (event: TaskEvent) => event });

/**
 * The links a sender may see. A link to a task in an Area the sender cannot
 * reach would show that task's id, title and status, so it is left out; the
 * other task's Area is the one whose prefix its id starts with. A sender
 * who reaches every Area sees every link.
 */
export async function linksSeenBy({ engine, principal }: Reader): Promise<LinkView> {
  if (principal.areas === 'all') return EVERY_LINK;
  const prefixes = new Set(reachable(principal, await engine.listAreas()).map((area) => area.prefix));
  const seen = (taskId: unknown) => typeof taskId === 'string' && prefixes.has(taskId.slice(0, taskId.indexOf('-')));
  const links = <T extends { readonly taskId: string }>(list: readonly T[]) => list.filter((link) => seen(link.taskId));
  return {
    task: (task) => ({
      ...task,
      dependencies: links(task.dependencies),
      dependents: links(task.dependents),
      reliesOnDropped: links(task.reliesOnDropped),
    }),
    event(event) {
      const recorded = event.changes.dependencies;
      if (!Array.isArray(recorded)) return event;
      const kept = (recorded as readonly Json[]).filter((entry) => seen((entry as { taskId?: Json } | null)?.taskId));
      return { ...event, changes: { ...event.changes, dependencies: kept } };
    },
  };
}
