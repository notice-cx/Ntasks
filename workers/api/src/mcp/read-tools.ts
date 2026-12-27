/**
 * The MCP tools that read tasks. Their names, arguments and result fields are
 * the ones NoticeOS's task tools had, with fewer arguments required, so
 * agents written for those read Ntasks unchanged. Each tool's input schema
 * lists the arguments it takes: the server refuses any other before the tool
 * runs (server.ts).
 */
import {
  ACTIVITIES,
  canQueueNext,
  DELIVERY_STAGES,
  isProjectId,
  isStalled,
  isTaskStatus,
  isTaskType,
  NEXT_LABEL,
  SORT_DIRECTIONS,
  TASK_LIMITS,
  WORK_LIMITS,
  TASK_SORTS,
  TASK_STATUSES,
  taskComparator,
  type Area,
  type Task,
  type TaskEngine,
  type TaskStatus,
  type TaskType,
} from '@ntasks/domain';
import { continuation } from '../continuation.ts';
import { areaSummary } from '../area-view.ts';
import { reachable, SCOPES, type Principal } from '../auth.ts';
import { areaOf, linksSeenBy, namedAreaOf, areaOfTask, taskOf } from '../lookup.ts';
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
  withExternalLinks,
} from '../service.ts';
import type { Workspace } from '../workspaces.ts';
import {
  childView,
  commentView,
  historyView,
  mcpSummary,
  mcpTask,
  parentView,
  proposalOf,
  proposalVersionOf,
} from '../views.ts';
import { fieldFiltersOf, OPEN_STATUSES, type WriteContext } from '../task-writes.ts';
import {
  booleanArg,
  choiceArg,
  instantArg,
  integerArg,
  projectArg,
  refuse,
  stringsArg,
  taskArg,
  textArg,
  type Args,
} from '../args.ts';
import { Refused } from '../refused.ts';
import { projectFor } from './project.ts';

export interface ToolContext {
  readonly engine: TaskEngine;
  readonly workspace: Workspace;
  readonly principal: Principal;
  readonly now: () => string;
  /** The arguments as sent, when a former id in them was read as the task's id
   * now: a move's retry is the request its sender sent, whatever moved since. */
  readonly sent?: Args;
  /** Posts a landed answer to an approval that gates a pull request on GitHub (WriteContext). */
  readonly approvalAnswered?: WriteContext['approvalAnswered'];
}

export interface TaskTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations: Readonly<Record<string, unknown>>;
  /** The scope a sender needs to call it. */
  readonly scope: string;
  run(context: ToolContext, args: Args): Promise<unknown>;
}

export const READ = Object.freeze({ readOnlyHint: true, idempotentHint: true, openWorldHint: false });

export const PROJECT = Object.freeze({
  type: 'string',
  description:
    'Legacy name for the Area ID, key or prefix. Use area with a value from list_areas. A task ID identifies its Area.',
});
export const TASK = Object.freeze({ type: 'string', description: 'The task id, such as abc-1x2.' });
/** The answer for a task of a batched get_task whose read failed for a reason no refusal names. */
const UNREAD = 'unavailable: the task store did not answer this read; read the task again.';

/** The most tasks one get_task, comment_on_task or close_task call names in `tasks`. */
export const MANY = 50;
/** Several task ids in place of `task`, for a call that acts on each. */
export const TASKS = (verb: string) =>
  Object.freeze({
    type: 'array',
    minItems: 1,
    maxItems: MANY,
    items: { type: 'string' },
    description: `Up to ${MANY} task ids to ${verb}, in place of task. The answer has a result per task: one refused does not stop the rest.`,
  });
/** The most tasks one list_tasks call returns when it names no limit. */
const PAGE = 50;

/** What a sort reads of a task. */
function sortFacts(task: Task) {
  return { ...task, closedAt: task.close?.at ?? null };
}

export function schema(properties: Record<string, unknown>, required: readonly string[] = []): Record<string, unknown> {
  return { type: 'object', properties, required, additionalProperties: false };
}

export const READ_TOOLS: readonly TaskTool[] = Object.freeze([
  {
    name: 'list_areas',
    description: 'List the Areas you can access. An Area groups work with a shared task prefix and access permissions.',
    inputSchema: schema({}),
    annotations: READ,
    scope: 'tasks:read',
    async run({ engine, principal }) {
      return { areas: reachable(principal, await engine.listAreas()).map(areaSummary) };
    },
  },
  {
    name: 'list_projects',
    description: 'List Areas using the original projectId field. New clients use list_areas.',
    inputSchema: schema({}),
    annotations: READ,
    scope: 'tasks:read',
    async run({ engine, principal }) {
      return {
        projects: reachable(principal, await engine.listAreas()).map((area) => {
          const { areaId: projectId, ...fields } = areaSummary(area);
          return { projectId, ...fields };
        }),
      };
    },
  },
  {
    name: 'list_tasks',
    description:
      'List tasks, most urgent first: every open one and those closed in the last 7 days, in one Area or, ' +
      'with no area, across accessible Areas. Each result then identifies its Area with the legacy project fields. ' +
      'Each is a summary, leaving out fields with no value; get_task reads one in full. Filters narrow it live, so search here ' +
      'rather than keeping a copy. An approval or request to do steps that is part of a task is listed in that ' +
      "task's requests, not as its own result. Answers a page at a time: pass nextOffset as offset for the next. " +
      'sort reads them in another order.',
    inputSchema: schema({
      project: {
        ...PROJECT,
        description: 'Legacy name for area. Leave both out to list work across accessible Areas.',
      },
      query: {
        type: 'string',
        maxLength: 512,
        description:
          'Only tasks that hold every word of this, best match first unless sort names an order. Looks in the id, title, ' +
          'labels, description, acceptance, notes, design and comments, ignoring case. A word also finds longer words that start with it.',
      },
      status: { type: 'array', items: { type: 'string', enum: TASK_STATUSES }, description: 'Only these statuses.' },
      stage: {
        type: 'string',
        enum: DELIVERY_STAGES,
        description:
          "Only closed tasks whose change is at this stage: committed (not pushed yet), built (not merged yet), merged or live. Reads every one, whenever it closed, unless closed_days is given. The answer's stages counts the tasks at each stage.",
      },
      ready: {
        type: 'boolean',
        description: 'Only tasks with nothing blocking them. By default, unassigned work in Next comes first.',
      },
      stalled: {
        type: 'boolean',
        description:
          'true: only tasks in progress whose holder has done nothing on them for a day, or ever: work to pick up again, or to propose freeing.',
      },
      activity: {
        type: 'array',
        minItems: 1,
        uniqueItems: true,
        items: { type: 'string', enum: ACTIVITIES },
        description:
          'Only tasks in progress whose holder worked on them this recently: active (changed or commented on within the hour), ' +
          'quiet (not within the hour) or stalled (nothing for a day, or ever). ["quiet","stalled"] lists work that may be done ' +
          "but not closed, or stopped. Each task in progress names its activity, and the answer's activities counts the tasks in each group.",
      },
      assignee: {
        type: 'string',
        maxLength: TASK_LIMITS.actor,
        description: 'Only tasks assigned to this name; "me" for the tasks you hold.',
      },
      changed_by: {
        type: 'string',
        maxLength: TASK_LIMITS.actor,
        description: 'Only tasks this name changed or commented on; "me" for the ones you did.',
      },
      changed_for: {
        type: 'string',
        maxLength: TASK_LIMITS.helper,
        description:
          "Only tasks changed through this helper agent: by their holder while it named this helper as for. A task's history names the helper of each change.",
      },
      changed_in: {
        type: 'string',
        maxLength: WORK_LIMITS.session,
        description: 'Only tasks changed in this agent session: by their holder while its work named this session.',
      },
      parent: {
        type: 'string',
        description:
          'Only the direct children of this task. With status ["closed"], reads them all unless closed_days is given.',
      },
      labels: {
        type: 'array',
        items: { type: 'string' },
        description: 'Only tasks carrying every one of these labels.',
      },
      type: {
        type: 'array',
        items: { type: 'string' },
        description:
          'Only these types, such as decision or gate. With gate, it lists approvals that are part of a task too.',
      },
      created_after: { type: 'string', description: 'Only tasks created at or after this: YYYY-MM-DD or an ISO time.' },
      created_before: { type: 'string', description: 'Only tasks created before this.' },
      updated_after: { type: 'string', description: 'Only tasks changed at or after this.' },
      updated_before: { type: 'string', description: 'Only tasks last changed before this.' },
      closed_days: {
        type: 'integer',
        minimum: 1,
        maximum: CLOSED_HISTORY_DAYS,
        description: `Read closed tasks from this many days (default ${CLOSED_DAYS}, at most ${CLOSED_HISTORY_DAYS}). Omit to read all closed tasks at a stage or all closed direct children when only closed status is selected.`,
      },
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: TASK_LIMITS.page,
        description: `At most this many (default ${PAGE}).`,
      },
      offset: { type: 'integer', minimum: 0, description: "Skip this many, from the previous answer's nextOffset." },
      sort: {
        type: 'string',
        enum: TASK_SORTS,
        description:
          'Read them by priority, created, updated (last change), closed or title instead of most urgent first. ' +
          'Ties keep the most urgent first; a task without the time a sort reads, such as an open task by closed, comes last.',
      },
      direction: {
        type: 'string',
        enum: SORT_DIRECTIONS,
        description:
          'asc or desc. Left out, priority reads most urgent first, title A to Z, and the dates newest first.',
      },
      fields: {
        type: 'object',
        maxProperties: TASK_LIMITS.fields,
        additionalProperties: { type: ['string', 'number', 'boolean'] },
        description:
          "Only tasks whose custom fields hold these values, by key, as list_fields lists the Area's fields; " +
          'for a multiple-choice field, an option the task has. Requires an Area.',
      },
    }),
    annotations: READ,
    scope: 'tasks:read',
    async run(context, args) {
      const { engine, principal, now } = context;
      const stage = choiceArg(args, 'stage', DELIVERY_STAGES);
      const limit = integerArg(args, 'limit', 1, TASK_LIMITS.page, PAGE);
      const offset = integerArg(args, 'offset', 0, Number.MAX_SAFE_INTEGER, 0);
      const sort = choiceArg(args, 'sort', TASK_SORTS);
      const direction = choiceArg(args, 'direction', SORT_DIRECTIONS);
      const ready = booleanArg(args, 'ready');
      const words = textArg(args, 'query', 512, false, true)?.split(/\s+/u).filter(Boolean) ?? [];
      // Custom ordering needs the whole result. The store pages the default ready list before loading details.
      const compare =
        sort === undefined && direction === undefined ? null : taskComparator(sort ?? 'priority', direction);
      const inNext = (task: Task) => task.assignee === null && task.labels.includes(NEXT_LABEL) && canQueueNext(task);
      const ordered = (tasks: readonly Task[]) => {
        if (compare !== null) return [...tasks].sort((a, b) => compare(sortFacts(a), sortFacts(b)));
        // A search reads best match first, ready work too.
        if (ready !== true || words.length > 0) return tasks;
        const next: Task[] = [];
        const other: Task[] = [];
        for (const task of tasks) (inNext(task) ? next : other).push(task);
        return next.concat(other);
      };
      const assignee = textArg(args, 'assignee', TASK_LIMITS.actor, false);
      if (assignee !== undefined && (/[\r\n\t]/u.test(assignee) || assignee.trim() !== assignee))
        refuse('invalid arguments: assignee (a name on one line, or "me")');
      const changed = (name: string, max: number, what: string) => {
        const value = textArg(args, name, max, false);
        if (value !== undefined && (/[\r\n\t]/u.test(value) || value.trim() !== value))
          refuse(`invalid arguments: ${name} (${what} on one line)`);
        return value;
      };
      const changedBy = changed('changed_by', TASK_LIMITS.actor, 'a name, or "me",');
      const changedFor = changed('changed_for', TASK_LIMITS.helper, "a helper agent's name");
      const changedIn = changed('changed_in', WORK_LIMITS.session, 'a session');
      const asked = args.status === undefined ? TASK_STATUSES : args.status;
      if (
        !Array.isArray(asked) ||
        asked.length < 1 ||
        new Set(asked).size !== asked.length ||
        asked.some((status) => !isTaskStatus(status))
      ) {
        refuse('invalid arguments: status');
      }
      const parentId = args.parent === undefined ? undefined : taskArg(args, 'parent');
      const allClosed = stage !== undefined || (parentId !== undefined && asked.length === 1 && asked[0] === 'closed');
      const closedDays =
        allClosed && args.closed_days === undefined
          ? null
          : integerArg(args, 'closed_days', 1, CLOSED_HISTORY_DAYS, CLOSED_DAYS);
      if (stage !== undefined && !asked.includes('closed'))
        refuse("invalid arguments: status (a stage is a closed task's: include closed, or leave status out)");
      const activity = args.activity;
      if (activity !== undefined && !isActivityList(activity))
        refuse(`invalid arguments: activity (one or more of ${ACTIVITIES.join(', ')}, each once)`);
      if (activity !== undefined && stage !== undefined)
        refuse("invalid arguments: activity (a stage is a closed task's and an activity one in progress: name one)");
      if (activity !== undefined && !asked.includes('in_progress'))
        refuse(
          'invalid arguments: status (an activity is a task in progress: include in_progress, or leave status out)',
        );
      // In progress alone, when an activity is asked for: few tasks, read by the index on project and status.
      const statuses = stage !== undefined ? ['closed'] : activity !== undefined ? ['in_progress'] : asked;
      // Closed tasks are counted by stage when the call asks for them by status or by stage.
      const counted = stage !== undefined || (args.status !== undefined && asked.includes('closed'));
      const stageCounts = (tasks: readonly Task[]) =>
        counted
          ? {
              stages: Object.fromEntries(
                DELIVERY_STAGES.map((name) => [name, tasks.filter((task) => task.delivery?.stage === name).length]),
              ),
            }
          : {};
      // Tasks in progress are counted by activity when the call asks for them by status or by activity.
      const activityCounted = activity !== undefined || (args.status !== undefined && asked.includes('in_progress'));
      const stalledOnly = booleanArg(args, 'stalled') === true;
      const filters = {
        ...(words.length === 0 ? {} : { words }),
        ...(ready === true ? { ready: true } : {}),
        ...optional('parentId', parentId),
        ...(assignee === undefined ? {} : { assignee: assignee === 'me' ? principal.name : assignee }),
        ...(changedBy === undefined ? {} : { changedBy: changedBy === 'me' ? principal.name : changedBy }),
        ...optional('changedFor', changedFor),
        ...optional('changedIn', changedIn),
        ...(args.labels === undefined ? {} : { labels: stringsArg(args, 'labels') }),
        ...(args.type === undefined ? {} : { types: stringsArg(args, 'type') as TaskType[] }),
        ...optional('createdAfter', instantArg(args, 'created_after')),
        ...optional('createdBefore', instantArg(args, 'created_before')),
        ...optional('updatedAfter', instantArg(args, 'updated_after')),
        ...optional('updatedBefore', instantArg(args, 'updated_before')),
        ...(stage === undefined ? {} : { stages: [stage] }),
      };
      // A page reads its own tasks' links after the board, not every matching task's.
      const boardFilters = { ...filters, withoutExternalLinks: true as const };
      if (filters.types?.some((type) => !isTaskType(type))) refuse('invalid arguments: type');
      const nextOf = (shown: number, total: number) => (offset + shown < total ? offset + shown : null);
      const links = await linksSeenBy(context);
      const readAt = now();
      const summary = (task: Task) => mcpSummary(links.task(task), readAt);
      const withAreas = (tasks: readonly Task[], areas: readonly Area[]) => {
        const where = new Map(
          areas.map((area) => [area.id, { project: area.key, projectId: area.id, projectName: area.name }]),
        );
        return tasks.map((task) => ({ id: task.id, ...where.get(task.areaId), ...summary(task) }));
      };
      // A gate that is part of a task is listed as that task's request, unless the call asks for gates by type.
      const gatesAsked = filters.types?.includes('gate') === true;
      // Activity depends on the time of the read, so it narrows the board after it is read, never in the cached read.
      const kept = (read: readonly Task[]) => {
        const tasks = gatesAsked ? read : read.filter((task) => task.partOf === null);
        const grouped = byActivity(
          stalledOnly ? tasks.filter((task) => isStalled(task, readAt)) : tasks,
          activity,
          readAt,
        );
        return { tasks: grouped.tasks, ...(activityCounted ? { activities: grouped.activities } : {}) };
      };
      // The store pages ready work and searches before it reads any task in full, unless the answer needs them all:
      // to order them, or to count them by activity or stage.
      const searched = words.length > 0 && !counted && !activityCounted;
      if (
        (ready === true || searched) &&
        compare === null &&
        activity === undefined &&
        !stalledOnly &&
        stage === undefined &&
        closedDays !== null
      ) {
        const area = args.project === undefined ? null : await namedAreaOf(context, projectArg(args));
        if (args.fields !== undefined && area === null)
          refuse('invalid arguments: fields (name an Area to filter by its custom fields)');
        const fields =
          area === null || args.fields === undefined
            ? undefined
            : await fieldFiltersOf(context, area, args.fields, 'fields.');
        const areas = area === null ? reachable(principal, await engine.listAreas()) : [area];
        const closedSince = closedSinceOf(readAt, closedDays);
        const scope = area?.id ?? (principal.areas === 'all' ? null : areas.map(({ id }) => id));
        const paged = { ...filters, ...(fields === undefined ? {} : { fields }), limit, offset };
        const page =
          ready !== true
            ? await engine.searchTasks(scope, {
                ...paged,
                words,
                statuses: statuses.filter((status) => status !== 'closed') as Exclude<TaskStatus, 'closed'>[],
                ...(statuses.includes('closed') ? { closedSince: `${closedSince}T00:00:00.000Z` } : {}),
                ...(gatesAsked ? {} : { standalone: true }),
              })
            : statuses.includes('open')
              ? await engine.readyTaskPage(scope, paged)
              : { tasks: [], total: 0 };
        const { tasks, activities } = kept(page.tasks);
        return {
          ...(area === null ? {} : { project: area.key }),
          readAt,
          closedSince,
          total: page.total,
          ...stageCounts(tasks),
          ...(activities === undefined ? {} : { activities }),
          tasks: area === null ? withAreas(tasks, areas) : tasks.map(summary),
          nextOffset: nextOf(tasks.length, page.total),
        };
      }
      if (args.project !== undefined) {
        const project = await namedAreaOf(context, projectArg(args));
        const fields =
          args.fields === undefined ? undefined : await fieldFiltersOf(context, project, args.fields, 'fields.');
        const found = await board(
          engine,
          project.id,
          statuses as TaskStatus[],
          closedDays,
          fields === undefined ? boardFilters : { ...boardFilters, fields },
          () => readAt,
        ).then((read) => ({ ...read, ...kept(read.tasks) }));
        const page = await withExternalLinks(engine, ordered(found.tasks).slice(offset, offset + limit));
        return {
          project: project.key,
          readAt: found.readAt,
          closedSince: found.closedSince,
          total: found.tasks.length,
          ...stageCounts(found.tasks),
          ...(found.activities === undefined ? {} : { activities: found.activities }),
          tasks: page.map(summary),
          nextOffset: nextOf(page.length, found.tasks.length),
        };
      }
      if (args.fields !== undefined) refuse('invalid arguments: fields (name an Area to filter by its custom fields)');
      // Every project in one read, each task then naming its project.
      const [projects, everything] = await Promise.all([
        engine.listAreas(),
        board(engine, null, statuses as TaskStatus[], closedDays, boardFilters, () => readAt),
      ]);
      const reached = new Set<string>(reachable(principal, projects).map((project) => project.id));
      const found = { ...everything, ...kept(everything.tasks.filter((task) => reached.has(task.areaId))) };
      const page = await withExternalLinks(engine, ordered(found.tasks).slice(offset, offset + limit));
      return {
        readAt: found.readAt,
        closedSince: found.closedSince,
        total: found.tasks.length,
        ...stageCounts(found.tasks),
        ...(found.activities === undefined ? {} : { activities: found.activities }),
        tasks: withAreas(page, projects),
        nextOffset: nextOf(page.length, found.tasks.length),
      };
    },
  },
  {
    name: 'get_task',
    description:
      `Read one task with its comments, or up to ${MANY} with tasks. ` +
      'Use detail: summary with tasks for compact results with proposalVersion. ' +
      "One task in an epic also shows parent: the epic's pinned comments, facts its other tasks left for this one, " +
      'and its most recently closed tasks, each with its close reason and proof. A single task also shows its inherited ' +
      'Project and Goal, or planning.rootEpic for active epics without either. Check that root before organizing work. ' +
      'Set include_project for the bounded Project summary.',
    inputSchema: schema({
      project: PROJECT,
      task: TASK,
      tasks: TASKS('read'),
      detail: {
        type: 'string',
        enum: ['summary'],
        description:
          'With tasks, return each task as a list_tasks summary with its proposalVersion. Read one task to see its brief, proposal and comments.',
      },
      include_project: {
        type: 'boolean',
        description: 'On a full read, include its Project summary when this task is a designated root epic.',
      },
    }),
    annotations: READ,
    scope: 'tasks:read',
    async run(context, args) {
      if (args.task !== undefined && args.tasks !== undefined)
        refuse('invalid arguments: task and tasks (name one task with task, or several with tasks)');
      const detail = choiceArg(args, 'detail', ['summary']);
      if (detail === 'summary' && args.tasks === undefined)
        refuse('invalid arguments: detail (summary requires tasks)');
      // One time for the whole answer: the activity of each task it holds is worked out at the readAt it names.
      const readAt = context.now();
      const at = { ...context, now: () => readAt };
      if (args.tasks === undefined) return { ...(await oneTask(at, args, taskArg(args), 'single')), readAt };
      const value = args.tasks;
      if (!Array.isArray(value) || value.length < 1 || value.length > MANY)
        refuse(`invalid arguments: tasks (1–${MANY} task ids)`);
      const ids = [
        ...new Set(value.map((id: unknown, index) => taskArg({ [`tasks[${index}]`]: id }, `tasks[${index}]`))),
      ];
      // Each task is answered on its own: a read that fails leaves the others' answers.
      const tasks = await Promise.all(
        ids.map(async (id) => {
          try {
            return await oneTask(at, args, id, detail ?? 'batch');
          } catch (error) {
            if (error instanceof Refused) return { id, error: error.message };
            // A fault's message can carry storage internals: only the tool's name is logged.
            console.error('get_task read failed');
            return { id, error: UNREAD };
          }
        }),
      );
      return { readAt, tasks };
    },
  },
  {
    name: 'get_decision_impact',
    description:
      'Preview the work directly blocked by an open decision and whether it would become ready. ' +
      'Set answered to true for current readiness and the current review, null while pending and absent without a review. Continue with next as after.',
    inputSchema: schema(
      {
        task: TASK,
        area: { type: 'string', description: 'The Area ID, key or prefix. A task ID identifies its Area.' },
        after: { ...TASK, description: 'The next cursor from the preceding page.' },
        limit: { type: 'integer', minimum: 1, maximum: TASK_LIMITS.page },
        answered: { type: 'boolean', description: 'Read current readiness, including after a relayed answer.' },
      },
      ['task'],
    ),
    annotations: READ,
    scope: SCOPES.read,
    async run(context, args) {
      const task = taskArg(args);
      const named = textArg(args, 'area', 255, false);
      const after = args.after === undefined ? undefined : taskArg(args, 'after');
      const answered = booleanArg(args, 'answered') ?? false;
      const limit = integerArg(args, 'limit', 1, TASK_LIMITS.page, DECISION_IMPACT_PAGE_SIZE);
      const sentTask = context.sent?.task;
      // The dispatcher follows the task ID only when the caller may read its destination.
      const namedFormerArea =
        named !== undefined &&
        typeof sentTask === 'string' &&
        sentTask !== task &&
        (await context.engine.listAreas()).some(
          ({ prefix, id, key }) => prefix === sentTask.split('-', 1)[0] && [id, key, prefix].includes(named),
        );
      const area =
        named === undefined || namedFormerArea ? await areaOfTask(context, task) : await areaOf(context, named, 'name');
      return readDecisionImpact(context.engine, area.id, task, {
        limit,
        answered,
        ...(after === undefined ? {} : { after }),
      });
    },
  },
  {
    name: 'get_task_history',
    description:
      'Read changed fields, old/new values, recorded actors and actions, newest first. Unmatched audit events have no revision; unknown models remain null. Set snapshots for full task versions.',
    inputSchema: schema(
      {
        project: PROJECT,
        task: TASK,
        limit: { type: 'integer', minimum: 1, maximum: 200, description: 'At most this many changes (default 50).' },
        snapshots: {
          type: 'boolean',
          description: 'Include full task snapshots instead of compact field changes (default false).',
        },
      },
      ['task'],
    ),
    annotations: READ,
    scope: 'tasks:read',
    async run(context, args) {
      const { engine } = context;
      const limit = integerArg(args, 'limit', 1, 200, 50);
      const snapshots = booleanArg(args, 'snapshots') ?? false;
      const taskId = taskArg(args);
      const project = await namedAreaOf(context, await projectFor(context, args, taskId));
      const [, events, links] = await Promise.all([
        taskOf(context, project, taskId),
        allEvents(engine, project.id, taskId),
        linksSeenBy(context),
      ]);
      return { changes: historyView(events.map(links.event), limit, snapshots) };
    },
  },
]);

/** Each get_task result carries the version an answer names. A full read adds
 * the proposal, comments and an epic's open children. Only a single-task read
 * includes parent context, since a batch may read siblings together. */
async function oneTask(context: ToolContext, args: Args, taskId: string, mode: 'single' | 'batch' | 'summary') {
  const { engine } = context;
  const project = await namedAreaOf(context, await projectFor(context, args, taskId));
  if (mode === 'summary') {
    const [task, links] = await Promise.all([taskOf(context, project, taskId), linksSeenBy(context)]);
    return {
      project: project.key,
      task: mcpSummary(links.task(task), context.now()),
      proposalVersion: await proposalVersionOf(task),
    };
  }
  const alone = mode === 'single';
  const taskWithPlanning = async () =>
    (alone ? await engine.taskDetail(project.id, taskId) : null) ?? {
      task: await taskOf(context, project, taskId),
      planning: null,
      signals: undefined,
    };
  const [{ task, planning, signals }, comments, links, parent] = await Promise.all([
    taskWithPlanning(),
    engine.listComments(project.id, taskId),
    linksSeenBy(context),
    alone ? engine.parentContext(project.id, taskId) : null,
  ]);
  const children =
    task.type === 'epic'
      ? await engine.listBoard(project.id, {
          statuses: OPEN_STATUSES,
          parentId: task.id,
          withoutExternalLinks: true,
        })
      : null;
  return {
    project: project.key,
    task: mcpTask(links.task(task), context.now()),
    ...(alone ? await continuation(context, task, signals) : {}),
    ...(planning === null ? {} : { planning }),
    ...(parent === null ? {} : { parent: parentView(parent) }),
    ...(children === null ? {} : { openChildren: children.map(childView) }),
    ...(booleanArg(args, 'include_project') === true && task.type === 'epic' && isProjectId(task.id)
      ? { projectSummary: await engine.boundedProjectSummary(project.id, task.id) }
      : {}),
    comments: comments.map(commentView),
    proposal: proposalOf(task),
    proposalVersion: await proposalVersionOf(task),
  };
}

function optional<K extends string>(key: K, value: string | undefined): Partial<Record<K, string>> {
  return value === undefined ? {} : ({ [key]: value } as Record<K, string>);
}
