/**
 * The task rules the pages share, as plain functions: how a status, a
 * priority and a close are named, which tasks wait on a person and what they
 * ask, and the order every list uses. Carried over from NoticeOS's task board
 * so both apps rank and word the same tasks the same way.
 */
import { actorIdentity, modelIdentity, TASK_RESOLUTIONS, type TaskResolution } from '@ntasks/domain';
import type {
  LiveTask,
  NamesActors,
  TaskActor,
  TaskChoiceKey,
  TaskChoiceOption,
  TaskChoices,
  TaskDelivery,
  TaskStep,
} from '../api/types';

export const IN_PROGRESS = 'in_progress';
/** The stored status the pages call Parked. */
export const PARKED = 'deferred';

/** The five statuses as the pages word them, with the key a filter address uses. */
export const TASK_STATUSES = [
  { key: 'open', label: 'Open', stored: 'open' },
  { key: 'in-progress', label: 'In progress', stored: IN_PROGRESS },
  { key: 'blocked', label: 'Blocked', stored: 'blocked' },
  { key: 'parked', label: 'Parked', stored: PARKED },
  { key: 'closed', label: 'Closed', stored: 'closed' },
] as const;
export type StatusKey = (typeof TASK_STATUSES)[number]['key'];

export function statusKey(stored: string): StatusKey | null {
  return TASK_STATUSES.find((status) => status.stored === stored)?.key ?? null;
}

/** Most recent closes first, with undated work last and ties ordered by descending task ID. */
export function closedTaskOrder(
  a: { id: string; closedAt?: string | null },
  b: { id: string; closedAt?: string | null },
): number {
  const aAt = Date.parse(a.closedAt ?? '');
  const bAt = Date.parse(b.closedAt ?? '');
  const aTime = Number.isNaN(aAt) ? -Infinity : aAt;
  const bTime = Number.isNaN(bAt) ? -Infinity : bAt;
  return bTime - aTime || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
}

/** Priority 0 to 4 as the pages word it. */
export const PRIORITY_BANDS = ['top', 'high', 'normal', 'low', 'lowest'] as const;
export type PriorityBand = (typeof PRIORITY_BANDS)[number];

/** A priority outside 0 to 4 still lands in exactly one band. */
export function priorityBand(priority: number): PriorityBand {
  return PRIORITY_BANDS[Math.min(Math.max(Math.trunc(priority), 0), 4)] ?? 'normal';
}

/** Each resolution's words on screen. */
export const RESOLUTION_LABELS: Readonly<Record<TaskResolution, string>> = Object.freeze({
  done: 'Done',
  'wont-do': "Won't do",
  duplicate: 'Duplicate',
  'cant-reproduce': "Can't reproduce",
  'already-handled': 'Already handled',
  'no-longer-needed': 'No longer needed',
});

/** The close as done on a person's own call, as the Close menu names it. */
export const ACCEPT_LABEL = 'Done, my call';

/** A person's answer to an approval whose action they did themselves, as its button names it. */
export const PERFORMED_LABEL = 'Did it myself';

/** A number of criteria waived, as the pages word it: 1 criterion, 2 criteria. */
export function waivedCount(count: number): string {
  return count === 1 ? '1 criterion' : `${count} criteria`;
}

/** Each stage of a closed task's delivery as the pages word it. */
const STAGE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  committed: 'Not pushed',
  built: 'Built',
  merged: 'Merged',
  live: 'Live',
});

/** A stage's word; one this build does not know is drawn as itself. */
export function stageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? stage;
}

/** What a closed task's change can wait for. */
export type DeliveryWait = 'push' | 'merge' | 'deploy';

/**
 * What a closed task's change waits for: a push while its commit is only on
 * its author's machine, a merge while it is built, and a deploy while it is
 * merged in a project whose changes go live by one; null when it waits for
 * nothing.
 */
export function deliveryWait(
  task: Pick<LiveTask, 'status' | 'delivery' | 'issueType'>,
  deploys: boolean,
): DeliveryWait | null {
  // A decision and an approval ship no code, whatever an older close recorded.
  if (task.status !== 'closed' || task.issueType === 'decision' || task.issueType === 'gate') return null;
  const stage = task.delivery?.stage;
  if (stage === 'committed') return 'push';
  if (stage === 'built') return 'merge';
  return stage === 'merged' && deploys ? 'deploy' : null;
}

/** A close where nothing shipped. */
export type NotDone = Exclude<TaskResolution, 'done'>;
export const NOT_DONE: readonly NotDone[] = TASK_RESOLUTIONS.filter(
  (resolution): resolution is NotDone => resolution !== 'done',
);

/** An approval a task waits on, which a person answers. */
export function isGate(task: Pick<LiveTask, 'issueType'> & { awaitType?: string | null }): boolean {
  return task.issueType === 'gate' || (task.awaitType ?? null) !== null;
}

type AskFacts = Pick<LiveTask, 'issueType' | 'status' | 'labels' | 'ready' | 'awaitType'> &
  Pick<Partial<LiveTask>, 'choices' | 'choice' | 'steps'>;

/**
 * Whether a task waits on a person: an open approval a person answers, or a
 * ready task labelled `human` that nobody has answered. A parked or closed
 * task waits on nobody.
 */
export function waitsOnPerson(task: AskFacts): boolean {
  if (task.status === PARKED || task.status === 'closed') return false;
  if (isGate(task)) return (task.awaitType ?? 'human') === 'human';
  return (task.choice ?? null) === null && task.issueType !== 'epic' && task.labels.includes('human') && task.ready;
}

/** What a task waiting on a person asks of them. */
export type InboxAsk = 'approve' | 'answer' | 'choose' | 'do' | 'done';

export function askVerb(task: Pick<AskFacts, 'issueType' | 'awaitType' | 'choices' | 'choice' | 'steps'>): InboxAsk {
  if (isGate(task)) return (task.steps ?? null) === null ? 'approve' : 'do';
  if ((task.choices ?? null) !== null && (task.choice ?? null) === null) return 'choose';
  return task.issueType === 'decision' ? 'answer' : 'done';
}

/** How many of a request's steps are ticked. */
export function stepsDone(steps: readonly Pick<TaskStep, 'done'>[]): number {
  return steps.filter((step) => step.done !== null).length;
}

export function inboxAsk(task: AskFacts): InboxAsk | null {
  return waitsOnPerson(task) ? askVerb(task) : null;
}

/** Links that keep the waiting task out of ready work. */
export function isBlockingLink(type: string): boolean {
  return type === 'blocks';
}

/** An option as a sentence names it: "(b) Keep the old page". */
export function choiceName(option: TaskChoiceKey, label: string): string {
  return `(${option}) ${label}`;
}

/** The options in the order they are drawn: the recommended one first. */
export function choiceOrder(choices: TaskChoices): readonly TaskChoiceOption[] {
  return [
    ...choices.options.filter((option) => option.recommended),
    ...choices.options.filter((option) => !option.recommended),
  ];
}

/** The reason a close where nothing shipped carries: the person's note, else the resolution's words. */
export function closeAsReason({
  resolution,
  note,
  duplicateOf,
}: {
  resolution: NotDone;
  note?: string;
  duplicateOf?: string;
}): string {
  const words = note?.trim() ?? '';
  if (words !== '') return words;
  const label = RESOLUTION_LABELS[resolution];
  return duplicateOf === undefined ? label : `${label} of ${duplicateOf}`;
}

const DISMISSED = 'Dismissed';

/** What a closed task's reason adds under "Closed as …": the closer's note,
 * or null when the reason only repeats the resolution or delivery details. */
export function closeNote(
  reason: string | null | undefined,
  resolution: TaskResolution,
  duplicateOf: string | null,
  delivery?: TaskDelivery | null,
): string | null {
  const text = reason?.trim() ?? '';
  if (text === '') return null;
  if (resolution === 'done' && delivery?.pullRequest && delivery.mergeCommit) {
    // Automatic merge closures store a reason that repeats the pull request and commit already displayed.
    const mergeReason =
      `Closed by the merge of ${delivery.pullRequest} as ${delivery.mergeCommit.slice(0, 7)}, which GitHub reported; ` +
      "the task's work named that pull request.";
    if (text === mergeReason) return null;
  }
  if (resolution === 'done') return text;
  if (text === DISMISSED) return null;
  if (text.startsWith(`${DISMISSED}: `)) return text.slice(DISMISSED.length + 2).trim() || null;
  return text === closeAsReason({ resolution, ...(duplicateOf === null ? {} : { duplicateOf }) }) ? null : text;
}

/** The name the API sent with the read for an id, or null when it sent none. */
export function sentName(actor: string, actors?: readonly TaskActor[]): string | null {
  const name = actors?.find((person) => person.principalId === actor)?.displayName;
  return name?.trim() ? name : null;
}

/** A person's name for an id the API sent with the read; any other name as it is. */
export function actorLabel(actor: string, actors?: readonly TaskActor[]): string {
  return sentName(actor, actors) ?? actorIdentity(actor).name;
}

/** The names a list read a page at a time was sent with, from every page of it. */
export function actorsOf(pages: readonly NamesActors[] | undefined): readonly TaskActor[] {
  return pages?.flatMap((page) => page.actors ?? []) ?? [];
}

/** A model as a reader is shown it, such as Claude Opus 5.5 for `claude-opus-5.5`; null when none was named. */
export function modelLabel(model: string | null | undefined): string | null {
  return modelIdentity(model)?.name ?? null;
}

/**
 * Who closed a task and the model they named, and the model a claimer named:
 * the server's own fields when it sends them, else the metadata keys
 * NoticeOS's API carries them under. The one place they are read is here.
 */
const CLOSED_BY = 'noticeos_closed_by';
const CLOSED_MODEL = 'noticeos_closed_model';
const CLOSED_AT = 'noticeos_closed_at';
const CLAIMED_MODEL = 'noticeos_claimed_model';
/** A recorded close more than a minute from the task's close time belongs to an earlier close. */
const SAME_CLOSE_MS = 60_000;

function metadataText(metadata: Record<string, unknown> | null, name: string): string | null {
  const value = metadata?.[name];
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

export function closeAttribution(
  task: Pick<LiveTask, 'status' | 'closedAt' | 'metadata' | 'closedBy' | 'closedModel'>,
): { by: string; model: string | null } | null {
  if (task.status !== 'closed' || task.closedAt === null) return null;
  // The server's own fields describe the current close; the metadata keys may describe an earlier one.
  if (task.closedBy) return { by: task.closedBy, model: modelLabel(task.closedModel) };
  const by = metadataText(task.metadata, CLOSED_BY);
  const at = Date.parse(metadataText(task.metadata, CLOSED_AT) ?? '');
  if (by === null || !Number.isFinite(at) || Math.abs(at - Date.parse(task.closedAt)) > SAME_CLOSE_MS) return null;
  return { by, model: modelLabel(metadataText(task.metadata, CLOSED_MODEL)) };
}

export function filedAttribution(
  task: Pick<LiveTask, 'filedBy' | 'filedModel'>,
): { by: string; model: string | null } | null {
  return task.filedBy ? { by: task.filedBy, model: modelLabel(task.filedModel) } : null;
}

export function claimedModel(task: Pick<LiveTask, 'metadata' | 'assigneeModel'>): string | null {
  return modelLabel(task.assigneeModel ?? metadataText(task.metadata, CLAIMED_MODEL));
}

/** A board row: a task with the project key it was read from. */
export interface BoardTask extends LiveTask {
  project: string;
  actors?: readonly TaskActor[];
  /** What answering this task lets proceed: the open tasks it alone holds back. */
  proceeds?: readonly { id: string; title: string; priority: number }[];
  /** On a request in Waiting for you that is part of a task on the same board (`partOf`), that task: the row shows it. */
  partOfTask?: BoardTask;
}

function touchedAt(task: Pick<LiveTask, 'updatedAt'>): number {
  const parsed = Date.parse(task.updatedAt ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function restRank(task: Pick<LiveTask, 'status'>): number {
  if (task.status === 'closed') return 2;
  if (task.status === PARKED) return 1;
  return 0;
}

/** The board's one order: live work, then parked, then closed; within each,
 * priority, then whatever has gone longest untouched. */
export function boardOrder(a: BoardTask, b: BoardTask): number {
  const rank = restRank(a) - restRank(b);
  if (rank !== 0) return rank;
  if (a.priority !== b.priority) return a.priority - b.priority;
  return touchedAt(a) - touchedAt(b);
}

/** Decisions: the most urgent work an answer releases first, then the one
 * that releases most, approvals before questions, then the oldest. An
 * approval takes the urgency of the work it holds, not its own. */
export function inboxOrder(a: BoardTask, b: BoardTask): number {
  const urgency = (task: BoardTask) => {
    const released = (task.proceeds ?? []).map((row) => row.priority);
    return Math.min(...(isGate(task) && released.length > 0 ? [] : [task.priority]), ...released);
  };
  const priority = urgency(a) - urgency(b);
  if (priority !== 0) return priority;
  const releases = (b.proceeds?.length ?? 0) - (a.proceeds?.length ?? 0);
  if (releases !== 0) return releases;
  const gate = Number(isGate(b)) - Number(isGate(a));
  if (gate !== 0) return gate;
  return touchedAt(a) - touchedAt(b);
}

/** A board's rows, with each task's project and what answering it lets proceed. */
export function boardRows(project: string, tasks: readonly LiveTask[], actors?: readonly TaskActor[]): BoardTask[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return tasks.map((task) => {
    const proceeds = tasks.filter(
      (other) =>
        other.issueType !== 'epic' &&
        !isGate(other) &&
        other.status !== 'closed' &&
        other.status !== PARKED &&
        other.dependencies.some((edge) => isBlockingLink(edge.type) && edge.id === task.id) &&
        other.dependencies.every(
          (edge) =>
            !isBlockingLink(edge.type) ||
            edge.id === task.id ||
            (byId.get(edge.id)?.status ?? edge.status) === 'closed',
        ),
    );
    return {
      ...task,
      project,
      ...(actors === undefined ? {} : { actors }),
      proceeds: proceeds.map(({ id, title, priority }) => ({ id, title, priority })),
    };
  });
}

/** Whether an open task waits on another task that is not closed. */
export function waitsOnTask(
  task: Pick<LiveTask, 'status' | 'ready' | 'dependencies'>,
  statuses: ReadonlyMap<string, string>,
): boolean {
  return (
    task.status === 'open' &&
    task.dependencies.some((edge) => {
      if (!isBlockingLink(edge.type)) return false;
      const status = statuses.get(edge.id) ?? edge.status;
      return status == null ? !task.ready : status !== 'closed';
    })
  );
}

/** The tasks a task waits on that are not closed yet, by their latest known status. */
export function waitingOn(
  task: Pick<LiveTask, 'dependencies'>,
  statuses: ReadonlyMap<string, string>,
): readonly string[] {
  return task.dependencies
    .filter((edge) => isBlockingLink(edge.type) && (statuses.get(edge.id) ?? edge.status) !== 'closed')
    .map((edge) => edge.id);
}

/** A Markdown checklist's ticked boxes and all its boxes, as Done when writes them; null when it has none. */
export function checklistCount(markdown: string): { done: number; total: number } | null {
  const boxes = [...markdown.matchAll(/^\s*[-*+] \[([ xX])\]/gm)];
  if (boxes.length === 0) return null;
  return { done: boxes.filter((box) => box[1] !== ' ').length, total: boxes.length };
}
