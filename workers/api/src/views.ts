/**
 * Tasks as the API's clients read them. The field names are the ones NoticeOS's
 * web pages and task tools used, so the web app and agents written for them
 * read Ntasks unchanged: `issueType` and `parent` on the web app's task,
 * `type` and `parent` on an MCP task, and NoticeOS's own fields (card,
 * cardShipped, changeClass) read from the metadata keys NoticeOS writes.
 */
import {
  activityOf,
  isStalled,
  lacksProof,
  NEXT_LABEL,
  NEXT_METADATA,
  nextPlacementOf,
  PAUSE_METADATA,
  pauseReplies,
  pauseRequestOf,
  pauseStateOf,
  waitsOnPerson,
  type CustomField,
  type Json,
  type JsonObject,
  type NextPlacement,
  type ParentContext,
  type Task,
  type TaskComment,
  type TaskEvent,
} from '@ntasks/domain';
import { approvalReviewReason, objectOrNull, OWNER_ANSWERS } from './approval-review.ts';
import { gatedPullRequest } from './delivery.ts';
import { NOTICEOS_METADATA as NOTICEOS, TASK_CHANGE_CLASSES } from './noticeos-fields.ts';
import { shortHash } from './short-hash.ts';

const CHANGE_CLASSES: readonly string[] = TASK_CHANGE_CLASSES;

function changeClassOf(metadata: JsonObject): string | null {
  const value = metadata[NOTICEOS.changeClass];
  return typeof value === 'string' && CHANGE_CLASSES.includes(value) ? value : null;
}

/** A gate imported from Beads keeps its ask in its description as
 * `Reason: <text>`, under the title "Gate: human"; that ask is its title. */
function titleOf(task: Task): string {
  if (task.type !== 'gate') return task.title;
  const reason = /(?:^|\n)Reason:[ \t]*([\s\S]+)$/u.exec(task.description)?.[1]?.trim();
  return reason ? reason.slice(0, 400) : task.title;
}

export { waitsOnPerson };

/**
 * The text an owner's answer is checked against: the task as the owner saw it
 * when asked. An answer recorded later must name this exact text, so a task
 * edited after the question was asked cannot borrow the answer. A request's
 * steps count with their text and commands, not with anyone's marks on them,
 * so a tick leaves the proposal as it was. The pull request an approval
 * gates counts too, since approving it turns on that pull request's
 * auto-merge; an approval that gates none keeps the proposal it had.
 */
export function proposalOf(task: Proposed): string {
  const asked = [task.id, task.title, task.description, task.acceptance, task.type, task.choices];
  const steps = task.steps?.map((step) => [step.text, step.command]);
  const pullRequest = gatedPullRequest(task);
  return JSON.stringify([
    ...asked,
    ...(steps === undefined ? [] : [steps]),
    ...(pullRequest === null ? [] : [{ pullRequest }]),
  ]);
}

/** What a task's proposal is made of. */
type Proposed = Pick<
  Task,
  'id' | 'title' | 'description' | 'acceptance' | 'type' | 'choices' | 'steps' | 'externalLinks'
>;

/** A proposal version as an answer names it. 128 bits, so nobody can write two
 * proposals with one version and swap one for the other under an answer. */
export const PROPOSAL_VERSION = /^[0-9a-f]{32}$/u;

/** The proposal's version, which an owner's answer names: the first 32
 * hexadecimal characters of the SHA-256 of `proposalOf(task)`. */
export function proposalVersionOf(task: Proposed): Promise<string> {
  return shortHash(proposalOf(task), 32);
}

/**
 * The latest owner answer recorded on a task: what was chosen, the owner's
 * words, where they said it, who recorded it and how, and the proposal
 * version it answered; null when none is recorded. `option` is a letter on a
 * task with choices, `approve`, `done` or `decline` on an approval, `done` or
 * `decline` on a request to do steps, and null when the answer chose none of
 * the options. `done` on either gate is the person's report that they did it
 * themselves, which permits no agent to do it.
 */
export function answerOf(task: Pick<Task, 'type' | 'metadata' | 'steps'>) {
  const record = objectOrNull(task.metadata[NOTICEOS.maintenance]);
  if (record === null) return null;
  const events = Array.isArray(record.events) ? record.events : [];
  // The record holds the latest disposition, and `events` the earlier ones, oldest first.
  const answer = [record, ...[...events].reverse()]
    .map(objectOrNull)
    .find((entry) => entry !== null && OWNER_ANSWERS.includes(entry.action ?? null));
  if (!answer || typeof answer.by !== 'string' || typeof answer.at !== 'string') return null;
  const text = (value: Json | undefined) => (typeof value === 'string' ? value : null);
  const disputed = objectOrNull(answer.disputed);
  return {
    option:
      task.type === 'gate'
        ? answer.action === 'declined'
          ? 'decline'
          : answer.action === 'owner_performed' || task.steps !== null
            ? 'done'
            : 'approve'
        : text(answer.option),
    quote: text(answer.response),
    source: text(answer.source),
    recordedBy: answer.by,
    /** A person who answered in the web app recorded it directly; an agent or a service relayed it. */
    relayed: answer.verification !== 'person',
    /** The client id of the connected app the person answered through; null in the web app or when relayed. */
    app: text(answer.app),
    proposalVersion: text(answer.proposalVersion),
    at: answer.at,
    disputedBy: text(disputed?.by),
  };
}

// The task detail exposes service results once, under continuation, a pause request as `pause` and a place in
// Next as `nextPlace`. Boards stay compact.
function publicMetadata({
  ntasks_verification: _verification,
  [PAUSE_METADATA]: _pause,
  [NEXT_METADATA]: _next,
  ...metadata
}: JsonObject) {
  return metadata;
}

/** A task's place in Next with an end or a source, while it is in Next; null for none, or a place with neither. */
export function nextPlaceView(task: Task): NextPlacement | null {
  const place = task.labels.includes(NEXT_LABEL) ? nextPlacementOf(task) : null;
  // A person's place that replaced a timed one keeps its record, for the source check, but shows as open-ended.
  return place === null || (place.until === null && place.source === null) ? null : place;
}

/** A task's pause request for its current hold, as a read shows it: where it
 * stands, who asked and when, and the holder's reply; null when it has none. */
export function pauseView(task: Task) {
  const request = pauseRequestOf(task);
  if (request === null) return null;
  return {
    state: pauseStateOf(request),
    code: request.code,
    requestedBy: request.by,
    requestedAt: request.at,
    holder: request.holder,
    assignment: request.assignment,
    reply: request.reply,
  };
}

/** The gates that are part of a task, each as its id, its kind (approval or steps), its title and its status. */
function requestsView(task: Task) {
  return task.requests.map(({ taskId, kind, title, status }) => ({ id: taskId, kind, title, status }));
}

/** A task as the web app's pages read it, at `now`, the time of the read. */
export function webTask(task: Task, now: string) {
  const stalled = isStalled(task, now);
  return {
    id: task.id,
    title: titleOf(task),
    status: task.status,
    priority: task.priority,
    issueType: task.type,
    assignee: task.assignee,
    /** Who filed it and the model they named; null on a task imported without them. */
    filedBy: task.filedBy,
    filedModel: task.filedModel,
    updatedAt: task.updatedAt,
    closedAt: task.close?.at ?? null,
    /** Who closed it and the model they named; null when imported without them. */
    closedBy: task.close?.by ?? null,
    closedModel: task.close?.model ?? null,
    /** The model the assignee named when they claimed it. */
    assigneeModel: task.assigneeModel,
    /** The helper agent the assignee works through: claude for page-rebuild-2. */
    for: task.assigneeFor,
    /** What the assignee recorded about the work in hand: session, worktree, branch, pr, commit and next. */
    work: task.work,
    /** The assignment in effect: the task's version when its holder took it. A release names it. */
    assignment: task.assignment,
    /** Goes up by one with each change to the task. An edit names the version it was made from. */
    version: task.version,
    /** A person's request that the holder pause, and the holder's reply; null when there is none. */
    pause: pauseView(task),
    /** Its place in Next: when it ends and the plan that set it; null when it has neither, or it is not in Next. */
    nextPlace: nextPlaceView(task),
    /** When the assignee last changed or commented on the task. */
    lastActivityAt: task.lastActivityAt,
    /** In progress, and its holder has done nothing on it for a day or ever (isStalled). Shown only. */
    stalled,
    /** On a task in progress, how recently its holder worked on it: active, quiet or stalled (activityOf); null otherwise. */
    activity: activityOf(task, now, stalled),
    parent: task.parentId,
    deferUntil: task.deferUntil,
    dueAt: task.dueAt,
    description: task.description,
    acceptance: task.acceptance,
    notes: task.notes,
    design: task.design,
    estimateMinutes: task.estimateMinutes,
    labels: task.labels,
    ready: task.ready,
    dependencies: task.dependencies.map((link) => ({
      id: link.taskId,
      type: link.type,
      title: link.title,
      status: link.status,
    })),
    /** The tasks that link to this one, each with its link's type: those it holds back, those that merge after it, and so on. */
    dependents: task.dependents.map((link) => ({
      id: link.taskId,
      type: link.type,
      title: link.title,
      status: link.status,
    })),
    /** Linked tasks closed as won't do or no longer needed after this one last changed: its premise may be gone. */
    reliesOnDropped: task.reliesOnDropped.map((link) => ({
      id: link.taskId,
      title: link.title,
      resolution: link.resolution,
    })),
    /** On a gate that is part of a task, that task's id: the gate shows as part of it. Null otherwise. */
    partOf: task.partOf,
    /** The approvals and requests to do steps not closed that are part of this task, which lists show on it. */
    requests: requestsView(task),
    externalLinks: task.externalLinks.map(({ url, title, kind }) => ({ url, title, kind })),
    fields: task.fields,
    comments: task.commentCount,
    metadata: publicMetadata(task.metadata),
    createdAt: task.createdAt,
    startedAt: task.startedAt,
    closeReason: task.close?.reason ?? null,
    /** The URL a close as done named to show the work. */
    closeLink: task.close?.link ?? null,
    /** On a task a person accepted as done on their own call: who, who relayed it for them, and each criterion met or waived. */
    closeAcceptance: task.close?.acceptance ?? null,
    /** The test run the close reported: its command, passed or failed, its counts and commit. */
    closeTest: task.close?.test ?? null,
    /** "none" for a task, bug, feature or chore closed as done with no commit, pull request or link. */
    proof: lacksProof(task) ? ('none' as const) : null,
    awaitType: task.awaitType,
    /** On a request that a person do steps: each step, with who ticked it, their note and where they got stuck. */
    steps: task.steps,
    /** On an approval: the pull request it gates, whose auto-merge a person's approval turns on; null otherwise. */
    pullRequest: gatedPullRequest(task),
    choices: task.choices,
    choice: task.choice,
    answer: answerOf(task),
    card: objectOrNull(task.metadata[NOTICEOS.card]),
    cardShipped: objectOrNull(task.metadata[NOTICEOS.cardShipped]),
    changeClass: changeClassOf(task.metadata),
    resolution: task.close?.resolution ?? null,
    duplicateOf: task.close?.duplicateOf ?? null,
    /** Where a closed task's change is: committed, built, merged or live; null when it has no delivery. */
    delivery: task.delivery,
  };
}

/** Tasks as the web app's pages read them, each with `proposalVersion`: its
 * proposal's version while it waits on a person, which their answer names,
 * and null otherwise, so a long board hashes only the tasks someone answers. */
export function webTasks(tasks: readonly Task[], now: string) {
  return Promise.all(
    tasks.map(async (task) => ({
      ...webTask(task, now),
      proposalVersion: waitsOnPerson(task) ? await proposalVersionOf(task) : null,
    })),
  );
}

/** A task in full, as get_task returns it, at `now`, the time of the read. */
export function mcpTask(task: Task, now: string) {
  const web = webTask(task, now);
  const reviewReason = approvalReviewReason(task);
  return {
    id: task.id,
    title: web.title,
    status: task.status,
    priority: task.priority,
    type: task.type,
    assignee: task.assignee,
    for: task.assigneeFor,
    work: task.work,
    assignment: task.assignment,
    version: task.version,
    ...(web.pause === null
      ? {}
      : {
          pause: {
            ...web.pause,
            ...(web.pause.state === 'requested' ? { replyWith: pauseReplies(web.pause.code) } : {}),
          },
        }),
    lastActivityAt: task.lastActivityAt,
    stalled: web.stalled,
    activity: web.activity,
    labels: task.labels,
    ...(web.nextPlace === null ? {} : { nextPlace: web.nextPlace }),
    parent: task.parentId,
    ready: task.ready,
    awaitingHuman: waitsOnPerson(task),
    description: task.description,
    acceptance: task.acceptance,
    notes: task.notes,
    design: task.design,
    estimateMinutes: task.estimateMinutes,
    steps: task.steps,
    ...(web.pullRequest === null ? {} : { pullRequest: web.pullRequest }),
    choices: task.choices,
    choice: task.choice,
    answer: web.answer,
    card: web.card,
    cardShipped: web.cardShipped,
    changeClass: web.changeClass,
    deferUntil: task.deferUntil,
    ...(task.dueAt === null ? {} : { dueAt: task.dueAt }),
    dependencies: web.dependencies,
    dependents: web.dependents,
    reliesOnDropped: web.reliesOnDropped,
    ...(web.partOf === null ? {} : { partOf: web.partOf }),
    ...(web.requests.length === 0 ? {} : { requests: web.requests }),
    externalLinks: web.externalLinks,
    fields: task.fields,
    commentCount: task.commentCount,
    metadata: web.metadata,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    startedAt: task.startedAt,
    closedAt: web.closedAt,
    closeReason: web.closeReason,
    closeLink: web.closeLink,
    closeAcceptance: web.closeAcceptance,
    closeTest: web.closeTest,
    resolution: web.resolution,
    ...(reviewReason === undefined ? {} : { reviewReason }),
    duplicateOf: web.duplicateOf,
    ...(task.delivery === null ? {} : { delivery: task.delivery }),
    ...(web.proof === null ? {} : { proof: web.proof }),
  };
}

/** A task as list_tasks shows it: enough to choose one, which get_task then
 * reads in full. Its long text (description, acceptance, notes and design) is
 * left out, and so is a field with no value, so a long page stays readable. */
export function mcpSummary(task: Task, now: string): Record<string, unknown> {
  const full = mcpTask(task, now);
  const row: Record<string, unknown> = {
    id: full.id,
    title: full.title,
    status: full.status,
    priority: full.priority,
    type: full.type,
    assignee: full.assignee,
    for: full.for,
    // Where a pause request stands, read in full with get_task.
    pause: full.pause?.state ?? null,
    lastActivityAt: full.lastActivityAt,
    // Only a stalled task names it, so a page of tasks at work stays short.
    stalled: full.stalled || null,
    activity: full.activity,
    labels: full.labels,
    // When its place in Next ends, read in full with get_task.
    nextUntil: full.nextPlace?.until ?? null,
    parent: full.parent,
    ready: full.ready,
    awaitingHuman: full.awaitingHuman,
    // The approvals and requests to do steps waiting on a person that are part of it: list_tasks shows them here.
    requests: full.requests ?? null,
    partOf: full.partOf ?? null,
    reliesOnDropped: full.reliesOnDropped,
    choices: full.choices,
    choice: full.choice,
    card: full.card,
    changeClass: full.changeClass,
    estimateMinutes: full.estimateMinutes,
    externalLinks: full.externalLinks,
    fields: full.fields,
    deferUntil: full.deferUntil,
    dueAt: full.dueAt ?? null,
    createdAt: full.createdAt,
    updatedAt: full.updatedAt,
    closedAt: full.closedAt,
    resolution: full.resolution,
    reviewReason: full.reviewReason ?? null,
    duplicateOf: full.duplicateOf,
    delivery: full.delivery ?? null,
    proof: full.proof ?? null,
  };
  return Object.fromEntries(
    Object.entries(row).filter(
      ([, value]) =>
        value !== null &&
        !(Array.isArray(value) && value.length === 0) &&
        !(typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 0),
    ),
  );
}

/** A field of a task as get_task shows it. */
export type McpTaskField = keyof ReturnType<typeof mcpTask>;

/** A task as a write's reply shows it unless asked for all of it: its id,
 * the fields `named` lists as get_task shows them, and its version, which
 * goes up with each change. */
export function writtenView(task: Task, named: readonly McpTaskField[], now: string): Record<string, unknown> {
  const full: Partial<Record<McpTaskField, unknown>> = mcpTask(task, now);
  return {
    id: task.id,
    ...Object.fromEntries([...new Set(named)].map((field) => [field, full[field] ?? null])),
    version: task.version,
  };
}

/** An epic's open child as get_task lists it: who holds it, for which helper, and when they last wrote to it. */
export function childView(task: Task) {
  return {
    id: task.id,
    title: titleOf(task),
    status: task.status,
    assignee: task.assignee,
    for: task.assigneeFor,
    lastActivityAt: task.lastActivityAt,
  };
}

/** A custom field as list_fields and the HTTP field routes show it. */
export function fieldView(field: CustomField) {
  return {
    key: field.key,
    name: field.name,
    type: field.type,
    options: field.options,
    createdAt: field.createdAt,
    retiredAt: field.retiredAt,
  };
}

function taskChangesView({ areaId, ...changes }: JsonObject): JsonObject {
  return areaId === undefined ? changes : { ...changes, projectId: areaId };
}

/** The event as the change stream has always published it. */
export function taskEventView({ areaId, changes, ...event }: TaskEvent) {
  return { ...event, projectId: areaId, changes: taskChangesView(changes) };
}

export function commentView(comment: TaskComment) {
  return {
    id: comment.id,
    author: comment.author,
    text: comment.text,
    createdAt: comment.createdAt,
    pinned: comment.pinned,
    /** The test run it reported: its command, passed or failed, its counts and commit. */
    test: comment.test,
  };
}

/**
 * What a task's parent holds for it, as get_task, claim_task and the task
 * page read it: the parent's newest pinned comments and its most recently
 * closed other children, each with how it ended and what proves it, and the
 * totals of both, so a long epic stays a short answer.
 */
export function parentView(parent: ParentContext) {
  return {
    id: parent.id,
    title: parent.title,
    type: parent.type,
    status: parent.status,
    pinned: parent.pinned.map(({ id, author, text, createdAt }) => ({ id, author, text, createdAt })),
    pinnedTotal: parent.pinnedTotal,
    closedSiblings: parent.closedSiblings.map((sibling) => ({
      id: sibling.id,
      title: sibling.title,
      resolution: sibling.resolution,
      closedAt: sibling.closedAt,
      closedBy: sibling.closedBy,
      closeReason: sibling.reason,
      commit: sibling.commit,
      ...(sibling.pushed ? {} : { pushed: false }),
      pullRequest: sibling.pullRequest,
      closeLink: sibling.link,
    })),
    closedSiblingsTotal: parent.closedSiblingsTotal,
  };
}

/** What a history event did, in the words get_task_history uses. */
function actionOf(event: TaskEvent): string {
  if (event.kind !== 'updated') return event.kind;
  if (event.changes.status === 'in_progress' && typeof event.changes.assignee === 'string') return 'claimed';
  return 'status' in event.changes ? 'status_changed' : 'updated';
}

/** A task as it stood at one version, rebuilt from its history, in get_task's field names. */
function snapshotView(state: Record<string, Json>) {
  const close = objectOrNull(state.close);
  const metadata = objectOrNull(state.metadata) ?? {};
  const dependencies = Array.isArray(state.dependencies) ? state.dependencies : [];
  const externalLinks = Array.isArray(state.externalLinks) ? state.externalLinks : [];
  const fields = objectOrNull(state.fields) ?? {};
  return {
    id: state.id ?? null,
    title: state.title ?? null,
    status: state.status ?? null,
    priority: state.priority ?? null,
    type: state.type ?? null,
    assignee: state.assignee ?? null,
    for: state.assigneeFor ?? null,
    work: objectOrNull(state.work) ?? {},
    labels: state.labels ?? [],
    parent: state.parentId ?? null,
    description: state.description ?? '',
    acceptance: state.acceptance ?? '',
    notes: state.notes ?? '',
    design: state.design ?? '',
    estimateMinutes: state.estimateMinutes ?? null,
    steps: state.steps ?? null,
    choices: state.choices ?? null,
    choice: state.choice ?? null,
    card: objectOrNull(metadata[NOTICEOS.card]),
    cardShipped: objectOrNull(metadata[NOTICEOS.cardShipped]),
    changeClass: changeClassOf(metadata),
    deferUntil: state.deferUntil ?? null,
    dependencies: dependencies.map((link) => {
      const entry = objectOrNull(link) ?? {};
      return { id: entry.taskId ?? null, type: entry.type ?? null };
    }),
    externalLinks,
    fields,
    metadata,
    startedAt: state.startedAt ?? null,
    closedAt: close?.at ?? null,
    closeReason: close?.reason ?? null,
    closeAcceptance: objectOrNull(close?.acceptance),
    closeTest: objectOrNull(close?.test),
    resolution: close?.resolution ?? null,
    duplicateOf: close?.duplicateOf ?? null,
    delivery: objectOrNull(state.delivery),
  };
}

/**
 * A task's history as get_task_history returns it, newest first, from all of
 * its events oldest first. Each change names the fields it set with their old
 * and new values; with `snapshots`, each is the whole task as it then stood.
 */
export function historyView(events: readonly TaskEvent[], limit: number, snapshots: boolean) {
  const state: Record<string, Json> = {};
  const changes = events.map((event) => {
    const fields: Record<string, { old: Json; new: Json }> = {};
    if (event.kind === 'commented') {
      fields.comment = { old: null, new: event.changes.text ?? null };
      // Who pinned a comment, or unpinned earlier ones, and which.
      if (event.changes.pinned === true) fields.pinned = { old: false, new: true };
      if (event.changes.unpinned !== undefined) fields.unpinned = { old: null, new: event.changes.unpinned };
      if (event.changes.test !== undefined) fields.test = { old: null, new: event.changes.test };
    } else {
      for (const [field, value] of Object.entries(taskChangesView(event.changes))) {
        fields[field] = { old: state[field] ?? null, new: value };
        state[field] = value;
      }
    }
    const base = {
      revision: String(event.seq),
      at: event.at,
      actor: event.actor,
      model: event.model,
      // The helper agent and session the change was made through, when it names them.
      ...(event.actorFor === null ? {} : { for: event.actorFor }),
      ...(event.session === null ? {} : { session: event.session }),
    };
    // A comment leaves the task as it was, so it is no version of its own.
    if (snapshots) return event.kind === 'commented' ? null : { ...base, task: snapshotView({ ...state }) };
    return { ...base, actions: [actionOf(event)], fields };
  });
  return changes
    .filter((change) => change !== null)
    .reverse()
    .slice(0, limit);
}
