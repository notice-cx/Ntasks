/**
 * The task writes the MCP tools and the HTTP routes share. Each checks that
 * its sender may change the project, keeps the rules NoticeOS's task
 * operations kept (scripts/hosted-task-command.mts and
 * hosted-task-operations.mts in NoticeOS), and makes the change in one engine
 * call, so the change, its history and its retry record land together or not
 * at all. A refusal carries NoticeOS's sentence for an agent and a shorter
 * one for a person.
 */
import {
  canQueueNext,
  COMMIT_SHA,
  closedByNtasks,
  criteriaOf,
  nextCheck,
  changedOutstandingCriteria,
  outstandingCriteria,
  hasOutstandingAcceptance,
  verifiedChecklist,
  KEEP_OPEN,
  NEXT_LABEL,
  NEXT_METADATA,
  nextPlacementOf,
  type NextPlacement,
  PAUSE_METADATA,
  pauseAnswerOf,
  pauseRequestOf,
  TASK_LIMITS,
  TASK_STATUSES,
  TaskRefused,
  WORK_DETAILS,
  type AcceptanceCheck,
  type ActionRequest,
  type Actor,
  type ApprovalRequest,
  type CommentPins,
  type CreateTaskInput,
  type CustomField,
  type DefineFieldInput,
  type DeliveryOptions,
  type DeliverySignal,
  type DependencyType,
  type ExternalLink,
  type FieldValue,
  type Json,
  type JsonObject,
  type MoveResult,
  type NewTaskLink,
  type Area,
  type AreaId,
  type Retry,
  type Task,
  type TaskComment,
  type TaskPlacement,
  type TaskResolution,
  type TaskStatus,
  type TaskTestResult,
  type TaskType,
  type TaskWrite,
  type WorkDetail,
  type WriteResult,
} from '@ntasks/domain';
import { listed, type WorkArgs } from './args.ts';
import { closeProof, gatedPullRequest, pullRequestUrl } from './delivery.ts';
import { checkRuleReviewAssignment } from './rules.ts';
import { actorOf, mayReachArea, reachable, type Principal } from './auth.ts';
import type { StoreEngine } from './engine/index.ts';
import { fieldFilters, fieldValues, keepOpenWorkInTasks } from './engine/validate.ts';
import { findTaskArea, areaNamed, namedAreaOf, areaOfTask, taskOf, tasksIn, type Reader } from './lookup.ts';
import {
  asksAlike,
  choiceName,
  NOTICEOS_METADATA,
  readCardShipped,
  recordedCard,
  shippedCard,
} from './noticeos-fields.ts';
import { Refused } from './refused.ts';
import { verificationOf } from './engine/verification.ts';

export interface WriteContext extends Reader {
  /** The current time as UTC ISO 8601 text. */
  readonly now: () => string;
  /** Called with the approval's id once an answer to one that gates a pull
   * request has landed; the task store posts it on GitHub (approval-github.ts). */
  readonly approvalAnswered?: (gateId: string) => Promise<void>;
}

/** What a write's retry record is kept under. */
export interface RetryRequest {
  /** The operation's name, such as create_task. */
  readonly operation: string;
  /** The caller's idempotency key. */
  readonly key: string;
  /** What the caller sent, without the key: a retry that sends anything else is refused. */
  readonly request: unknown;
  /** The key was derived from the request, not chosen by the caller (Retry.derived). */
  readonly derived?: boolean;
}

/** How many times a write reads its task again after another write changed it first. */
const ATTEMPTS = 3;
export const OPEN_STATUSES: readonly Exclude<TaskStatus, 'closed'>[] = ['open', 'in_progress', 'blocked', 'deferred'];

// ─── Sentences ────────────────────────────────────────────────────────────────

const refused = (message: string, detail: string) => new Refused('state', message, detail);

function closedRefusal(id: string): Refused {
  return refused(`refused: ${id} is already closed; get_task shows its close reason.`, `${id} is already closed.`);
}

/** Closing, removing the human label or a dependency on a person's decision is the person's to do. */
function decisionRefusal(id: string): Refused {
  return refused(
    `refused: ${id} is a human request. Use reconcile_task with an existing owner answer or concrete maintenance evidence. For a leftover human label after its gate closed, use reconcile_task action routine with the closed gate as evidence, then retry close_task. ` +
      'An unresolved action-specific approval stays blocked; do not invent an answer or treat retirement as permission.',
    `${id} is a person's decision.`,
  );
}

function conflict(): Refused {
  return new Refused(
    'retry_conflict',
    'conflict: this idempotency_key was first used for a different change. Resend that call unchanged to read its result, ' +
      'or choose a new key for this one.',
    'This Idempotency-Key was first used for a different change. Send that change again unchanged, or use a new key.',
  );
}

/** The change did not land because the task kept changing under it. */
function unavailable(keyed: boolean): Refused {
  return new Refused(
    'unavailable',
    keyed
      ? "unavailable: the task store did not complete this call, and nothing in the task's state explains it. Retry the same call; with the same idempotency_key a change lands at most once."
      : 'unavailable: the change could not be confirmed; retry it',
    'The task changed while this change was being made. Try again.',
  );
}

/** A refusal from the engine, in the API's words. Its own checks come first,
 * so these are what slipped past them, such as a link that would close a loop. */
export function fromEngine(error: unknown, { loop, keyed = false }: { loop?: Refused; keyed?: boolean } = {}): unknown {
  if (!(error instanceof TaskRefused)) return error;
  switch (error.refusal) {
    case 'retry_conflict':
      return conflict();
    // The engine tried again itself, and another write kept changing a task this one changes.
    case 'version_conflict':
      return unavailable(keyed);
    case 'cycle':
      return (
        loop ??
        refused(
          'refused: these links would make tasks wait on each other in a loop.',
          'These links would make tasks wait on each other in a loop.',
        )
      );
    case 'not_found':
      return new Refused('not_found', `refused: ${error.message}`, error.message);
    case 'invalid':
      return new Refused('invalid', `invalid arguments: ${error.message}`, error.message);
    default:
      return refused(`refused: ${error.message}`, error.message);
  }
}

// ─── Shared steps ─────────────────────────────────────────────────────────────

/** SHA-256 of `text`, as 64 lowercase hexadecimal characters. */
export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** JSON with every object's keys sorted, so a request hashes the same however its sender ordered them. */
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const row = value as Record<string, unknown>;
    return `{${Object.keys(row)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(row[key])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export async function retryOf(principal: Principal, retry: RetryRequest | undefined): Promise<Retry | undefined> {
  if (retry === undefined) return undefined;
  return {
    principal: principal.id,
    operation: retry.operation,
    key: retry.key,
    requestHash: await sha256(canonical(retry.request)),
    ...(retry.derived === true ? { derived: true } : {}),
  };
}

export { actorOf };

/** A gate, or a task labelled human: a person's to answer. */
export function isDecision(task: Pick<Task, 'type' | 'labels'>): boolean {
  return task.type === 'gate' || task.labels.includes('human');
}

/** The open tasks this one waits on through `blocks` links. */
function openBlockers(task: Task): string[] {
  return task.dependencies
    .filter((link) => link.type === 'blocks' && link.status !== 'closed')
    .map((link) => link.taskId);
}

/** The open gates among the tasks this one waits on, each read in the project its id names, which a move can leave
 * other than the task's: a close must find every approval it waits on. */
async function openGates({ engine }: Reader, project: Area, task: Task): Promise<Task[]> {
  const ids = openBlockers(task);
  if (ids.length === 0) return [];
  const projects = await engine.listAreas();
  const owner = (id: string) =>
    projects.find((candidate) => candidate.prefix === id.slice(0, id.indexOf('-')))?.id ?? project.id;
  const blockers = await Promise.all(ids.map((id) => engine.getTask(owner(id), id)));
  return blockers.filter((blocker): blocker is Task => blocker !== null && blocker.type === 'gate');
}

/** The answer an earlier write with this retry identity gave, or null. */
export async function recorded(reader: Reader, project: Area, retry: Retry | undefined): Promise<WriteResult | null> {
  const { engine, principal } = reader;
  if (retry === undefined) return null;
  let replay: WriteResult | null;
  try {
    replay = await engine.recordedWrite(project.id, retry);
  } catch (error) {
    throw fromEngine(error);
  }
  // The task it wrote may have moved since to a project the sender cannot reach, which answers as no task.
  if (replay !== null && !mayReachArea(principal, replay.task.areaId, 'read'))
    throw new Refused(
      'not_found',
      'refused: the task this idempotency_key wrote is in no project you can reach; choose a new key for a new change.',
      'The task this change wrote is not in a project you can reach.',
    );
  return replay;
}

/** Whether a derived key's record answers the same request now, is stale
 * (the request runs again), or does not exist. */
export async function retryStanding(
  context: Reader,
  project: Area,
  request: RetryRequest,
): Promise<'answers' | 'stale' | 'none'> {
  const retry = (await retryOf(context.principal, request))!;
  if ((await recorded(context, project, retry)) !== null) return 'answers';
  // Read as a caller's own key, the record answers whether or not it is stale.
  return (await recorded(context, project, { ...retry, derived: false })) === null ? 'none' : 'stale';
}

/**
 * Binds a caller's idempotency key to the whole of a call that writes several
 * tasks, each under a record of its own (rule 3): the call's record, kept
 * beside `taskId`, answers the same call sent again, and refuses the key for
 * any other request before a task is written. It writes the record alone,
 * leaving the task's version and history as they are.
 */
export async function bindRetry(
  context: WriteContext,
  namedArea: string,
  taskId: string,
  request: RetryRequest,
): Promise<void> {
  const project = await namedAreaOf(context, namedArea, 'write');
  const retry = (await retryOf(context.principal, request))!;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if ((await recorded(context, project, retry)) !== null) return;
    const task = await taskOf(context, project, taskId);
    try {
      await context.engine.recordUnchanged(project.id, task.id, task.version, retry);
      return;
    } catch (error) {
      if (!(error instanceof TaskRefused) || error.refusal !== 'version_conflict') throw fromEngine(error);
    }
  }
  throw unavailable(true);
}

/**
 * Changes a task: `plan` reads the task as it stands and returns the write,
 * or null when it changes nothing, or throws the refusal its state calls for.
 * When another write changes the task first, it reads the task again and
 * plans again, so a write that names no version still keeps rule 2. A keyed
 * write that changes nothing still records its key, with the task as its
 * answer, so a retry replays it rather than writing what it sent once the
 * task has moved on, and the key cannot be reused for another change.
 */
export async function changing(
  context: WriteContext,
  project: Area,
  first: Task,
  actor: Actor,
  retry: Retry | undefined,
  plan: (task: Task) => Promise<TaskWrite | null>,
  loop?: Refused,
): Promise<WriteResult> {
  let task = first;
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const write = await plan(task);
    if (write === null && retry === undefined) return { task, created: [], replayed: false };
    try {
      return write === null
        ? await context.engine.recordUnchanged(project.id, task.id, task.version, retry!)
        : await context.engine.writeTask(project.id, task.id, write, actor, retry);
    } catch (error) {
      const raced = error instanceof TaskRefused && (error.refusal === 'version_conflict' || error.refusal === 'held');
      if (!raced) throw fromEngine(error, { loop });
      task = await taskOf(context, project, task.id);
    }
  }
  throw unavailable(retry !== undefined);
}

/** The link types that may name a task in another project the sender
 * reaches. They hold nothing out of ready work; every other link stays in the project. */
const ACROSS_PROJECTS: readonly DependencyType[] = Object.freeze([
  'related',
  'duplicates',
  'supersedes',
  'merges-after',
]);

/** The task ids a new task or a change links to, each in its project. */
async function linkTargets(
  context: WriteContext,
  project: Area,
  links: readonly { readonly taskId: string; readonly type: DependencyType }[],
): Promise<void> {
  const local: string[] = [];
  for (const link of links) {
    const owner = ACROSS_PROJECTS.includes(link.type) ? await findTaskArea(context, link.taskId) : undefined;
    if (owner !== undefined && owner.id !== project.id) await tasksIn(context, owner, [link.taskId]);
    else local.push(link.taskId);
  }
  await tasksIn(context, project, local);
}

// ─── Creating a task ──────────────────────────────────────────────────────────

/** A new task's link: what the new task depends on, blocks, relates to, was
 * found from, duplicates or replaces. */
export interface NewLink {
  readonly kind: 'depends_on' | 'blocks' | 'related' | 'discovered_from' | 'duplicates' | 'supersedes';
  readonly taskId: string;
}

const ENGINE_LINKS: Readonly<Record<NewLink['kind'], Omit<NewTaskLink, 'taskId'>>> = Object.freeze({
  depends_on: { direction: 'depends-on', type: 'blocks' },
  blocks: { direction: 'blocks', type: 'blocks' },
  related: { direction: 'depends-on', type: 'related' },
  discovered_from: { direction: 'depends-on', type: 'discovered-from' },
  duplicates: { direction: 'depends-on', type: 'duplicates' },
  supersedes: { direction: 'depends-on', type: 'supersedes' },
});

/** Only links that must stay in the same Area can select a filing destination. */
export function areaAnchors(task: NewTask | null): string[] {
  if (!task) return [];
  const ids = task.parent ? [task.parent] : [];
  for (const { kind, taskId } of task.links ?? []) {
    if (!ACROSS_PROJECTS.includes(ENGINE_LINKS[kind].type)) ids.push(taskId);
  }
  return ids;
}

export interface NewTask {
  readonly title: string;
  readonly description?: string;
  readonly type?: Exclude<TaskType, 'gate'>;
  readonly priority?: number;
  readonly labels?: readonly string[];
  readonly parent?: string;
  readonly acceptance?: string;
  readonly notes?: string;
  readonly design?: string;
  readonly estimateMinutes?: number;
  /** An ISO time. A card's kill date is the due date too, so a task is filed with one of them. */
  readonly dueAt?: string;
  readonly links?: readonly NewLink[];
  /** Pages outside Ntasks, each URL as the URL standard writes it. */
  readonly externalLinks?: readonly ExternalLink[];
  /** Values of the project's custom fields, by key; the engine checks each against its field. */
  readonly fields?: Readonly<Record<string, FieldValue>>;
  /** What a person must approve before the task proceeds. */
  readonly approval?: ApprovalRequest;
  readonly choices?: JsonObject;
  /** A card's figures, without who wrote it and when. */
  readonly card?: JsonObject;
  readonly changeClass?: string;
  /** Where the task came from, such as a copied handoff. */
  readonly metadata?: JsonObject;
  /** File it claimed by the sender. */
  readonly claim?: true;
  /** File it closed as done by the sender, with this evidence and what proves it. */
  readonly done?: Omit<TaskClosing, 'resolution' | 'duplicateOf' | 'checks'>;
}

export interface Written {
  readonly project: Area;
  readonly result: WriteResult;
}

/** Files a task, with its links, its card and any approval it waits on, in one batch. */
export async function createTask(
  context: WriteContext,
  namedArea: string,
  task: NewTask,
  model: string | undefined,
  retryRequest?: RetryRequest,
): Promise<Written> {
  const project = await namedAreaOf(context, namedArea, 'write');
  if (project.disabledAt !== null) {
    throw refused(
      `refused: ${areaNamed(project)} is disabled, so it takes no new tasks; its tasks stay readable. ` +
        "A workspace owner enables it again on the web app's Settings page, under Projects.",
      `${project.name} is disabled, so it takes no new tasks. An owner can enable it in Settings.`,
    );
  }
  const links = task.links ?? [];
  if (task.done !== undefined && task.labels?.includes('human')) {
    throw refused(
      "refused: a task labelled human is a person's to close, so it is not filed done. File it open, or leave out the human label.",
      "A task labelled human is a person's to close.",
    );
  }
  if (task.parent !== undefined) await tasksIn(context, project, [task.parent]);
  await linkTargets(
    context,
    project,
    links.map((link) => ({ taskId: link.taskId, type: ENGINE_LINKS[link.kind].type })),
  );
  if (task.done !== undefined) {
    // A close waits for the approvals the task waits on, so filing it closed does too.
    const waitsOn = links.filter((link) => link.kind === 'depends_on').map((link) => link.taskId);
    const gates = (await context.engine.getTasks(project.id, waitsOn))
      .filter((other) => other.type === 'gate' && other.status !== 'closed')
      .map((gate) => gate.id);
    if (gates.length > 0) {
      const named = listed(gates);
      throw refused(
        `refused: the new task waits on approval ${named}, which is still open, so it is not filed done. ` +
          'Use reconcile_task on the gate with the owner’s scoped answer first, or file the task open.',
        `It waits on approval ${named}, which is still open.`,
      );
    }
  }
  const card = task.card === undefined ? undefined : recordedCard(task.card, context.principal.name, context.now());
  const due = card?.kill === undefined ? undefined : (card.kill as JsonObject).date;
  const metadata: JsonObject = {
    ...task.metadata,
    ...(card === undefined ? {} : { [NOTICEOS_METADATA.card]: card }),
    ...(task.changeClass === undefined ? {} : { [NOTICEOS_METADATA.changeClass]: task.changeClass }),
  };
  const input: CreateTaskInput = {
    title: task.title,
    ...(task.description === undefined ? {} : { description: task.description }),
    ...(task.acceptance === undefined ? {} : { acceptance: task.acceptance }),
    ...(task.notes === undefined ? {} : { notes: task.notes }),
    ...(task.design === undefined ? {} : { design: task.design }),
    ...(task.estimateMinutes === undefined ? {} : { estimateMinutes: task.estimateMinutes }),
    ...(task.type === undefined ? {} : { type: task.type }),
    ...(task.priority === undefined ? {} : { priority: task.priority }),
    ...(task.parent === undefined ? {} : { parentId: task.parent }),
    ...(task.labels === undefined ? {} : { labels: task.labels }),
    links: links.map((link) => ({ ...ENGINE_LINKS[link.kind], taskId: link.taskId })),
    ...(task.externalLinks === undefined ? {} : { externalLinks: task.externalLinks }),
    ...(task.fields === undefined ? {} : { fields: task.fields }),
    ...(typeof due === 'string' ? { dueAt: due } : task.dueAt === undefined ? {} : { dueAt: task.dueAt }),
    ...(task.choices === undefined ? {} : { choices: task.choices }),
    metadata,
    ...(task.approval === undefined ? {} : { requestApproval: task.approval }),
    ...(task.claim === true ? { claim: true as const } : {}),
    ...(task.done === undefined ? {} : { close: closeOf(task.done, task.type ?? 'task') }),
  };
  const retry = await retryOf(context.principal, retryRequest);
  try {
    const result = await context.engine.createTask(project.id, input, actorOf(context.principal, model), retry);
    const { reusedApproval, ...answer } = result;
    const visible = (gate: Task) => mayReachArea(context.principal, gate.areaId);
    return {
      project,
      result: {
        ...answer,
        created: answer.created.filter(visible),
        ...(reusedApproval !== undefined && visible(reusedApproval) ? { reusedApproval } : {}),
      },
    };
  } catch (error) {
    throw fromEngine(error, { keyed: retry !== undefined });
  }
}

// ─── Changing a task ──────────────────────────────────────────────────────────

export interface TaskChange extends WorkArgs {
  /** Take the task: the sender becomes its assignee and it moves to in progress.
   * Its helper and work details, if given, are the claim's. */
  readonly claim?: true;
  /** The assignment the sender saw (Task.assignment): the change is refused once it has ended. */
  readonly assignment?: number;
  /** The version of the task the sender read (Task.version): the change is refused when the task is at another. */
  readonly expectedVersion?: number;
  readonly promoteToEpic?: true;
  /** On a closed task, any status opens it again. */
  readonly status?: Exclude<TaskStatus, 'closed'>;
  readonly priority?: number;
  readonly title?: string;
  readonly description?: string;
  readonly acceptance?: string;
  readonly checks?: readonly AcceptanceCheck[];
  readonly notes?: string;
  readonly design?: string;
  /** null takes the estimate off. */
  readonly estimateMinutes?: number | null;
  /** An ISO time, or null to clear it. A card's kill date sets it too. */
  readonly dueAt?: string | null;
  /** null releases the task. */
  readonly assignee?: string | null;
  /** null takes the task out of its parent. */
  readonly parent?: string | null;
  /** A date, YYYY-MM-DD, or null to clear it. */
  readonly defer?: string | null;
  readonly addLabels?: readonly string[];
  readonly removeLabels?: readonly string[];
  /** Tasks to link as related, as duplicated by this one or as replaced by it,
   * in this project or another the sender reaches. */
  readonly related?: readonly string[];
  readonly duplicates?: readonly string[];
  readonly supersedes?: readonly string[];
  /** Pages outside Ntasks to link, each URL as the URL standard writes it. One
   * the task links to already takes this title and kind. */
  readonly addExternalLinks?: readonly ExternalLink[];
  /** URLs, as the URL standard writes them, whose links to take off. */
  readonly removeExternalLinks?: readonly string[];
  /** Values of the project's custom fields, by key; null takes a value off. */
  readonly fields?: Readonly<Record<string, FieldValue | null>>;
  /** null takes them off. */
  readonly choices?: JsonObject | null;
  /** A card's figures, or null to take it off. */
  readonly card?: JsonObject | null;
  readonly changeClass?: string | null;
}

/**
 * The refusal a write meets when the assignment its sender saw has ended:
 * the task was freed or taken again since, even under the same name, so the
 * write would act on a claim the sender never saw. Null while it is current,
 * or when the write names none.
 */
export function endedAssignment(task: Task, assignment: number | undefined): Refused | null {
  if (assignment === undefined || assignment === task.assignment) return null;
  const now =
    task.assignee === null
      ? 'nobody holds it now'
      : `${task.assignee} holds it under assignment ${task.assignment ?? 'unrecorded'}`;
  return refused(
    `refused: assignment ${assignment} of ${task.id} has ended; ${now}. Nothing changed. Read get_task and continue from its handoff, or reach the holder with comment_on_task.`,
    `${task.id} was taken again after assignment ${assignment}; ${now}. Nothing changed.`,
  );
}

/**
 * The refusal of an edit made from another version of the task than the one
 * it is at, which would replace words its sender never read. Null when the
 * edit names the current version, or names none.
 */
function olderCopy(task: Task, expected: number | undefined): Refused | null {
  if (expected === undefined || expected === task.version) return null;
  return new Refused(
    'version_conflict',
    `refused: this edit was made from version ${expected} of ${task.id}, which is at version ${task.version} now. ` +
      `Read it again with get_task, keep what changed since, and send your edit with expected_version ${task.version}.`,
    `${task.id} changed since you read it: your edit was made from version ${expected}, and it is at version ${task.version} now. Nothing was saved.`,
    'expectedVersion',
    task.version,
  );
}

/**
 * Whether a write by the holder's own name comes from outside the hold in
 * effect: it names an assignment that has ended, or, naming none, a helper
 * or session other than the ones the hold records while the task is in
 * progress. A name and a session are labels the sender gives, so they never
 * prove that a write is the holder's; a mismatch only shows that it is not.
 */
function outsideHold(
  task: Task,
  actor: Actor,
  named: { readonly assignment?: number; readonly assigneeFor?: string; readonly session?: string },
): boolean {
  if (named.assignment !== undefined) return named.assignment !== task.assignment;
  return (
    task.assignee === actor.name &&
    task.status === 'in_progress' &&
    ((named.assigneeFor !== undefined && task.assigneeFor !== null && named.assigneeFor !== task.assigneeFor) ||
      (named.session !== undefined && task.work.session !== undefined && named.session !== task.work.session))
  );
}

/** The refusals a claim or a change of assignee meets, from the task's state. */
function assignment(task: Task, change: TaskChange, actor: Actor): void {
  const ended = endedAssignment(task, change.assignment);
  if (ended !== null) throw ended;
  const holder = task.assignee;
  const held = holder !== null && holder !== actor.name;
  if (change.claim) {
    if (task.status === 'closed')
      throw refused(
        `refused: ${task.id} is closed, so it cannot be claimed. File work that remains with create_task.`,
        `${task.id} is already closed.`,
      );
    if (held)
      throw refused(
        `refused: ${task.id} is held by ${holder}. Choose another task, or reach ${holder} with comment_on_task.`,
        `${task.id} is held by ${holder}.`,
      );
    // Helpers can share a signed-in actor. Changing an active assignment is an explicit handoff, not a second claim.
    if (outsideHold(task, actor, { assigneeFor: change.assigneeFor, session: change.work?.session })) {
      throw refused(
        `refused: ${task.id} is in progress for another helper or session under ${holder}. Check get_task and coordinate a handoff with the holder before changing its work details.`,
        `Another helper or session is working on ${task.id}.`,
      );
    }
    if (task.status === 'blocked' || task.status === 'deferred' || (task.status === 'in_progress' && holder === null)) {
      const blockers = openBlockers(task);
      throw refused(
        `refused: ${task.id} has status ${task.status}, and claim_task takes an open task.` +
          (blockers.length ? ` It depends on ${listed(blockers)}, still open.` : '') +
          ' To work on it now, set its status to open with update_task, then claim it.',
        `${task.id} has status ${task.status}; set it to open before taking it.`,
      );
    }
    return;
  }
  if (change.assignee === undefined || !held || change.assignee === holder) return;
  // A task someone is working stays theirs, and taking one someone holds is a claim the engine refuses.
  if (task.status === 'in_progress' || change.assignee === actor.name) {
    throw refused(
      `refused: ${task.id} is held by ${holder}, and only its holder or a person in the web app gives it to someone else.`,
      `${task.id} is held by ${holder}, and only its holder gives it to someone else.`,
    );
  }
}

const same = (a: unknown, b: unknown) => canonical(a ?? null) === canonical(b ?? null);

/** The links a change adds, by type. */
function linksOf(change: TaskChange): { readonly taskId: string; readonly type: DependencyType }[] {
  return [
    ...(change.related ?? []).map((taskId) => ({ taskId, type: 'related' as const })),
    ...(change.duplicates ?? []).map((taskId) => ({ taskId, type: 'duplicates' as const })),
    ...(change.supersedes ?? []).map((taskId) => ({ taskId, type: 'supersedes' as const })),
  ];
}

/** The write that makes `change` to `task` as it stands, or null when it changes nothing. */
function planChange(context: WriteContext, task: Task, change: TaskChange, actor: Actor): TaskWrite | null {
  if (change.promoteToEpic) {
    if (task.status === 'closed') throw closedRefusal(task.id);
    if (
      task.type === 'decision' ||
      isDecision(task) ||
      task.choices !== null ||
      task.choice !== null ||
      change.addLabels?.includes('human') ||
      change.choices != null
    )
      throw refused(
        `refused: ${task.id} is a decision or human request, or this edit would make it one. Promote ordinary work to an epic.`,
        'Only an ordinary task can become an epic.',
      );
  }
  // The values that differ from the task's, change.fields having been checked against the project's fields.
  const setFields = Object.fromEntries(
    Object.entries(change.fields ?? {}).filter(([key, value]) =>
      value === null ? task.fields[key] !== undefined : !same(value, task.fields[key]),
    ),
  );
  if (change.removeLabels?.includes('human') && isDecision(task)) throw decisionRefusal(task.id);
  // A person's pick is recorded against the options they saw.
  if (change.choices !== undefined && task.choice !== null) {
    const chosen = choiceName(task.choice);
    throw refused(
      `refused: ${task.id} already carries a person's choice${chosen === null ? '' : `, ${chosen}`}, and its choices ` +
        'stay as they were when it was made. get_task shows the choice; file work that remains with create_task.',
      chosen === null ? `${task.id} already has a choice.` : `${task.id} already has a choice: ${chosen}.`,
    );
  }
  // Grading reads the card a task shipped with, so that card stays as it shipped.
  const shipped = change.card === undefined ? null : readCardShipped(task.metadata);
  if (shipped !== null) {
    const day = shipped.closedAt.slice(0, 10);
    throw refused(
      `refused: ${task.id} shipped on ${day}, and its card stays as it shipped: ` +
        'get_task shows it as cardShipped. File work that remains, with its own card, with create_task.',
      `${task.id} shipped on ${day}, and its card stays as it shipped.`,
    );
  }
  assignment(task, change, actor);
  const assignee = change.assignee === undefined ? task.assignee : change.assignee;
  if (change.status === 'in_progress' && assignee === null)
    throw refused(
      `refused: ${task.id} needs a holder to be in progress. Use claim_task to take it, or set an assignee with the status.`,
      `${task.id} needs a holder to be in progress. Claim it or set an assignee with the status.`,
    );

  const set: Record<string, unknown> = {};
  const put = (field: string, value: unknown, current: unknown) => {
    if (value !== undefined && !same(value, current)) set[field] = value;
  };
  if (change.promoteToEpic) put('type', 'epic', task.type);
  put('title', change.title, task.title);
  put('description', change.description, task.description);
  put('acceptance', change.acceptance, task.acceptance);
  put('notes', change.notes, task.notes);
  put('design', change.design, task.design);
  put('estimateMinutes', change.estimateMinutes, task.estimateMinutes);
  put('dueAt', change.dueAt, task.dueAt);
  put('priority', change.priority, task.priority);
  put('parentId', change.parent, task.parentId);
  put(
    'deferUntil',
    change.defer === undefined || change.defer === null ? change.defer : `${change.defer}T00:00:00.000Z`,
    task.deferUntil,
  );
  put('choices', change.choices, task.choices);
  const status = change.status ?? (change.assignee === null && task.status === 'in_progress' ? 'open' : undefined);
  const reopen = status !== undefined && task.status === 'closed';
  if (reopen) set.status = status;
  else put('status', status, task.status);
  if (change.claim) {
    put('assignee', actor.name, task.assignee);
    put('status', 'in_progress', task.status);
  } else {
    put('assignee', change.assignee, task.assignee);
  }
  put('assigneeFor', change.assigneeFor, task.assigneeFor);
  const work = Object.fromEntries(
    Object.entries(change.work ?? {}).filter(([detail, value]) => !same(value, task.work[detail as WorkDetail])),
  );
  if (Object.keys(work).length > 0) set.work = work;

  const metadata: Record<string, JsonObject | string | null> = {};
  if (change.card === null && task.metadata[NOTICEOS_METADATA.card] !== undefined)
    metadata[NOTICEOS_METADATA.card] = null;
  if (change.card) {
    const card = recordedCard(change.card, actor.name, context.now());
    metadata[NOTICEOS_METADATA.card] = card;
    // A card's kill date is also the task's due date; a card taken off leaves it.
    const kill = card.kill as JsonObject | undefined;
    if (typeof kill?.date === 'string') put('dueAt', `${kill.date}T00:00:00.000Z`, task.dueAt);
  }
  if (change.changeClass !== undefined && !same(change.changeClass, task.metadata[NOTICEOS_METADATA.changeClass]))
    metadata[NOTICEOS_METADATA.changeClass] = change.changeClass;

  const addLabels = (change.addLabels ?? []).filter((label) => !task.labels.includes(label));
  const removeLabels = (change.removeLabels ?? []).filter((label) => task.labels.includes(label));
  const linked = new Set(task.dependencies.map((link) => link.taskId));
  // A link the two already have, of any type, stays as it is.
  const addLinks = linksOf(change)
    .filter((link) => !linked.has(link.taskId))
    .filter((link, index, all) => all.findIndex((other) => other.taskId === link.taskId) === index);

  const external = new Map(task.externalLinks.map((link) => [link.url, link]));
  const addExternalLinks = (change.addExternalLinks ?? []).filter((link) => {
    const standing = external.get(link.url);
    return standing?.title !== link.title || standing.kind !== link.kind;
  });
  const removeExternalLinks = (change.removeExternalLinks ?? []).filter((url) => external.has(url));

  const write: TaskWrite = {
    expectedVersion: task.version,
    ...(Object.keys(set).length > 0 ? { set } : {}),
    ...(reopen ? { reopen: true as const } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    ...(addLabels.length > 0 ? { addLabels } : {}),
    ...(removeLabels.length > 0 ? { removeLabels } : {}),
    ...(addLinks.length > 0 ? { addLinks } : {}),
    ...(addExternalLinks.length > 0 ? { addExternalLinks } : {}),
    ...(removeExternalLinks.length > 0 ? { removeExternalLinks } : {}),
    ...(Object.keys(setFields).length > 0 ? { setFields } : {}),
  };
  return Object.keys(write).length > 1 ? write : null;
}

/** Changes a task's fields, claims it or hands it on. */
export async function updateTask(
  context: WriteContext,
  namedArea: string,
  taskId: string,
  change: TaskChange,
  model: string | undefined,
  retryRequest?: RetryRequest,
  options?: { readonly browserAcceptanceEdit: boolean },
): Promise<Written> {
  const project = await namedAreaOf(context, namedArea, 'write');
  const task = await taskOf(context, project, taskId);
  const retry = await retryOf(context.principal, retryRequest);
  const replay = await recorded(context, project, retry);
  if (replay !== null) return { project, result: replay };
  for (const name of ['related', 'duplicates', 'supersedes'] as const) {
    if (change[name]?.includes(taskId))
      throw new Refused('invalid', `invalid arguments: ${name} (another task than this one)`);
  }
  if (typeof change.parent === 'string') await tasksIn(context, project, [change.parent]);
  await linkTargets(context, project, linksOf(change));
  // Checked here as well as in the engine, so a value the task already has is no change.
  const checked: TaskChange =
    change.fields === undefined
      ? change
      : {
          ...change,
          fields: await engineChecked(async () =>
            fieldValues(await context.engine.listFields(project.id), change.fields, true),
          ),
        };
  const actor = actorOf(context.principal, model);
  const loop =
    typeof change.parent === 'string'
      ? refused(
          `refused: ${change.parent} is ${taskId} or under it, so it cannot be its parent.`,
          `${change.parent} is ${taskId} or under it, so it cannot be its parent.`,
        )
      : undefined;
  const result = await changing(
    context,
    project,
    task,
    actor,
    retry,
    async (current) => {
      // Also after a race: the write that landed first made this edit's copy the older one.
      const older = olderCopy(current, checked.expectedVersion);
      if (older !== null) throw older;
      const write = planChange(context, current, checked, actor);
      if (
        checked.claim ||
        write?.set?.status === 'in_progress' ||
        (current.status === 'in_progress' &&
          write?.set?.status === undefined &&
          typeof write?.set?.assignee === 'string')
      )
        await checkRuleReviewAssignment(context, current.id, checked.claim === true);
      const comment =
        options?.browserAcceptanceEdit === true && checked.checks === undefined
          ? undefined
          : revisedAcceptance(current, checked.acceptance, checked.checks);
      return write === null || comment === undefined ? write : { ...write, comment };
    },
    loop,
  );
  return { project, result };
}

/** A change to a task's place in Next. */
export interface NextChange {
  readonly queued: boolean;
  readonly reopen: boolean;
  readonly note: string | undefined;
  /** When the place ends, as an ISO time after now; left out, it has no end. Only with queued. */
  readonly until?: string;
  /** The plan or tool setting or ending the place, such as a weekly review and its week. */
  readonly source?: string;
  /** The model the sender runs as, recorded beside its name. */
  readonly model?: string;
}

/**
 * Changes queue membership, with the note and any reopen in the same write.
 * A change that names a source acts only on that source's own place: it
 * cannot replace or end a place that a person set, or that another plan or
 * another revision of the plan set. A change that names none, such as a
 * person's, replaces or ends any place.
 */
export async function setTaskNext(
  context: WriteContext,
  namedArea: string,
  taskId: string,
  next: NextChange,
  retryRequest?: RetryRequest,
): Promise<WriteResult> {
  const project = await namedAreaOf(context, namedArea, 'write');
  const task = await taskOf(context, project, taskId);
  const retry = await retryOf(context.principal, retryRequest);
  const replay = await recorded(context, project, retry);
  if (replay !== null) return replay;
  const actor = actorOf(context.principal, next.model);
  return changing(context, project, task, actor, retry, async (current) => {
    const now = context.now();
    const source = next.source ?? null;
    const queued = current.labels.includes(NEXT_LABEL);
    const place = queued ? nextPlacementOf(current) : null;
    // Another's place: a person's, one added by label, or another source's.
    const othersPlace = queued && source !== null && place?.source !== source;
    if (next.queued) {
      if (!canQueueNext(current)) throw new Refused('state', 'Only tasks for agents can be added to Next.');
      if (current.status === 'in_progress') throw new Refused('state', 'This task is already in progress.');
      if (next.reopen !== (current.status === 'closed'))
        throw new Refused(
          'state',
          next.reopen ? 'Refresh the task before adding it to Next.' : 'Reopen this task to add it to Next.',
        );
      if (next.until !== undefined && next.until <= now)
        throw new Refused('invalid', 'invalid arguments: until (a time after now)', undefined, 'until');
      if (othersPlace) {
        const detail = `${placeSetter(place)} put ${current.id} in Next; that place stays as it is.`;
        throw new Refused('state', `refused: source: ${detail}`, detail, 'source');
      }
    } else if (othersPlace) {
      const detail = `${placeSetter(place)} put ${current.id} in Next; only a change from that source, or one that names no source, takes it out.`;
      throw new Refused('state', `refused: source: ${detail}`, detail, 'source');
    }
    const edit: TaskChange = next.queued
      ? { addLabels: [NEXT_LABEL], ...(next.reopen ? { status: 'open', assignee: null, defer: null } : {}) }
      : { removeLabels: [NEXT_LABEL] };
    const planned = planChange(context, current, edit, actor);
    const placed: NextPlacement = { until: next.until ?? null, source, by: actor.name, at: now };
    // A place with no end and no source needs no record, unless it replaces one that had them.
    const write: TaskWrite | null =
      next.queued && (placed.until !== null || placed.source !== null || place !== null)
        ? {
            expectedVersion: current.version,
            ...planned,
            metadata: { ...planned?.metadata, [NEXT_METADATA]: placed as unknown as Json },
          }
        : planned;
    const { note } = next;
    if (note === undefined) return write;
    await engineChecked(async () => keepOpenWorkInTasks('comment', note));
    return { expectedVersion: current.version, ...write, comment: note };
  });
}

/** Who set a place in Next, for a refusal: its source, a person, or someone who added the label. */
function placeSetter(place: NextPlacement | null): string {
  if (place === null) return 'Someone else';
  return place.source ?? place.by;
}

// ─── Moving tasks ─────────────────────────────────────────────────────────────

/** Where a move puts tasks: in a project, under a task of it or under none. */
export interface TaskMove {
  /** The tasks to move, each once, in the order the answer lists them. */
  readonly tasks: readonly string[];
  /** The project they go to, by projectId, key or prefix; left out, the parent's. */
  readonly project?: string;
  /** The task they go under; null or left out, none. */
  readonly parent?: string | null;
  /** Moves every task under each one named with it, keeping its parent. */
  readonly withChildren?: boolean;
}

export interface MovedTasks {
  readonly result: MoveResult;
  /** For each task that came from another project, the keys of the values it
   * kept that this project defines with another type or options, or not at all. */
  readonly fieldsKept: Readonly<Record<string, readonly string[]>>;
}

/** The project a move goes to, which must take new tasks; a name no project here has is refused as another workspace's. */
async function destinationOf(context: WriteContext, move: TaskMove): Promise<Area> {
  const parent = move.parent ?? null;
  const parentProject = parent === null ? null : await areaOfTask(context, parent);
  if (move.project === undefined && parentProject === null)
    throw new Refused(
      'invalid',
      'invalid arguments: project (required unless parent names the task they go under)',
      'Name the project the tasks go to, or the task they go under.',
    );
  let project: Area;
  try {
    project = await namedAreaOf(context, move.project ?? parentProject!.id, 'write');
  } catch (error) {
    if (!(error instanceof Refused) || error.kind !== 'not_found') throw error;
    throw new Refused(
      'not_found',
      `${error.message} A task moves only between projects of its own workspace; to put work in another workspace, file it there.`,
      `${error.detail}. A task moves only between projects of its own workspace.`,
    );
  }
  if (parentProject !== null && parentProject.id !== project.id)
    throw new Refused(
      'invalid',
      `invalid arguments: parent (${parent} is in ${areaNamed(parentProject)}, not in ${areaNamed(project)}, where the tasks go)`,
      `${parent} is in ${parentProject.name}, not in ${project.name}.`,
    );
  if (project.disabledAt !== null)
    throw refused(
      `refused: ${areaNamed(project)} is disabled, so it takes no new tasks; its tasks stay readable. ` +
        "A workspace owner enables it again on the web app's Settings page, under Projects.",
      `${project.name} is disabled, so it takes no new tasks. An owner can enable it in Settings.`,
    );
  if (parent !== null) await tasksIn(context, project, [parent]);
  return project;
}

/**
 * The placements of a move as the tasks stand now: each task named under the
 * parent, and with `withChildren` every task under one that leaves its
 * project, under its own parent. A task leaving its project with tasks under
 * it, without `withChildren`, is refused.
 */
async function placementsOf(context: WriteContext, project: Area, move: TaskMove): Promise<TaskPlacement[]> {
  const owners = new Map<string, { readonly project: Area; readonly ids: string[] }>();
  for (const id of move.tasks) {
    const owner = await namedAreaOf(context, (await areaOfTask(context, id)).id, 'write');
    const group = owners.get(owner.id) ?? { project: owner, ids: [] };
    group.ids.push(id);
    owners.set(owner.id, group);
  }
  const found = new Map<string, Task>();
  for (const { project: owner, ids } of owners.values()) {
    for (const task of await context.engine.getTasks(owner.id, ids)) found.set(task.id, task);
    for (const id of ids) if (!found.has(id)) await taskOf(context, owner, id);
  }
  const parent = move.parent ?? null;
  const placements: TaskPlacement[] = move.tasks.map((id) => ({
    taskId: id,
    expectedVersion: found.get(id)!.version,
    parentId: parent,
  }));
  const placed = new Set(move.tasks);
  const leaving: Task[] = [];
  for (const id of move.tasks) {
    const task = found.get(id)!;
    if (task.areaId === project.id) continue;
    leaving.push(task);
    const under = await context.engine.listUnder(task.areaId, [task.id], TASK_LIMITS.move + 1);
    if (under.length > 0 && move.withChildren !== true) {
      const named = listed(under.slice(0, 3).map((child) => child.id));
      throw new Refused(
        'invalid',
        `invalid arguments: with_children (${task.id} has tasks under it, such as ${named}, which move to another project only with it; pass with_children: true)`,
        `${task.id} has tasks under it, such as ${named}; they move to another project only with it.`,
      );
    }
    for (const child of under) {
      leaving.push(child);
      if (placed.has(child.id)) continue;
      placed.add(child.id);
      placements.push({ taskId: child.id, expectedVersion: child.version, parentId: child.parentId });
    }
  }
  // An open approval or request to do steps moves with the task waiting on it, when every task waiting on it moves:
  // a person answers it beside the task it holds back, and an answer reaches the tasks it holds.
  for (const task of leaving) {
    const blockers = task.dependencies.filter((link) => link.type === 'blocks' && link.status !== 'closed');
    const gates = (
      await context.engine.getTasks(
        task.areaId,
        blockers.map((link) => link.taskId),
      )
    ).filter((gate) => gate.type === 'gate' && !placed.has(gate.id));
    for (const gate of gates) {
      const waiting = gate.dependents.filter((link) => link.type === 'blocks').map((link) => link.taskId);
      if (!waiting.every((id) => placed.has(id))) continue;
      placed.add(gate.id);
      placements.push({ taskId: gate.id, expectedVersion: gate.version, parentId: null });
    }
  }
  if (placements.length > TASK_LIMITS.move)
    throw new Refused(
      'invalid',
      `invalid arguments: tasks (one move places at most ${TASK_LIMITS.move} tasks, counting the tasks under them, and this one places more; split it into smaller calls)`,
      `One move takes at most ${TASK_LIMITS.move} tasks, counting the tasks under them.`,
    );
  return placements;
}

/** The tasks a move names, as it left them, in the order named: each by the id it moved to, if it moved. */
export function namedAfter(ids: readonly string[], result: MoveResult): Task[] {
  const now = new Map(result.moved.map(({ from, to }) => [from, to]));
  return ids.flatMap((id) => result.tasks.filter((task) => task.id === (now.get(id) ?? id)));
}

/** The field values the tasks that came from another project kept that their project does not take as they are. */
async function fieldsKeptOf(context: WriteContext, result: MoveResult): Promise<Record<string, readonly string[]>> {
  const arrived = new Set(result.moved.map((moved) => moved.to));
  const kept: Record<string, string[]> = {};
  const defined = new Map<string, readonly CustomField[]>();
  for (const task of result.tasks) {
    if (!arrived.has(task.id)) continue;
    if (!defined.has(task.areaId)) defined.set(task.areaId, await context.engine.listFields(task.areaId));
    const fields = defined.get(task.areaId)!;
    const keys = Object.entries(task.fields).flatMap(([key, value]) => {
      try {
        fieldValues(fields, { [key]: value }, false);
        return [];
      } catch {
        return [key];
      }
    });
    if (keys.length > 0) kept[task.id] = keys;
  }
  return kept;
}

/**
 * Moves tasks to a project, under a task of it or under none, in one engine
 * call: every task moves or none does. A task from another project takes a
 * new id there, and keeps its field values whether or not the project defines
 * them. A move that leaves every task where it is changes nothing.
 */
export async function moveTasks(
  context: WriteContext,
  move: TaskMove,
  model: string | undefined,
  retryRequest?: RetryRequest,
): Promise<MovedTasks> {
  const retry = await retryOf(context.principal, retryRequest);
  const finished = async (found: MoveResult): Promise<MovedTasks> => {
    // A replay reads the tasks where they are now, which may be a project the sender cannot reach.
    const reached = new Set(reachable(context.principal, await context.engine.listAreas()).map((one) => one.prefix));
    const seen = (id: string) => reached.has(id.slice(0, id.indexOf('-')));
    const result: MoveResult = {
      ...found,
      tasks: found.tasks.filter((task) => seen(task.id)),
      moved: found.moved.filter((moved) => seen(moved.to)),
      ...(found.epics === undefined ? {} : { epics: found.epics.filter((epic) => seen(epic.id)) }),
    };
    return { result, fieldsKept: await fieldsKeptOf(context, result) };
  };
  // A move answered before answers again, whatever has changed since about where it went.
  if (retry !== undefined) {
    let replay: MoveResult | null;
    try {
      replay = await context.engine.recordedMove(retry);
    } catch (error) {
      throw fromEngine(error);
    }
    if (replay !== null) return finished(replay);
  }
  const project = await destinationOf(context, move);
  const actor = actorOf(context.principal, model);
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    const placements = await placementsOf(context, project, move);
    try {
      return finished(await context.engine.moveTasks(project.id, placements, actor, retry));
    } catch (error) {
      if (error instanceof TaskRefused && error.refusal === 'version_conflict') continue;
      const parent = move.parent ?? null;
      throw fromEngine(error, {
        keyed: retry !== undefined,
        loop:
          parent === null
            ? undefined
            : refused(
                `refused: ${parent} is one of the tasks moved or under one of them, so they cannot go under it.`,
                `${parent} is one of the tasks moved or under one of them.`,
              ),
      });
    }
  }
  throw unavailable(retry !== undefined);
}

// ─── Closing a task ───────────────────────────────────────────────────────────

export interface TaskClosing {
  /** The evidence: a commit or a link, or why nothing shipped. */
  readonly reason: string;
  /** done when left out. */
  readonly resolution?: TaskResolution;
  /** With duplicate: the task this one duplicates, in the same project. */
  readonly duplicateOf?: string;
  /** What shipped, with done: either starts the task's delivery at built,
   * except on a decision or an approval. One left out comes from the task's
   * work details, unless the close names only a link (closeProof). */
  readonly commit?: string;
  /** False when the commit is only on the sender's machine: the delivery then starts at committed. */
  readonly pushed?: false;
  readonly pullRequest?: string;
  /** With done: a URL that shows work no commit or pull request shows. */
  readonly link?: string;
  /** The test run that shows the close. */
  readonly test?: TaskTestResult;
  /** What verifies each outstanding criterion, in the order it appears on the task. */
  readonly checks?: readonly AcceptanceCheck[];
  /** The assignment the sender saw (Task.assignment): the close is refused once it has ended. */
  readonly assignment?: number;
}

/** A new task's close as done, its evidence and proof, as the engine takes them (closeProof). */
function closeOf(closing: NonNullable<NewTask['done']>, type: TaskType) {
  return { reason: closing.reason, ...closeProof(closing, type, {}) };
}

/** The proof a task closed as done without any is told it takes. */
export function proofWarning(taskId: string, takes: string): string {
  return `${taskId} is done without proof; ${takes} takes commit, pr or link, a URL that shows the work.`;
}

export function revisedAcceptance(
  task: Task,
  acceptance: string | undefined,
  checks?: readonly AcceptanceCheck[],
  prefix = '',
) {
  if (acceptance === undefined || acceptance === task.acceptance)
    return checks?.length ? checkedAcceptance(task.id, [], checks, 'revision') : undefined;
  return checkedAcceptance(
    task.id,
    changedOutstandingCriteria(task.acceptance, acceptance),
    checks,
    'revision',
    prefix,
  );
}

/** The evidence comment shares the write, so changing the criteria forces the check to run again. */
function checkedAcceptance(
  id: string,
  criteria: readonly { readonly number: number; readonly text: string }[],
  checks: readonly AcceptanceCheck[] = [],
  use: 'close' | 'revision' = 'close',
  prefix = '',
): string | undefined {
  const revision = use === 'revision';
  if (criteria.length === 0) {
    if (checks.length === 0) return undefined;
    const issue = revision
      ? 'does not change any unchecked acceptance criteria'
      : 'has no unchecked acceptance criteria';
    throw refused(`refused: ${id} ${issue}. Leave out checks.`, `${id} ${issue}. Leave out checks.`);
  }
  if (checks.length !== criteria.length || criteria.some(({ text }, index) => text !== checks[index]!.criterion)) {
    if (revision) {
      const shown = criteria
        .slice(0, 3)
        .map(({ number, text }) => `${number}. ${text.length > 72 ? text.slice(0, 71) + '…' : text}`);
      if (shown.length < criteria.length) shown.push(`${criteria.length - shown.length} more`);
      const message = `Revising ${id} changes unchecked acceptance: ${listed(shown)}. Send checks in the old order with the exact criterion text and its evidence, or keep it unchecked.`;
      throw refused(`refused: ${message}`, message);
    }
    throw refused(
      `refused: ${id} needs evidence for every unchecked acceptance criterion. Read its current acceptance and ` +
        'close it on its own with one {criterion, evidence} entry in checks per unchecked criterion, in order. ' +
        'Use the criterion text without its list marker or checkbox. Keep the task open if a criterion still needs work.',
      `${id} needs evidence for every unchecked acceptance criterion, in its current order.`,
    );
  }
  const details = (showText: boolean) =>
    criteria
      .map(({ number, text }, index) => {
        const { evidence } = checks[index]!;
        const quoted = evidence
          .split(/\r\n?|\n/u)
          .map((line) => `> ${line}`)
          .join('\n');
        return `Criterion ${number}${showText ? `: ${text}` : ''}\n${quoted}`;
      })
      .join('\n\n');
  const label = prefix + (revision ? 'Revised acceptance criteria' : 'Reported acceptance evidence');
  const full = `${label}\n\n${details(true)}`;
  if (full.length <= TASK_LIMITS.comment) return full;
  const brief = `${label} by number ${revision ? 'before the edit' : 'at close'}\n\n${details(false)}`;
  if (brief.length <= TASK_LIMITS.comment) return brief;
  throw refused(
    `refused: acceptance evidence has more than ${TASK_LIMITS.comment} characters once formatted. Shorten the evidence or cite links to the detailed results.`,
    'Shorten the acceptance evidence or cite links to the detailed results.',
  );
}

/** Closes a task, keeping its card as it shipped when it closes as done, and
 * linking a duplicate to the task it duplicates. */
export async function closeTask(
  context: WriteContext,
  namedArea: string,
  taskId: string,
  closing: TaskClosing,
  model: string | undefined,
  retryRequest?: RetryRequest,
): Promise<Written> {
  const project = await namedAreaOf(context, namedArea, 'write');
  const task = await taskOf(context, project, taskId);
  const retry = await retryOf(context.principal, retryRequest);
  const replay = await recorded(context, project, retry);
  if (replay !== null) return { project, result: replay };
  const duplicateOf = closing.duplicateOf;
  if (duplicateOf !== undefined) await tasksIn(context, project, [duplicateOf]);
  const actor = actorOf(context.principal, model);
  const result = await changing(context, project, task, actor, retry, async (current) => {
    const id = current.id;
    const ended = endedAssignment(current, closing.assignment);
    if (ended !== null) throw ended;
    if (isDecision(current)) throw decisionRefusal(id);
    // An epic Ntasks closed when its last task closed takes this close, with its reason and proof, in place of Ntasks's.
    if (current.status === 'closed' && !closedByNtasks(current)) throw closedRefusal(id);
    if (current.assignee !== null && current.assignee !== actor.name) {
      const holder = current.assignee;
      throw refused(
        `refused: ${id} is held by ${holder}, and only its holder closes it. ` +
          `Reach ${holder} with comment_on_task, or ask a person to close it in the web app.`,
        `${id} is held by ${holder}, and only its holder closes it.`,
      );
    }
    const gates = await openGates(context, project, current);
    if (gates.some((gate) => !mayReachArea(context.principal, gate.areaId)))
      throw refused(
        `refused: ${id} still waits on a request you cannot read.`,
        `${id} still waits on a request you cannot read.`,
      );
    if (gates.length > 0 && gates.every((gate) => gate.steps !== null)) {
      const named = listed(gates.map((gate) => gate.id));
      throw refused(
        `refused: ${id} waits on ${named}, steps a person is asked to do, which are still open. ${id} is ready again once they tick the last step; record their report that they did them with reconcile_task action owner_performed.`,
        `${id} waits on ${named}. Tick each step first.`,
      );
    }
    if (gates.length > 0) {
      const named = listed(gates.map((gate) => gate.id));
      throw refused(
        gates.every((gate) => gate.awaitType === 'human')
          ? `refused: ${id} waits on approval ${named}, which is still open. Use reconcile_task on the gate with the owner’s scoped answer, or action declined with their refusal; then close ${id} with implementation evidence. A declined action must not happen.`
          : `refused: ${id} waits on gate ${named}, which is still open. Close ${id} after it resolves.`,
        `${id} waits on approval ${named}. Approve it first.`,
      );
    }
    const children = await context.engine.openDescendantIds(project.id, id, TASK_LIMITS.page);
    if (children.length > 0) {
      const named = listed(children);
      throw refused(
        `refused: ${id} has open children: ${named}. Close them first, or give them another parent with update_task.`,
        `${id} has open tasks under it: ${named}.`,
      );
    }
    const resolution = closing.resolution ?? 'done';
    // Older clients stored Project outcomes in the backing epic's acceptance text.
    const projectBrief =
      current.type === 'epic' &&
      current.parentId === null &&
      current.acceptance &&
      closing.checks === undefined &&
      (await context.engine.taskDetail(project.id, id))?.planning?.project?.id === id;
    if (resolution === 'done' && (closing.test?.result === 'failed' || (closing.test?.failed ?? 0) > 0)) {
      const message =
        'A failed test cannot support completion. Record it in a progress comment and check the affected work before closing.';
      throw refused('refused: ' + message, message);
    }
    const plan = verificationOf(current);
    let checks = closing.checks;
    if (plan && resolution === 'done') {
      const missing = nextCheck(plan, criteriaOf(current.acceptance));
      if (missing) throw refused('refused: ' + missing, missing);
      // A connected runner supplies its own evidence. Older clients still send all criteria.
      const items = outstandingCriteria(current.acceptance);
      if (!checks || checks.length !== items.length) {
        const ordinary = items.filter((c) => !plan.required.includes(c.number));
        if ((checks?.length ?? 0) !== ordinary.length)
          throw refused(
            'refused: Send evidence for the remaining items only.',
            'Send evidence for the remaining items only.',
          );
        let index = 0;
        checks = items.map((c) =>
          plan.required.includes(c.number)
            ? { criterion: c.text, evidence: 'See independent check ' + c.number + '.' }
            : checks![index++]!,
        );
      }
    }
    const comment =
      resolution === 'done' && !projectBrief
        ? checkedAcceptance(current.id, outstandingCriteria(current.acceptance), checks)
        : undefined;
    const acceptance = comment === undefined ? current.acceptance : verifiedChecklist(current.acceptance);
    const shipped = resolution === 'done' ? shippedCard(current.metadata, closing.reason, context.now()) : null;
    const linked =
      duplicateOf !== undefined &&
      [...current.dependencies, ...current.dependents].some((link) => link.taskId === duplicateOf);
    return {
      expectedVersion: current.version,
      close: {
        reason: closing.reason,
        resolution,
        ...(duplicateOf === undefined ? {} : { duplicateOf }),
        ...(resolution === 'done'
          ? closeProof(
              closing,
              current.type,
              plan
                ? {
                    ...current.work,
                    ...(plan.commit ? { commit: plan.commit } : {}),
                    ...(plan.pr ? { pr: plan.pr } : {}),
                  }
                : current.work,
            )
          : {}),
        ...(closing.test === undefined ? {} : { test: closing.test }),
      },
      ...(comment === undefined ? {} : { comment }),
      ...(acceptance === current.acceptance ? {} : { set: { acceptance } }),
      ...(shipped === null ? {} : { metadata: { [NOTICEOS_METADATA.cardShipped]: shipped } }),
      // The two are linked as related, so either task's page reaches the other.
      ...(duplicateOf === undefined || linked ? {} : { addLinks: [{ taskId: duplicateOf, type: 'related' as const }] }),
    };
  });
  return { project, result };
}

/** What a merge did to the tasks in progress whose work named its pull request. */
export interface MergeCloses {
  readonly closed: readonly { readonly id: string }[];
  /** Each task the merge left in progress, and why. */
  readonly kept: readonly { readonly id: string; readonly why: string }[];
}

const MERGE_NEEDS_ACCEPTANCE = 'its acceptance criteria still need to be verified';
const MERGE_NEEDS_SCOPE = 'its open discoveries still need a parent or the independent label';

/** Why no merge ever closes this task, whatever its pull request, or null when one may. */
export function neverClosedByMerge(task: Pick<Task, 'type' | 'labels'>): string | null {
  if (task.type === 'epic') return 'its pull request does not close an epic';
  if (isDecision(task)) return "it is a person's request, which only their answer closes";
  if (task.labels.includes(KEEP_OPEN)) return `it is labelled ${KEEP_OPEN}, so its holder closes it`;
  return null;
}

/** Why a merge of `pullRequest` leaves this task as it is, or null when it closes it. */
async function keptByMerge(
  context: WriteContext,
  project: Area,
  task: Task,
  pullRequest: string,
): Promise<string | null> {
  const named = task.work.pr === undefined ? null : pullRequestUrl(task.work.pr);
  if (task.status !== 'in_progress' || named !== pullRequest)
    return 'it is no longer in progress with its work naming this pull request';
  const never = neverClosedByMerge(task);
  if (never !== null) return never;
  if (verificationOf(task) || hasOutstandingAcceptance(task.acceptance)) return MERGE_NEEDS_ACCEPTANCE;
  if (
    task.dependents.some((edge) => edge.type === 'discovered-from') &&
    (await context.engine.unclassifiedDiscoveryIds(project.id, task.id, 1)).length
  )
    return MERGE_NEEDS_SCOPE;
  const gates = await openGates(context, project, task);
  if (gates.some((gate) => !mayReachArea(context.principal, gate.areaId)))
    return 'it still waits on a request you cannot read';
  if (gates.length > 0) return `it waits on ${listed(gates.map((gate) => gate.id))}, still open`;
  const children = await context.engine.listBoard(project.id, { statuses: OPEN_STATUSES, parentId: task.id });
  if (children.length > 0) return `it has open tasks under it: ${listed(children.map((child) => child.id))}`;
  return null;
}

/** The comment a merge's close adds, which keeps what the holder left, since the close clears its work details. */
function leftByHolder(task: Task, pullRequest: string): string {
  const details = WORK_DETAILS.flatMap((detail) =>
    detail === 'pr' || task.work[detail] === undefined ? [] : [`- ${detail}: ${task.work[detail]}`],
  );
  return [
    `GitHub reported that ${pullRequest} merged, so the merge closed this task rather than its holder, ` +
      `${task.assignee ?? 'nobody'}. Reopen it if work remains. Its work in hand recorded:`,
    ...(task.assigneeFor === null ? [] : [`- for: ${task.assigneeFor}`]),
    ...(details.length > 0 ? details : ['- nothing besides the pull request']),
  ].join('\n');
}

/**
 * Closes as done each task in progress whose work names a pull request a
 * merged signal names (STATE-18), with that pull request and the merge
 * commit as its proof, recording the sender as its closer. Only GitHub's
 * own word calls it: the receiver, once the Worker checked that GitHub sent
 * the delivery (github.ts), and the task store's check, which asks GitHub as
 * the workspace's app (github-check.ts). Each task changes in its own write,
 * so conflicts on one task do not prevent the rest from changing. A task
 * with outstanding acceptance keeps its work in hand and records the merge
 * in a comment.
 */
export async function closeMerged(
  context: WriteContext,
  signal: DeliverySignal,
  pullRequestHead?: string,
): Promise<MergeCloses & { readonly observed: boolean }> {
  if (signal.stage !== 'merged' || signal.pullRequests.length === 0) return { closed: [], kept: [], observed: false };
  const merged = new Set(signal.pullRequests);
  // As a delivery records it, only a signal that names one commit names the merge commit.
  const mergeCommit = signal.commits.length === 1 ? signal.commits[0] : undefined;
  const projects = new Map<string, Area>(
    (await context.engine.listAreas())
      .filter((project) => mayReachArea(context.principal, project.id, 'write'))
      .map((project) => [project.id, project]),
  );
  if (projects.size === 0) return { closed: [], kept: [], observed: false };
  const inProgress = await context.engine.listBoard(null, { statuses: ['in_progress'], withoutExternalLinks: true });
  const actor = actorOf(context.principal, undefined);
  const closed: { id: string }[] = [];
  const kept: { id: string; why: string }[] = [];
  let observed = false;
  for (const task of inProgress) {
    const project = projects.get(task.areaId);
    const pullRequest = task.work.pr === undefined ? null : pullRequestUrl(task.work.pr);
    if (project === undefined || pullRequest === null || !merged.has(pullRequest)) continue;
    if (mergeCommit === undefined) {
      kept.push({ id: task.id, why: 'GitHub named no merge commit, which a close by a merge records as its proof' });
      continue;
    }
    const reason =
      `Closed by the merge of ${pullRequest} as ${mergeCommit.slice(0, 7)}, which GitHub reported; ` +
      "the task's work named that pull request.";
    const now = Date.parse(context.now());
    const reportedAt = Date.parse(signal.at ?? '');
    const at = new Date(Number.isFinite(reportedAt) ? Math.min(now, reportedAt) : now).toISOString();
    const head = pullRequestHead?.toLowerCase();
    const observation = {
      pullRequest,
      commit: mergeCommit,
      at,
      ...(head !== undefined && COMMIT_SHA.test(head) ? { headCommit: head } : {}),
    };
    const evidence = `GitHub reported that ${pullRequest} merged as ${mergeCommit}. `;
    const outcome: { why: string | null } = { why: null };
    try {
      await changing(context, project, task, actor, undefined, async (current) => {
        outcome.why = await keptByMerge(context, project, current, pullRequest);
        if (outcome.why === MERGE_NEEDS_ACCEPTANCE || outcome.why === MERGE_NEEDS_SCOPE) {
          return {
            expectedVersion: current.version,
            comment:
              evidence +
              (outcome.why === MERGE_NEEDS_SCOPE
                ? 'The task remains open because its discoveries need a parent or the independent label.'
                : 'Check all outstanding acceptance criteria and record the evidence before closing this task.'),
            githubMerge: observation,
          };
        }
        if (outcome.why !== null) return null;
        const shipped = shippedCard(current.metadata, reason, context.now());
        return {
          expectedVersion: current.version,
          close: {
            reason,
            resolution: 'done',
            ...closeProof({ pullRequest, commit: mergeCommit }, current.type, current.work),
          },
          comment: leftByHolder(current, pullRequest),
          ...(shipped === null ? {} : { metadata: { [NOTICEOS_METADATA.cardShipped]: shipped } }),
        };
      });
      if (outcome.why === MERGE_NEEDS_ACCEPTANCE || outcome.why === MERGE_NEEDS_SCOPE) observed = true;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      outcome.why = error.detail;
    }
    if (outcome.why === null) closed.push({ id: task.id });
    else kept.push({ id: task.id, why: outcome.why });
  }
  return { closed, kept, observed };
}

/** Records a trusted deployment on open tasks whose saved merge it shipped.
 * Closed tasks advance through reportDelivery. */
export async function deployOpenGitHubMerges(
  context: WriteContext & { readonly engine: StoreEngine },
  signal: DeliverySignal,
  options: DeliveryOptions | undefined,
): Promise<{ readonly recorded: number; readonly turnedOn: readonly AreaId[] }> {
  const { engine } = context;
  const turnedOn: AreaId[] = [];
  let recorded = 0;
  if (signal.stage !== 'live' || signal.repository === undefined || signal.commits.length === 0)
    return { recorded, turnedOn };
  const projects = new Map(
    (await engine.listAreas())
      .filter(
        (project) =>
          mayReachArea(context.principal, project.id, 'write') &&
          (project.deploys ||
            (options?.turnOnDeploys !== undefined && !options.turnOnDeploys.except.includes(project.id))),
      )
      .map((project) => [project.id, project]),
  );
  if (projects.size === 0) return { recorded, turnedOn };

  const areaIds = [...projects.keys()];
  const now = context.now();
  const deployedAt = signal.at && signal.at < now ? signal.at : now;
  const actor = actorOf(context.principal, undefined);
  let after = 0;
  while (true) {
    const page = await engine.openGitHubMerges(areaIds, signal.repository, signal.commits, after);
    for (const { seq, taskId, areaId, merge } of page) {
      after = seq;
      if (deployedAt < merge.at || (signal.mergedBy !== undefined && signal.mergedBy < merge.at)) continue;
      const current = await engine.getTask(areaId, taskId);
      if (current === null || current.status === 'closed') continue;
      let project = projects.get(areaId)!;
      if (!project.deploys) {
        project = await engine.updateArea(areaId, { deploys: true });
        projects.set(areaId, project);
        turnedOn.push(areaId);
      }
      const result = await changing(context, project, current, actor, undefined, async (latest) =>
        latest.status === 'closed'
          ? null
          : {
              expectedVersion: latest.version,
              comment: `GitHub reported that ${merge.commit} deployed while this task was waiting for acceptance.`,
              githubMerge: { ...merge, deployedAt },
            },
      );
      if (!result.replayed && result.comment !== undefined) recorded += 1;
    }
    if (page.length < TASK_LIMITS.page) return { recorded, turnedOn };
  }
}

/**
 * The tasks that waited on these, just closed, through a blocks link and are
 * now ready, each once, most urgent first. A blocks link stays in its
 * project, so each closed task's waiting tasks are read in its own project.
 */
export async function unblockedBy(
  { engine }: Reader,
  closed: readonly Task[],
): Promise<{ readonly id: string; readonly title: string }[]> {
  const done = new Set(closed.map((task) => task.id));
  const waiting = new Map<AreaId, Set<string>>();
  for (const task of closed) {
    for (const link of task.dependents) {
      if (link.type !== 'blocks' || link.status === 'closed' || done.has(link.taskId)) continue;
      const ids = waiting.get(task.areaId) ?? new Set<string>();
      ids.add(link.taskId);
      waiting.set(task.areaId, ids);
    }
  }
  // One read holds at most a page of ids.
  const reads = [...waiting].flatMap(([areaId, ids]) => {
    const all = [...ids];
    return Array.from({ length: Math.ceil(all.length / TASK_LIMITS.page) }, (_, page) =>
      engine.getTasks(areaId, all.slice(page * TASK_LIMITS.page, (page + 1) * TASK_LIMITS.page)),
    );
  });
  const read = await Promise.all(reads);
  return read
    .flat()
    .filter((task) => task.ready)
    .map((task) => ({ id: task.id, title: task.title }));
}

// ─── Comments, links and approvals ────────────────────────────────────────────

/** The refusal a comment that records work details meets when the sender does not hold the open task. */
function notHolding(task: Task, actor: Actor): Refused | null {
  const id = task.id;
  if (task.status === 'closed')
    return refused(
      `refused: ${id} is closed, so it has no work in hand to record. Send the comment without for and the work details.`,
      `${id} is closed.`,
    );
  if (task.assignee === null)
    return refused(
      `refused: nobody holds ${id}, so it has no work in hand to record. Send the comment without for and the work details to add your words to it, or claim it with claim_task first if you are taking on its work.`,
      `Nobody holds ${id}.`,
    );
  if (task.assignee !== actor.name)
    return refused(
      `refused: ${id} is held by ${task.assignee}, and only its holder records its work. Send the comment without for and the work details.`,
      `${id} is held by ${task.assignee}, and only its holder records its work.`,
    );
  return null;
}

/** The refusal a report from outside the hold in effect meets when it carries work details or a test run. */
function reportOutsideHold(task: Task): Refused {
  const holder = task.assignee ?? 'nobody';
  const session = task.work.session === undefined ? '' : ` in session ${task.work.session}`;
  return refused(
    `refused: this report comes from outside the current assignment of ${task.id}: ${holder} holds it under assignment ${task.assignment ?? 'unrecorded'}${session}. ` +
      'Its work details and test results belong to that assignment, so a late report never becomes its evidence. ' +
      'Send the words alone to keep them as a comment, or read get_task and continue from its handoff.',
    `This report comes from an earlier assignment or another session of ${task.id}. Nothing changed.`,
  );
}

/**
 * Adds a comment. With `update`, the holder also records its helper and work
 * details, in the same change. A comment from outside the hold in effect
 * (outsideHold) keeps only its words, recorded through the helper and session
 * it names, and work details or a test run with it are refused. A comment by
 * the holder that answers the task's pause request (pauseAnswerOf) records
 * the reply in the same change.
 */
export async function commentOnTask(
  context: WriteContext,
  namedArea: string,
  taskId: string,
  text: string,
  retryRequest?: RetryRequest,
  update?: WorkArgs,
  model?: string,
  pins?: CommentPins,
  test?: TaskTestResult,
  assignment?: number,
): Promise<{
  readonly project: Area;
  readonly comment: TaskComment;
  readonly replayed: boolean;
  /** The comment came from outside the hold in effect and was kept as words alone. */
  readonly outsideHold: boolean;
}> {
  const project = await namedAreaOf(context, namedArea, 'write');
  const task = await taskOf(context, project, taskId);
  const retry = await retryOf(context.principal, retryRequest);
  const actor = actorOf(context.principal, model);
  const named = { assignment, assigneeFor: update?.assigneeFor, session: update?.work?.session };
  const answering = (current: Task) => {
    const request = pauseRequestOf(current);
    if (request === null || current.assignee !== actor.name || outsideHold(current, actor, named)) return null;
    const answer = pauseAnswerOf(text, request.code);
    return answer === null ? null : { request, answer };
  };
  if (update !== undefined || assignment !== undefined || answering(task) !== null) {
    const replay = await recorded(context, project, retry);
    if (replay?.comment !== undefined)
      return { project, comment: replay.comment, replayed: true, outsideHold: outsideHold(task, actor, named) };
    // A stored owner answer or GitHub handover can repeat historical text. Check the submitted comment here.
    await engineChecked(async () => keepOpenWorkInTasks('comment', text));
    const kept = { outside: false };
    const result = await changing(context, project, task, actor, retry, async (current) => {
      kept.outside = outsideHold(current, actor, named);
      const said = { comment: text, ...(pins === undefined ? {} : { pins }) };
      if (kept.outside) {
        if (test !== undefined || Object.keys(update?.work ?? {}).some((detail) => detail !== 'session'))
          throw reportOutsideHold(current);
        return {
          expectedVersion: current.version,
          ...said,
          commentThrough: { actorFor: update?.assigneeFor ?? null, session: update?.work?.session ?? null },
        };
      }
      if (update !== undefined) {
        const refusal = notHolding(current, actor);
        if (refusal !== null) throw refusal;
      }
      const reply = answering(current);
      const holds = current.assignee === actor.name;
      // Details that change nothing leave the version as a plain comment does.
      return {
        expectedVersion: current.version,
        ...said,
        ...(update === undefined
          ? {
              commentThrough: {
                actorFor: holds ? current.assigneeFor : null,
                session: holds ? (current.work.session ?? null) : null,
              },
            }
          : { set: update }),
        ...(test === undefined ? {} : { test }),
        ...(reply === null
          ? {}
          : {
              metadata: {
                [PAUSE_METADATA]: {
                  ...reply.request,
                  reply: {
                    state: reply.answer.state,
                    by: actor.name,
                    session: update?.work?.session ?? current.work.session ?? null,
                    at: context.now(),
                    note: reply.answer.note,
                  },
                },
              },
            }),
      };
    });
    if (result.comment === undefined) throw unavailable(retry !== undefined);
    return { project, comment: result.comment, replayed: result.replayed, outsideHold: kept.outside };
  }
  try {
    const { comment, replayed } = await context.engine.addComment(project.id, taskId, text, actor, retry, pins, test);
    return { project, comment, replayed, outsideHold: false };
  } catch (error) {
    throw fromEngine(error);
  }
}

/** The link a pair of tasks has, read from one of them: its own onto the
 * other, or the other's onto it. A pair holds one link. */
function pairLinks(task: Task, other: string) {
  return {
    own: task.dependencies.find((link) => link.taskId === other),
    theirs: task.dependents.find((link) => link.taskId === other),
  };
}

/**
 * Sets the one link between two tasks: `taskId` links to `to` as `type`, read
 * as get_task lists it among the task's dependencies (blocks: the task waits
 * on `to`). A link the pair has already, either way round, is replaced in the
 * same write; with `type` null the pair's link is removed. Asking again
 * changes nothing. A link to or from a person's decision changes only when
 * the person decides; a new one may be added.
 */
export async function linkTasks(
  context: WriteContext,
  namedArea: string,
  taskId: string,
  to: string,
  type: DependencyType | null,
  model?: string,
): Promise<{
  readonly replaced: { readonly task: string; readonly to: string; readonly type: DependencyType } | null;
}> {
  const project = await namedAreaOf(context, namedArea, 'write');
  const task = await taskOf(context, project, taskId);
  const owner =
    type === null || ACROSS_PROJECTS.includes(type) ? ((await findTaskArea(context, to)) ?? project) : project;
  if (type !== null) await linkTargets(context, project, [{ taskId: to, type }]);
  const other = await context.engine.getTask(owner.id, to);
  if (other === null) await tasksIn(context, owner, [to]);
  const actor = actorOf(context.principal, model);
  const standing = pairLinks(task, to);
  const replaced =
    standing.own !== undefined
      ? { task: taskId, to, type: standing.own.type }
      : standing.theirs !== undefined
        ? { task: to, to: taskId, type: standing.theirs.type }
        : null;
  const changes = type === null ? replaced !== null : standing.theirs !== undefined || standing.own?.type !== type;
  if (!changes) return { replaced: null };
  if (replaced !== null && (isDecision(task) || (other !== null && isDecision(other))))
    throw decisionRefusal(isDecision(task) ? task.id : to);
  const loop = refused(
    `refused: ${to} already waits on ${taskId}, so ${taskId} cannot wait on it: the two would wait on each other in a loop.`,
    `${to} already waits on ${taskId}, so ${taskId} cannot wait on it.`,
  );
  // The other task's own link onto this one is removed in the same batch, so
  // it must be in this project; a link across projects is changed from its own side.
  if (standing.theirs !== undefined && owner.id !== project.id) {
    throw refused(
      `refused: ${to} links to ${taskId} as ${standing.theirs.type}, and ${to} is in another project; ` +
        `change that link from its side: link_tasks with task ${to} and to ${taskId}.`,
      `${to} links to ${taskId} from another project; change it there.`,
    );
  }
  const writeOn = standing.theirs === undefined ? task : (other ?? task);
  // The task holding the old link is written first, so its removal lands
  // before the new link's loop check reads the links.
  await changing(
    context,
    project,
    writeOn,
    actor,
    undefined,
    async (current) => {
      const fresh = pairLinks(current, current.id === taskId ? to : taskId);
      if (current.id === taskId) {
        return type === null
          ? fresh.own === undefined
            ? null
            : { expectedVersion: current.version, removeLinks: [to] }
          : fresh.own?.type === type
            ? null
            : { expectedVersion: current.version, addLinks: [{ taskId: to, type }] };
      }
      // Written on the other task: drop its link onto this one, and set or drop this one's.
      const mine = await taskOf(context, project, taskId);
      const own = pairLinks(mine, to).own;
      const beside =
        type !== null ? { addLinks: [{ taskId: to, type }] } : own === undefined ? null : { removeLinks: [to] };
      if (fresh.own === undefined && beside === null) return null;
      // Its link went meanwhile: a retry reads the pair again and writes this task alone.
      if (fresh.own === undefined) throw unavailable(false);
      return {
        expectedVersion: current.version,
        ...(fresh.own === undefined ? {} : { removeLinks: [taskId] }),
        ...(beside === null ? {} : { others: [{ taskId, expectedVersion: mine.version, ...beside }] }),
      };
    },
    loop,
  );
  return { replaced };
}

/** Opens an approval the task waits on, or returns the open one already
 * asking the same thing, so a repeated request never asks a person twice. A
 * request with a title asks the same only of an approval with that title, and
 * its optional pull request must match in either direction. */
export async function requestApproval(
  context: WriteContext,
  namedArea: string,
  taskId: string,
  request: ApprovalRequest,
  model?: string,
): Promise<{ readonly gate: Task; readonly created: boolean }> {
  const project = await namedAreaOf(context, namedArea, 'write');
  let task = await taskOf(context, project, taskId);
  const actor = actorOf(context.principal, model);
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (task.status === 'closed') throw closedRefusal(task.id);
    const open = (await openGates(context, project, task)).find(
      (gate) =>
        gate.awaitType === 'human' &&
        gate.steps === null &&
        (request.pullRequest !== undefined && request.title !== undefined
          ? gate.description === request.reason
          : asksAlike(gate.description, request.reason)) &&
        (request.title === undefined || gate.title === request.title) &&
        gatedPullRequest(gate) === (request.pullRequest ?? null),
    );
    if (open !== undefined) return { gate: readableRequest(context, open), created: false };
    try {
      const { created, reusedApproval } = await context.engine.writeTask(
        project.id,
        task.id,
        { expectedVersion: task.version, requestApproval: request },
        actor,
      );
      return { gate: readableRequest(context, reusedApproval ?? created[0]!), created: reusedApproval === undefined };
    } catch (error) {
      if (!(error instanceof TaskRefused) || error.refusal !== 'version_conflict') throw fromEngine(error);
      task = await taskOf(context, project, task.id);
    }
  }
  throw unavailable(false);
}

/** A gate left in another Area after a move can still block the task. */
function readableRequest({ principal }: Reader, gate: Task): Task {
  if (!mayReachArea(principal, gate.areaId)) throw new Refused('not_found', 'refused: this request is unavailable.');
  return gate;
}

/** Whether an open gate already asks for the same context and steps. */
function asksForSteps(gate: Task, request: ActionRequest): boolean {
  const steps = gate.steps;
  return (
    steps !== null &&
    gate.title === request.title &&
    gate.description === request.context &&
    steps.length === request.steps.length &&
    steps.every(
      (step, index) =>
        step.text === request.steps[index]!.text && step.command === (request.steps[index]!.command ?? null),
    )
  );
}

/** Opens a request that a person do steps, which the task waits on until
 * they tick every one, or returns the open one already asking for the same
 * steps, so a repeated request never asks a person twice. */
export async function requestAction(
  context: WriteContext,
  namedArea: string,
  taskId: string,
  request: ActionRequest,
  model?: string,
): Promise<{ readonly gate: Task; readonly created: boolean }> {
  const project = await namedAreaOf(context, namedArea, 'write');
  let task = await taskOf(context, project, taskId);
  const actor = actorOf(context.principal, model);
  for (let attempt = 0; attempt < ATTEMPTS; attempt += 1) {
    if (task.status === 'closed') throw closedRefusal(task.id);
    const open = (await openGates(context, project, task)).find((gate) => asksForSteps(gate, request));
    if (open !== undefined) return { gate: readableRequest(context, open), created: false };
    try {
      const { created } = await context.engine.writeTask(
        project.id,
        task.id,
        { expectedVersion: task.version, requestAction: request },
        actor,
      );
      return { gate: created[0]!, created: true };
    } catch (error) {
      if (!(error instanceof TaskRefused) || error.refusal !== 'version_conflict') throw fromEngine(error);
      task = await taskOf(context, project, task.id);
    }
  }
  throw unavailable(false);
}

// ─── Custom fields ────────────────────────────────────────────────────────────

/** Runs `work`, turning an engine refusal into the API's. */
async function engineChecked<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw fromEngine(error);
  }
}

/** The project's custom fields, retired ones included. */
export async function fieldsOf(
  context: Reader,
  namedArea: string,
): Promise<{
  readonly project: Area;
  readonly fields: readonly CustomField[];
}> {
  const project = await namedAreaOf(context, namedArea);
  return { project, fields: await context.engine.listFields(project.id) };
}

/** Filters by the project's custom fields, checked against them, which are
 * read unless the caller has read them: `at` names the argument in a refusal. */
export async function fieldFiltersOf(
  context: Reader,
  project: Area,
  values: unknown,
  at: string,
  fields?: readonly CustomField[],
): Promise<Record<string, string | number | boolean>> {
  return engineChecked(async () => fieldFilters(fields ?? (await context.engine.listFields(project.id)), values, at));
}

/** Defines a custom field in a project the sender may change. */
export async function defineField(
  context: WriteContext,
  namedArea: string,
  input: DefineFieldInput,
  retryRequest?: RetryRequest,
  model?: string,
): Promise<{ readonly project: Area; readonly field: CustomField; readonly replayed: boolean }> {
  const project = await namedAreaOf(context, namedArea, 'write');
  const retry = await retryOf(context.principal, retryRequest);
  const { field, replayed } = await engineChecked(() =>
    context.engine.defineField(project.id, input, actorOf(context.principal, model), retry),
  );
  return { project, field, replayed };
}

/** Retires a custom field in a project the sender may change: it takes no new values. */
export async function retireField(
  context: WriteContext,
  namedArea: string,
  key: string,
  retryRequest?: RetryRequest,
  model?: string,
): Promise<{ readonly project: Area; readonly field: CustomField; readonly replayed: boolean }> {
  const project = await namedAreaOf(context, namedArea, 'write');
  const retry = await retryOf(context.principal, retryRequest);
  try {
    const { field, replayed } = await context.engine.retireField(
      project.id,
      key,
      actorOf(context.principal, model),
      retry,
    );
    return { project, field, replayed };
  } catch (error) {
    if (error instanceof TaskRefused && error.refusal === 'not_found')
      throw new Refused(
        'not_found',
        `refused: ${areaNamed(project)} has no field ${key}; list_fields lists its fields.`,
        `${project.name} has no field ${key}.`,
      );
    throw fromEngine(error);
  }
}

// ─── Lint ─────────────────────────────────────────────────────────────────────

/** What lint finds missing from each of these tasks, as they stand after a
 * write, or null when it could not be read: the write has happened either way. */
export async function lintOf(
  { engine }: Reader,
  areaId: AreaId,
  tasks: readonly Task[],
): Promise<ReadonlyMap<string, readonly string[]> | null> {
  if (tasks.length === 0) return new Map();
  try {
    return await engine.lint(
      areaId,
      tasks.map((task) => task.id),
    );
  } catch {
    return null;
  }
}

/** Lint's answer for one task, with advice when there is some; missing is
 * left out when lint could not be read. */
export function lintView(
  found: ReadonlyMap<string, readonly string[]> | null,
  taskId: string,
  advice: readonly string[] = [],
): Record<string, readonly string[]> | null {
  if (found === null) return advice.length ? { advice } : null;
  return { missing: found.get(taskId) ?? [], ...(advice.length ? { advice } : {}) };
}
