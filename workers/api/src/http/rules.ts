import type { RouteContext } from '../api.ts';
import { only } from '../args.ts';
import { Refused } from '../refused.ts';
import {
  changeRuleInput,
  checkRulesInput,
  createRuleInput,
  reportRuleInput,
  reviewRule,
  reviewRuleInput,
  ruleAccess,
  ruleArg,
  ruleOperation,
  ruleView,
} from '../rules.ts';
import { actorOf } from '../task-writes.ts';
import { invalidRequest, json, queryOf, wholeOf } from './respond.ts';
import { IDEMPOTENCY_HEADER, jsonObjectOf } from './writes.ts';

async function ruleBody(url: URL, request: Request) {
  queryOf(url, []);
  if (request.headers.has(IDEMPOTENCY_HEADER)) invalidRequest('Rules routes do not take the Idempotency-Key header.');
  return jsonObjectOf(request);
}

export async function listRulesRoute(context: RouteContext, url: URL): Promise<Response> {
  queryOf(url, []);
  return json({ rules: await ruleOperation(async () => context.engine.listRules(await ruleAccess(context))) });
}

export async function ruleActivityRoute(context: RouteContext, url: URL): Promise<Response> {
  const limit = wholeOf(queryOf(url, ['limit']), 'limit', 1, 50, 30);
  const scope = await ruleAccess(context);
  return json({ events: await ruleOperation(() => context.engine.ruleActivity(scope, limit)) });
}

export async function getRuleRoute(context: RouteContext, url: URL, id: string): Promise<Response> {
  queryOf(url, []);
  return json(await ruleView(context, ruleArg(id)));
}

export async function createRuleRoute(context: RouteContext, url: URL, request: Request): Promise<Response> {
  const input = createRuleInput(await ruleBody(url, request));
  const scope = await ruleAccess(context);
  const rule = await ruleOperation(() =>
    context.engine.createRule(scope, input, actorOf(context.principal, undefined)),
  );
  return json({ rule }, 201);
}

export async function changeRuleRoute(
  context: RouteContext,
  url: URL,
  request: Request,
  id: string,
): Promise<Response> {
  const ruleId = ruleArg(id);
  const input = changeRuleInput(await ruleBody(url, request));
  const scope = await ruleAccess(context);
  return json({
    rule: await ruleOperation(() =>
      context.engine.changeRule(scope, ruleId, input, actorOf(context.principal, undefined)),
    ),
  });
}

export async function checkRulesRoute(context: RouteContext, url: URL, request: Request): Promise<Response> {
  const body = await ruleBody(url, request);
  only(body, ['areaId', 'action', 'repository']);
  const input = checkRulesInput(body);
  const scope = await ruleAccess(context);
  return json(await ruleOperation(() => context.engine.checkRules(scope, input)));
}

export async function reviewRuleRoute(
  context: RouteContext,
  url: URL,
  request: Request,
  id: string,
): Promise<Response> {
  const body = await ruleBody(url, request);
  only(body, ['version', 'summary', 'evidence', 'adaptations']);
  return json(await reviewRule(context, ruleArg(id), reviewRuleInput(body)));
}

export async function reportRuleRoute(
  context: RouteContext,
  url: URL,
  request: Request,
  id: string,
): Promise<Response> {
  if (context.principal.kind !== 'service')
    throw new Refused('forbidden', 'Only an authenticated service can report a Rule result.');
  const ruleId = ruleArg(id);
  const input = reportRuleInput(await ruleBody(url, request));
  const scope = await ruleAccess(context);
  // A service can name an agent it acts for. Only the credential identifies the reporting tool.
  const name = context.principal.name.split('/', 1)[0]!;
  await ruleOperation(() => context.engine.reportRule(scope, ruleId, input, { name }));
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
