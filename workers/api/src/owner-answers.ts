/**
 * What counts as the owner's authority: a person's own answers, picks,
 * dismissals, approvals and disputes, and the owner answers an agent records
 * with reconcile_task. An answer is recorded as the option the owner chose on
 * the proposal version they saw, with their words as a quote; nothing reads
 * the quote to decide what it means. Each decision is one TaskWrite, so the
 * record, its comment, the close or hand-back and the changes to the tasks
 * waiting on it land together or not at all.
 */
import {
  ACCEPTED_REASON,
  changedOutstandingCriteria,
  criteriaOf,
  markedStep,
  PAUSE_METADATA,
  pauseRequestComment,
  pauseRequestOf,
  pauseStateOf,
  pauseWithdrawnComment,
  releaseComment,
  returnsToAgentsAfterGate,
  sameActor,
  TASK_LIMITS,
  type AcceptanceCheck,
  type AcceptedCriterion,
  type Json,
  type JsonObject,
  type Area,
  type Task,
  type TaskComment,
  type TaskFieldChanges,
  type StepMarking,
  type TaskResolution,
  type TaskWrite,
  type WriteResult,
} from '@ntasks/domain';
import { listed } from './args.ts';
import { approvalReviewReason } from './approval-review.ts';
import { SCOPES } from './auth.ts';
import { gatedPullRequest } from './delivery.ts';
import { linksSeenBy, namedAreaOf, taskOf, tasksIn } from './lookup.ts';
import {
  askedOf,
  choiceName,
  choicesOf,
  NOTICEOS_METADATA,
  TASK_CHOICE_KEYS,
  type TaskChoiceKey,
} from './noticeos-fields.ts';
import { Refused } from './refused.ts';
import {
  actorOf,
  changing,
  isDecision,
  recorded,
  retryOf,
  revisedAcceptance,
  type RetryRequest,
  type WriteContext,
  type Written,
} from './task-writes.ts';
import { proposalVersionOf } from './views.ts';

/** The metadata key the record of a task's last answer or maintenance is kept under. */
export const MAINTENANCE = NOTICEOS_METADATA.maintenance;

export const MAINTENANCE_ACTIONS = Object.freeze([
  'answer',
  'revise',
  'approved',
  'declined',
  'owner_performed',
  'accepted',
  'completed',
  'obsolete',
  'superseded',
  'duplicate',
  'routine',
  'release',
] as const);
export type MaintenanceAction = (typeof MAINTENANCE_ACTIONS)[number];

/** The actions that record an answer the owner gave; the others maintain a request with evidence. */
function isOwnerAnswer(action: MaintenanceAction): boolean {
  return (
    action === 'answer' ||
    action === 'approved' ||
    action === 'declined' ||
    action === 'owner_performed' ||
    action === 'accepted'
  );
}

/** The actions that record the owner's answer on a gate, for a refusal to
 * name: a request to do steps closes only on their report or a refusal. */
function gateAnswers(task: Task): string {
  return task.steps === null ? 'approved, declined or owner_performed' : 'owner_performed or declined';
}

/** The refusal of a relayed answer to an approval that names no decision. An
 * approval grants permission only when the sender names it approved, so an
 * answer such as "wait for the backup" never reads as one. */
function undecidedApproval(task: Task): never {
  return refuseAnswer(
    'action',
    `${task.id} is an approval, and answer names no decision on it. Send approved when the owner approved its request, declined when they refused it, or owner_performed when they did it themselves. An answer that is none of these, such as asking you to wait, leaves the approval open: record nothing.`,
  );
}

/**
 * A disposition an agent records: an owner answer it relays, or maintenance
 * with evidence. A record keeps `JSON.stringify` of it as its identity, so a
 * retry without an idempotency key finds it recorded.
 */
export interface TaskMaintenance {
  readonly taskId: string;
  readonly action: MaintenanceAction;
  /** The proposalVersion get_task returned for the proposal the owner saw, or the agent read. */
  readonly proposalVersion: string;
  /** Replacement work and criteria for a change of scope. */
  readonly description?: string;
  readonly acceptance?: string;
  readonly checks?: readonly AcceptanceCheck[];
  readonly explanation?: string;
  readonly evidence?: string;
  readonly model?: string;
  /** The option the owner chose, on a task with choices; absent when they chose none. */
  readonly option?: TaskChoiceKey;
  /** With accepted: the task's criteria the owner found met, by place from 1; the rest are waived. */
  readonly met?: readonly number[];
  /** The owner's exact words, recorded as given. */
  readonly quote?: string;
  /** Where the owner said it, such as the conversation. */
  readonly source?: string;
  readonly duplicateOf?: string;
  /** Checked inactivity and kept progress: age alone never releases a task. */
  readonly holder?: string;
  /** The assignment whose holder was checked (Task.assignment), when sent, so a later claim under the same name is
   * never freed. */
  readonly assignment?: number | null;
  readonly inactive?: boolean;
  readonly activityCheck?: string;
  readonly progress?: string;
}

// ─── Refusals ─────────────────────────────────────────────────────────────────

/** A disposition refused: the same sentence for an agent and a person. */
function refuse(message: string): never {
  throw new Refused('state', `refused: ${message}`, message);
}

/** An owner answer refused, naming the argument at fault. */
function refuseAnswer(field: string, reason: string): never {
  throw new Refused('state', `refused: ${field}: ${reason}`, reason);
}

/** Why the task's own state refuses a decision, as an agent and a person read it. */
type StateReason =
  | { readonly kind: 'closed' }
  | { readonly kind: 'gate'; readonly gates: readonly string[]; readonly human: boolean }
  | { readonly kind: 'children'; readonly children: readonly string[] }
  | { readonly kind: 'chosen'; readonly chosen: string | null }
  | { readonly kind: 'no-choices' }
  | { readonly kind: 'no-option'; readonly option: string; readonly offered: readonly string[] };

/** `field`, when given, is the argument an agent's sentence names first. */
function refuseState(id: string, reason: StateReason, field?: string): never {
  const named = (message: string) => (field === undefined ? message : `${field}: ${message}`);
  switch (reason.kind) {
    case 'closed':
      throw new Refused(
        'state',
        `refused: ${named(`${id} is already closed; get_task shows its close reason.`)}`,
        `${id} is already closed.`,
      );
    case 'gate':
      throw new Refused(
        'state',
        `refused: ${named(
          reason.human
            ? `${id} waits on approval ${listed(reason.gates)}, which is still open. Use reconcile_task on the gate with the owner’s scoped answer, or action declined with their refusal; then close ${id} with implementation evidence. A declined action must not happen.`
            : `${id} waits on gate ${listed(reason.gates)}, which is still open. Close ${id} after it resolves.`,
        )}`,
        `${id} waits on approval ${listed(reason.gates)}. Approve it first.`,
      );
    case 'children':
      throw new Refused(
        'state',
        `refused: ${named(`${id} has open children: ${listed(reason.children)}. Close them first, or give them another parent with update_task.`)}`,
        `${id} has open tasks under it: ${listed(reason.children)}.`,
      );
    case 'chosen':
      throw new Refused(
        'state',
        `refused: ${named(
          `${id} already carries a person's choice${reason.chosen === null ? '' : `, ${reason.chosen}`}, and its choices ` +
            'stay as they were when it was made. get_task shows the choice; file work that remains with create_task.',
        )}`,
        reason.chosen === null ? `${id} already has a choice.` : `${id} already has a choice: ${reason.chosen}.`,
      );
    case 'no-choices':
      throw new Refused(
        'state',
        `refused: ${named(`${id} offers no choices.`)}`,
        `${id} offers no options to choose from.`,
      );
    case 'no-option':
      throw new Refused(
        'state',
        `refused: ${named(`${id} offers no option (${reason.option}).`)}`,
        `${id} offers ${listed(reason.offered.map((key) => `(${key})`))}, not (${reason.option}).`,
      );
  }
}

// ─── Reading what a task holds ────────────────────────────────────────────────

const isRecord = (value: unknown): value is JsonObject =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const stringOf = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Beads' actor match, which NoticeOS kept: a run of `.`, `_` or `-` is one separator, and `--` another. */

/** A recorded pick, read strictly; null for anything else. */
interface RecordedPick {
  readonly option: TaskChoiceKey;
  readonly label: string;
  readonly by: string;
  /** The connected app the person picked through. */
  readonly app?: string;
  readonly at: string;
  readonly note?: string;
}
function pickOf(value: unknown): RecordedPick | null {
  if (!isRecord(value)) return null;
  const { option, label, by, at, note } = value;
  if (typeof option !== 'string' || !(TASK_CHOICE_KEYS as readonly string[]).includes(option)) return null;
  if (typeof label !== 'string' || !label.trim() || typeof by !== 'string' || !by.trim()) return null;
  if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) return null;
  if (note !== undefined && (typeof note !== 'string' || !note.trim())) return null;
  return { option: option as TaskChoiceKey, label, by, at, ...(note === undefined ? {} : { note }) };
}

/** A task's choices as a pick reads them: the question, the options and the one recommended. */
interface Offered {
  readonly question: string;
  readonly options: readonly { readonly key: TaskChoiceKey; readonly label: string; readonly recommended?: boolean }[];
}
function offeredOf(task: Task): Offered | null {
  return choicesOf(task.choices) as Offered | null;
}

/** The steps a request asks for, without anyone's marks, as one text: null on an approval. */
function stepsAsked(gate: Task): string | null {
  return gate.steps === null ? null : JSON.stringify(gate.steps.map((step) => [step.text, step.command]));
}

/** What an approval asks, as it stands: its action, environment, scope and verification. */
function requestOf(gate: Task): string {
  return askedOf(gate.description) ?? gate.title;
}

/**
 * The fields of an answer's record that say what was asked and what the
 * answer covers, in the meaning NoticeOS's record gave them: `response`, the
 * owner's words; `question`, what the proposal asked (an approval's request,
 * a decision's question, else the task's title); and `scope`, what the answer
 * authorizes (an approval's action, environment, scope and verification, the
 * chosen option's label, else the owner's words).
 */
function askedAndAnswered(task: Task, option: TaskChoiceKey | undefined, words: string | undefined): JsonObject {
  const offered = offeredOf(task);
  const request = task.type === 'gate' ? requestOf(task) : undefined;
  const scope = request ?? offered?.options.find((entry) => entry.key === option)?.label ?? words;
  return {
    ...(words === undefined ? {} : { response: words }),
    question: request ?? offered?.question ?? task.title,
    ...(scope === undefined ? {} : { scope }),
  };
}

/** Whether a person has chosen: the pick named, null when it cannot be read, undefined when none. */
function chosenOn(task: Task): string | null | undefined {
  if (task.choice === null) return undefined;
  const chosen = pickOf(task.choice);
  return chosen === null ? null : choiceName(chosen as unknown as JsonObject);
}

/** The comment a pick leaves: "Chose (b) Keep the old page." and the person's note. */
function choiceComment(choice: RecordedPick): string {
  return `Chose (${choice.option}) ${choice.label}.${choice.note === undefined ? '' : ` ${choice.note}`}`;
}

/** What a person's free answer or dismissal is written after, in the comment
 * or the close reason it leaves: their words must fit after it. */
export const ANSWERED = 'Answered: ';
export const RESPONDED = 'Response: ';
export const DISMISSED = 'Dismissed: ';

/** The record of the task's last answer or maintenance, or undefined. */
function maintenanceOf(task: Task): JsonObject | undefined {
  const value = task.metadata[MAINTENANCE];
  return isRecord(value) ? value : undefined;
}

/** The records before the current one, oldest first. */
function eventsOf(record: JsonObject | undefined): readonly Json[] {
  return Array.isArray(record?.events) ? record.events : [];
}

/** `record`'s events with `previous`, without its own events, added as the latest. */
function withPrevious(previous: JsonObject | undefined): Json[] {
  if (previous === undefined) return [];
  const { events: _events, ...kept } = previous;
  return [...eventsOf(previous), kept];
}

// ─── Building one write ───────────────────────────────────────────────────────

/** What a decision reads besides its task: the comments, the open tasks it
 * waits on and that wait on it through blocks links, and open descendant IDs. */
export interface Surroundings {
  readonly comments: readonly TaskComment[];
  readonly blockers: readonly Task[];
  readonly dependents: readonly Task[];
  readonly children: readonly string[];
}

/** One write, put together part by part. */
class Draft {
  readonly set: { -readonly [K in keyof TaskFieldChanges]: TaskFieldChanges[K] } = {};
  readonly metadata: Record<string, Json> = {};
  removeLabels: string[] = [];
  addLinks: { taskId: string; type: 'related' | 'blocks' }[] = [];
  comment: string | undefined;
  close: TaskWrite['close'];
  correctApprovalClose: TaskWrite['correctApprovalClose'];
  reopen = false;
  reviewOwnerAnswer = false;
  readonly others = new Map<string, Draft>();

  constructor(readonly task: Task) {}

  /** The draft of a write to another task, made in the same batch. */
  other(task: Task): Draft {
    let draft = this.others.get(task.id);
    if (draft === undefined) {
      draft = new Draft(task);
      this.others.set(task.id, draft);
    }
    return draft;
  }

  /** Back to ready work for any agent: open, held by nobody, without the human label, or
   * with `keep`, in the status it has. */
  handBack(removeHuman: boolean, keep = false): void {
    if (!keep && this.task.status !== 'open') this.set.status = 'open';
    if (this.task.assignee !== null) this.set.assignee = null;
    if (removeHuman && this.task.labels.includes('human')) this.removeLabels = ['human'];
  }

  #changes(): Omit<TaskWrite, 'expectedVersion'> {
    return {
      ...(Object.keys(this.set).length > 0 ? { set: this.set } : {}),
      ...(Object.keys(this.metadata).length > 0 ? { metadata: this.metadata } : {}),
      ...(this.removeLabels.length > 0 ? { removeLabels: this.removeLabels } : {}),
      ...(this.addLinks.length > 0 ? { addLinks: this.addLinks } : {}),
      ...(this.comment === undefined ? {} : { comment: this.comment }),
      ...(this.close === undefined ? {} : { close: this.close }),
      ...(this.correctApprovalClose === undefined ? {} : { correctApprovalClose: this.correctApprovalClose }),
      ...(this.reopen ? { reopen: true as const } : {}),
      ...(this.reviewOwnerAnswer ? { reviewOwnerAnswer: true as const } : {}),
    };
  }

  /** The write, or null when it changes nothing. */
  write(): TaskWrite | null {
    const changes = this.#changes();
    if (Object.keys(changes).length === 0) return null;
    const others = [...this.others.values()].flatMap((draft) => {
      const other = draft.#changes();
      return Object.keys(other).length === 0
        ? []
        : [{ taskId: draft.task.id, expectedVersion: draft.task.version, ...other }];
    });
    if (others.length > TASK_LIMITS.others)
      refuse(
        `${this.task.id} has ${others.length} open tasks waiting on it, more than the ${TASK_LIMITS.others} one decision tells. Remove some of those dependencies, then decide again.`,
      );
    return {
      expectedVersion: this.task.version,
      ...changes,
      ...(others.length > 0 ? { others } : {}),
    };
  }
}

/** The open tasks this one waits on through blocks links and the open
 * children under it refuse a decision's close; another holder or an open
 * blocker that is not an approval does not. */
function decisionClose(task: Task, around: Surroundings, field?: string): void {
  const gates = around.blockers.filter((blocker) => blocker.type === 'gate');
  if (gates.length > 0)
    refuseState(
      task.id,
      { kind: 'gate', gates: gates.map((gate) => gate.id), human: gates.every((gate) => gate.awaitType === 'human') },
      field,
    );
  if (around.children.length > 0) refuseState(task.id, { kind: 'children', children: around.children }, field);
}

/** The dependents a decision tells: open tasks waiting on it through blocks links. */
function waiting(around: Surroundings): readonly Task[] {
  return around.dependents.filter((dependent) => dependent.status !== 'closed');
}

function handedBackWith(dependent: Task): boolean {
  return returnsToAgentsAfterGate(dependent.labels, dependent.type, offeredOf(dependent) !== null);
}

/** An approval returns eligible dependents to agents within its recorded scope.
 * `performed`, when a person did the action themselves, is what each waiting
 * task is told instead, as after a request's steps are done. */
function handBackOnApproval(draft: Draft, around: Surroundings, performed?: string): void {
  if (draft.task.steps !== null)
    return handBackOnDone(draft, around, `The owner's report that they did the steps of ${draft.task.id} is recorded.`);
  if (performed !== undefined) return handBackOnDone(draft, around, performed);
  for (const dependent of waiting(around).filter(handedBackWith)) {
    const other = draft.other(dependent);
    other.comment = `Owner approval recorded on ${draft.task.id}. Continue only within that recorded scope; other approvals are unchanged.`;
    other.handBack(true);
  }
}

/** Notify dependents that the person did the action or steps, and return eligible
 * work to agents to check the result. */
function handBackOnDone(draft: Draft, around: Surroundings, done: string): void {
  for (const dependent of waiting(around)) {
    const other = draft.other(dependent);
    other.comment = `${done} Check the result yourself before continuing.`;
    if (handedBackWith(dependent)) other.handBack(true);
  }
}

/** The refusal of an approval's answer on a request that a person do steps. */
function stepsRefusal(task: Task): Refused {
  return new Refused(
    'state',
    `refused: ${task.id} asks a person to do steps, which they tick one by one in the web app; it takes no approval or option.`,
    `${task.id} asks you to do steps: tick each one as you do it.`,
  );
}

/**
 * A pick: the pick, its comment, then a decision's close or any other task's
 * hand-back. A second pick is refused; the same person sending the same
 * option again finishes a pick recorded without its comment or its close,
 * such as one imported from Beads. Whether it made a new pick.
 */
function pickInto(
  draft: Draft,
  option: TaskChoiceKey,
  note: string | undefined,
  around: Surroundings,
  actor: string,
  at: string,
  decision: boolean,
  withComment: boolean,
  field?: string,
  app?: string,
): boolean {
  const task = draft.task;
  const closed = task.status === 'closed';
  let pick: RecordedPick;
  const chosen = chosenOn(task);
  if (chosen !== undefined) {
    const earlier = pickOf(task.choice);
    if (earlier === null || earlier.option !== option || !sameActor(earlier.by, actor))
      return refuseState(task.id, { kind: 'chosen', chosen }, field);
    pick = earlier;
    const commented = around.comments.some(
      (entry) => sameActor(entry.author, actor) && entry.text === choiceComment(earlier),
    );
    if (closed || (!decision && commented && !task.labels.includes('human')))
      return refuseState(task.id, { kind: 'chosen', chosen }, field);
    if (!commented && withComment) draft.comment = choiceComment(earlier);
  } else {
    if (closed) refuseState(task.id, { kind: 'closed' }, field);
    const choices = offeredOf(task);
    if (choices === null) return refuseState(task.id, { kind: 'no-choices' }, field);
    const offered = choices.options.find((entry) => entry.key === option);
    if (offered === undefined)
      return refuseState(
        task.id,
        { kind: 'no-option', option, offered: choices.options.map((entry) => entry.key) },
        field,
      );
    pick = {
      option: offered.key,
      label: offered.label,
      by: actor,
      ...(app === undefined ? {} : { app }),
      at,
      ...(note === undefined ? {} : { note }),
    };
    draft.set.choice = pick as unknown as JsonObject;
    if (withComment) draft.comment = choiceComment(pick);
  }
  if (decision) {
    decisionClose(task, around, field);
    draft.close = { reason: `Chose (${pick.option}) ${pick.label}`, resolution: 'done' };
  } else draft.handBack(true);
  return chosen === undefined;
}

// ─── A person's own decisions ─────────────────────────────────────────────────

/** Who decides and when, and the version of the proposal the decision answers. */
export interface Deciding {
  /** True only when the person answering has workspace management authority. */
  readonly workspaceOwner?: boolean;
  readonly actor: string;
  readonly at: string;
  readonly proposalVersion: string;
  /** The client id of the connected app the person decided through, recorded beside them; absent in their own session. */
  readonly app?: string;
}

/**
 * The record of a person's own answer, made in the web app: recorded
 * directly, by them, against the proposal version it answered. It becomes the
 * task's last disposition, with the one before it kept in its events.
 */
function recordDirect(
  draft: Draft,
  deciding: Deciding,
  answer: {
    readonly option?: TaskChoiceKey;
    readonly words?: string;
    readonly outcome?: 'owner-performed' | 'declined';
  },
): void {
  const previous = maintenanceOf(draft.task);
  const gate = draft.task.type === 'gate';
  const performed = answer.outcome === 'owner-performed';
  const declined = answer.outcome === 'declined';
  if (!gate && !performed && !declined) draft.reviewOwnerAnswer = true;
  draft.metadata[MAINTENANCE] = {
    action: performed ? 'owner_performed' : declined ? 'declined' : 'answer',
    taskId: draft.task.id,
    proposalVersion: deciding.proposalVersion,
    ...(answer.option === undefined ? {} : { option: answer.option }),
    ...askedAndAnswered(draft.task, answer.option, answer.words),
    by: deciding.actor,
    ...(deciding.app === undefined ? {} : { app: deciding.app }),
    at: deciding.at,
    verification: 'person',
    ...(deciding.workspaceOwner ? { workspaceOwner: true } : {}),
    // `approved` keeps NoticeOS's meaning, that the request was met; agents act on `permission`.
    ...(gate ? { outcome: answer.outcome ?? 'approved', approved: !declined } : {}),
    ...(performed ? { performedBy: deciding.actor } : {}),
    permission: gate && !performed && !declined ? 'approved-scope-only' : 'none',
    events: withPrevious(previous),
  };
}

/** A person's decision on a task that is open and waits on them: labelled human, not an approval. */
function asked(task: Task): void {
  if (task.status === 'closed') refuseState(task.id, { kind: 'closed' });
  if (task.steps !== null) throw stepsRefusal(task);
  if (task.type === 'gate')
    throw new Refused(
      'state',
      `refused: ${task.id} is an approval; a person approves it.`,
      `${task.id} is an approval: approve it instead.`,
    );
  if (!task.labels.includes('human'))
    throw new Refused(
      'state',
      `refused: ${task.id} does not wait on a person's answer.`,
      `${task.id} does not wait on a person's answer.`,
    );
}

/** A person's answer in their own words, recorded as they wrote it: a
 * decision closes on it, and any other task goes back to ready work with it
 * as a comment. A pick of an option is `choiceWrite`. */
export function responseWrite(
  task: Task,
  response: string,
  around: Surroundings,
  deciding: Deciding,
): TaskWrite | null {
  asked(task);
  const draft = new Draft(task);
  if (task.type === 'decision') {
    decisionClose(task, around);
    draft.comment = `${RESPONDED}${response}`;
    draft.close = { reason: 'Responded', resolution: 'done' };
  } else {
    draft.comment = `${ANSWERED}${response}`;
    draft.handBack(true);
  }
  recordDirect(draft, deciding, { words: response });
  return draft.write();
}

/** A person's pick of one of the task's options. */
export function choiceWrite(
  task: Task,
  option: TaskChoiceKey,
  note: string | undefined,
  around: Surroundings,
  deciding: Deciding,
): TaskWrite | null {
  if (task.steps !== null) throw stepsRefusal(task);
  if (task.type === 'gate')
    throw new Refused(
      'state',
      `refused: ${task.id} is an approval; a person approves it.`,
      `${task.id} is an approval: approve it instead.`,
    );
  const draft = new Draft(task);
  const made = pickInto(
    draft,
    option,
    note,
    around,
    deciding.actor,
    deciding.at,
    task.type === 'decision',
    true,
    undefined,
    deciding.app,
  );
  if (made) recordDirect(draft, deciding, { option, ...(note === undefined ? {} : { words: note }) });
  return draft.write();
}

/** A person declining what a task asks: it closes, won't do unless they name
 * another way it ended, never done. */
export function dismissalWrite(
  task: Task,
  dismissal: {
    readonly reason?: string;
    readonly resolution?: Exclude<TaskResolution, 'done'>;
    readonly duplicateOf?: string;
  },
): TaskWrite | null {
  asked(task);
  const draft = new Draft(task);
  const { reason, resolution = 'wont-do', duplicateOf } = dismissal;
  draft.close = {
    reason: reason === undefined ? 'Dismissed' : `${DISMISSED}${reason}`,
    resolution,
    ...(duplicateOf === undefined ? {} : { duplicateOf }),
  };
  // The two are linked as related, so either task's page reaches the other.
  if (
    duplicateOf !== undefined &&
    ![...task.dependencies, ...task.dependents].some((link) => link.taskId === duplicateOf)
  )
    draft.addLinks.push({ taskId: duplicateOf, type: 'related' });
  return draft.write();
}

/** The criteria a person found met, by place from 1, and the reason they give, when they accept a task as done. */
export interface Accepting {
  readonly met: readonly number[];
  readonly reason?: string;
}

/** The task's criteria with those at the places `met` names found met and the
 * rest waived; refused when it names a place the task has no criterion at.
 * `field` is the argument that named them. */
function acceptedCriteria(task: Task, met: readonly number[], field: string): AcceptedCriterion[] {
  const criteria = criteriaOf(task.acceptance);
  const outside = met.find((place) => place > criteria.length);
  if (outside !== undefined) {
    const has =
      criteria.length === 0
        ? `${task.id} has no criteria in its acceptance; send []`
        : `${task.id} has criteria 1 to ${criteria.length}: ${criteria.map(({ text }, index) => `${index + 1}. ${text}`).join(' ')}`;
    throw new Refused(
      'invalid',
      `invalid arguments: ${field} (${has})`,
      criteria.length === 0 ? `${task.id} has no criteria.` : `${task.id} has criteria 1 to ${criteria.length}.`,
      field,
    );
  }
  const found = new Set(met);
  return criteria.map(({ text }, index) => ({ text, met: found.has(index + 1) }));
}

/** A request to a person, which a person approves or does, and no one accepts as done. */
function requestRefusal(task: Task): Refused {
  return new Refused(
    'state',
    `refused: ${task.id} is a request to a person, which they ${task.steps === null ? 'approve' : 'do step by step'}; it is not accepted as done.`,
    `${task.id} is a request to you: ${task.steps === null ? 'approve it' : 'tick its steps'} instead.`,
  );
}

/**
 * A person accepting a task as done on their own call: it closes as done
 * with them as its closer, recording each of its criteria as met or waived,
 * whoever holds it. An approval or a child it waits on that is still open
 * refuses it, as it refuses any decision's close.
 */
export function acceptanceWrite(
  task: Task,
  accepting: Accepting,
  around: Surroundings,
  deciding: Deciding,
): TaskWrite | null {
  if (task.status === 'closed') refuseState(task.id, { kind: 'closed' });
  if (task.type === 'gate') throw requestRefusal(task);
  decisionClose(task, around);
  const draft = new Draft(task);
  draft.close = {
    reason: accepting.reason ?? ACCEPTED_REASON,
    resolution: 'done',
    acceptance: {
      by: deciding.actor,
      ...(deciding.app === undefined ? {} : { app: deciding.app }),
      criteria: acceptedCriteria(task, accepting.met, 'met'),
    },
  };
  return draft.write();
}

/**
 * A person approving an approval: the gate closes as done, the tasks waiting
 * on it are free of it, and those labelled human go back to agents as after
 * an approval an agent relays. The person's approval becomes the gate's
 * record, so an approval an agent relayed before it can no longer be disputed.
 */
function openApproval(task: Task): void {
  if (task.status === 'closed') refuseState(task.id, { kind: 'closed' });
  if (task.steps !== null) throw stepsRefusal(task);
  if (task.type !== 'gate' || task.awaitType !== 'human')
    throw new Refused('state', `refused: ${task.id} is not an approval.`, `${task.id} is not an approval.`);
}

export function approvalWrite(
  task: Task,
  reason: string | undefined,
  around: Surroundings,
  deciding: Deciding,
): TaskWrite | null {
  openApproval(task);
  const draft = new Draft(task);
  draft.close = { reason: reason ?? 'Approved', resolution: 'done' };
  recordDirect(draft, deciding, reason === undefined ? {} : { words: reason });
  handBackOnApproval(draft, around);
  return draft.write();
}

function excludedApproval(task: Task, disposition: string): string {
  const warning =
    'The action must not happen without a new action-specific owner approval. Continue only the remaining authorized work. No permission granted.';
  const heading = `Approval request ${task.id} ${disposition}. ${warning}`;
  const full = `${heading}\nExcluded action: ${task.description}`;
  if (full.length <= TASK_LIMITS.comment) return full;
  const reference = `${heading}\nExcluded action: see ${task.id}.`;
  return reference.length <= TASK_LIMITS.comment
    ? reference
    : `See approval request ${task.id} for its disposition and the excluded action. ${warning}`;
}

/** Records a person's decline and tells the work waiting on the approval. */
export function declineWrite(task: Task, around: Surroundings, deciding: Deciding): TaskWrite | null {
  openApproval(task);
  decisionClose(task, around);
  const draft = new Draft(task);
  draft.close = { reason: 'Declined', resolution: 'wont-do' };
  recordDirect(draft, deciding, { outcome: 'declined' });
  const notice = excludedApproval(task, 'declined');
  for (const dependent of waiting(around)) {
    const other = draft.other(dependent);
    other.comment = notice;
    if (handedBackWith(dependent)) other.handBack(true);
  }
  return draft.write();
}

/** The close reason of a person's report that they did a requested action
 * themselves; their note, when they give one, follows it after ": ". */
export const PERFORMED = 'Did it myself';

/**
 * A person's report that they did a requested action themselves: the gate
 * closes as done, recorded as their own answer with no permission for any
 * agent, and each task waiting on it is told that the person did it, so no
 * agent does it again; those labelled human go back to agents, who check the
 * result before they go on.
 */
export function performedWrite(
  task: Task,
  note: string | undefined,
  around: Surroundings,
  deciding: Deciding,
): TaskWrite | null {
  if (task.steps === null) openApproval(task);
  else {
    if (task.status === 'closed') refuseState(task.id, { kind: 'closed' });
    decisionClose(task, around);
  }
  const draft = new Draft(task);
  draft.close = { reason: note === undefined ? PERFORMED : `${PERFORMED}: ${note}`, resolution: 'done' };
  recordDirect(draft, deciding, { outcome: 'owner-performed', ...(note === undefined ? {} : { words: note }) });
  handBackOnDone(draft, around, `${deciding.actor} did the action of ${task.id} themselves, so no agent does it.`);
  return draft.write();
}

/**
 * A person's marks on one step of a request that they do steps, in any
 * order. When every step is ticked, the request closes as done with them as
 * its closer, and the tasks waiting on it are free of it: each is told to
 * check the result, and each labelled human goes back to agents. A step
 * marked stuck tells the waiting tasks where and why the person stopped.
 */
export function stepWrite(
  task: Task,
  marking: StepMarking,
  around: Surroundings,
  deciding: Deciding,
): TaskWrite | null {
  if (task.status === 'closed') refuseState(task.id, { kind: 'closed' });
  const steps = task.steps;
  if (steps === null)
    throw new Refused('state', `refused: ${task.id} is not a request to do steps.`, `${task.id} has no steps to tick.`);
  const step = steps[marking.step - 1];
  if (step === undefined)
    throw new Refused(
      'invalid',
      `invalid arguments: step (${task.id} has steps 1 to ${steps.length})`,
      `${task.id} has steps 1 to ${steps.length}.`,
      'step',
    );
  const next = markedStep(step, marking, {
    by: deciding.actor,
    ...(deciding.app === undefined ? {} : { app: deciding.app }),
    at: deciding.at,
  });
  if (next === step) return null;
  const all = steps.map((entry, index) => (index === marking.step - 1 ? next : entry));
  const draft = new Draft(task);
  draft.set.steps = all;
  if (next.stuck !== null && next.stuck !== step.stuck) {
    for (const dependent of waiting(around))
      draft.other(dependent).comment =
        `${deciding.actor} is stuck at step ${marking.step} of ${task.id}: ${next.stuck.reason}\nStep: ${next.text}`;
  }
  if (all.every((entry) => entry.done !== null)) {
    decisionClose(task, around);
    draft.close = { reason: 'Every step done', resolution: 'done' };
    handBackOnDone(draft, around, `${deciding.actor} ticked the last step of ${task.id}, so every step is done.`);
  }
  return draft.write();
}

/**
 * A person disputing an approval an agent recorded for them: its authority is
 * withdrawn, the gate opens again, and every task waiting on it is told to
 * stop the recorded action until a new approval. Once a person approved the
 * gate directly, nothing relayed is left to dispute.
 */
export function disputeWrite(
  task: Task,
  around: Surroundings,
  actor: string,
  at: string,
  app?: string,
): TaskWrite | null {
  if (task.type !== 'gate') return acceptanceDisputeWrite(task, around, actor, at, app);
  const previous = maintenanceOf(task);
  // The approval the gate stands on is its latest record, past any owner's
  // report recorded after the gate closed (`follows`), which completes that
  // approval rather than replacing it. A person's own approval there is
  // final. A record imported from NoticeOS marks a direct approval in
  // `approvedDirectly`.
  const standing = [previous, ...[...eventsOf(previous)].reverse()].find(
    (record) => isRecord(record) && record.follows !== true,
  );
  const directOf = (record: Json | undefined) =>
    isRecord(record) ? (record.verification === 'person' ? record : record.approvedDirectly) : undefined;
  const direct = [previous, standing].map(directOf).find(isRecord);
  if (task.type === 'gate' && direct !== undefined && direct.approved !== false)
    refuse(
      `${task.id} was approved directly by ${stringOf(direct.by)}; a dispute withdraws only an approval an agent relayed.`,
    );
  if (
    task.type !== 'gate' ||
    previous === undefined ||
    previous.verification !== 'agent-recorded' ||
    (previous.approved !== true && !previous.disputed)
  )
    refuse('dispute requires a recorded agent-relayed approval on this gate.');
  const draft = new Draft(task);
  const sources = [
    ...new Set(
      [previous, ...eventsOf(previous).filter(isRecord)]
        .filter((event) => event.approved === true)
        .map((event) => event.source ?? null),
    ),
  ];
  if (!previous.disputed)
    draft.metadata[MAINTENANCE] = {
      ...previous,
      permission: 'none',
      disputed: { by: actor, ...(app === undefined ? {} : { app }), at, agent: previous.by ?? null, sources },
      approved: false,
    };
  const steps = task.steps !== null;
  const text = steps
    ? `Owner disputed the report relayed by ${stringOf(previous.by)} that they did these steps. The request is open again; it is done when they tick every step.\nDisputed source: ${stringOf(previous.source)}`
    : `Owner disputed the approval relayed by ${stringOf(previous.by)}. The gate is reopened; the recorded action requires a new owner approval.\nDisputed source: ${stringOf(previous.source)}`;
  // The gate's comment names the disputed source: once it is there, this
  // dispute and its notice to the waiting tasks were already made together.
  const announced = around.comments.some((comment) => comment.text === text);
  if (!announced) draft.comment = text;
  if (task.status === 'closed') draft.reopen = true;
  else if (task.status !== 'open') draft.set.status = 'open';
  for (const dependent of announced ? [] : waiting(around)) {
    draft.other(dependent).comment = steps
      ? `Owner disputed the report, relayed by ${stringOf(previous.by)}, that they did the steps of ${task.id}. Wait until they tick every step.`
      : `Owner disputed approval ${task.id}, relayed by ${stringOf(previous.by)}. Stop the recorded action until a new owner approval is recorded.`;
  }
  return draft.write();
}

/**
 * A person disputing an acceptance an agent relayed for them: the task opens
 * again, its close stays in its history, and the tasks waiting on it are told
 * to wait until it closes again. An answer relayed from the disputed source
 * is refused from then on. A person's own acceptance is not disputed: they
 * reopen the task.
 */
function acceptanceDisputeWrite(
  task: Task,
  around: Surroundings,
  actor: string,
  at: string,
  app?: string,
): TaskWrite | null {
  const previous = maintenanceOf(task);
  const acceptance = task.close?.acceptance ?? null;
  const relayed = acceptance?.relayed;
  if (relayed === undefined) {
    // The dispute opened the task again, so a second one finds it open.
    if (previous?.action === 'accepted' && isRecord(previous.disputed) && task.status !== 'closed') return null;
    if (acceptance !== null)
      refuse(
        `${task.id} was accepted directly by ${acceptance.by}; a dispute withdraws only an acceptance an agent relayed.`,
      );
    refuse(`dispute requires an approval, or an acceptance of ${task.id} as done, that an agent relayed.`);
  }
  const draft = new Draft(task);
  // The relay's record, which an answer relayed later checks for a disputed source.
  const record: JsonObject =
    previous?.action === 'accepted'
      ? previous
      : { action: 'accepted', taskId: task.id, by: relayed.by, source: relayed.source, events: withPrevious(previous) };
  draft.metadata[MAINTENANCE] = {
    ...record,
    disputed: { by: actor, ...(app === undefined ? {} : { app }), at, agent: relayed.by, sources: [relayed.source] },
  };
  draft.comment = `Owner disputed the acceptance of ${task.id} as done, relayed by ${relayed.by}. It is open again; it is done when its criteria are met, or when the owner accepts it themselves.\nDisputed source: ${relayed.source}`;
  draft.reopen = true;
  for (const dependent of waiting(around))
    draft.other(dependent).comment =
      `Owner disputed the acceptance of ${task.id} as done, relayed by ${relayed.by}. It is open again; wait until it closes.`;
  return draft.write();
}

/** The hold a person's page showed: its holder and its assignment, each when the page sent it. */
export interface ShownHold {
  readonly holder?: string;
  readonly assignment?: number;
}

/** Refuses an action on a hold other than the one the person's page showed:
 * another holder, or a later claim under the same name. */
function takenSinceShown(task: Task, holder: string, shown: ShownHold | undefined, unchanged: string): void {
  const field =
    shown?.holder !== undefined && shown.holder !== holder
      ? 'holder'
      : shown?.assignment !== undefined && shown.assignment !== task.assignment
        ? 'assignment'
        : null;
  if (field === null) return;
  throw new Refused(
    'state',
    field === 'holder'
      ? `refused: holder: ${holder} holds ${task.id} now, not ${shown!.holder}; read it again.`
      : `refused: assignment: ${holder} took ${task.id} again after assignment ${shown!.assignment}; it holds assignment ${task.assignment ?? 'unrecorded'} now. Read it again.`,
    field === 'holder'
      ? `${holder} took ${task.id} after this page showed it. Read it again; ${unchanged}.`
      : `${holder} took ${task.id} again after this page showed it. Read it again; ${unchanged}.`,
    field,
  );
}

/**
 * A person freeing a task someone holds, on their own call: nobody holds it
 * then, a task in progress is open again, and a blocked or deferred one keeps
 * its status, as after an agent's release. A comment keeps who freed it and
 * where the work stopped. An agent frees a task only with reconcile_task's
 * release, naming the holder and how it checked the holder stopped. `shown`
 * is the hold the person's page showed: a task someone else took since, or
 * the same name claimed again, is refused, so the press never frees a claim
 * the person did not see.
 */
export function releaseWrite(
  task: Task,
  around: Surroundings,
  deciding: Deciding,
  shown?: ShownHold,
): TaskWrite | null {
  if (task.status === 'closed') refuseState(task.id, { kind: 'closed' });
  const holder = task.assignee;
  if (holder === null)
    throw new Refused(
      'state',
      `refused: nobody holds ${task.id}, so there is no claim to free.`,
      `Nobody holds ${task.id}.`,
    );
  takenSinceShown(task, holder, shown, 'nothing was freed');
  const draft = new Draft(task);
  draft.comment = releaseComment(
    { id: task.id, holder, helper: task.assigneeFor, lastActivityAt: task.lastActivityAt, work: task.work },
    around.comments,
    deciding.actor,
  );
  draft.handBack(false, task.status !== 'in_progress');
  return draft.write();
}

/** A new pause request's code: five lowercase letters and digits (PAUSE_CODE). */
export function pauseCode(): string {
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  return Array.from(crypto.getRandomValues(new Uint8Array(5)), (byte) => alphabet[byte % alphabet.length]).join('');
}

/**
 * A person asking a task's holder to pause, or withdrawing that request. The
 * request is kept on the task for the hold in effect, under `code`, which the
 * holder's reply names, and a comment tells the holder how to reply. It
 * changes nothing else: the holder keeps the claim, and no reply or silence
 * frees it or says a process stopped. `shown` is the hold the person's page
 * showed: a task taken since, even under the same name, is refused.
 */
export function pauseWrite(
  task: Task,
  deciding: Deciding,
  pausing: { readonly code: string; readonly withdraw: boolean },
  shown?: ShownHold,
): TaskWrite | null {
  if (task.status === 'closed') refuseState(task.id, { kind: 'closed' });
  const holder = task.assignee;
  if (holder === null)
    throw new Refused(
      'state',
      `refused: nobody holds ${task.id}, so there is no one to ask to pause.`,
      `Nobody holds ${task.id}, so there is no one to ask to pause.`,
    );
  takenSinceShown(task, holder, shown, 'nothing was asked');
  const asked = pauseRequestOf(task);
  const draft = new Draft(task);
  if (pausing.withdraw) {
    if (asked === null)
      throw new Refused(
        'state',
        `refused: ${task.id} has no pause request to withdraw.`,
        `${task.id} has no pause request to withdraw.`,
      );
    draft.metadata[PAUSE_METADATA] = null;
    draft.comment = pauseWithdrawnComment(task.id, deciding.actor, holder, asked.code);
    return draft.write();
  }
  if (asked !== null && pauseStateOf(asked) === 'requested')
    throw new Refused(
      'state',
      `refused: ${asked.by} already asked ${holder} to pause ${task.id} at ${asked.at}, with no reply yet. Wait for the reply, or withdraw the request first.`,
      `${holder} was already asked to pause ${task.id} and has not replied. Wait for the reply, or withdraw the request.`,
    );
  draft.metadata[PAUSE_METADATA] = {
    code: pausing.code,
    by: deciding.actor,
    at: deciding.at,
    holder,
    assignment: task.assignment,
    reply: null,
  };
  draft.comment = pauseRequestComment(task.id, deciding.actor, holder, pausing.code);
  return draft.write();
}

// ─── An owner answer an agent relays, and maintenance ─────────────────────────

/** The checks of a disposition's arguments together, before any read. */
export function checkMaintenance(op: TaskMaintenance): void {
  if (op.action === 'revise') {
    if (!op.description?.trim() || !op.acceptance?.trim())
      refuse('revise requires the updated description and acceptance, including the new work to verify.');
  } else if (op.description !== undefined || op.acceptance !== undefined || op.checks !== undefined) {
    refuse('description, acceptance and checks require action revise.');
  }
  if (isOwnerAnswer(op.action) || op.action === 'revise') {
    if (op.quote === undefined) refuseAnswer('quote', 'Required: the owner’s exact words, as they gave them.');
    if (op.source === undefined)
      refuseAnswer('source', 'Required: where the owner said it, such as the conversation or a comment.');
    if (op.option !== undefined && op.action !== 'answer')
      refuseAnswer('option', `Only action answer takes an option; ${op.action} takes none.`);
    if (op.action === 'accepted' && op.met === undefined)
      refuseAnswer(
        'met',
        'Required: the numbers of the criteria the owner found met, counting each line or list item of the task’s acceptance from 1; [] when they found none met.',
      );
  } else {
    for (const [field, value] of [
      ['explanation', op.explanation],
      ['evidence', op.evidence],
    ] as const) {
      if (value === undefined) refuse(`${field} is required for action ${op.action}.`);
    }
    if ([op.quote, op.source, op.option].some((value) => value !== undefined))
      refuse(
        'Use quote and source with revise, answer, approved, declined, accepted or owner_performed. Only answer takes an option.',
      );
  }
  if (op.action === 'release') {
    for (const [field, value, limit] of [
      ['holder', op.holder, 128],
      ['activityCheck', op.activityCheck, 800],
      ['progress', op.progress, 1000],
    ] as const) {
      if (value === undefined)
        refuse(
          `${field} is required, must be text without control characters and must fit within ${limit} characters.`,
        );
    }
    // The holder's name alone cannot tell the checked claim from a newer one under the same name.
    if (op.assignment === undefined)
      refuse(
        'invalid arguments: assignment (required for action release: the assignment get_task showed for the holder you checked, null when it showed none)',
      );
    if (op.inactive !== true)
      refuse(
        'Assignment release requires inactive: true after checking the holder stopped, with holder, assignment, activity_check and preserved progress. Send that evidence; age alone is insufficient.',
      );
  } else if (
    [op.holder, op.assignment, op.inactive, op.activityCheck, op.progress].some((value) => value !== undefined)
  ) {
    refuse('holder, assignment, inactive, activityCheck and progress require action release.');
  }
  if (op.met !== undefined && op.action !== 'accepted') refuse('met requires action accepted.');
  if (op.action === 'duplicate') {
    if (op.duplicateOf === undefined || op.duplicateOf === op.taskId)
      refuse('duplicateOf must identify another open task retaining the complete request.');
  } else if (op.duplicateOf !== undefined) refuse('duplicateOf requires action duplicate.');
}

/** A direction changes the work itself. It cannot grant permission, waive a
 * check, release the holder or change the answers on the task. */
async function reviseWork(task: Task, op: TaskMaintenance): Promise<TaskWrite> {
  if (task.status === 'closed' || isDecision(task) || task.type === 'decision' || task.type === 'epic' || task.choices)
    refuse(
      'revise is for open work. File a child task for a new outcome. Record a decision or approval on its own request.',
    );
  if (op.proposalVersion !== (await proposalVersionOf(task)))
    refuseAnswer('proposal_version', 'The work changed. Read the current brief and reconcile the change with it.');
  const description = op.description!;
  const acceptance = op.acceptance!;
  if (description.trim() === task.description.trim() || !changedOutstandingCriteria(acceptance, task.acceptance).length)
    refuse('Update the description and add or replace an unchecked acceptance criterion for the changed outcome.');
  const verified = (text: string) =>
    criteriaOf(text)
      .filter((c) => c.ticked)
      .map((c) => c.text);
  if (JSON.stringify(verified(task.acceptance)) !== JSON.stringify(verified(acceptance)))
    refuse('Keep verified criteria unchanged. Record completion separately with its evidence.');
  const decision = `Scope revised for proposal ${op.proposalVersion}. No permission granted.\nQuote: ${op.quote}\nSource: ${op.source}`;
  return {
    expectedVersion: task.version,
    set: { description, acceptance },
    comment: revisedAcceptance(task, acceptance, op.checks, decision + '\n\n') ?? decision,
  };
}

/** Everything a disposition reads before it writes. */
export interface MaintenanceInput extends Surroundings {
  readonly operation: TaskMaintenance;
  readonly task: Task;
  /** The version of the task's proposal as it stands. */
  readonly proposalVersion: string;
  /** The task `duplicateOf` names, as read; undefined when it names none or none was found. */
  readonly duplicate?: Task;
  readonly actor: string;
  /** The owner a relayed answer names as giving it, as a pick's chooser and an
   * owner-performed action's performer: the person the sender acts for, else the sender. */
  readonly owner: string;
  /** The person the sender acts for; null for a sender that acts for nobody, as a service does. */
  readonly person: string | null;
  readonly at: string;
}

/** The comment an owner answer leaves: who relayed what, and its quote, source and proposal version. */
function answerNote(op: TaskMaintenance, task: Task, actor: string): string {
  const label = offeredOf(task)?.options.find((entry) => entry.key === op.option)?.label;
  const what =
    op.action === 'accepted'
      ? 'accepted it as done'
      : task.type === 'gate'
        ? op.action === 'declined'
          ? 'declined'
          : op.action === 'owner_performed'
            ? task.steps === null
              ? 'the action was done by the owner, not by an agent'
              : 'the steps were done by the owner'
            : 'approved'
        : op.option === undefined
          ? null
          : `chose (${op.option}) ${label ?? ''}`.trim();
  return (
    `Owner answer relayed by ${actor}${what === null ? '' : `: ${what}`}.` +
    `\nQuote: ${op.quote}\nSource: ${op.source}\nProposal version: ${op.proposalVersion}` +
    (op.explanation === undefined ? '' : `\n${op.explanation}`) +
    (op.evidence === undefined ? '' : `\nEvidence: ${op.evidence}`) +
    (op.action === 'declined'
      ? task.steps === null
        ? '\nApproval declined. The recorded action must not happen. Continue only the remaining authorized work.'
        : '\nThe owner will not do these steps. Continue only the remaining authorized work.'
      : '')
  );
}

/**
 * The one write that records an owner answer an agent relays, or
 * evidence-backed maintenance, or null when it is recorded already. An
 * answer names the proposal version the owner saw, and is refused when the
 * proposal has changed since; its quote is recorded as given. Retiring a
 * request records no permission and leaves its action blocked.
 */
export function maintenanceWrite(input: MaintenanceInput): TaskWrite | null {
  const { operation: op, task, comments, actor, at, duplicate } = input;
  const ownerAnswer = isOwnerAnswer(op.action);
  if (op.proposalVersion !== input.proposalVersion)
    return ownerAnswer
      ? refuseAnswer('proposal_version', 'The proposal changed after the owner saw it; show it again.')
      : refuse('proposal_version: The task changed after you read it; read it again with get_task.');
  const previous = maintenanceOf(task);
  const identity = JSON.stringify(op);
  const declined = op.action === 'declined';
  const historicalAction = op.action === 'obsolete' || op.action === 'superseded' || declined;
  const correcting = historicalAction && approvalReviewReason(task) !== undefined;
  const same = !correcting && previous?.identity === identity && previous?.by === actor;
  if (same && task.status === 'closed' && previous?.correctedClose === true) return null;
  const gate = task.type === 'gate';
  const performed = op.action === 'owner_performed';
  if (
    ownerAnswer &&
    [previous, ...eventsOf(previous)].some((event) => {
      if (!isRecord(event)) return false;
      const disputed = event.disputed;
      return (
        isRecord(disputed) &&
        (event.source === op.source || (Array.isArray(disputed.sources) && disputed.sources.includes(op.source!)))
      );
    })
  )
    return refuseAnswer(
      'source',
      'The owner disputed the answer recorded from this source; record their new answer with its own source.',
    );
  if ((declined || op.action === 'approved') && !gate)
    return refuseAnswer('action', `${op.action} is for an approval, and ${task.id} is not one; send action answer.`);
  if (op.action === 'answer' && gate && task.steps === null) return undecidedApproval(task);
  if (performed && !gate)
    return refuseAnswer(
      'action',
      `owner_performed is for an approval, and ${task.id} is not one; send action answer, or completed with evidence.`,
    );
  if (op.action === 'accepted' && gate)
    return refuseAnswer(
      'action',
      `accepted closes a task as done, and ${task.id} is a request to the owner; send ${gateAnswers(task)}.`,
    );
  if ((op.action === 'answer' || op.action === 'approved') && task.steps !== null)
    return refuseAnswer(
      'action',
      `${task.id} asks the owner to do steps, not to approve; record their report that they did them with owner_performed, or declined.`,
    );
  const retiring = ['completed', 'obsolete', 'superseded', 'duplicate'].includes(op.action);
  const closed = task.status === 'closed';
  if (correcting && (!op.explanation?.trim() || !op.evidence?.trim()))
    refuse('A historical approval correction requires both explanation and evidence.');
  // An approval in force that still covers the gate's request as it stands now.
  const approved =
    gate && previous?.permission === 'approved-scope-only' && !previous.disputed && previous.scope === requestOf(task);
  // On a closed approval only the owner's report that they did the action may
  // follow an actual answer. A flagged historical mismatch has no answer to replace.
  if (closed && !same && !correcting && !(approved && performed)) {
    if (gate && historicalAction && !ownerAnswer)
      return refuse('Only a historical approval flagged for review can be corrected.');
    if (!ownerAnswer)
      return refuse('status is closed. Use update_task with status open before recording a different disposition.');
    if (!gate)
      return refuseAnswer(
        'task',
        `${task.id} is closed; reopen it with update_task status open, then record the answer.`,
      );
    return refuseAnswer(
      'task',
      task.steps !== null
        ? `${task.id} is already closed; get_task shows how it ended.`
        : performed
          ? `${task.id}'s request changed after it was approved, or its approval was withdrawn; the owner's report does not complete it.`
          : `${task.id} is already answered and closed; only owner_performed may follow its approval.`,
    );
  }
  if (gate && ['routine', 'release', 'completed'].includes(op.action)) {
    return refuse(
      'action cannot complete an approval or make it routine from implementation evidence. Record the owner’s answer, owner_performed with their completed result, or obsolete to retire an unnecessary request.',
    );
  }
  if (op.action === 'completed' && task.type === 'decision') {
    return refuse(
      'A completed implementation does not prove a business decision was approved. Record its owner answer or why the decision is obsolete.',
    );
  }
  const holder = task.assignee ?? '';
  if (!correcting && !ownerAnswer && op.action !== 'release' && holder && !sameActor(holder, actor)) {
    return refuse(`Check ${holder}’s activity and release its abandoned assignment before maintaining this task.`);
  }
  if (
    op.action === 'release' &&
    (holder !== op.holder || op.assignment !== task.assignment) &&
    !(same && holder === '')
  ) {
    return refuse(
      `The assignment changed: ${holder || 'nobody'} holds ${task.id} under assignment ${task.assignment ?? 'none'}. Nothing was freed. Check the current holder before releasing it.`,
    );
  }

  const draft = new Draft(task);
  /** The owner answer's own effect on the task, applied after the dependents'. */
  let answer: (() => void) | null = null;
  if (op.action === 'accepted') {
    // Only a person accepts a task over its criteria, so a sender acting for nobody has no acceptance to relay.
    if (input.person === null)
      return refuseAnswer(
        'action',
        `accepted records the acceptance of the person you act for, and you act for nobody; the person closes ${task.id} with Done, my call in the web app.`,
      );
    if (!closed) {
      decisionClose(task, input, 'task');
      const acceptance = {
        by: input.person,
        relayed: { by: actor, source: op.source!, quote: op.quote! },
        criteria: acceptedCriteria(task, op.met!, 'met'),
      };
      answer = () => {
        draft.close = { reason: op.explanation ?? ACCEPTED_REASON, resolution: 'done', acceptance };
      };
    }
  } else if (ownerAnswer && !correcting) {
    if (!isDecision(task) && !same && !(gate && approved))
      return refuseAnswer(
        'task',
        `${task.id} does not wait on a person’s answer; close completed work with close_task and its evidence.`,
      );
    const settled = same && task.status === 'open' && !task.labels.includes('human');
    if (gate) {
      if (op.option !== undefined)
        return refuseAnswer(
          'option',
          `${task.id} is a request to the owner, which takes no option; send ${gateAnswers(task)} with no option.`,
        );
      decisionClose(task, input, 'task');
      if (!closed) {
        const reason = declined
          ? task.steps === null
            ? 'Owner declined the recorded scope; the action must not happen'
            : 'Owner declined to do the steps'
          : performed
            ? 'Done by the owner'
            : 'Owner approved the recorded scope';
        answer = () => {
          draft.close = { reason, resolution: declined ? 'wont-do' : 'done' };
        };
      }
    } else {
      const option = op.option;
      if (option !== undefined) {
        const offered = offeredOf(task)?.options.map((entry) => entry.key) ?? [];
        if (offered.length === 0) return refuseAnswer('option', `${task.id} offers no options; leave option out.`);
        if (!offered.includes(option))
          return refuseAnswer(
            'option',
            `${task.id} offers ${listed(offered.map((key) => `(${key})`))}, not (${option}).`,
          );
      }
      if (!closed && !settled) {
        if (task.type === 'decision') decisionClose(task, input, 'task');
        // A pick hands the task back to agents, who close it with the implementation.
        answer =
          option === undefined
            ? () => draft.handBack(true)
            : () => {
                pickInto(draft, option, undefined, input, input.owner, at, false, false, 'task');
              };
      }
    }
  }

  const events = eventsOf(previous);
  if (!same && events.length >= 64)
    return refuse(
      'events already contains 64 recorded dispositions. Keep the history and request owner review before adding another.',
    );
  if (!same) {
    const reviewOwner = op.action === 'answer' && !gate ? input.person : null;
    draft.reviewOwnerAnswer = reviewOwner !== null;
    // The owner's words are kept as `response`, the name NoticeOS's record gave them.
    const { quote, ...fields } = op;
    draft.metadata[MAINTENANCE] = {
      identity,
      by: actor,
      at,
      ...(fields as unknown as JsonObject),
      ...(ownerAnswer ? askedAndAnswered(task, op.option, quote) : {}),
      events: withPrevious(previous),
      ...(ownerAnswer ? { verification: 'agent-recorded', answerMode: 'relayed' } : {}),
      ...(reviewOwner === null ? {} : { owner: reviewOwner }),
      ...(ownerAnswer && gate
        ? { outcome: declined ? 'declined' : performed ? 'owner-performed' : 'approved', approved: !declined }
        : {}),
      ...(performed ? { performedBy: input.owner, recordedBy: actor } : {}),
      // On a closed approval the owner's report completes the approval in
      // force rather than standing as one: a dispute looks past it.
      ...(performed && closed ? { follows: true } : {}),
      ...(correcting ? { correctedClose: true } : {}),
      permission: op.action === 'approved' && gate ? 'approved-scope-only' : 'none',
    };
  }
  const disposition = ownerAnswer
    ? answerNote(op, task, actor)
    : `Task maintenance: ${op.action}. ${op.explanation}\nEvidence: ${op.evidence}` +
      (op.action === 'release' ? `\nActivity checked: ${op.activityCheck}\nProgress preserved: ${op.progress}` : '') +
      (gate && retiring
        ? task.steps === null
          ? '\nRequest retired. No permission to perform the action was granted.'
          : '\nRequest retired. Its steps are not recorded as done.'
        : '');
  if (correcting) draft.comment = `Historical approval corrected.\n${disposition}`;
  else if (!comments.some((comment) => comment.author === actor && comment.text === disposition))
    draft.comment = disposition;
  if (op.action === 'duplicate') {
    if (!duplicate || duplicate.id !== op.duplicateOf || duplicate.status === 'closed') {
      return refuse('The duplicate must name an open task retaining the complete scope.');
    }
    if (
      gate &&
      (duplicate.type !== 'gate' ||
        duplicate.awaitType !== 'human' ||
        duplicate.description !== task.description ||
        stepsAsked(duplicate) !== stepsAsked(task) ||
        gatedPullRequest(duplicate) !== gatedPullRequest(task))
    ) {
      return refuse(
        task.steps === null
          ? 'Duplicate approvals must retain exactly the same requested scope, pull request included.'
          : 'A duplicate request must ask for exactly the same steps, with the same context.',
      );
    }
    // A link the two have, of any type, stays as it is.
    if (![...task.dependencies, ...task.dependents].some((link) => link.taskId === op.duplicateOf))
      draft.addLinks.push({ taskId: op.duplicateOf!, type: 'related' });
  }
  if (gate && (retiring || declined) && !closed) {
    for (const dependent of waiting(input)) {
      const other = draft.other(dependent);
      if (op.action === 'duplicate' && !dependent.dependencies.some((link) => link.taskId === op.duplicateOf))
        other.addLinks.push({ taskId: op.duplicateOf!, type: 'blocks' });
      const why = op.explanation === undefined ? '' : `: ${op.explanation}`;
      other.comment =
        task.steps === null
          ? excludedApproval(task, `${declined ? 'declined' : 'retired'}${why}`)
          : `Request ${task.id} for steps ${declined ? 'declined' : 'retired'}${why}. Its steps are not recorded as done. Continue only the remaining authorized work.`;
      if (op.action !== 'duplicate' && handedBackWith(dependent)) other.handBack(true);
    }
  }
  if (correcting) {
    draft.correctApprovalClose = {
      reason: `${op.explanation}\nEvidence: ${op.evidence}`,
      resolution: declined ? 'wont-do' : 'no-longer-needed',
    };
  } else if (!closed && retiring) {
    const resolution: TaskResolution =
      op.action === 'duplicate'
        ? 'duplicate'
        : op.action === 'obsolete' || op.action === 'superseded'
          ? 'no-longer-needed'
          : 'already-handled';
    // Every open child and approval still needs its own disposition.
    decisionClose(task, input);
    draft.close = {
      reason: `${op.explanation}\nEvidence: ${op.evidence}`,
      resolution,
      ...(op.duplicateOf === undefined ? {} : { duplicateOf: op.duplicateOf }),
    };
  } else if (ownerAnswer) {
    if (gate && !closed && !declined)
      handBackOnApproval(
        draft,
        input,
        performed
          ? `The owner's report that they did the action of ${task.id} themselves is recorded, so no agent does it.`
          : undefined,
      );
    answer?.();
  } else if (!closed && (op.action === 'routine' || op.action === 'release') && !(same && holder === '')) {
    draft.handBack(op.action === 'routine', op.action === 'release' && task.status !== 'in_progress');
  }
  return draft.write();
}

// ─── Running them ─────────────────────────────────────────────────────────────

/**
 * `write`, naming the answer it records when `task` is an approval that gates
 * a pull request, so the store keeps it to post there: `person` is whose
 * answer it is, and `relayedBy` the agent that relays it. A write that
 * records no answer, as a retirement does, is left as it is.
 */
function answering(task: Task, write: TaskWrite | null, person: string, relayedBy: string | null): TaskWrite | null {
  const record = write?.metadata?.[MAINTENANCE];
  const pullRequest = gatedPullRequest(task);
  if (write === null || write.correctApprovalClose !== undefined || !isRecord(record) || pullRequest === null)
    return write;
  // A dispute keeps the record it withdraws, marked disputed.
  // A person's own approval is recorded as answer, an approval an agent relays as approved.
  const answer = isRecord(record.disputed)
    ? 'withdrawn'
    : record.action === 'answer' || record.action === 'approved'
      ? 'approved'
      : record.action === 'owner_performed'
        ? 'performed'
        : record.action === 'declined'
          ? 'declined'
          : null;
  return answer === null ? write : { ...write, answered: { pullRequest, answer, by: person, relayedBy } };
}

/** Has the store post an answer that `write` landed on GitHub now. A replayed write landed none. */
async function told(context: WriteContext, result: WriteResult, write: TaskWrite | null): Promise<void> {
  if (write?.answered !== undefined && !result.replayed) await context.approvalAnswered?.(result.task.id);
}

/** What a decision on `task` reads besides it, in one read of the tasks it touches. */
async function surroundings(context: WriteContext, project: Area, task: Task): Promise<Surroundings> {
  const { engine } = context;
  const blockerIds = task.dependencies
    .filter((link) => link.type === 'blocks' && link.status !== 'closed')
    .map((link) => link.taskId);
  const dependentIds = task.dependents
    .filter((link) => link.type === 'blocks' && link.status !== 'closed')
    .map((link) => link.taskId);
  const ids = [...new Set([...blockerIds, ...dependentIds])];
  // A read takes at most a page of ids; an approval can hold more tasks than that.
  const pages = Array.from({ length: Math.ceil(ids.length / TASK_LIMITS.page) }, (_, index) =>
    ids.slice(index * TASK_LIMITS.page, (index + 1) * TASK_LIMITS.page),
  );
  const [comments, read, children] = await Promise.all([
    engine.listComments(project.id, task.id),
    Promise.all(pages.map((page) => engine.getTasks(project.id, page))),
    engine.openDescendantIds(project.id, task.id, TASK_LIMITS.page),
  ]);
  const tasks = read.flat();
  const byId = new Map(tasks.map((entry) => [entry.id, entry]));
  const found = (ids: readonly string[]) => ids.flatMap((id) => byId.get(id) ?? []);
  return {
    comments,
    blockers: found(blockerIds),
    dependents: found(dependentIds),
    children,
  };
}

/** The refusal of a person's answer to a proposal that changed after their page showed it. */
function changedSinceShown(id: string): Refused {
  return new Refused(
    'state',
    'refused: proposalVersion: The proposal changed after the owner saw it; show it again.',
    `${id} changed after this page showed it. Read it again, then answer; your answer was not recorded.`,
    'proposalVersion',
  );
}

/**
 * A person's decision, run as one write: refused unless the sender is a person
 * signed in to the web app, or to a connected app they granted the decide
 * scope, who may change the project, and, when `shown`
 * names the proposal version their page showed, unless that is still the
 * task's proposal.
 */
async function decide(
  context: WriteContext,
  projectId: string,
  taskId: string,
  plan: (task: Task, around: Surroundings, deciding: Deciding) => TaskWrite | null,
  retryRequest: RetryRequest | undefined,
  shown?: string,
): Promise<Written> {
  const { principal } = context;
  if (!principal.scopes.includes(SCOPES.decide)) throw notAPerson();
  const project = await namedAreaOf(context, projectId, 'write');
  const task = await taskOf(context, project, taskId);
  const retry = await retryOf(principal, retryRequest);
  const replay = await recorded(context, project, retry);
  if (replay !== null) return { project, result: replay };
  const actor = actorOf(principal, undefined);
  // The write of the plan that landed: a retry after another write plans again.
  const planned: { write: TaskWrite | null } = { write: null };
  const result = await changing(context, project, task, actor, retry, async (current) => {
    const proposalVersion = await proposalVersionOf(current);
    if (shown !== undefined && shown !== proposalVersion) throw changedSinceShown(current.id);
    const around = await surroundings(context, project, current);
    const write = plan(current, around, {
      actor: actor.name,
      at: context.now(),
      proposalVersion,
      workspaceOwner: principal.kind === 'person' && principal.scopes.includes(SCOPES.manage),
      ...(principal.app === undefined ? {} : { app: principal.app }),
    });
    planned.write = answering(current, write, actor.name, null);
    return planned.write;
  });
  await told(context, result, planned.write);
  return { project, result };
}

/** The refusal a decision from anyone but a person signed in to the web app meets. */
export function notAPerson(): Refused {
  return new Refused(
    'forbidden',
    'refused: only a person signed in to the web app answers a decision, approves an approval, ticks a step, accepts a task as done, frees a task or asks its holder to pause on their own call, or disputes an answer relayed for them. Record an existing owner answer, or release a holder that stopped with its evidence, with reconcile_task.',
    'Only a person signed in to Ntasks answers a decision, approves an approval, ticks a step, accepts a task as done, frees a task or asks its holder to pause on their own call, or disputes an answer relayed for them. Answer it in the Ntasks web app.',
  );
}

export function respond(
  context: WriteContext,
  projectId: string,
  taskId: string,
  response: string,
  retry?: RetryRequest,
  shown?: string,
): Promise<Written> {
  return decide(
    context,
    projectId,
    taskId,
    (task, around, deciding) => responseWrite(task, response, around, deciding),
    retry,
    shown,
  );
}

export function choose(
  context: WriteContext,
  projectId: string,
  taskId: string,
  option: TaskChoiceKey,
  note: string | undefined,
  retry?: RetryRequest,
  shown?: string,
): Promise<Written> {
  return decide(
    context,
    projectId,
    taskId,
    (task, around, deciding) => choiceWrite(task, option, note, around, deciding),
    retry,
    shown,
  );
}

export async function dismiss(
  context: WriteContext,
  projectId: string,
  taskId: string,
  dismissal: Parameters<typeof dismissalWrite>[1],
  retry?: RetryRequest,
  shown?: string,
): Promise<Written> {
  if (dismissal.duplicateOf !== undefined) {
    if (!context.principal.scopes.includes(SCOPES.decide)) throw notAPerson();
    await tasksIn(context, await namedAreaOf(context, projectId, 'write'), [dismissal.duplicateOf]);
  }
  return decide(context, projectId, taskId, (task) => dismissalWrite(task, dismissal), retry, shown);
}

export function decline(
  context: WriteContext,
  projectId: string,
  taskId: string,
  retry?: RetryRequest,
  shown?: string,
): Promise<Written> {
  return decide(context, projectId, taskId, declineWrite, retry, shown);
}

export function approve(
  context: WriteContext,
  projectId: string,
  taskId: string,
  reason: string | undefined,
  retry?: RetryRequest,
  shown?: string,
): Promise<Written> {
  return decide(
    context,
    projectId,
    taskId,
    (task, around, deciding) => approvalWrite(task, reason, around, deciding),
    retry,
    shown,
  );
}

/** A person's report that they did a requested action themselves (performedWrite). */
export function perform(
  context: WriteContext,
  projectId: string,
  taskId: string,
  note: string | undefined,
  retry?: RetryRequest,
  shown?: string,
): Promise<Written> {
  return decide(
    context,
    projectId,
    taskId,
    (task, around, deciding) => performedWrite(task, note, around, deciding),
    retry,
    shown,
  );
}

/** A person's marks on one step of a request that they do steps (stepWrite). */
export function markStep(
  context: WriteContext,
  projectId: string,
  taskId: string,
  marking: StepMarking,
  retry?: RetryRequest,
  shown?: string,
): Promise<Written> {
  return decide(
    context,
    projectId,
    taskId,
    (task, around, deciding) => stepWrite(task, marking, around, deciding),
    retry,
    shown,
  );
}

/** A person freeing a task someone holds, on their own call (releaseWrite). */
export function release(
  context: WriteContext,
  projectId: string,
  taskId: string,
  retry?: RetryRequest,
  shown?: ShownHold,
): Promise<Written> {
  return decide(
    context,
    projectId,
    taskId,
    (task, around, deciding) => releaseWrite(task, around, deciding, shown),
    retry,
  );
}

/** A person asking a task's holder to pause, or withdrawing that request (pauseWrite). */
export function pause(
  context: WriteContext,
  projectId: string,
  taskId: string,
  withdraw: boolean,
  retry?: RetryRequest,
  shown?: ShownHold,
): Promise<Written> {
  const code = pauseCode();
  return decide(
    context,
    projectId,
    taskId,
    (task, _around, deciding) => pauseWrite(task, deciding, { code, withdraw }, shown),
    retry,
  );
}

/** A person accepting a task as done on their own call (acceptanceWrite). */
export function accept(
  context: WriteContext,
  projectId: string,
  taskId: string,
  accepting: Accepting,
  retry?: RetryRequest,
  shown?: string,
): Promise<Written> {
  return decide(
    context,
    projectId,
    taskId,
    (task, around, deciding) => acceptanceWrite(task, accepting, around, deciding),
    retry,
    shown,
  );
}

export function dispute(
  context: WriteContext,
  projectId: string,
  taskId: string,
  retry?: RetryRequest,
): Promise<Written> {
  return decide(
    context,
    projectId,
    taskId,
    (task, around, deciding) => disputeWrite(task, around, deciding.actor, deciding.at, deciding.app),
    retry,
  );
}

/**
 * Records an owner answer an agent relays, or evidence-backed maintenance,
 * for the sender. The answer is recorded as relayed by the sender, against
 * the proposal version the owner saw; the owner can dispute a relayed
 * approval.
 */
export async function reconcileTask(
  context: WriteContext,
  projectId: string,
  operation: TaskMaintenance,
  retryRequest: RetryRequest,
): Promise<Written> {
  checkMaintenance(operation);
  const project = await namedAreaOf(context, projectId, 'write');
  const task = await taskOf(context, project, operation.taskId);
  const retry = await retryOf(context.principal, retryRequest);
  const replay = await recorded(context, project, retry);
  if (replay !== null) return { project, result: replay };
  const actor = actorOf(context.principal, operation.model);
  const owner = context.principal.person ?? actor.name;
  const planned: { write: TaskWrite | null } = { write: null };
  const result = await changing(context, project, task, actor, retry, async (current) => {
    if (operation.action === 'revise') return reviseWork(current, operation);
    const [around, duplicate, proposalVersion] = await Promise.all([
      surroundings(context, project, current),
      operation.duplicateOf === undefined ? null : context.engine.getTask(project.id, operation.duplicateOf),
      proposalVersionOf(current),
    ]);
    const write = maintenanceWrite({
      ...around,
      operation,
      task: current,
      proposalVersion,
      ...(duplicate === null ? {} : { duplicate }),
      actor: actor.name,
      owner,
      person: context.principal.person ?? null,
      at: context.now(),
    });
    planned.write = answering(current, write, owner, actor.name);
    return planned.write;
  });
  await told(context, result, planned.write);
  return { project, result };
}

/** The task as a sender who may not see every project reads it after a write. */
export async function seen(context: WriteContext, task: Task): Promise<Task> {
  return (await linksSeenBy(context)).task(task);
}
