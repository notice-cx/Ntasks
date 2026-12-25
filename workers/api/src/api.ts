/**
 * The API under /api: the MCP endpoint agents use and the HTTP routes the web
 * app uses. The Worker signs the sender in and picks the request's workspace
 * (src/worker.ts); that workspace's task store then answers an HTTP route
 * here, within the scopes the sender holds there. The Worker answers the MCP
 * endpoint itself (mcp/server.ts).
 */
import type { TaskEngine } from '@ntasks/domain';
import { AREAS_PATH } from './area-view.ts';
import { SCOPES, type Principal } from './auth.ts';
import { verificationRoute } from './http/verification.ts';
import { backupRoute } from './http/backup.ts';
import { areaOverviewRoute, goalPlacementRoute } from './http/area-overview.ts';
import { homeRoute } from './http/home.ts';
import { createGoalRoute, getGoalRoute, listGoalsRoute, observeGoalRoute, updateGoalRoute } from './http/goals.ts';
import {
  deliveryRoute,
  areaIconRoute,
  areaRepositoriesRoute,
  areaSettingsRoute,
  repositoriesRoute,
  repositorySettingsRoute,
} from './http/delivery.ts';
import { loadAbortRoute, loadBeginRoute, loadCommitRoute, loadRowsRoute } from './http/load.ts';
import { HttpRefused, json } from './http/respond.ts';
import {
  changeRuleRoute,
  checkRulesRoute,
  createRuleRoute,
  getRuleRoute,
  listRulesRoute,
  reportRuleRoute,
  ruleActivityRoute,
  reviewRuleRoute,
} from './http/rules.ts';
import { createBoundedProjectRoute, projectListRoute, projectPageRoute } from './http/projects.ts';
import {
  acceptRoute,
  agentStatsRoute,
  chooseRoute,
  declineRoute,
  dismissRoute,
  disputeRoute,
  performedRoute,
  pauseRoute,
  reviewLaterRoute,
  releaseRoute,
  resolveRoute,
  respondRoute,
  stepRoute,
} from './http/decisions.ts';
import {
  boardRoute,
  burndownRoute,
  capabilities,
  changesRoute,
  closedChildrenRoute,
  decisionImpactRoute,
  fieldsRoute,
  gatePath,
  historyRoute,
  listAreasRoute,
  searchRoute,
  taskPath,
  taskRoute,
  taskTemplatesRoute,
  winsRoute,
  type ReadContext,
} from './http/tasks.ts';
import {
  closeRoute,
  commentRoute,
  createAreaRoute,
  createRoute,
  defineFieldRoute,
  FORMER_PROJECT_HEADER,
  FORMER_TASK_HEADER,
  moveRoute,
  retireFieldRoute,
  updateRoute,
} from './http/writes.ts';
import { readBoundedBytes } from './http/json-body.ts';
import { formerIdsOf, type Reader } from './lookup.ts';
import { legacyAreaInput } from './args.ts';
import { strictJson } from './mcp/protocol.ts';
import { notAPerson } from './owner-answers.ts';
import { Refused, type RefusalKind } from './refused.ts';
import type { BackupAnswer } from './store/backup.ts';
import type { WriteContext } from './task-writes.ts';
import type { abortLoad, beginLoad, commitLoad, stageRows } from './store/load.ts';

export const MCP_PATH = '/api/mcp';

export interface ApiContext {
  readonly engine: TaskEngine;
  /** The current time as UTC ISO 8601 text. */
  readonly now: () => string;
  /** Posts a landed answer to an approval that gates a pull request on GitHub (WriteContext). */
  readonly approvalAnswered?: WriteContext['approvalAnswered'];
  /** One page of a backup of the whole store: the first when the token is null (store/backup.ts). */
  readonly backup: (token: string | null) => Promise<BackupAnswer>;
  /** A load into the empty store, page by page (store/load.ts). */
  readonly load: LoadPort;
}

export interface LoadPort {
  begin(migrations: unknown, by: string, format?: unknown): Promise<ReturnType<typeof beginLoad>>;
  rows(load: unknown, table: unknown, rows: unknown): Promise<ReturnType<typeof stageRows>>;
  commit(load: unknown, counts: unknown): Promise<ReturnType<typeof commitLoad>>;
  abort(load: unknown): Promise<ReturnType<typeof abortLoad>>;
}

export interface RouteContext extends ReadContext {
  readonly backup: ApiContext['backup'];
  readonly load: LoadPort;
  readonly approvalAnswered?: ApiContext['approvalAnswered'];
}

type Route = (context: RouteContext, url: URL, request: Request) => Response | Promise<Response>;
type Method = 'GET' | 'POST' | 'PATCH';
/** A path's routes by method, and the scope they need when it is not the
 * usual one: read for GET, write for a change. `scope` names one for every
 * method of the path, or one for each method that needs another. A route
 * that answers GET answers HEAD too. */
type Routes = Readonly<{ GET?: Route; POST?: Route; PATCH?: Route; scope?: string | Partial<Record<Method, string>> }>;

/** The routes by path, other than a task's own. */
const PATHS: Readonly<Record<string, Routes>> = Object.freeze({
  '/api/home': { GET: homeRoute },
  '/api/tasks': { GET: boardRoute, POST: createRoute },
  [AREAS_PATH]: {
    GET: listAreasRoute,
    POST: createAreaRoute,
    PATCH: areaSettingsRoute,
    scope: { POST: SCOPES.manage, PATCH: SCOPES.manage },
  },
  '/api/tasks/projects': {
    GET: listAreasRoute,
    POST: createAreaRoute,
    PATCH: areaSettingsRoute,
    scope: { POST: SCOPES.manage, PATCH: SCOPES.manage },
  },
  '/api/tasks/repositories': { GET: repositoriesRoute, PATCH: repositorySettingsRoute, scope: SCOPES.manage },
  '/api/tasks/capabilities': { GET: capabilities },
  '/api/tasks/move': { POST: moveRoute },
  '/api/tasks/search': { GET: searchRoute },
  // Before a task's own paths: agent-stats is also the form of a task id.
  '/api/tasks/agent-stats': { GET: agentStatsRoute },
  '/api/tasks/wins': { GET: winsRoute },
  '/api/tasks/burndown': { GET: burndownRoute },
  '/api/task-templates': { GET: taskTemplatesRoute },
  '/api/changes': { GET: changesRoute },
  '/api/fields': { GET: fieldsRoute, POST: defineFieldRoute },
  '/api/delivery': { POST: deliveryRoute },
  '/api/rules': { GET: listRulesRoute, POST: createRuleRoute, scope: { POST: SCOPES.manage } },
  '/api/rules/activity': { GET: ruleActivityRoute },
  '/api/rules/check': { POST: checkRulesRoute, scope: SCOPES.read },
  '/api/backup': { GET: backupRoute, scope: SCOPES.backup },
  '/api/restore': { POST: loadBeginRoute, scope: SCOPES.restore },
  '/api/restore/rows': { POST: loadRowsRoute, scope: SCOPES.restore },
  '/api/restore/commit': { POST: loadCommitRoute, scope: SCOPES.restore },
  '/api/restore/abort': { POST: loadAbortRoute, scope: SCOPES.restore },
});

/** POST /api/fields/:key/retire. */
const RETIRE_PATH = /^\/api\/fields\/([a-z][a-z0-9_-]{0,63})\/retire$/u;
/** GET /api/tasks/projects/:projectId/icon. */
const ICON_PATH = /^\/api\/(?:areas|tasks\/projects)\/([A-Za-z0-9_.-]{1,64})\/icon$/u;

const AREA_REPOSITORIES_PATH = /^\/api\/areas\/([A-Za-z0-9_.-]{1,64})\/repositories$/u;
const AREA_OVERVIEW_PATH = /^\/api\/areas\/([A-Za-z0-9_.-]{1,64})\/overview$/u;
const GOAL_PATH = /^\/api\/areas\/([A-Za-z0-9_.-]{1,64})\/goals(?:\/([^/]+)(\/observations)?)?$/u;
const AREA_PROJECTS_PATH = /^\/api\/areas\/([A-Za-z0-9_.-]{1,64})\/projects(?:\/([A-Za-z0-9_.-]{1,255}))?$/u;
const RULE_PATH = /^\/api\/rules\/(rule-[0-9]+)(?:\/(review|report))?$/u;

function routesOf(pathname: string): Routes | null {
  const routes = PATHS[pathname];
  if (routes) return routes;
  const rule = RULE_PATH.exec(pathname);
  if (rule) {
    const id = rule[1]!;
    if (rule[2] === undefined)
      return {
        GET: (context, url) => getRuleRoute(context, url, id),
        PATCH: (context, url, request) => changeRuleRoute(context, url, request, id),
        scope: { PATCH: SCOPES.manage },
      };
    const route = rule[2] === 'review' ? reviewRuleRoute : reportRuleRoute;
    return { POST: (context, url, request) => route(context, url, request, id) };
  }
  const overview = AREA_OVERVIEW_PATH.exec(pathname);
  if (overview) {
    const areaId = overview[1]!;
    return {
      GET: (context, url) => areaOverviewRoute(context, url, areaId),
      PATCH: (context, url, request) => goalPlacementRoute(context, url, request, areaId),
    };
  }
  const repositories = AREA_REPOSITORIES_PATH.exec(pathname);
  if (repositories) return { GET: (context, url) => areaRepositoriesRoute(context, url, repositories[1]!) };
  const goal = GOAL_PATH.exec(pathname);
  if (goal) {
    const areaId = goal[1]!;
    const goalId = goal[2];
    if (goalId === undefined)
      return {
        GET: (context, url) => listGoalsRoute(context, url, areaId),
        POST: (context, url, request) => createGoalRoute(context, url, request, areaId),
      };
    if (goal[3] !== undefined)
      return {
        POST: (context, url, request) => observeGoalRoute(context, url, request, areaId, goalId),
      };
    return {
      GET: (context, url) => getGoalRoute(context, url, areaId, goalId),
      PATCH: (context, url, request) => updateGoalRoute(context, url, request, areaId, goalId),
    };
  }
  const projects = AREA_PROJECTS_PATH.exec(pathname);
  if (projects) {
    const [, area, project] = projects;
    return project === undefined
      ? {
          GET: (context, url) => projectListRoute(context, url, area!),
          POST: (context, url, request) => createBoundedProjectRoute(context, url, request, area!),
        }
      : { GET: (context, url) => projectPageRoute(context, url, area!, project) };
  }
  const retire = RETIRE_PATH.exec(pathname);
  if (retire) return { POST: (context, url, request) => retireFieldRoute(context, url, request, retire[1]!) };
  const icon = ICON_PATH.exec(pathname);
  if (icon) return { GET: (context, url) => areaIconRoute(context, url, icon[1]!) };
  const gate = gatePath(pathname);
  if (gate !== null) {
    const { gateId } = gate;
    const route = { resolve: resolveRoute, decline: declineRoute, performed: performedRoute, steps: stepRoute }[
      gate.part
    ];
    return { POST: (context, url, request) => route(context, url, request, gateId), scope: SCOPES.decide };
  }
  const task = taskPath(pathname);
  if (!task) return null;
  const { taskId } = task;
  switch (task.part) {
    case 'verification':
      return {
        POST: (context, url, request) => verificationRoute(context, url, request, taskId, true),
        scope: SCOPES.manage,
      };
    case 'results':
      return { POST: (context, url, request) => verificationRoute(context, url, request, taskId, false) };
    case 'history':
      return { GET: (context, url) => historyRoute(context, url, taskId) };
    case 'decision-impact':
      return { GET: (context, url) => decisionImpactRoute(context, url, taskId) };
    case 'closed-children':
      return { GET: (context, url) => closedChildrenRoute(context, url, taskId) };
    case 'comments':
      return { POST: (context, url, request) => commentRoute(context, url, request, taskId) };
    case 'close':
      return { POST: (context, url, request) => closeRoute(context, url, request, taskId) };
    case 'respond':
      return { POST: (context, url, request) => respondRoute(context, url, request, taskId), scope: SCOPES.decide };
    case 'choose':
      return { POST: (context, url, request) => chooseRoute(context, url, request, taskId), scope: SCOPES.decide };
    case 'dismiss':
      return { POST: (context, url, request) => dismissRoute(context, url, request, taskId), scope: SCOPES.decide };
    case 'dispute':
      return { POST: (context, url, request) => disputeRoute(context, url, request, taskId), scope: SCOPES.decide };
    case 'accept':
      return { POST: (context, url, request) => acceptRoute(context, url, request, taskId), scope: SCOPES.decide };
    case 'release':
      return { POST: (context, url, request) => releaseRoute(context, url, request, taskId), scope: SCOPES.decide };
    case 'pause':
      return { POST: (context, url, request) => pauseRoute(context, url, request, taskId), scope: SCOPES.decide };
    case 'review-later':
      return {
        POST: (context, url, request) => reviewLaterRoute(context, url, request, taskId),
        scope: SCOPES.decide,
      };
    default:
      return {
        GET: (context, url) => taskRoute(context, url, taskId),
        PATCH: (context, url, request) => updateRoute(context, url, request, taskId),
      };
  }
}

/** The methods a path answers, as an `allow` header lists them. */
function allowed(routes: Routes): string {
  return [
    ...(routes.GET ? ['GET', 'HEAD'] : []),
    ...(routes.POST ? ['POST'] : []),
    ...(routes.PATCH ? ['PATCH'] : []),
  ].join(', ');
}

/** Whether the API serves this path. The Worker answers 404 for any other
 * before anyone signs in. */
export function isApiPath(pathname: string): boolean {
  return pathname === MCP_PATH || routesOf(pathname) !== null;
}

/** The HTTP answer to a refused write: the status for its kind, and the sentence for a person. */
const REFUSALS: Readonly<Record<RefusalKind, readonly [number, string]>> = Object.freeze({
  invalid: [400, 'invalid_request'],
  not_found: [404, 'not_found'],
  forbidden: [403, 'forbidden'],
  state: [409, 'task_refused'],
  version_conflict: [409, 'version_conflict'],
  retry_conflict: [409, 'idempotency_conflict'],
  unavailable: [503, 'unavailable'],
});

/** The scope a method of a path needs. */
function scopeOf(routes: Routes, method: Method): string {
  const named = typeof routes.scope === 'string' ? routes.scope : routes.scope?.[method];
  return named ?? (method === 'GET' ? SCOPES.read : SCOPES.write);
}

/** Why a sender without `scope` is refused, as a sentence a person can read. */
export function lacking(scope: string): string {
  // A client that relays a person's click, such as another service's pages, shows this sentence as it is.
  if (scope === SCOPES.decide) return notAPerson().detail;
  if (scope === SCOPES.manage) return 'only an owner of this workspace may do this';
  return `this route needs ${scope}`;
}

/** The most bytes of a write's body read to follow a former task id: more than any write route takes. */
const FOLLOWED_BODY_BYTES = 64 * 1024;

/**
 * The request again with the former task id `id` in its path read as the
 * task's id now, or null when `id` is no moved task's former id. A `project`
 * in its query, or `projectId` in its JSON body, that names the project the
 * former id's prefix names is read as the task's project now, so a page or a
 * client that kept the old id reaches the moved task.
 */
async function followingMove(
  reader: Reader,
  request: Request,
  url: URL,
  id: string,
): Promise<{ request: Request; url: URL } | null> {
  const former = (await formerIdsOf(reader, [id])).get(id);
  if (former === undefined) return null;
  // Only compared with what the request names, so a sender who no longer reaches the old project still reaches the task.
  const prefix = id.slice(0, id.indexOf('-'));
  const before = (await reader.engine.listAreas()).find((project) => project.prefix === prefix)?.id;
  const now = new URL(url);
  now.pathname = url.pathname
    .split('/')
    .map((part) => (part === id ? former.taskId : part))
    .join('/');
  const scopes = ['area', 'project'].flatMap((name) => now.searchParams.getAll(name));
  if (before !== undefined && scopes.every((value) => value === before)) {
    for (const field of ['area', 'project']) {
      if (now.searchParams.getAll(field).length === 1) now.searchParams.set(field, former.areaId);
    }
  }
  if (request.body === null) return { request: new Request(now, request), url: now };
  const headers = new Headers(request.headers);
  headers.delete('content-length');
  headers.set(FORMER_TASK_HEADER, id);
  let body: string;
  try {
    const bytes = await readBoundedBytes(request, FOLLOWED_BODY_BYTES);
    body = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    // The route refuses a body too large, too slow or not UTF-8; it reads this one as no body.
    body = '';
  }
  try {
    const sent = strictJson(body);
    if (sent !== null && typeof sent === 'object' && !Array.isArray(sent) && before !== undefined) {
      const fields = legacyAreaInput(sent as Record<string, unknown>, 'projectId');
      if (fields.projectId === before) {
        body = JSON.stringify({ ...fields, projectId: former.areaId });
        headers.set(FORMER_PROJECT_HEADER, before);
      }
    }
  } catch {
    // A body that is not JSON goes on as it came, for the route to refuse.
  }
  return { request: new Request(now, { method: request.method, headers, body }), url: now };
}

/** The request without the headers only the API sets when it follows a move. */
function withoutFormerHeaders(request: Request): Request {
  if (!request.headers.has(FORMER_TASK_HEADER) && !request.headers.has(FORMER_PROJECT_HEADER)) return request;
  const headers = new Headers(request.headers);
  headers.delete(FORMER_TASK_HEADER);
  headers.delete(FORMER_PROJECT_HEADER);
  return new Request(request, { headers });
}

/**
 * Answers one HTTP request from a signed-in sender, in one workspace's store.
 * A task's route that finds no task answers again for the task its path names
 * by a former id, so only a request that names an old id reads the former ids.
 */
export async function serveApi(given: Request, principal: Principal, context: ApiContext): Promise<Response> {
  const sent = withoutFormerHeaders(given);
  const url = new URL(sent.url);
  const task = taskPath(url.pathname);
  // The task detail read without an Area already looked up the former ID.
  const resolvedByRoute = task?.part === null && url.search === '' && (sent.method === 'GET' || sent.method === 'HEAD');
  const id =
    Object.hasOwn(PATHS, url.pathname) || resolvedByRoute
      ? undefined
      : (task?.taskId ?? gatePath(url.pathname)?.gateId);
  const spare = id !== undefined && sent.body !== null ? sent.clone() : null;
  const first = await answer(sent, url, principal, context);
  const followed =
    id === undefined || first.status !== 404
      ? null
      : await followingMove({ engine: context.engine, principal }, spare ?? sent, url, id);
  if (followed === null) {
    // An unread copy of a body would wait in memory for the request's whole life.
    await spare?.body?.cancel();
    return first;
  }
  return answer(followed.request, followed.url, principal, context);
}

async function answer(request: Request, url: URL, principal: Principal, context: ApiContext): Promise<Response> {
  const { engine, now, backup, load, approvalAnswered } = context;
  const routes = routesOf(url.pathname);
  if (!routes) return json({ error: 'not_found' }, 404);
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const route = method === 'GET' || method === 'POST' || method === 'PATCH' ? routes[method] : undefined;
  if (!route) return json({ error: 'method_not_allowed' }, 405, { allow: allowed(routes) });
  const scope = scopeOf(routes, method as Method);
  if (!principal.scopes.includes(scope)) return json({ error: 'insufficient_scope', detail: lacking(scope) }, 403);
  // A write from a browser comes from the web app's own pages, never another
  // site's, or from a connected app's page, whose bearer token no other site holds.
  const origin = request.headers.get('origin');
  if (method !== 'GET' && origin !== null && origin !== url.origin && principal.app === undefined) {
    return json({ error: 'forbidden', detail: 'origin refused' }, 403);
  }
  try {
    const routed = { engine, principal, now, backup, load, ...(approvalAnswered ? { approvalAnswered } : {}) };
    return await route(routed, url, request);
  } catch (error) {
    if (error instanceof HttpRefused) return error.response();
    if (error instanceof Refused) {
      const [status, code] = REFUSALS[error.kind];
      return json(
        {
          error: code,
          detail: error.detail,
          ...(error.field === undefined ? {} : { field: error.field }),
          ...(error.version === undefined ? {} : { version: error.version }),
        },
        status,
      );
    }
    throw error;
  }
}
