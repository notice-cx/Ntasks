import type { LiveTask, TaskDependency } from '../../api/types';
import { isBlockingLink, type InboxAsk } from '../../lib/task-model';

export function requestAction(task: Pick<LiveTask, 'pullRequest'>, ask: InboxAsk, deploys: boolean): string {
  switch (ask) {
    case 'approve':
      return task.pullRequest && deploys ? 'Review release' : 'Review approval';
    case 'choose':
      return 'Compare options';
    case 'answer':
      return 'Answer question';
    case 'do':
      return 'Complete steps';
    case 'done':
      return 'Review task';
  }
}

export function queueReturnIds(state: unknown): readonly string[] {
  const ids =
    typeof state === 'object' && state !== null ? (state as { queueReturnIds?: unknown }).queueReturnIds : null;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

/** Use inbound links from the task read, or the Area's loaded board on an older server. */
export function taskDependents(
  task: Pick<LiveTask, 'id' | 'dependents'>,
  siblings: readonly Pick<LiveTask, 'id' | 'title' | 'status' | 'dependencies'>[],
): NonNullable<LiveTask['dependents']> {
  return (
    task.dependents ??
    siblings.flatMap((other) =>
      other.dependencies
        .filter((edge) => edge.id === task.id)
        .map((edge) => ({ id: other.id, type: edge.type, title: other.title, status: other.status })),
    )
  );
}

/** Reuse the board's outgoing links for a legacy queue that has no inbound links. */
export function indexDependents(tasks: Iterable<LiveTask>): ReadonlyMap<string, TaskDependency[]> {
  const index = new Map<string, TaskDependency[]>();
  for (const task of tasks) {
    for (const edge of task.dependencies) {
      if (!isBlockingLink(edge.type)) continue;
      const link = { id: task.id, type: edge.type, title: task.title, status: task.status };
      const links = index.get(edge.id);
      if (links) links.push(link);
      else index.set(edge.id, [link]);
    }
  }
  return index;
}

/** A loaded link shows remaining direct dependencies. The server reports readiness. */
export function requestImpact(
  request: Pick<LiveTask, 'id'>,
  dependents: readonly TaskDependency[],
  tasksById: ReadonlyMap<string, LiveTask>,
  statuses: ReadonlyMap<string, string>,
) {
  function knownOpen(edge: TaskDependency) {
    const status = statuses.get(edge.id) ?? edge.status;
    return isBlockingLink(edge.type) && status !== null && status !== 'closed';
  }
  const display = (edge: TaskDependency) => ({
    id: edge.id,
    title: tasksById.get(edge.id)?.title ?? edge.title ?? edge.id,
  });
  const waiting = dependents.filter(knownOpen);
  const first = waiting[0];
  if (!first) return null;
  const remaining =
    tasksById.get(first.id)?.dependencies.filter((edge) => edge.id !== request.id && knownOpen(edge)) ?? [];
  return {
    task: display(first),
    more: waiting.length - 1,
    remaining: remaining[0] ? { ...display(remaining[0]), more: remaining.length - 1 } : null,
  };
}
