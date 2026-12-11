import type { RouteContext } from '../api.ts';
import { only } from '../args.ts';
import {
  EDIT_GOAL,
  NEW_GOAL,
  OBSERVE_GOAL,
  createGoalInput,
  goalArea,
  goalArg,
  goalView,
  goalWrite,
  observeGoalInput,
  updateGoalInput,
} from '../goals.ts';
import { actorOf, retryOf } from '../task-writes.ts';
import { invalidRequest, json, queryOf, wholeOf, writtenJson } from './respond.ts';
import { writeOf } from './writes.ts';

export async function listGoalsRoute(context: RouteContext, url: URL, areaId: string): Promise<Response> {
  const query = queryOf(url, ['limit', 'after']);
  const area = await goalArea(context, areaId, 'id');
  return json(
    await context.engine.listGoals(area.id, {
      limit: wholeOf(query, 'limit', 1, 100, 30),
      after: query.after === undefined ? undefined : goalArg(query.after),
    }),
  );
}

export async function getGoalRoute(context: RouteContext, url: URL, areaId: string, goalId: string): Promise<Response> {
  const query = queryOf(url, ['history', 'before', 'limit']);
  if (query.history !== undefined && query.history !== '1') invalidRequest('history must be 1');
  const area = await goalArea(context, areaId, 'id');
  return json(
    await goalView(
      context,
      area,
      goalArg(goalId),
      query.history === undefined && query.before === undefined && query.limit === undefined
        ? undefined
        : {
            limit: wholeOf(query, 'limit', 1, 100, 30),
            before: query.before === undefined ? undefined : wholeOf(query, 'before', 1, Number.MAX_SAFE_INTEGER, 1),
          },
    ),
  );
}

export async function createGoalRoute(
  context: RouteContext,
  url: URL,
  request: Request,
  areaId: string,
): Promise<Response> {
  const area = await goalArea(context, areaId, 'id', 'write');
  const { body, retry } = await writeOf(request, url, 'create_goal', { areaId: area.id });
  only(body, NEW_GOAL);
  const input = createGoalInput(body);
  const key = await retryOf(context.principal, retry(body));
  const written = await goalWrite(() =>
    context.engine.createGoal(area.id, input, actorOf(context.principal, undefined), key),
  );
  return writtenJson({ goal: written.goal }, written.replayed, 201);
}

export async function updateGoalRoute(
  context: RouteContext,
  url: URL,
  request: Request,
  areaId: string,
  goalId: string,
): Promise<Response> {
  const area = await goalArea(context, areaId, 'id', 'write');
  const id = goalArg(goalId);
  const { body, retry } = await writeOf(request, url, 'update_goal', { areaId: area.id, goalId: id });
  only(body, EDIT_GOAL);
  const input = updateGoalInput(body);
  const key = await retryOf(context.principal, retry(body));
  const written = await goalWrite(() =>
    context.engine.updateGoal(area.id, id, input, actorOf(context.principal, undefined), key),
  );
  return writtenJson({ goal: written.goal }, written.replayed);
}

export async function observeGoalRoute(
  context: RouteContext,
  url: URL,
  request: Request,
  areaId: string,
  goalId: string,
): Promise<Response> {
  const area = await goalArea(context, areaId, 'id', 'write');
  const id = goalArg(goalId);
  const { body, retry } = await writeOf(request, url, 'observe_goal', { areaId: area.id, goalId: id });
  only(body, OBSERVE_GOAL);
  const input = observeGoalInput(body);
  const key = await retryOf(context.principal, retry(body));
  const written = await goalWrite(() =>
    context.engine.observeGoal(area.id, id, input, actorOf(context.principal, undefined), key),
  );
  return writtenJson({ goal: written.goal }, written.replayed, 201);
}
