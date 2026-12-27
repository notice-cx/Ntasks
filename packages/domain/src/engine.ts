import type { ReviewTimeEngine } from './review-later.ts';
import type { RuleEngine } from './rules.ts';
/**
 * The task engine's contract: the one interface through which the API, the
 * MCP tools and imports read and change tasks. workers/api implements it in
 * the task store, a Durable Object with its own SQLite database.
 * docs/task-store.md maps each operation NoticeOS used to send to Beads onto
 * these methods.
 *
 * The engine checks the task model's rules; it does not check who may act.
 * The API layer signs the sender in, decides what they may do, and passes the
 * engine an `Actor` it has already authenticated.
 *
 * Every write is one batch, which commits whole or not at all: the change,
 * its history event and its retry record land together. The rules in
 * docs/architecture.md ("Rules every change keeps") are the engine's
 * guarantees, and each method's comment names the ones it relies on.
 */
import type { AreaOverview, AreaOverviewQuery } from './area-overview.ts';
import type { BurndownRead } from './burndown.ts';
import type { HomeRead } from './home.ts';
import type {
  CreateGoalInput,
  Goal,
  GoalHistoryPage,
  GoalId,
  GoalListPage,
  GoalWriteResult,
  ObserveGoalInput,
  UpdateGoalInput,
} from './goals.ts';
import type {
  NewProjectInput,
  ProjectId,
  ProjectListQuery,
  ProjectPage,
  ProjectQuery,
  ProjectsPage,
  ProjectSummary,
  TaskPlanningContext,
} from './projects.ts';
import type {
  Area,
  AreaId,
  CustomField,
  DeliveryStage,
  DependencyType,
  EpicProgress,
  ExternalLink,
  ExternalLinkKind,
  FieldType,
  FieldValue,
  HeldTask,
  Json,
  JsonObject,
  ParentContext,
  IconScheme,
  AreaIcons,
  ProjectProgress,
  StoredAreaIcon,
  Task,
  TaskAcceptance,
  TaskComment,
  TaskEvent,
  TaskResolution,
  TaskStatus,
  TaskStep,
  TaskTestResult,
  TaskType,
  TaskWork,
} from './task.ts';

/** The sender of a write, as the API layer authenticated it. */
export interface Actor {
  /** Recorded as the filer, assignee, closer or author. */
  readonly name: string;
  /** The AI model the sender named, if it is an agent. */
  readonly model?: string;
}

/** An idempotency key: 8 to 128 letters, digits, dots, underscores, colons or hyphens, starting with a letter or digit. */
export const IDEMPOTENCY_KEY = /^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$/u;

/**
 * Makes a write safe to retry. The engine records which tasks or comment the
 * write produced under (`principal`, `operation`, `key`), in the same batch as
 * the write. The same key with the same `requestHash` returns those again,
 * as they stand now, with `replayed: true` and without writing; with a
 * different `requestHash` it is refused as `retry_conflict`. A record is kept
 * for seven days.
 */
export interface Retry {
  /** The authenticated sender's stable identity, not a display name. */
  readonly principal: string;
  /** The operation's name, such as `create_task`. */
  readonly operation: string;
  /** The caller's idempotency key, 8 to 128 characters. */
  readonly key: string;
  /** SHA-256 of the canonical request, as 64 lowercase hexadecimal characters. */
  readonly requestHash: string;
  /**
   * The key was derived from the request, not chosen by its caller. Its record
   * answers only while every task the write left stands at the version it was
   * left at, and a record of new tasks also only for a day; after that the
   * same request is a new write, whose record replaces the old one.
   */
  readonly derived?: boolean;
}

export interface CreateAreaInput {
  readonly id: string;
  readonly key: string;
  readonly name: string;
  readonly prefix: string;
}

/** A change to an Area: each field it names, and only those. */
export interface AreaChange {
  readonly name?: string;
  /** Whether its changes go live by a deploy. */
  readonly deploys?: boolean;
  /** Whether it refuses new tasks. */
  readonly disabled?: boolean;
  /** Its website and the icons read from it, which replace the ones it had; null clears them all. */
  readonly website?: { readonly url: string; readonly icons: AreaIcons } | null;
}

/** A link a new task starts with. */
export interface NewTaskLink {
  /** `depends-on`: the new task waits on `taskId` (for `blocks`) or links to it.
   * `blocks`: `taskId` waits on the new task. */
  readonly direction: 'depends-on' | 'blocks';
  readonly taskId: string;
  readonly type: DependencyType;
}

/** An approval to open. `reason` is its description: the request a person
 * answers. `title` is its title; left out, the reason's first line that is
 * not blank. `pullRequest` is the URL of the pull request it gates, which
 * the approval keeps as its link of kind pull-request. */
export interface ApprovalRequest {
  readonly reason: string;
  readonly title?: string;
  readonly pullRequest?: string;
}

/** A step of a new request that a person do steps: its text, and the command it runs when it runs one. */
export interface NewTaskStep {
  readonly text: string;
  readonly command?: string;
}

/** A request that a person do steps, to open: the gate's title, its context
 * in Markdown as its description, and its steps in order. */
export interface ActionRequest {
  readonly title: string;
  readonly context: string;
  readonly steps: readonly NewTaskStep[];
}

/** A link to a page outside Ntasks, as a write gives it. */
export interface NewExternalLink {
  /** An http or https URL; the engine keeps it as the URL standard writes it. */
  readonly url: string;
  readonly title: string;
  readonly kind?: ExternalLinkKind | null;
}

export interface CreateTaskInput {
  readonly title: string;
  readonly description?: string;
  readonly acceptance?: string;
  readonly notes?: string;
  readonly design?: string;
  readonly estimateMinutes?: number;
  /** `task` when left out. A gate is made with `requestApproval`, never as a type. */
  readonly type?: Exclude<TaskType, 'gate'>;
  readonly priority?: number;
  /** The new task's id becomes the parent's id with the next child number. */
  readonly parentId?: string;
  readonly labels?: readonly string[];
  readonly links?: readonly NewTaskLink[];
  readonly externalLinks?: readonly NewExternalLink[];
  /** Values of the Area's custom fields, by key, each checked against its field. */
  readonly fields?: Readonly<Record<string, FieldValue>>;
  readonly deferUntil?: string;
  readonly dueAt?: string;
  readonly choices?: JsonObject;
  readonly metadata?: JsonObject;
  /** Opens an approval with the new task, in the same batch: a gate the new
   * task waits on until a person answers it. The gate is in the result's `created`. */
  readonly requestApproval?: ApprovalRequest;
  /** Files the task claimed by the actor: assigned to it and in progress. */
  readonly claim?: true;
  /** Files the task closed as done by the actor, held by nobody,
   * with what proves it, as a close records it. Not with `claim` or `requestApproval`. */
  readonly close?: {
    readonly reason: string;
    readonly commit?: string;
    readonly pushed?: boolean;
    readonly pullRequest?: string;
    readonly link?: string;
  };
}

/** Field changes. A key left out is unchanged; `null` clears the field. */
export interface TaskFieldChanges {
  readonly title?: string;
  readonly description?: string;
  readonly acceptance?: string;
  readonly notes?: string;
  readonly design?: string;
  readonly estimateMinutes?: number | null;
  readonly type?: Exclude<TaskType, 'gate'>;
  readonly priority?: number;
  /** Any status but `closed`; a write closes a task with `close`. */
  readonly status?: Exclude<TaskStatus, 'closed'>;
  /** Setting yourself as assignee is a claim: it records your model, and with
   * status `in_progress` the start time. A claim on a task someone else holds
   * is refused as `held` (rule 1); giving it to them directly, or releasing it,
   * is not a claim. */
  readonly assignee?: string | null;
  /** The helper agent the assignee works through. */
  readonly assigneeFor?: string;
  /** Work details, each replacing the one the task has. With the helper, they
   * belong to the assignee: a write that releases the task, gives it to
   * someone else or closes it clears them, and one that leaves it held by
   * nobody, or closed, cannot set them. */
  readonly work?: TaskWork;
  readonly parentId?: string | null;
  readonly deferUntil?: string | null;
  readonly dueAt?: string | null;
  readonly choices?: JsonObject | null;
  /** A person's pick of one of the task's choices. */
  readonly choice?: JsonObject | null;
  /** A person's marks on a request's steps, as the whole list. Only a gate
   * that asks for steps has them, and each step keeps its text and command. */
  readonly steps?: readonly TaskStep[];
}

/**
 * One change to an existing task, written as one batch. Every part named here
 * lands together or not at all, so an operation that NoticeOS ran as several
 * Beads commands, such as recording a person's choice, commenting and
 * closing, is one write.
 */
export interface TaskWrite {
  /** The task's version when the caller read it. If the task has changed
   * since, the write is refused as `version_conflict` (rules 1 and 2). */
  readonly expectedVersion: number;
  readonly set?: TaskFieldChanges;
  readonly addLabels?: readonly string[];
  readonly removeLabels?: readonly string[];
  /** An internal marker on a direct or sourced relayed answer to a person's question or choice. */
  readonly reviewOwnerAnswer?: true;
  /** Merged into the task's metadata; a key set to `null` is removed. */
  readonly metadata?: Readonly<Record<string, Json | null>>;
  /** Links from this task to others. A `blocks` link that would close a loop
   * of tasks waiting on each other is refused as `cycle`. */
  readonly addLinks?: readonly { readonly taskId: string; readonly type: DependencyType }[];
  readonly removeLinks?: readonly string[];
  /** Links to pages outside Ntasks. One to a URL the task already links to
   * replaces its title and kind. A URL may not be both added and removed. */
  readonly addExternalLinks?: readonly NewExternalLink[];
  /** The URLs of external links to take off. */
  readonly removeExternalLinks?: readonly string[];
  /** Values of the Area's custom fields, by key; null takes a value off.
   * A retired field takes no new value, though its value can be taken off. */
  readonly setFields?: Readonly<Record<string, FieldValue | null>>;
  /** Opens an approval: a gate task that this task waits on until a person
   * answers it. The new gate's id is in the result's `created`. */
  readonly requestApproval?: ApprovalRequest;
  /** Opens a request that a person do steps: a gate this task waits on until
   * they tick every step. Not with `requestApproval`. The new gate's id is in
   * the result's `created`. */
  readonly requestAction?: ActionRequest;
  /** Closes the task, recording the actor as the closer. Refused on a task
   * that is already closed. A close as done with a commit or a pull request
   * URL starts the task's delivery at built, or at committed with `pushed: false`. */
  readonly close?: {
    readonly reason: string;
    readonly resolution: TaskResolution;
    readonly duplicateOf?: string;
    /** 7 to 64 lowercase hexadecimal characters (COMMIT_SHA). */
    readonly commit?: string;
    /** With a commit and no pull request, false: the commit is only on the machine that made it. One the store knows a
     * push brought onto a default branch starts where that push left it all the same. */
    readonly pushed?: boolean;
    /** An http or https URL. */
    readonly pullRequest?: string;
    /** With done: an http or https URL that shows the work, such as a document or a dashboard. */
    readonly link?: string;
    /** With done, and with no commit, pull request or link: a person's
     * acceptance of the task as done on their own call. The API layer decides
     * that the sender may record it; only a person's decision does. */
    readonly acceptance?: TaskAcceptance;
    /** The test run that shows the close: its command, result, counts and commit. */
    readonly test?: TaskTestResult;
  };
  /** Internal historical approval correction, with its evidence in metadata and a comment. */
  readonly correctApprovalClose?: {
    readonly reason: string;
    readonly resolution: 'no-longer-needed' | 'wont-do';
  };
  /** Opens a closed task again. Its earlier close stays in its history (rule 6). */
  readonly reopen?: true;
  /** A comment added in the same change, such as the answer behind it. */
  readonly comment?: string;
  /** A trusted GitHub merge recorded with a note while acceptance keeps the task open. Internal only. */
  readonly githubMerge?: {
    readonly pullRequest: string;
    readonly commit: string;
    readonly at: string;
    readonly deployedAt?: string;
    readonly headCommit?: string;
  };
  /** How `comment` changes the task's pinned comments. Only with `comment`. */
  readonly pins?: CommentPins;
  /** The test run `comment` reports. Only with `comment`. */
  readonly test?: TaskTestResult;
  /** The helper and session `comment`'s history event names, in place of
   * those of the task's hold, such as for a late report from an earlier
   * assignment under the holder's name. Only with `comment` and no `set`;
   * it changes no work details. Internal. */
  readonly commentThrough?: { readonly actorFor: string | null; readonly session: string | null };
  /** The answer this write records on an approval that gates a pull request,
   * kept with it until GitHub was told. Internal. */
  readonly answered?: ApprovalAnswer;
  /** Changes to other tasks of the same Area, in the same batch: a decision
   * on an approval that also tells, or hands back, the tasks waiting on it. */
  readonly others?: readonly OtherTaskWrite[];
}

/** An answer to an approval that gates a pull request, which is posted there once it lands. */
export interface ApprovalAnswer {
  /** The pull request it gates, as its URL on GitHub. */
  readonly pullRequest: string;
  /** Approved, done by the person themselves, declined, or a relayed approval withdrawn by a dispute. */
  readonly answer: 'approved' | 'performed' | 'declined' | 'withdrawn';
  /** The person whose answer it is. */
  readonly by: string;
  /** The agent that relayed it; null for a person's own answer in the web app or a connected app. */
  readonly relayedBy: string | null;
}

/**
 * How a new comment changes its task's pinned comments: it can be pinned
 * itself, and unpin earlier pinned comments of the same task, such as facts
 * it corrects. Pinning never changes the task's version, as a comment does not.
 */
export interface CommentPins {
  /** Pins the new comment. */
  readonly pin?: true;
  /** Pinned comments of the task to unpin, by id; each must be pinned. At most TASK_LIMITS.unpin. */
  readonly unpin?: readonly string[];
}

/**
 * A change to another task, riding with a write. Each names the version it
 * read, as the write does, and the whole write is refused as
 * `version_conflict` when the task moved since. One that only adds a comment
 * leaves the task's version as it is, as `addComment` does.
 */
export interface OtherTaskWrite extends Omit<
  TaskWrite,
  'requestApproval' | 'requestAction' | 'others' | 'pins' | 'test' | 'correctApprovalClose'
> {
  readonly taskId: string;
}

/** Where a move puts one task: under `parentId`, in the Area the move names. */
export interface TaskPlacement {
  readonly taskId: string;
  /** The task's version when the caller read it (rule 2). */
  readonly expectedVersion: number;
  /** The task it goes under: one of the Area's, or another task of the same
   * move, named by its id before the move. Null puts it under none. */
  readonly parentId: string | null;
}

/** A task a move gave a new id: its id before the move, and after. */
export interface MovedId {
  readonly from: string;
  readonly to: string;
}

export interface MoveResult {
  /** Each task the move placed, as it stands after it, in the order placed. */
  readonly tasks: readonly Task[];
  /** The tasks whose id the move changed, in the order placed. */
  readonly moved: readonly MovedId[];
  /** The epics the move closed or reopened on its own, deepest first, when it changed any. */
  readonly epics?: readonly Task[];
  /** True when a retry returned the recorded answer and nothing was written. */
  readonly replayed: boolean;
}

/** A former id of a moved task, and the task's id and Area now. */
export interface FormerId {
  readonly formerId: string;
  readonly taskId: string;
  readonly areaId: AreaId;
}

/** The filters every list of tasks takes. */
export interface TaskFilters {
  /** Only tasks someone can start now. */
  readonly ready?: boolean;
  readonly parentId?: string;
  readonly assignee?: string;
  /** Only tasks carrying every one of these labels. */
  readonly labels?: readonly string[];
  /** Only tasks that hold every one of these words, in their id, title,
   * labels, description, acceptance, notes, design or comments, ignoring
   * case. A word also finds the longer words that start with it. The answer
   * is then the best match first. */
  readonly words?: readonly string[];
  /** Only tasks of these types. */
  readonly types?: readonly TaskType[];
  /** Only tasks created at or after, or before, these times. */
  readonly createdAfter?: string;
  readonly createdBefore?: string;
  /** Only tasks last changed at or after, or before, these times. */
  readonly updatedAfter?: string;
  readonly updatedBefore?: string;
  /** Only tasks whose custom fields hold these values, by key. A
   * multiple-choice field matches a task whose options include the one named. */
  readonly fields?: Readonly<Record<string, string | number | boolean>>;
  /** Only tasks with a change in their history by this writer, through this
   * helper agent, or in this agent session (TaskEvent's actor, actorFor and session). */
  readonly changedBy?: string;
  readonly changedFor?: string;
  readonly changedIn?: string;
}

/** What a board shows: the tasks in the statuses named, and those closed from a time. */
export interface BoardQuery extends TaskFilters {
  /** Every task in these statuses. */
  readonly statuses: readonly Exclude<TaskStatus, 'closed'>[];
  /** Include tasks closed from this time, or all closed tasks with null.
   * A ready-only board leaves closed tasks out. */
  readonly closedSince?: string | null;
  /** Only closed tasks at these stages of delivery, whenever they closed, or
   * with `closedSince` from that time. No open task has a stage, so the
   * statuses are left out of a read by stage. */
  readonly stages?: readonly DeliveryStage[];
  /** Leaves the tasks' external links unread, so each task's `externalLinks`
   * is empty. For a caller that shows a page of the board: it reads the
   * page's links with `listExternalLinks`, and no other task's. */
  readonly withoutExternalLinks?: true;
}

/** A page of ready tasks, with unassigned Next work first and urgency within each group. */
export interface ReadyTaskPageQuery extends Omit<TaskFilters, 'ready'> {
  readonly limit: number;
  readonly offset: number;
}

/** A page of the tasks that hold every one of `words`, best match first. */
export interface SearchQuery extends BoardQuery {
  readonly words: readonly string[];
  /** Leaves out a gate that is part of a task (`Task.partOf`), which that task lists as its request. */
  readonly standalone?: true;
  /** At most this many, or null for every match. */
  readonly limit: number | null;
  readonly offset: number;
}

/** One task's links to pages outside Ntasks, ordered by URL. */
export interface TaskExternalLinks {
  readonly taskId: string;
  readonly externalLinks: readonly ExternalLink[];
}

/** One Area's tasks carrying a label, by id, a page at a time. */
export interface LabelQuery {
  readonly label: string;
  /** 1 to TASK_LIMITS.page. */
  readonly limit: number;
  /** Only tasks whose id sorts after this one: the previous page's `next`. */
  readonly after?: string;
}

export interface LabelPage {
  readonly tasks: readonly Task[];
  /** The last task's id when more remain; null on the last page. */
  readonly next: string | null;
}

export interface DecisionImpactQuery {
  /** 1 to TASK_LIMITS.page. */
  readonly limit: number;
  /** Only tasks whose id sorts after this one: the previous page's `next`. */
  readonly after?: string;
  /** Read current readiness with every open blocker counted. */
  readonly answered: boolean;
}

export interface DecisionImpactPage {
  /** First answered page only. Null while queued, omitted without a current review. */
  readonly review?: MaintenanceReceipt | null;
  readonly tasks: readonly { readonly id: string; readonly title: string; readonly ready: boolean }[];
  /** The last task's id when more remain; null on the last page. */
  readonly next: string | null;
}

/** A recorded answer or criterion revision for a returning agent to inspect. */
export type MaintenanceReview =
  | {
      readonly id: number;
      readonly kind: 'decision';
      readonly taskId: string;
      readonly revision: number;
      readonly by: string;
      readonly at: string;
      readonly question: string;
      readonly answer: string;
      readonly owner: string;
      readonly recordedBy: string;
      readonly relayed: boolean;
      readonly source: string | null;
      readonly proposalVersion: string;
      readonly choice?: { readonly option: string; readonly label: string };
    }
  | {
      readonly id: number;
      readonly kind: 'goal';
      readonly goalId: GoalId;
      readonly revision: number;
      readonly criterionVersion: number;
      readonly by: string;
      readonly at: string;
    };

export interface MaintenanceInbox {
  /** Candidate pages advance even when prior owner answers protect every record on this page. */
  readonly approvalConflicts?: readonly { taskId: string; areaId: AreaId; reviewReason: string }[];
  readonly nextApproval?: string;
  /** Workspace-wide reviews name their Area. An Area-scoped reply already carries the Area in its request. */
  readonly reviews: readonly (MaintenanceReview & { readonly areaId?: AreaId })[];
  readonly next: number | null;
  /** One closed task with multiple open findings whose scope needs review. */
  readonly unclassifiedDiscoveries?: { readonly taskId: string; readonly areaId: AreaId; readonly count: number };
  readonly recheck?: {
    readonly taskId: string;
    readonly areaId: AreaId;
    readonly title: string;
    readonly lastActivityAt: string;
  };
}

export const MAINTENANCE_OUTCOMES = ['routine', 'reviewed', 'follow_up'] as const;
export type MaintenanceOutcome = (typeof MAINTENANCE_OUTCOMES)[number];

export interface MaintenanceDisposition {
  readonly outcome: MaintenanceOutcome;
  readonly reason: string;
}

export interface MaintenanceReceipt extends MaintenanceDisposition {
  readonly id: number;
  readonly by: string;
  readonly at: string;
  readonly taskId: string | null;
}

export interface ChangePage {
  /** Events after the requested sequence number, oldest first. */
  readonly events: readonly TaskEvent[];
  /** The sequence number to ask after next; unchanged when there were none. */
  readonly lastSeq: number;
}

/** What agent statistics count of one task: who holds or closed it, with the
 * models they named, when it was created, started and closed, and where its
 * change is. No text of the task. */
export interface WorkItem {
  readonly id: string;
  readonly areaId: AreaId;
  readonly type: TaskType;
  readonly awaitType: 'human' | null;
  readonly status: TaskStatus;
  readonly priority: number;
  readonly assignee: string | null;
  readonly assigneeModel: string | null;
  readonly createdAt: string;
  readonly startedAt: string | null;
  readonly updatedAt: string;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly closedModel: string | null;
  readonly pullRequest: string | null;
  readonly commit: string | null;
  readonly mergeCommit: string | null;
  readonly stage: DeliveryStage | null;
  readonly mergedAt: string | null;
  readonly liveAt: string | null;
}

/** A parent's completed children, ordered by closure time and ID, newest first. */
export interface ClosedChildrenPage {
  readonly items: readonly {
    readonly id: string;
    readonly title: string;
    readonly issueType: string;
    readonly resolution: string | null;
    readonly closedAt: string;
  }[];
  readonly nextCursor: string | null;
}

/** What the wins feed reads of one task (workers/api/src/wins.ts): a change
 * merged or live, a person's answer to its choices, or an epic or an approval
 * closed as done, or a task with close evidence. No description or comments. */
export interface WinItem {
  readonly id: string;
  readonly areaId: AreaId;
  readonly type: TaskType;
  readonly title: string;
  readonly status: TaskStatus;
  readonly resolution: TaskResolution | null;
  readonly closedAt: string | null;
  readonly closedBy: string | null;
  readonly closedModel: string | null;
  readonly closeReason?: string | null;
  readonly closeLink?: string | null;
  readonly closeTest?: TaskTestResult | null;
  /** The option a person chose, as the task records it, with `at` and `by`. */
  readonly choice: JsonObject | null;
  readonly pullRequest: string | null;
  readonly commit: string | null;
  readonly mergeCommit: string | null;
  readonly stage: DeliveryStage | null;
  readonly mergedAt: string | null;
  readonly liveAt: string | null;
  /** For an epic closed as done: its direct children closed as done. 0 for any other task. */
  readonly done: number;
  /** The Area key when this completion is the backing task of a registered Project. */
  readonly projectAreaKey?: string;
}

/** The wins of a time span, and whether any change shipped before it. */
export interface WinsRead {
  readonly items: readonly WinItem[];
  /** Whether a change in these Areas reached merged or live before the span began. */
  readonly shippedBefore: boolean;
}

/** The stages a signal says a change reached: built once its commit is pushed. Only a close starts a task at committed. */
export const SIGNAL_STAGES = ['built', 'merged', 'live'] as const satisfies readonly DeliveryStage[];
export type SignalStage = (typeof SIGNAL_STAGES)[number];

/** A repository's word that pull requests or commits reached a stage. */
export interface DeliverySignal {
  readonly stage: SignalStage;
  /** Pull request URLs, written as the task's delivery records them. */
  readonly pullRequests: readonly string[];
  /** Commits, each 7 to 64 lowercase hexadecimal characters (COMMIT_SHA). */
  readonly commits: readonly string[];
  /**
   * With live: only tasks recorded as merged at or before this time, as UTC
   * ISO 8601 text. A deploy that started before a task's merge was a preview
   * of it, not the deploy that shipped it.
   */
  readonly mergedBy?: string;
  /**
   * When the change reached the stage, as the sender knows it, such as the
   * time GitHub merged a pull request, in UTC ISO 8601 text. Left out, or
   * later than the signal's arrival, it is the arrival.
   */
  readonly at?: string;
  /**
   * With merged: the commit that brought the named commits onto the default
   * branch, such as the newest commit of a push. Each task the signal moves
   * records it as its merge commit, which a later live signal for that commit
   * matches. Left out, a merged signal that names one commit records that one.
   */
  readonly mergeCommit?: string;
  /**
   * The repository the change reached, as owner/name. Each task the signal
   * moves records it when it has none yet, so a check of the repository's
   * host can later read the deploy of a task that closed with only a commit.
   */
  readonly repository?: string;
  /**
   * Tasks named by id, such as on a commit message's `Refs:` line: each moves
   * as if its own commit were named, so a commit rewritten by a rebase still
   * finds its task.
   */
  readonly taskIds?: readonly string[];
  /**
   * For a task in `taskIds`, the commit that names it. A task whose commit was
   * not pushed records this one instead, unless the signal names its own too:
   * a rebase before the push renamed it, and the repository has only this one.
   * A task named by several of its ids records the commit of the first in
   * `taskIds`.
   */
  readonly taskCommits?: Readonly<Record<string, string>>;
  /**
   * With a push whose commit messages name `taskIds`: its branch. A message
   * can name a task for another commit than its own, so a task whose commit
   * was not pushed moves by its id only when its work named this branch. Left
   * out, the sender names the tasks itself, and each moves.
   */
  readonly branch?: string;
}

/**
 * How a signal treats the Areas of the tasks it names. With
 * `turnOnDeploys`, a `live` signal first marks each such Area that does
 * not deploy as one that does, unless `except` names it, so its tasks go
 * live: a deploy its repository reported shows the Area deploys.
 */
export interface DeliveryOptions {
  readonly turnOnDeploys?: { readonly except: readonly string[] };
}

/** A task a signal moved, and the stage it moved to. */
export interface DeliveryMove {
  readonly taskId: string;
  readonly areaId: AreaId;
  readonly stage: DeliveryStage;
}

/**
 * A repository whose changes moved a task, and whether a merge there is the
 * change going live, as in a repository with no deploy. A task's change
 * reached the repository its delivery records, or else the one its GitHub
 * pull request is in.
 */
export interface Repository {
  /** owner/name, in lowercase. */
  readonly name: string;
  /** A merged signal moves the tasks whose change reached it straight to live. */
  readonly mergesLive: boolean;
}

/** A repository's setting as a write left it, and the tasks at merged it moved to live. */
export interface RepositoryResult {
  readonly repository: Repository;
  readonly moved: readonly DeliveryMove[];
}

export interface WriteResult {
  readonly task: Task;
  /** Tasks the write made as well, such as the gate of a requested approval. */
  readonly created: readonly Task[];
  /** The existing open approval the write linked to instead of opening another. */
  readonly reusedApproval?: Task;
  /** The comment the write added to `task`, when it added one. */
  readonly comment?: TaskComment;
  /** The epics the write closed or reopened on its own, deepest first, when it changed any (STATE-22). */
  readonly epics?: readonly Task[];
  /** True when a retry returned the recorded answer and nothing was written. */
  readonly replayed: boolean;
}

/** A new custom field. */
export interface DefineFieldInput {
  readonly key: string;
  readonly name: string;
  readonly type: FieldType;
  /** For a choice field, its options in order; for any other type, left out. */
  readonly options?: readonly string[];
}

export interface FieldResult {
  readonly field: CustomField;
  /** True when a retry returned the recorded answer and nothing was written. */
  readonly replayed: boolean;
}

export interface CommentResult {
  readonly comment: TaskComment;
  readonly replayed: boolean;
}

export interface TaskEngine extends RuleEngine, ReviewTimeEngine {
  maintenanceInbox(
    area: AreaId | readonly AreaId[],
    options: { after: number; limit: number; afterApproval?: string; includeDiscoveryReview?: boolean },
  ): Promise<MaintenanceInbox>;
  resolveMaintenance(
    areaId: AreaId,
    id: number,
    disposition: MaintenanceDisposition,
    actor: Actor,
  ): Promise<MaintenanceReceipt>;
  listAreas(): Promise<readonly Area[]>;
  areaOverview(areaId: AreaId, query: AreaOverviewQuery): Promise<AreaOverview>;
  /** A compact workspace read for the enabled Areas the caller may read. With `reader`, a person's id, the
   * requests that person set aside for later are left out before the requests are counted. */
  home(areaIds: readonly AreaId[], reader?: string | null): Promise<HomeRead>;
  goalPlacement(areaId: AreaId, taskId: string): Promise<GoalId | null>;
  setGoalPlacement(
    areaId: AreaId,
    taskId: string,
    goalId: GoalId | null,
    actor: Actor,
    retry?: Retry,
  ): Promise<WriteResult>;
  listGoals(areaId: AreaId, page: { readonly limit: number; readonly after?: GoalId }): Promise<GoalListPage>;
  goal(areaId: AreaId, goalId: GoalId): Promise<Goal | null>;
  goalHistory(
    areaId: AreaId,
    goalId: GoalId,
    page: { readonly limit: number; readonly before?: number },
  ): Promise<GoalHistoryPage>;
  createGoal(areaId: AreaId, input: CreateGoalInput, actor: Actor, retry?: Retry): Promise<GoalWriteResult>;
  updateGoal(
    areaId: AreaId,
    goalId: GoalId,
    input: UpdateGoalInput,
    actor: Actor,
    retry?: Retry,
  ): Promise<GoalWriteResult>;
  observeGoal(
    areaId: AreaId,
    goalId: GoalId,
    input: ObserveGoalInput,
    actor: Actor,
    retry?: Retry,
  ): Promise<GoalWriteResult>;
  area(areaId: AreaId): Promise<Area | null>;
  createArea(input: CreateAreaInput): Promise<Area>;
  updateArea(areaId: AreaId, change: AreaChange): Promise<Area>;
  areaIcon(areaId: AreaId, scheme: IconScheme): Promise<StoredAreaIcon | null>;
  /** The repositories whose changes moved a task, by name; with an Area, only
   * those its own tasks at merged or live reached. */
  listRepositories(areaId?: AreaId): Promise<readonly Repository[]>;
  /**
   * Sets whether a merge in a repository is its change going live. Turned
   * on, it also moves each task at merged whose change reached the
   * repository to live, at the time it merged, in the same batch, each move
   * a change with its history (rules 2 and 4). Refused as not_found for a
   * repository whose changes moved no task.
   */
  setRepository(name: string, mergesLive: boolean, actor: Actor): Promise<RepositoryResult>;

  /** Null when the Area holds no such task. */
  getTask(areaId: AreaId, taskId: string): Promise<Task | null>;
  /** Of these ids, the ones that are a moved task's former id, each with the
   * task's id and Area now, in one read through the former ids' key. */
  formerIds(taskIds: readonly string[]): Promise<readonly FormerId[]>;
  /** These tasks of the Area, in one read; an id the Area does not hold is left out. */
  getTasks(areaId: AreaId, taskIds: readonly string[]): Promise<readonly Task[]>;
  /** Every task under these tasks of the Area, at any depth and in any
   * status, at most `limit` (1 to TASK_LIMITS.page), in one read through the
   * parent index: its cost follows the tasks under them, not the Area. */
  listUnder(areaId: AreaId, taskIds: readonly string[], limit: number): Promise<readonly Task[]>;
  /** Up to `limit` nonclosed descendants, including those under closed intermediate tasks. */
  openDescendantIds(areaId: AreaId, taskId: string, limit: number): Promise<readonly string[]>;
  /** Up to `limit` open, unparented discoveries that still need a scope decision in this Area. */
  unclassifiedDiscoveryIds(areaId: AreaId, taskId: string, limit: number): Promise<readonly string[]>;
  /** Which of these ids the Area holds, closed or not. */
  findTasks(areaId: AreaId, taskIds: readonly string[]): Promise<readonly string[]>;
  /** A board, in one Area or, with `areaId` null, in every Area:
   * every task it matches, most urgent first (priority, then oldest), in one
   * round trip and not paged. Ready work is worked out on the server (rule 5). */
  listBoard(areaId: AreaId | null, query: BoardQuery): Promise<readonly Task[]>;
  /** An Area ID scopes the board. An array limits a workspace-wide result to readable Areas. */
  readyTaskPage(
    scope: AreaId | readonly AreaId[] | null,
    query: ReadyTaskPageQuery,
  ): Promise<{ readonly tasks: readonly Task[]; readonly total: number }>;
  /** The tasks that hold a search's words, in the Areas `scope` names as readyTaskPage reads it. */
  searchTasks(
    scope: AreaId | readonly AreaId[] | null,
    query: SearchQuery,
  ): Promise<{ readonly tasks: readonly Task[]; readonly total: number }>;
  listEpics(areaId: AreaId): Promise<readonly EpicProgress[]>;
  /** Work in this Area directly waiting on its decision, using the same readiness rule as the board. */
  decisionImpact(areaId: AreaId, taskId: string, query: DecisionImpactQuery): Promise<DecisionImpactPage | null>;
  /** Delivery work at every depth. An epic outside the area or one that does not exist has no summary. */
  projectProgress(areaId: AreaId, epicId: string): Promise<ProjectProgress | null>;
  listBoundedProjects(areaId: AreaId, query: ProjectListQuery): Promise<ProjectsPage>;
  boundedProject(areaId: AreaId, projectId: ProjectId, query: ProjectQuery): Promise<ProjectPage | null>;
  boundedProjectSummary(areaId: AreaId, projectId: ProjectId): Promise<ProjectSummary | null>;
  createBoundedProject(areaId: AreaId, input: NewProjectInput, actor: Actor, retry?: Retry): Promise<WriteResult>;
  /** Every task of the Area carrying the label, in every status and closed
   * of any age, by id. Its cost follows the tasks carrying the label, not the
   * Area's size. */
  listLabelled(areaId: AreaId, query: LabelQuery): Promise<LabelPage>;
  /** The external links of these tasks, reading theirs and no other task's;
   * with `kind`, only their links of that kind. A task with none, or that
   * does not exist, is left out. */
  listExternalLinks(taskIds: readonly string[], kind?: ExternalLinkKind): Promise<readonly TaskExternalLinks[]>;
  /** The Area's custom fields, retired ones included, in the order they were defined. */
  listFields(areaId: AreaId): Promise<readonly CustomField[]>;
  /** What agent statistics count, for the tasks of these Areas that are in
   * progress or blocked or that closed at or after `closedSince`, in one
   * statement whatever the number of Areas. */
  listWork(areaIds: readonly AreaId[], closedSince: string): Promise<readonly WorkItem[]>;
  /**
   * The wins from `from` until `to` in these Areas: changes that reached
   * merged or live, answers a person gave to a task's choices, and epics and
   * approvals closed as done. It reads the tasks not closed and the tasks
   * closed from `closedSince` on through their indexes, so a change merged
   * after its task closed is found while that close is at or after
   * `closedSince`. Its cost follows that window, not the history.
   */
  listWins(
    areaIds: readonly AreaId[],
    from: string,
    to: string,
    closedSince: string,
    resultDays: readonly { readonly from: string; readonly to: string }[],
  ): Promise<WinsRead>;
  /**
   * What a burn-down from `from` counts in these Areas (burndown.ts): the
   * tasks not closed and those closed at or after `from`, each through its
   * index, and whether any closed before it. Its cost follows the open tasks
   * and that window, not the history.
   */
  listBurndown(areaIds: readonly AreaId[], from: string): Promise<BurndownRead>;
  /** The open tasks `assignee` holds, in every Area, most urgent first, in
   * one statement through the assignee index: its cost follows the tasks held. */
  listHeld(assignee: string): Promise<readonly HeldTask[]>;
  /** The earliest time after `time` at which any task stops being deferred,
   * or a request set aside for later comes back, or null when none will.
   * Ready work and Home can change then without any write, since a deferred
   * parent holds its children back even once it is closed, so a cached read
   * of them stays true until that time. */
  nextDeferralAfter(time: string): Promise<string | null>;
  listComments(areaId: AreaId, taskId: string): Promise<readonly TaskComment[]>;
  /** The task's full record and the authoritative planning links carried by its root. */
  taskDetail(
    areaId: AreaId,
    taskId: string,
  ): Promise<{
    task: Task;
    planning: TaskPlanningContext | null;
    hasClosedChildren: boolean;
    signals?: import('./verification.ts').WorkSignals;
  } | null>;
  closedChildren(areaId: AreaId, taskId: string, after?: string): Promise<ClosedChildrenPage>;
  /** What the task's parent holds for it (ParentContext), cut to
   * PARENT_CONTEXT_LIMITS; null when the task has no parent or the Area
   * holds no such task. Its cost follows the parent's pinned comments and
   * children, not the parent's other comments or the Area's size. */
  parentContext(areaId: AreaId, taskId: string): Promise<ParentContext | null>;
  /** The task's changes, newest first. */
  listHistory(
    areaId: AreaId,
    taskId: string,
    options: { readonly limit: number; readonly beforeSeq?: number },
  ): Promise<readonly TaskEvent[]>;
  /** The sequence number of the latest change, or 0 before the first: where
   * a client that has just read a board starts reading changes. */
  latestChange(): Promise<number>;
  /** Every change after `after`, across Areas or in one, for clients that keep a copy. */
  listChanges(query: { readonly after: number; readonly limit: number; readonly areaId?: AreaId }): Promise<ChangePage>;
  /** For each of these tasks that lacks a part its type expects, what it
   * lacks (`missingSections` in lint.ts). A task lacking none, or not in the
   * Area, is left out. */
  lint(areaId: AreaId, taskIds: readonly string[]): Promise<ReadonlyMap<string, readonly string[]>>;

  /** The answer of an earlier createTask or writeTask with this retry
   * identity, its tasks as they stand now and `replayed: true`, or null when no
   * write in the last seven days used the key. A key used for a different
   * request or Area is refused as `retry_conflict`. The API reads it before
   * checking a rule that the write's own effect would break, such as a close's
   * rule that the task is open, so a retried close answers instead of being
   * refused. */
  recordedWrite(areaId: AreaId, retry: Retry): Promise<WriteResult | null>;
  /** Records a retry identity for a write that changed nothing, with the task
   * as its answer, so a retry of it replays and the same key with another
   * request is refused as `retry_conflict`. It writes only the retry record:
   * the task's version and history stay as they were. Refused as
   * `version_conflict`, recording nothing, when the task is no longer at
   * `expectedVersion`, so the caller reads the task again and decides again. */
  recordUnchanged(areaId: AreaId, taskId: string, expectedVersion: number, retry: Retry): Promise<WriteResult>;

  /** The answer of an earlier moveTasks with this retry identity, its tasks as
   * they stand now, wherever they moved since, and `replayed: true`, or null
   * when no move in the last seven days used the key; refused as
   * `retry_conflict` as recordedWrite is. */
  recordedMove(retry: Retry): Promise<MoveResult | null>;

  createTask(areaId: AreaId, input: CreateTaskInput, actor: Actor, retry?: Retry): Promise<WriteResult>;
  /** Changes an existing task in one batch (rules 1 to 4). */
  writeTask(areaId: AreaId, taskId: string, write: TaskWrite, actor: Actor, retry?: Retry): Promise<WriteResult>;
  /**
   * Puts tasks of any Area of the store into Area `areaId`, each
   * under the parent its placement names, in one batch (rules 2 to 4). A task
   * from another Area takes a new id with this Area's prefix: the next
   * child id of its new parent, or a new key; its old id becomes a former id
   * (formerIds) and everything filed under it follows it. A task from another
   * Area moves only with every task under it among the placements, which
   * keep their parents. Other tasks that name a moved task as their parent or
   * the task they duplicate follow it too, each with its own history event.
   * The epics a task leaves or joins close or reopen as a write's do. A
   * placement that leaves a task where it is changes nothing.
   */
  moveTasks(areaId: AreaId, placements: readonly TaskPlacement[], actor: Actor, retry?: Retry): Promise<MoveResult>;
  /** Defines a custom field in the Area. A key the Area has used,
   * retired or not, is refused as `invalid`. */
  defineField(areaId: AreaId, input: DefineFieldInput, actor: Actor, retry?: Retry): Promise<FieldResult>;
  /** Retires a custom field: it takes no new values from then on. Retiring a
   * retired field changes nothing. */
  retireField(areaId: AreaId, key: string, actor: Actor, retry?: Retry): Promise<FieldResult>;
  /**
   * Moves the closed tasks of these Areas that a signal names to its
   * stage: each committed, built or merged task whose pull request, commit or
   * merge commit matches one the signal names. A built signal moves only
   * committed tasks, and one that names a single pull request records it on
   * each task it names that has none. Two commits match when one is a
   * prefix of the other. An Area that does not deploy stops its tasks at
   * merged, and a repository whose merges go live moves its tasks to live on
   * either signal. A task never moves back, so a repeated signal moves nothing. A
   * merged signal that names exactly one commit records it as the merge
   * commit of each task it moves. Each move is a change with its history
   * (rules 2 and 4), all in one batch.
   */
  reportDelivery(
    areaIds: readonly AreaId[],
    signal: DeliverySignal,
    actor: Actor,
    options?: DeliveryOptions,
  ): Promise<readonly DeliveryMove[]>;
  /** Adds a comment, pinning it or unpinning others as `pins` says. It does
   * not change the task's version, so it never conflicts with a write. */
  addComment(
    areaId: AreaId,
    taskId: string,
    text: string,
    actor: Actor,
    retry?: Retry,
    pins?: CommentPins,
    test?: TaskTestResult,
  ): Promise<CommentResult>;
}

/**
 * Why the engine refused a write. The first three can come from the database's
 * write guard (workers/api/src/store/migrations/0001_task_store.sql), which reports them
 * as "ntasks refused: <refusal>".
 */
export const TASK_REFUSALS = [
  'not_found',
  'version_conflict',
  'cycle',
  'held',
  'retry_conflict',
  'invalid',
  'unclassified_discoveries',
] as const;
export type TaskRefusal = (typeof TASK_REFUSALS)[number];

/** The refusals the database's write guard can report. */
export const GUARD_REFUSALS = ['not_found', 'version_conflict', 'cycle'] as const satisfies readonly TaskRefusal[];

export class TaskRefused extends Error {
  override name = 'TaskRefused';
  readonly refusal: TaskRefusal;
  constructor(refusal: TaskRefusal, message: string) {
    super(message);
    this.refusal = refusal;
  }
}

const GUARD_MESSAGE = /ntasks refused: ([a-z_]+)/u;

/** The guard refusal named in a database error message, or null when the error came from elsewhere. */
export function guardRefusalOf(message: string): (typeof GUARD_REFUSALS)[number] | null {
  const name = GUARD_MESSAGE.exec(message)?.[1];
  return (GUARD_REFUSALS as readonly string[]).includes(name ?? '') ? (name as (typeof GUARD_REFUSALS)[number]) : null;
}
