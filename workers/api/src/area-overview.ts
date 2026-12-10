import {
  goalIdOf,
  isTaskId,
  type AreaId,
  type AreaOverviewQuery,
  type GoalId,
  type GoalPlacement,
} from '@ntasks/domain';
import { refuse } from './args.ts';
import { formerIdsOf, type Reader } from './lookup.ts';
import { Refused } from './refused.ts';
import { actorOf, fromEngine, retryOf, type RetryRequest } from './task-writes.ts';

export const OVERVIEW_PAGE_SIZE = 12;

export function overviewQuery(limit: number, cursor?: string, group?: string): AreaOverviewQuery {
  const goalId = group === undefined || group === 'loose' ? group : goalIdOf(group);
  if (goalId === null) refuse('invalid arguments: goalId (a Goal ID or loose)');
  if (cursor !== undefined && !(goalId === undefined ? goalIdOf(cursor) !== null : isTaskId(cursor)))
    refuse('invalid arguments: cursor (a cursor from the same Area overview or group)');
  return { limit, ...(cursor === undefined ? {} : { cursor }), ...(goalId === undefined ? {} : { goalId }) };
}

export function overviewOf(context: Reader, area: AreaId, query: AreaOverviewQuery) {
  return context.engine.areaOverview(area, query).catch((error: unknown) => {
    throw fromEngine(error);
  });
}

export async function placeUnderGoal(
  context: Reader,
  areaId: AreaId,
  taskId: string,
  goalId: GoalId | null,
  model?: string,
  retryRequest?: RetryRequest,
): Promise<GoalPlacement> {
  const alias = (await formerIdsOf(context, [taskId])).get(taskId);
  if (alias !== undefined && alias.projectId !== areaId)
    throw new Refused('not_found', 'refused: this Area does not hold that task.');
  const retry = await retryOf(context.principal, retryRequest);
  const result = await context.engine
    .setGoalPlacement(areaId, alias?.taskId ?? taskId, goalId, actorOf(context.principal, model), retry)
    .catch((error: unknown) => {
      throw fromEngine(error, { keyed: retry !== undefined });
    });
  if (result.task.areaId !== areaId) throw new Refused('not_found', 'refused: this Area does not hold that task.');
  return {
    taskId: result.task.id,
    goalId: await context.engine.goalPlacement(areaId, result.task.id),
    version: result.task.version,
    replayed: result.replayed,
  };
}
