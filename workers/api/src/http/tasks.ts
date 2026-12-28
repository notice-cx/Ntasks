/**
 * The HTTP reads the web app uses. Each route and answer has the shape
 * NoticeOS's task pages read, so its board and task pages work against Ntasks
 * unchanged; docs/api.md lists them.
 */
import {
  ACTIVITIES,
  DELIVERY_STAGES,
  isDeliveryStage,
  isTaskId,
  isTimeZone,
  isTaskStatus,
  TASK_LIMITS,
  TASK_STATUSES,
  type EpicProgress,
  type Area,
  type AreaId,
  type TaskEngine,
  type TaskEvent,
  type TaskStatus,
} from '@ntasks/domain';
import { mayReachArea, reachable, SCOPES, type Principal } from '../auth.ts';
import { burndown } from '../burndown.ts';
import { continuation } from '../continuation.ts';
import { areaOf, formerIdsOf, linksSeenBy } from '../lookup.ts';
import {
  allEvents,
  board,
  byActivity,
  CLOSED_DAYS,
  CLOSED_HISTORY_DAYS,
  closedSinceOf,
  DECISION_IMPACT_PAGE_SIZE,
  isActivityList,
  readDecisionImpact,
  withApprovalPullRequests,
  withExternalLinks,
} from '../service.ts';
import { fieldFiltersOf, OPEN_STATUSES } from '../task-writes.ts';
import { templatesFor } from '../task-templates.ts';
import { WIN_HISTORY_DAYS, wins } from '../wins.ts';
import {
  commentView,
  fieldView,
  historyView,
  parentView,
  proposalOf,
  proposalVersionOf,
  taskEventView,
  webTasks,
} from '../views.ts';
import { AREAS_PATH, areaView, legacyProjectView } from '../area-view.ts';
import { invalidRequest, json, notFound, queryOf, wholeOf } from './respond.ts';
import { reviewLaterOf } from '../review-later.ts';
import { DECISION_OPERATIONS, EDITABLE_FIELDS, WRITE_OPERATIONS } from './writes.ts';

export interface ReadContext {
  readonly engine: TaskEngine;
  /** The signed-in sender, who sees only the Areas it reaches. */
  readonly principal: Principal;
  readonly now: () => string;
}

/** Existing task routes keep the original missing-parameter message. */
function taskAreaOf(context: ReadContext, areaId: string | undefined): Promise<Area> {
  if (!areaId) invalidRequest('project is required: a projectId from /api/tasks/projects');
  return areaOf(context, areaId, 'id', 'read', true);
}

/** An epic as the board shows it: how many of its children are closed. */
function epicView(epic: EpicProgress) {
  return {
    id: epic.id,
    title: epic.title,
    status: epic.status,
    priority: epic.priority,
    total: epic.children,
    closed: epic.closedChildren,
    eligibleForClose: epic.eligibleForClose,
    ...(epic.projectProgress === undefined ? {} : { projectProgress: epic.projectProgress }),
  };
}

/** GET /api/tasks/wins?project=…&before=YYYY-MM-DD&timeZone=…: the wins of
 * seven days, of one Area or every one the sender reaches; without before,
 * the seven days up to today; each day cut at midnight in timeZone, UTC when
 * it names none (src/wins.ts). */
export async function winsRoute(context: ReadContext, url: URL): Promise<Response> {
  const query = queryOf(url, ['project', 'before', 'timeZone']);
  if (query.timeZone !== undefined && !isTimeZone(query.timeZone))
    invalidRequest('timeZone must be an IANA time zone, such as America/Los_Angeles');
  const payload = await wins(context, query.project, query.before, query.timeZone);
  if (payload === null)
    invalidRequest(`before must be a day as YYYY-MM-DD, from 7 to ${WIN_HISTORY_DAYS} days back, or left out`);
  return json(payload);
}

/** GET /api/tasks/burndown?project=…&timeZone=…: the open tasks of each day of
 * the last eight weeks, with the tasks created and closed that day, of one
 * Area or every one the sender reaches; each day cut at midnight in
 * timeZone, UTC when it names none (src/burndown.ts). */
export async function burndownRoute(context: ReadContext, url: URL): Promise<Response> {
  const query = queryOf(url, ['project', 'timeZone']);
  if (query.timeZone !== undefined && !isTimeZone(query.timeZone))
    invalidRequest('timeZone must be an IANA time zone, such as America/Los_Angeles');
  return json(await burndown(context, query.project, query.timeZone));
}

/** List accessible Areas in the shape published at the requested address. */
export async function listAreasRoute({ engine, principal }: ReadContext, url: URL): Promise<Response> {
  queryOf(url, []);
  const areas = reachable(principal, await engine.listAreas());
  return url.pathname === AREAS_PATH
    ? json({ areas: areas.map(areaView) })
    : json({ projects: areas.map(legacyProjectView) });
}

/** GET /api/task-templates: the templates a new task can start from, read into its fields. */
export async function taskTemplatesRoute({ engine, principal }: ReadContext, url: URL): Promise<Response> {
  queryOf(url, []);
  const areas = reachable(principal, await engine.listAreas());
  return json({ templates: templatesFor(new Set(areas.map((area) => area.key))) });
}

/** GET /api/tasks/capabilities: what the web app may offer this sender. It
 * may write when it holds the write scope and may change some Area, and
 * decide as well when it is a person signed in to the web app. */
export async function capabilities({ principal, engine }: ReadContext, url: URL): Promise<Response> {
  queryOf(url, []);
  const writable =
    principal.scopes.includes(SCOPES.write) &&
    (principal.areas === 'all' ||
      [...principal.areas.keys()].some((areaId) => mayReachArea(principal, areaId, 'write')));
  const decides = writable && principal.scopes.includes(SCOPES.decide);
  const writableAreas =
    writable && principal.areas !== 'all'
      ? (await engine.listAreas()).filter((area) => mayReachArea(principal, area.id, 'write')).map((area) => area.key)
      : undefined;
  return json({
    live: true,
    writable,
    writableAreas,
    areaSearch: true,
    areas: true,
    projectSelection: true,
    decisionImpact: true,
    boundedProjects: true,
    projectTaskVisibility: true,
    acceptanceChecks: true,
    areaOverview: true,
    taskTemplates: true,
    unpushedWork: true,
    goals: true,
    home: true,
    rules: principal.kind !== 'visitor',
    operations: writable ? [...WRITE_OPERATIONS, ...(decides ? DECISION_OPERATIONS : [])] : [],
    editableFields: writable ? EDITABLE_FIELDS : [],
  });
}

/** The most tasks one page of a label read returns when `limit` is left out. */
const LABEL_PAGE = 100;

/**
 * GET /api/tasks?project=…&label=…&limit=…&after=…: every task of the Area
 * carrying the label, in every status and closed of any age, by id. `after`
 * is the previous page's `next`, which is null on the last page.
 */
async function labelRoute(context: ReadContext, query: Readonly<Record<string, string>>): Promise<Response> {
  const { engine, now } = context;
  if (
    query.status !== undefined ||
    query.closedDays !== undefined ||
    query.stage !== undefined ||
    query.activity !== undefined
  )
    invalidRequest('a label read reads every status and every close: leave out status, closedDays, stage and activity');
  if (query.externalLinks !== undefined)
    invalidRequest('a label read returns its page of tasks with their external links: leave out externalLinks');
  const label = query.label!;
  if (label.length < 1 || label.length > TASK_LIMITS.label)
    invalidRequest(`label must be 1 to ${TASK_LIMITS.label} characters`);
  const limit = wholeOf(query, 'limit', 1, TASK_LIMITS.page, LABEL_PAGE);
  if (query.after !== undefined && !isTaskId(query.after))
    invalidRequest('after must be a task id: the next of the page before');
  const area = await taskAreaOf(context, query.project);
  const [page, links] = await Promise.all([
    engine.listLabelled(area.id, { label, limit, ...(query.after === undefined ? {} : { after: query.after }) }),
    linksSeenBy(context),
  ]);
  const readAt = now();
  return json({
    project: area.key,
    prefix: area.prefix,
    repo: '',
    readAt,
    label,
    tasks: await webTasks(page.tasks.map(links.task), readAt),
    next: page.next,
  });
}

/**
 * GET /api/tasks?project=…&status=…&closedDays=…: an Area's board. `status`
 * is a comma-separated list (every status when left out). `closedDays`
 * reaches further back than the board's week, and only on a read of closed
 * tasks alone, so the board itself stays a small read. `stage`, a
 * comma-separated list of stages of delivery, reads the closed tasks at those
 * stages, whenever they closed unless `closedDays` is given. `activity`, a
 * comma-separated list of active, quiet and stalled, reads the tasks in
 * progress whose holders worked on them that recently, and counts each group
 * in `activities`, as a read with `status` naming in_progress does.
 * `externalLinks=none` leaves every task's external links unread and empty,
 * which keeps a board of tasks carrying many long links small enough for the
 * store to keep in memory; the task page reads them. An open approval keeps
 * its pull-request links, read after the board, since its pull request is
 * part of what it asks and of the proposal version an answer names. With `label` it is the
 * label read above instead.
 */
export async function boardRoute(context: ReadContext, url: URL): Promise<Response> {
  const { engine, now } = context;
  const fieldNames = [...url.searchParams.keys()].filter((name) => name.startsWith(FIELD_PARAM));
  const query = queryOf(url, [
    'project',
    'status',
    'closedDays',
    'label',
    'limit',
    'after',
    'stage',
    'activity',
    'externalLinks',
    ...fieldNames,
  ]);
  if (query.label !== undefined) {
    if (fieldNames.length > 0) invalidRequest('a label read reads every task carrying the label: leave out field.');
    return labelRoute(context, query);
  }
  if (query.limit !== undefined || query.after !== undefined)
    invalidRequest('limit and after page a label read: label=');
  if (query.externalLinks !== undefined && query.externalLinks !== 'none')
    invalidRequest('externalLinks takes none, which leaves the tasks’ external links unread');
  const stages = query.stage?.split(',');
  if (stages !== undefined) {
    if (new Set(stages).size !== stages.length || !stages.every(isDeliveryStage))
      invalidRequest(`stage must be a comma-separated list of ${DELIVERY_STAGES.join(', ')}`);
    if (query.status !== undefined && query.status !== 'closed')
      invalidRequest('a stage is a closed task’s: leave out status, or send status=closed');
  }
  const activities = query.activity?.split(',');
  if (activities !== undefined && !isActivityList(activities))
    invalidRequest(`activity must be a comma-separated list of ${ACTIVITIES.join(', ')}, each once`);
  if (activities !== undefined) {
    if (stages !== undefined)
      invalidRequest('a stage is a closed task’s and an activity one in progress’s: send one of stage and activity');
    if (query.status !== undefined && !query.status.split(',').includes('in_progress'))
      invalidRequest('an activity is a task in progress’s: leave out status, or include in_progress');
  }
  // In progress alone, when an activity is asked for: few tasks, read by the index on Area and status.
  const statuses =
    stages !== undefined
      ? ['closed']
      : activities !== undefined
        ? ['in_progress']
        : query.status === undefined
          ? [...TASK_STATUSES]
          : query.status.split(',');
  if (
    statuses.length < 1 ||
    new Set(statuses).size !== statuses.length ||
    statuses.some((status) => !isTaskStatus(status))
  ) {
    invalidRequest(`status must be a comma-separated list of ${TASK_STATUSES.join(', ')}`);
  }
  if (query.closedDays !== undefined && statuses.join(',') !== 'closed')
    invalidRequest('closedDays is for a read of closed tasks alone: status=closed');
  const closedDays =
    stages !== undefined && query.closedDays === undefined
      ? null
      : wholeOf(query, 'closedDays', 1, CLOSED_HISTORY_DAYS, CLOSED_DAYS);
  const area = await taskAreaOf(context, query.project);
  const fields = await fieldParams(context, area, query);
  const active = statuses.some((status) => status !== 'closed');
  // Read before the board, so a change the board misses is after it in the feed.
  const lastSeq = await engine.latestChange();
  const [found, epics, links] = await Promise.all([
    board(
      engine,
      area.id,
      statuses as TaskStatus[],
      closedDays,
      {
        ...(fields === undefined ? {} : { fields }),
        ...(stages === undefined ? {} : { stages: stages.filter(isDeliveryStage) }),
        ...(query.externalLinks === undefined ? {} : { withoutExternalLinks: true as const }),
      },
      now,
    ),
    active ? engine.listEpics(area.id) : null,
    linksSeenBy(context),
  ]);
  const shown = query.externalLinks === undefined ? found.tasks : await withApprovalPullRequests(engine, found.tasks);
  const grouped = byActivity(shown, activities, found.readAt);
  const counted = activities !== undefined || (query.status?.split(',').includes('in_progress') ?? false);
  return json({
    project: area.key,
    prefix: area.prefix,
    repo: '',
    readAt: found.readAt,
    closedSince: found.closedSince,
    ...(counted ? { activities: grouped.activities } : {}),
    tasks: await webTasks(grouped.tasks.map(links.task), found.readAt),
    // The sender's own requests set aside for later, by task id: until when each stays out of their list.
    reviewLater: await reviewLaterOf(context, grouped.tasks, found.readAt),
    epics: epics?.map(epicView) ?? null,
    actors: [],
    lastSeq,
  });
}

/** The most tasks a search answers when `limit` is left out, and the longest `q` it takes. */
const SEARCH_PAGE = 100;
const SEARCH_TEXT = 512;

/**
 * GET /api/tasks/search?q=…&limit=…&area=…: tasks in one Area or every Area the sender
 * reaches that hold every word of `q`, among the open ones and those closed
 * in the last 7 days, best match first: the search `list_tasks` makes with
 * `query`. When `q` is a task id whose prefix names an Area the sender
 * reaches, that task comes first, in any status and closed at any time. Each
 * task names its Area's key in `project`.
 */
export async function searchRoute(context: ReadContext, url: URL): Promise<Response> {
  const { engine, principal, now } = context;
  const query = queryOf(url, ['q', 'limit', 'area']);
  const text = (query.q ?? '').trim();
  if (text === '' || text.length > SEARCH_TEXT)
    invalidRequest(`q must hold 1 to ${SEARCH_TEXT} characters besides spaces`);
  const limit = wholeOf(query, 'limit', 1, TASK_LIMITS.page, SEARCH_PAGE);
  const scope = query.area === undefined ? null : await taskAreaOf(context, query.area);
  const areas = scope === null ? reachable(principal, await engine.listAreas()) : [scope];
  const keys = new Map<string, string>(areas.map((area) => [area.id, area.key]));
  const id = text.toLowerCase();
  const named = isTaskId(id) ? areas.find((area) => area.prefix === id.slice(0, id.indexOf('-'))) : undefined;
  const readAt = now();
  const closedSince = closedSinceOf(readAt, CLOSED_DAYS);
  const [found, task, links] = await Promise.all([
    // Only the Areas the sender reaches are searched, so no match or count tells of a task in another.
    engine.searchTasks(scope?.id ?? (principal.areas === 'all' ? null : areas.map((area) => area.id)), {
      words: text.split(/\s+/u),
      statuses: OPEN_STATUSES,
      closedSince: `${closedSince}T00:00:00.000Z`,
      limit,
      offset: 0,
    }),
    named === undefined ? null : engine.getTask(named.id, id),
    linksSeenBy(context),
  ]);
  // The task the text names comes first. Its id holds the words, so the search counted it unless it closed earlier.
  const counted = task === null || task.close === null || task.close.at >= closedSince;
  const matched = found.tasks.filter((match) => match.id !== task?.id);
  const page = [...(task === null ? [] : [task]), ...matched].slice(0, limit);
  const views = await webTasks(page.map(links.task), readAt);
  return json({
    readAt,
    closedSince,
    total: found.total + (counted ? 0 : 1),
    tasks: views.map((view, index) => ({ ...view, project: keys.get(page[index]!.areaId) })),
  });
}

/** The parameter prefix of a board's filter by custom field: `field.severity=high`. */
const FIELD_PARAM = 'field.';

/** The board's filters by custom field, each value read as its field's type
 * takes it: a number, true or false, or text. */
async function fieldParams(
  context: ReadContext,
  area: Area,
  query: Readonly<Record<string, string>>,
): Promise<Record<string, string | number | boolean> | undefined> {
  const given = Object.entries(query).filter(([name]) => name.startsWith(FIELD_PARAM));
  if (given.length === 0) return undefined;
  const fields = await context.engine.listFields(area.id);
  const values = Object.fromEntries(
    given.map(([name, text]) => {
      const key = name.slice(FIELD_PARAM.length);
      const type = fields.find((field) => field.key === key)?.type;
      if (type === 'number' && text.trim() !== '' && Number.isFinite(Number(text))) return [key, Number(text)];
      if (type === 'yes-no' && (text === 'true' || text === 'false')) return [key, text === 'true'];
      return [key, text];
    }),
  );
  return fieldFiltersOf(context, area, values, FIELD_PARAM, fields);
}

/** GET /api/fields?project=…: the Area's custom fields, retired ones included. */
export async function fieldsRoute(context: ReadContext, url: URL): Promise<Response> {
  const query = queryOf(url, ['project']);
  const area = await taskAreaOf(context, query.project);
  const fields = await context.engine.listFields(area.id);
  return json({ project: area.key, fields: fields.map(fieldView) });
}

async function taskIn(engine: TaskEngine, area: Area, taskId: string) {
  return (await engine.getTask(area.id, taskId)) ?? notFound(`no task ${taskId} in project ${area.id}`);
}

/** Without an Area, this read follows only a readable former ID. */
export async function taskRoute(context: ReadContext, url: URL, taskId: string): Promise<Response> {
  const query = queryOf(url, ['project']);
  if (query.project !== undefined) return taskDetail(context, await taskAreaOf(context, query.project), taskId);
  const former = (await formerIdsOf(context, [taskId])).get(taskId);
  if (former === undefined) return notFound(`no task ${taskId}`);
  return taskDetail(context, await areaOf(context, former.areaId, 'id'), former.taskId);
}

async function taskDetail(context: ReadContext, area: Area, taskId: string): Promise<Response> {
  const { engine, now } = context;
  const [detail, comments, links, parent] = await Promise.all([
    engine.taskDetail(area.id, taskId),
    engine.listComments(area.id, taskId),
    linksSeenBy(context),
    engine.parentContext(area.id, taskId),
  ]);
  const { task, planning, hasClosedChildren } = detail ?? notFound(`no task ${taskId} in project ${area.id}`);
  const readAt = now();
  const [[view], proposalVersion, later] = await Promise.all([
    webTasks([links.task(task)], readAt),
    proposalVersionOf(task),
    reviewLaterOf(context, [task], readAt),
  ]);
  return json({
    project: area.key,
    prefix: area.prefix,
    repo: '',
    readAt,
    task: view,
    reviewLater: later[task.id] ?? null,
    ...(await continuation(context, task, detail?.signals)),
    ...(context.principal.kind === 'person' && context.principal.scopes.includes(SCOPES.manage)
      ? { verificationVersion: task.version }
      : {}),
    ...(context.principal.kind === 'service' ? { verificationVersion: task.version } : {}),
    comments: comments.map(commentView),
    parent: parent === null ? null : parentView(parent),
    ...(hasClosedChildren ? { closedChildren: await engine.closedChildren(area.id, taskId) } : {}),
    planning,
    actors: [],
    proposal: proposalOf(task),
    proposalVersion,
  });
}

export async function closedChildrenRoute(context: ReadContext, url: URL, taskId: string): Promise<Response> {
  const query = queryOf(url, ['project', 'after']);
  const area = await taskAreaOf(context, query.project);
  return json(await context.engine.closedChildren(area.id, taskId, query.after));
}

/** GET /api/tasks/:id/decision-impact: the work directly waiting on a decision. */
export async function decisionImpactRoute(context: ReadContext, url: URL, taskId: string): Promise<Response> {
  const query = queryOf(url, ['project', 'after', 'limit', 'answered']);
  const limit = wholeOf(query, 'limit', 1, TASK_LIMITS.page, DECISION_IMPACT_PAGE_SIZE);
  if (query.after !== undefined && !isTaskId(query.after)) invalidRequest('after must be a task id');
  if (query.answered !== undefined && query.answered !== 'true') invalidRequest('answered must be true or left out');
  const area = await taskAreaOf(context, query.project);
  return json(
    await readDecisionImpact(context.engine, area.id, taskId, {
      limit,
      answered: query.answered === 'true',
      ...(query.after === undefined ? {} : { after: query.after }),
    }),
  );
}

/** GET /api/tasks/:id/history?project=…&limit=…: the task's changes, newest first. */
export async function historyRoute(context: ReadContext, url: URL, taskId: string): Promise<Response> {
  const { engine } = context;
  const query = queryOf(url, ['project', 'limit']);
  const limit = wholeOf(query, 'limit', 1, TASK_LIMITS.page, 100);
  const area = await taskAreaOf(context, query.project);
  const [, events, links] = await Promise.all([
    taskIn(engine, area, taskId),
    allEvents(engine, area.id, taskId),
    linksSeenBy(context),
  ]);
  return json({ changes: historyView(events.map(links.event), limit, false) });
}

/**
 * GET /api/changes?after=…&limit=…&project=…: every change after sequence
 * number `after`, oldest first, for a client that keeps its own copy. It asks
 * again with `after` set to the answer's `lastSeq`.
 */
export async function changesRoute(context: ReadContext, url: URL): Promise<Response> {
  const { engine, principal } = context;
  const query = queryOf(url, ['after', 'limit', 'project']);
  const after = wholeOf(query, 'after', 0, Number.MAX_SAFE_INTEGER, 0);
  const limit = wholeOf(query, 'limit', 1, TASK_LIMITS.page, 100);
  const areaId = query.project === undefined ? undefined : (await taskAreaOf(context, query.project)).id;
  const page = await engine.listChanges({ after, limit, ...(areaId === undefined ? {} : { areaId }) });
  const links = await linksSeenBy(context);
  // lastSeq still moves past events the sender cannot see, so it asks after them next.
  return json({
    events: page.events
      .filter((event) => mayReachArea(principal, event.areaId))
      .map((event) => taskEventView(links.event(departureSeenBy(principal, event)))),
    lastSeq: page.lastSeq,
  });
}

/**
 * A move as the Area the task left records it, for a sender who cannot
 * reach the Area it went to: the task by the id it had here, with nothing
 * of where it went.
 */
function departureSeenBy(principal: Principal, event: TaskEvent): TaskEvent {
  const { formerId, areaId } = event.changes;
  if (typeof formerId !== 'string' || typeof areaId !== 'string' || mayReachArea(principal, areaId as AreaId))
    return event;
  return { ...event, taskId: formerId, changes: { formerId } };
}

/** What a path under /api/tasks/:id names: its history, its comments, its
 * close, or a person's answer, pick, dismissal or dispute. */
export type TaskPart =
  | 'history'
  | 'closed-children'
  | 'verification'
  | 'results'
  | 'decision-impact'
  | 'comments'
  | 'close'
  | 'respond'
  | 'choose'
  | 'dismiss'
  | 'dispute'
  | 'accept'
  | 'release'
  | 'pause'
  | 'review-later';

/** The task id in /api/tasks/:id and the part of the task a path under it
 * names, or null for another path. */
export function taskPath(pathname: string): { readonly taskId: string; readonly part: TaskPart | null } | null {
  const match =
    /^\/api\/tasks\/([^/]+)(?:\/(history|closed-children|verification|results|comments|close|respond|choose|dismiss|dispute|accept|release|pause|review-later|decision-impact))?$/u.exec(
      pathname,
    );
  if (!match || !isTaskId(match[1])) return null;
  return { taskId: match[1]!, part: (match[2] as TaskPart | undefined) ?? null };
}

/** What a path under /api/gates/:id names: an approval, a report that the action was done, or a step's marks. */
export type GatePart = 'resolve' | 'decline' | 'performed' | 'steps';

/** The gate id and operation in a gate route, or null for another path. */
export function gatePath(pathname: string): { readonly gateId: string; readonly part: GatePart } | null {
  const match = /^\/api\/gates\/([^/]+)\/(resolve|decline|performed|steps)$/u.exec(pathname);
  return match && isTaskId(match[1]) ? { gateId: match[1]!, part: match[2] as GatePart } : null;
}
