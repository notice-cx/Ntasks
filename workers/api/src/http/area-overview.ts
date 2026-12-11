import { TASK_LIMITS } from '@ntasks/domain';
import type { RouteContext } from '../api.ts';
import { OVERVIEW_PAGE_SIZE, overviewOf, overviewQuery, placeUnderGoal } from '../area-overview.ts';
import { only, taskArg } from '../args.ts';
import { goalArea, goalArg } from '../goals.ts';
import { json, queryOf, wholeOf, writtenJson } from './respond.ts';
import { writeOf } from './writes.ts';

export async function areaOverviewRoute(context: RouteContext, url: URL, areaId: string): Promise<Response> {
  const args = queryOf(url, ['limit', 'cursor', 'goalId']);
  const limit = wholeOf(args, 'limit', 1, args.goalId === undefined ? 100 : TASK_LIMITS.page, OVERVIEW_PAGE_SIZE);
  const query = overviewQuery(limit, args.cursor, args.goalId);
  const area = await goalArea(context, areaId, 'id');
  return json(await overviewOf(context, area.id, query));
}

export async function goalPlacementRoute(
  context: RouteContext,
  url: URL,
  request: Request,
  areaId: string,
): Promise<Response> {
  const { body, retry } = await writeOf(request, url, 'set_goal_placement', { areaId });
  only(body, ['taskId', 'goalId']);
  const area = await goalArea(context, areaId, 'id', 'write');
  const taskId = taskArg(body, 'taskId');
  const goalId = body.goalId === null ? null : goalArg(body.goalId);
  const result = await placeUnderGoal(context, area.id, taskId, goalId, undefined, retry(body));
  return writtenJson(result, result.replayed);
}
