/**
 * Every read and write the app makes goes through one `TasksApi`. The HTTP
 * client below speaks NoticeOS's `/api/tasks` format, which the Ntasks API
 * keeps; `fixture.ts` answers the same calls from data held in the page, for
 * development and tests while no API serves them.
 *
 * The app names an Area by its key in addresses and caches. The HTTP client
 * resolves that key to its Area ID, using the scope spelling the server
 * advertises. A key absent from the catalog cannot reach another Area.
 *
 * Every call but those about the sign-in, its agents and its workspaces
 * (`workspaces`, `account`, `setTimeZone`, `agents`, `revokeAgent`,
 * `createWorkspace` and `renameWorkspace`, which names its workspace in its
 * body) and `workspacesOfTask`, which looks in the workspaces it is given, is
 * made in the workspace `selectWorkspace` chose, and names it in the
 * `x-ntasks-workspace` header. A call takes the workspace selected when it
 * starts, so a call still running after a switch finishes in the workspace it
 * began in.
 */
import type {
  AreaOverview,
  ChangeRuleInput,
  CreateRuleInput,
  ProjectsPage,
  ProjectPage,
  DecisionImpactPage,
  HomePage,
  Rule,
  RuleEvent,
  TaskResolution,
  TaskTemplate,
} from '@ntasks/domain';
import { RULE_ID } from '@ntasks/domain';
import { newRequestId } from '../lib/request-id';
import { taskPrefix } from '../lib/task-path';
import type { GoalDetail, PlanningCalls } from './planning';
import {
  areaFromProject,
  areaServiceFromLegacy,
  legacyGrantsOf,
  projectEditOf,
  projectFromArea,
  type AreaCalls,
} from './areas';
import type {
  Account,
  AreaEdit,
  BurndownPage,
  ChangesPage,
  ClosedChildrenPage,
  CloseOptions,
  AgentList,
  AgentReach,
  ConnectedAgent,
  ConnectedApp,
  DetectedDeploy,
  GitHubAppStart,
  GitHubInstallation,
  GitHubWebhook,
  GitHubWebhookSettings,
  FieldFilters,
  LiveTaskDetail,
  LiveTasksPayload,
  MadeServiceCredential,
  NamesActors,
  NewApp,
  NewArea,
  NewAreaServiceCredential,
  NewInvitation,
  NewProject,
  NewServiceCredential,
  NewTask,
  ProjectEdit,
  ProjectFields,
  ServiceCredential,
  ServiceGrant,
  StepMarking,
  TaskArea,
  TaskChoiceKey,
  TaskCreated,
  TaskEdit,
  TaskField,
  TaskMove,
  TaskProject,
  TaskRepository,
  TaskSearch,
  TasksMoved,
  WinsPage,
  TasksCapabilities,
  Workspace,
  WorkspaceMembers,
  WorkspaceRole,
} from './types';

/** The header that names the workspace a call is made in. */
export const WORKSPACE_HEADER = 'x-ntasks-workspace';

export interface WriteOptions {
  /** Send the write while the page is leaving. */
  keepalive?: boolean;
  /** The retry key. A second attempt at the same submission passes the key
   * the first attempt used, so the server applies it once even when the first
   * attempt's answer was lost; without one, the write gets a new key. */
  idempotencyKey?: string;
}

/** The hold a page showed, which a free or a pause request names so it never acts on a later claim. */
export interface ShownHold {
  holder: string;
  /** Absent when the server sent no assignment. */
  assignment?: number | null;
}

export interface AnswerOptions {
  /** The proposal version the page showed. The server refuses the answer once
   * the task's proposal has changed from it; null sends none. */
  proposalVersion?: string | null;
}

/** One event of a rule, with the names its answer gave. */
export interface RuleActivityEntry extends NamesActors {
  ruleId: string;
  event: RuleEvent;
}

export interface TasksApi extends Partial<AreaCalls>, Partial<PlanningCalls> {
  /** Set false for a sample to keep workspace and sidebar choices in memory only. */
  readonly rememberWorkspace?: boolean;
  /** The server these calls reach. Without it the browser never replays answers. */
  readonly answerOrigin?: string;
  /** A local data source can notify open boards and task pages when another actor writes. */
  subscribeToTasks?(refresh: () => void): () => void;
  /** Fixed time for relative dates in sample data, in milliseconds since the Unix epoch. */
  readonly sampleNow?: number;
  /** The workspace every call that starts after this one is made in, to its end; null names none, as a sender who
   * reaches one may. A late answer selects its own workspace only while its call starts. */
  selectWorkspace(workspaceId: string | null): void;
  /** The workspaces this sign-in reaches, with its role in each. */
  workspaces(signal?: AbortSignal): Promise<readonly Workspace[]>;
  /** Who is signed in. */
  account(signal?: AbortSignal): Promise<Account>;
  /** Only the deployment's admins may create a workspace; its creator becomes its owner. */
  createWorkspace(name: string, options?: WriteOptions): Promise<Workspace>;
  /** Only the workspace's owners may rename it. */
  renameWorkspace(workspaceId: string, name: string, options?: WriteOptions): Promise<Workspace>;
  /** Saves the time zone dates are shown in for the person signed in, an IANA name; null uses the browser's. */
  setTimeZone(timeZone: string | null): Promise<Account>;
  /** The agents the person signed in allowed, in every workspace. */
  agents(signal?: AbortSignal, before?: string): Promise<AgentList>;
  /** End one of their agents: its next call and its next renewal are refused. */
  revokeAgent(clientId: string): Promise<void>;
  capabilities(signal?: AbortSignal): Promise<TasksCapabilities>;
  /** One workspace read for Home. Null means this server does not offer it. */
  home?(signal?: AbortSignal): Promise<(HomePage & NamesActors) | null>;
  requireChecks?(id: string, input: { version: number; required: number[]; serviceId?: string }): Promise<void>;
  rules?(signal?: AbortSignal): Promise<readonly Rule[]>;
  ruleActivity?(signal?: AbortSignal): Promise<readonly RuleActivityEntry[]>;
  rule?(id: string, signal?: AbortSignal): Promise<Rule & NamesActors>;
  createRule?(input: CreateRuleInput): Promise<Rule & NamesActors>;
  changeRule?(id: string, input: ChangeRuleInput): Promise<Rule & NamesActors>;
  projects(signal?: AbortSignal): Promise<readonly TaskProject[]>;
  /** One project's board: unfinished tasks and the last week's closes; with
   * `fields`, only the tasks holding each value. */
  board(project: string, signal?: AbortSignal, fields?: FieldFilters): Promise<LiveTasksPayload>;
  /** One project's closed tasks whose change is built or merged, whenever they closed. */
  delivery(project: string, signal?: AbortSignal): Promise<LiveTasksPayload>;
  task(id: string, project: string, signal?: AbortSignal): Promise<LiveTaskDetail>;
  closedChildren?(id: string, project: string, after: string, signal?: AbortSignal): Promise<ClosedChildrenPage>;
  /** A task link whose original Area is absent from the caller's catalog. */
  formerTask?(id: string, signal?: AbortSignal): Promise<LiveTaskDetail>;
  /**
   * Those of these workspaces that hold a task with this id and let the caller read it. A workspace that could not
   * be read is left out when another holds one; when none does, its error is thrown.
   */
  workspacesOfTask?(id: string, workspaceIds: readonly string[], signal?: AbortSignal): Promise<readonly string[]>;
  listProjects?(area: string, cursor?: string, signal?: AbortSignal): Promise<ProjectsPage>;
  getProject?(
    area: string,
    id: string,
    page: { parent?: string | undefined; cursor?: string | undefined; includeClosed?: boolean | undefined },
    signal?: AbortSignal,
  ): Promise<ProjectPage & NamesActors>;
  decisionImpact?(
    id: string,
    project: string,
    options: { after: string | null; answered: boolean },
    signal?: AbortSignal,
  ): Promise<DecisionImpactPage & NamesActors>;
  /** The tasks of every project this sign-in reaches whose id, title, description, acceptance or labels hold
   * every word of `text`, among unfinished tasks and the last week's closes; a task id names its task first,
   * closed at any time. */
  search(text: string, signal?: AbortSignal, area?: string): Promise<TaskSearch>;
  /** The project's custom fields, retired ones included. */
  fields(project: string, signal?: AbortSignal): Promise<ProjectFields>;
  /** The templates a new task can start from. */
  taskTemplates?(signal?: AbortSignal): Promise<readonly TaskTemplate[]>;
  /** Every change after sequence number `after`, in every project this sign-in reaches, oldest first. */
  changes(after: number, signal?: AbortSignal): Promise<ChangesPage>;
  /** Seven days of wins: changes shipped, answers given and Projects and epics finished, in one Area or every one this
   * sign-in reaches. Without `before`, today and the six days before it; with it (YYYY-MM-DD), the seven
   * days before that day. Days run midnight to midnight in `timeZone`, an IANA zone. */
  wins(options: { project?: string; before?: string; timeZone?: string }, signal?: AbortSignal): Promise<WinsPage>;
  /** The last eight weeks, day by day: the tasks open at each day's end, and those created and closed that day, in
   * one project or every one this sign-in reaches. Days run midnight to midnight in `timeZone`, an IANA zone. */
  burndown(options: { project?: string; timeZone?: string }, signal?: AbortSignal): Promise<BurndownPage>;
  createTask(input: NewTask, options?: WriteOptions): Promise<TaskCreated>;
  updateTask(id: string, project: string, edit: TaskEdit, options?: WriteOptions): Promise<void>;
  /** Move tasks to a project, at its top or under one of its epics. A task moved to another project takes an id
   * with that project's prefix, and its old id still reads it. */
  moveTasks(input: TaskMove, options?: WriteOptions): Promise<TasksMoved>;
  /** A close needs its reason: the evidence, or why nothing shipped. No resolution means done. */
  closeTask(id: string, project: string, reason: string, options?: CloseOptions & WriteOptions): Promise<void>;
  comment(id: string, project: string, text: string, options?: WriteOptions): Promise<void>;
  /** Answer a task waiting on a person: a decision closes with the answer, any other task goes back to ready work. */
  respond(id: string, project: string, response: string, options?: WriteOptions & AnswerOptions): Promise<void>;
  /** Pick one of a decision's options, with an optional note. */
  choose(
    id: string,
    project: string,
    option: TaskChoiceKey,
    note?: string,
    options?: WriteOptions & AnswerOptions,
  ): Promise<void>;
  /** Decline a task waiting on a person. It closes as Won't do unless another resolution is named. */
  dismiss(
    id: string,
    project: string,
    reason?: string,
    options?: CloseOptions & WriteOptions & AnswerOptions,
  ): Promise<void>;
  /** Close a task as done on the person's own call: `met` names the criteria of its Done when that are met,
   * by place from 1, and the rest are recorded as waived. It needs the proposal version the page showed. */
  accept(
    id: string,
    project: string,
    met: readonly number[],
    options?: { reason?: string } & WriteOptions & AnswerOptions,
  ): Promise<void>;
  /** Reopen an approval, or a task accepted as done, whose answer an agent recorded and the person disputes. */
  dispute(id: string, project: string): Promise<void>;
  /** Say that a closed task's change went live, for a deploy no signal reports to Ntasks. Answers the stage it
   * moved to (Merged in a project that does not deploy), or null when it was already there. */
  markLive(id: string): Promise<'merged' | 'live' | null>;
  /** Free a task someone holds, on the person's own call: nobody holds it then, and a comment keeps where it stopped. Refused when the hold the page showed, its holder and assignment, has ended. */
  release(id: string, project: string, shown: ShownHold): Promise<void>;
  /** Ask a task's holder to pause, or with `withdraw` withdraw that request. Ntasks records the request and the
   * holder's reply; it stops nothing. Refused when the hold the page showed has ended. */
  pause?(id: string, project: string, shown: ShownHold, withdraw?: boolean): Promise<void>;
  /** Hide a request from the signed-in person's own Waiting for you until `at`, or with null show it again. The
   * task and everyone else's view of it stay as they are. Answers until when it is hidden: `at`, its due time when
   * that comes first, or null when it is back. Refused once the proposal changed from the one the page showed. */
  reviewLater?(id: string, project: string, at: string | null, options?: AnswerOptions): Promise<string | null>;
  /** Approve the action an approval names. */
  resolveGate(id: string, project: string, reason?: string, options?: WriteOptions & AnswerOptions): Promise<void>;
  declineGate?(id: string, project: string, options?: WriteOptions & AnswerOptions): Promise<void>;
  /** Report that the person achieved a requested outcome themselves: it closes, preserving step marks, and no agent does the action. */
  reportPerformed(id: string, project: string, note?: string, options?: WriteOptions & AnswerOptions): Promise<void>;
  /** Tick, untick, note or mark as stuck one step of a request to do steps. */
  markStep(id: string, project: string, marking: StepMarking, options?: WriteOptions & AnswerOptions): Promise<void>;
  /** Only the workspace's owners may create a project. */
  createProject(input: NewProject, options?: WriteOptions): Promise<void>;
  /** An owner's settings of a project: its name, whether its changes go live by a deploy, whether it takes new
   * tasks, and its website, whose icon the server reads. Answers the project as it stands after. */
  updateProject(project: string, edit: ProjectEdit): Promise<TaskProject>;
  /** The image `icon` names: a project's `icon`, as the project list gives it. */
  projectIcon(icon: string, signal?: AbortSignal): Promise<Blob>;
  /** The workspace's members and pending invitations; only its owners may read them. */
  members(signal?: AbortSignal): Promise<WorkspaceMembers>;
  /** Invite a GitHub account: it joins the workspace when it first signs in. */
  invite(input: NewInvitation, options?: WriteOptions): Promise<void>;
  revokeInvitation(invitationId: string, options?: WriteOptions): Promise<void>;
  removeMember(userId: string, options?: WriteOptions): Promise<void>;
  /** The workspace's connected apps, each with whether the person signed in to it. */
  apps(signal?: AbortSignal): Promise<ConnectedApp[]>;
  /** Register an app that acts as whoever signs in to it; only the workspace's owners may. */
  registerApp(input: NewApp, options?: WriteOptions): Promise<ConnectedApp>;
  /** End the person's own sign-in to an app: its tokens stop working at once. */
  revokeApp(clientId: string): Promise<void>;
  /** Remove an app for everyone; only the workspace's owners may. */
  removeApp(clientId: string): Promise<void>;
  /** The workspace's service credentials, revoked ones included, without their tokens; only its owners may read them. */
  serviceCredentials(signal?: AbortSignal): Promise<ServiceCredential[]>;
  /** Make a service credential; only the workspace's owners may. The answer holds its token, which no later read shows. */
  createServiceCredential(input: NewServiceCredential, options?: WriteOptions): Promise<MadeServiceCredential>;
  /** Revoke a service credential: its token is refused from its next request. */
  revokeServiceCredential(id: string): Promise<void>;
  /** The workspace's GitHub webhook, without its secret; only its owners may read it. */
  githubWebhook(signal?: AbortSignal): Promise<GitHubWebhook>;
  /** Save the webhook's secret, its deploy checks or both; only the workspace's owners may. */
  saveGitHubWebhook(settings: GitHubWebhookSettings): Promise<GitHubWebhook>;
  /** Remove the webhook, after which GitHub's deliveries are refused; only the workspace's owners may. */
  removeGitHubWebhook(): Promise<void>;
  /** Start Connect GitHub: where the browser posts the manifest that makes the workspace's GitHub App. */
  connectGitHub(): Promise<GitHubAppStart>;
  /** Forget the workspace's GitHub App, after which its events are refused. */
  disconnectGitHub(): Promise<void>;
  /** Count a detected deploy check as a deploy, or switch it off. */
  setDeployCheck(name: string, on: boolean): Promise<GitHubWebhook>;
  /** The repositories whose changes moved a task, by name; only the workspace's owners may read them. */
  repositories(signal?: AbortSignal): Promise<TaskRepository[]>;
  /** Say whether a repository's merges go live; turned on, its tasks at Merged move to Live. Answers the
   * repository and the ids of the tasks it moved. */
  setRepository(repository: string, mergesLive: boolean): Promise<{ repository: TaskRepository; moved: string[] }>;
}

type WorkspaceOptionalReads = Required<Pick<TasksApi, 'home' | 'formerTask' | 'rules' | 'rule' | 'ruleActivity'>>;
type RuleWrites = Required<Pick<TasksApi, 'createRule' | 'changeRule'>>;

/** The calls made in one workspace. */
type WorkspaceCalls = Omit<
  TasksApi,
  | 'selectWorkspace'
  | 'workspaces'
  | 'account'
  | 'createWorkspace'
  | 'renameWorkspace'
  | 'setTimeZone'
  | 'agents'
  | 'revokeAgent'
> &
  AreaCalls &
  PlanningCalls &
  WorkspaceOptionalReads &
  RuleWrites & {
    declineGate: NonNullable<TasksApi['declineGate']>;
    pause: NonNullable<TasksApi['pause']>;
    reviewLater: NonNullable<TasksApi['reviewLater']>;
  };

/** Where the owner signs in: the Worker's own page, outside this app. */
export const SIGN_IN_PATH = '/sign-in';

/** Whether a refusal means nobody is signed in, so the next step is signing in. */
export function needsSignIn(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401;
}

/**
 * Whether a failed read is worth trying again: a lost connection or a server
 * error may pass, but a refusal (sign in, not found, a bad request) answers
 * the same way every time, and retrying only delays saying so.
 */
export function retryRead(failures: number, error: unknown): boolean {
  if (error instanceof UnreadableAnswer) return false;
  return failures < 3 && !(error instanceof ApiError && error.status < 500);
}

/** An answer whose shape this app does not know. The server sends the same one again, so it is not retried. */
export class UnreadableAnswer extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnreadableAnswer';
  }
}

/** A refused request, with the server's own sentence when it sent one. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  /** The body field the refusal is about, when the server named one. */
  readonly field: string | null;
  constructor(message: string, status: number, code: string | null, field: string | null = null) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.field = field;
  }
}

/**
 * Which of a form's fields a refusal is about, so its words show under that
 * field: the field the server named, else the one its sentence starts with,
 * as in "prefix must be lowercase letters and digits". Null when it names
 * none of them, or the request failed for another reason.
 */
export function refusedField<Name extends string>(error: unknown, fields: readonly Name[]): Name | null {
  if (!(error instanceof ApiError) || error.status >= 500) return null;
  const named = (error.field ?? /^\s*([A-Za-z]+)/u.exec(error.message)?.[1] ?? '').toLowerCase();
  return fields.find((field) => field.toLowerCase() === named) ?? null;
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const JSON_READ = { accept: 'application/json' } as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** The words a refusal is shown with: the server's `detail` when it wrote one. */
async function refusal(response: Response, what: string): Promise<ApiError> {
  let code: string | null = null;
  let detail: string | null = null;
  let field: string | null = null;
  try {
    const body: unknown = await response.json();
    if (isRecord(body)) {
      code = typeof body.error === 'string' ? body.error : null;
      detail = typeof body.detail === 'string' && body.detail.trim() !== '' ? body.detail : null;
      field = typeof body.field === 'string' ? body.field : null;
    }
  } catch {
    // A body that is not JSON carries no sentence of its own.
  }
  const sentence =
    detail ??
    (response.status === 401
      ? 'Sign in to see your tasks.'
      : response.status === 404
        ? `${what}: not found.`
        : response.status === 401 || response.status === 403
          ? `${what}: this sign-in may not do that.`
          : `${what}: the server answered ${response.status}.`);
  return new ApiError(sentence, response.status, code, field);
}

/** A successful answer's body. A body that is not JSON is an `UnreadableAnswer`, which is not retried. */
async function answerJson(response: Response, unreadable: string): Promise<unknown> {
  try {
    return await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) throw new UnreadableAnswer(unreadable);
    throw error;
  }
}

function readRule(answer: unknown, unreadable: string): Rule & NamesActors {
  const { rule, actors } = isRecord(answer) ? answer : {};
  if (!isRecord(rule) || typeof rule.id !== 'string' || !RULE_ID.test(rule.id) || !Array.isArray(rule.history))
    throw new UnreadableAnswer(unreadable);
  return { ...(rule as unknown as Rule), ...(Array.isArray(actors) ? { actors } : {}) };
}

async function writeRule(
  fetch: Fetch,
  url: string,
  method: 'POST' | 'PATCH',
  input: CreateRuleInput | ChangeRuleInput,
) {
  // Rules reject retry keys. Re-read the rule after an uncertain save before editing its current version.
  const response = await writeJson(fetch, method, url, { ...input }, 'The rule', 'versioned');
  const unreadable = 'The saved rule could not be read.';
  return readRule(await answerJson(response, unreadable), unreadable);
}

/** One project as the server answers it; fields an older server leaves out stay absent. */
function readProject(row: unknown, unreadable: string): TaskProject {
  if (
    !isRecord(row) ||
    typeof row.projectId !== 'string' ||
    typeof row.logicalKey !== 'string' ||
    typeof row.displayName !== 'string' ||
    typeof row.prefix !== 'string'
  ) {
    throw new UnreadableAnswer(unreadable);
  }
  const textOrNull = (value: unknown) => (typeof value === 'string' || value === null ? { ok: true, value } : null);
  const website = textOrNull(row.websiteUrl);
  const icon = textOrNull(row.icon);
  const darkIcon = textOrNull(row.darkIcon);
  return Object.freeze({
    projectId: row.projectId,
    logicalKey: row.logicalKey,
    displayName: row.displayName,
    prefix: row.prefix,
    ...(typeof row.deploys === 'boolean' ? { deploys: row.deploys } : {}),
    ...(typeof row.disabled === 'boolean' ? { disabled: row.disabled } : {}),
    ...(website ? { websiteUrl: website.value as string | null } : {}),
    ...(icon ? { icon: icon.value as string | null } : {}),
    ...(darkIcon ? { darkIcon: darkIcon.value as string | null } : {}),
  });
}

function readArea(row: unknown, unreadable: string): TaskArea {
  if (
    !isRecord(row) ||
    typeof row.areaId !== 'string' ||
    typeof row.key !== 'string' ||
    typeof row.name !== 'string' ||
    typeof row.prefix !== 'string'
  ) {
    throw new UnreadableAnswer(unreadable);
  }
  const nullableText = (value: unknown) => typeof value === 'string' || value === null;
  return Object.freeze({
    areaId: row.areaId,
    key: row.key,
    name: row.name,
    prefix: row.prefix,
    ...(typeof row.deploys === 'boolean' ? { deploys: row.deploys } : {}),
    ...(typeof row.disabled === 'boolean' ? { disabled: row.disabled } : {}),
    ...(nullableText(row.websiteUrl) ? { websiteUrl: row.websiteUrl as string | null } : {}),
    ...(nullableText(row.iconUrl) ? { iconUrl: row.iconUrl as string | null } : {}),
    ...(nullableText(row.darkIconUrl) ? { darkIconUrl: row.darkIconUrl as string | null } : {}),
  });
}

function readAreas(payload: unknown, canonical: boolean): readonly TaskArea[] {
  const unreadable = 'The Area list could not be read.';
  const rows = isRecord(payload) ? payload[canonical ? 'areas' : 'projects'] : undefined;
  if (!Array.isArray(rows)) throw new UnreadableAnswer(unreadable);
  return Object.freeze(
    rows.map((row: unknown) =>
      canonical ? readArea(row, unreadable) : Object.freeze(areaFromProject(readProject(row, unreadable))),
    ),
  );
}

function readFields(payload: unknown, project: string): ProjectFields {
  const unreadable = () => new UnreadableAnswer(`The fields of ${project} could not be read.`);
  if (!isRecord(payload) || !Array.isArray(payload.fields)) throw unreadable();
  const fields = payload.fields.map((row: unknown): TaskField => {
    if (
      !isRecord(row) ||
      typeof row.key !== 'string' ||
      typeof row.name !== 'string' ||
      typeof row.type !== 'string' ||
      !(row.options === null || (Array.isArray(row.options) && row.options.every((o) => typeof o === 'string'))) ||
      !(row.retiredAt === null || typeof row.retiredAt === 'string')
    ) {
      throw unreadable();
    }
    return {
      key: row.key,
      name: row.name,
      type: row.type,
      options: row.options === null ? null : [...(row.options as string[])],
      createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
      retiredAt: row.retiredAt,
    };
  });
  return { project, fields };
}

function readCapabilities(payload: unknown): TasksCapabilities {
  const record = isRecord(payload) ? payload : {};
  const strings = (value: unknown) =>
    Array.isArray(value) && value.every((entry) => typeof entry === 'string') ? (value as string[]) : undefined;
  const operations = strings(record.operations);
  const writableAreas = strings(record.writableAreas);
  const editableFields = strings(record.editableFields);
  return {
    live: record.live === true,
    ...(typeof record.writable === 'boolean' ? { writable: record.writable } : {}),
    ...(typeof record.projectSelection === 'boolean' ? { projectSelection: record.projectSelection } : {}),
    ...(record.boundedProjects === true ? { boundedProjects: true } : {}),
    ...(record.projectTaskVisibility === true ? { projectTaskVisibility: true } : {}),
    ...(record.acceptanceChecks === true ? { acceptanceChecks: true } : {}),
    ...(record.rules === true ? { rules: true } : {}),
    ...(typeof record.decisionImpact === 'boolean' ? { decisionImpact: record.decisionImpact } : {}),
    ...(typeof record.areas === 'boolean' ? { areas: record.areas } : {}),
    ...(operations ? { operations } : {}),
    ...(writableAreas ? { writableAreas } : {}),
    ...(record.areaSearch === true ? { areaSearch: true } : {}),
    ...(record.taskTemplates === true ? { taskTemplates: true } : {}),
    ...(record.unpushedWork === true ? { unpushedWork: true } : {}),
    ...(editableFields ? { editableFields } : {}),
    reason: typeof record.reason === 'string' ? record.reason : null,
  };
}

/** A role this build does not know grants nothing more than a member's. */
function readRole(value: unknown): WorkspaceRole {
  return value === 'owner' ? 'owner' : 'member';
}

function readWorkspace(row: unknown, unreadable: string): Workspace {
  if (!isRecord(row) || typeof row.workspaceId !== 'string' || typeof row.name !== 'string')
    throw new UnreadableAnswer(unreadable);
  return { workspaceId: row.workspaceId, name: row.name, role: readRole(row.role) };
}

function readWorkspaces(payload: unknown): readonly Workspace[] {
  const unreadable = 'The workspace list could not be read.';
  if (!isRecord(payload) || !Array.isArray(payload.workspaces)) throw new UnreadableAnswer(unreadable);
  return Object.freeze(payload.workspaces.map((row: unknown) => Object.freeze(readWorkspace(row, unreadable))));
}

function readAccount(payload: unknown): Account {
  if (!isRecord(payload)) throw new UnreadableAnswer('The sign-in could not be read.');
  const session =
    typeof payload.kind !== 'string'
      ? undefined
      : payload.kind === 'person'
        ? payload.app === undefined
          ? 'browser'
          : 'connected'
        : 'credential';
  return {
    name: typeof payload.name === 'string' ? payload.name : '',
    ...(session === undefined ? {} : { session }),
    ...(typeof payload.userId === 'string' ? { userId: payload.userId } : {}),
    deploymentAdmin: payload.deploymentAdmin === true,
    // An Ntasks older than API version 11 names none.
    timeZone: typeof payload.timeZone === 'string' ? payload.timeZone : null,
  };
}

function readMembers(payload: unknown): WorkspaceMembers {
  const unreadable = () => new UnreadableAnswer('The member list could not be read.');
  if (!isRecord(payload) || !Array.isArray(payload.members) || !Array.isArray(payload.invitations)) throw unreadable();
  return {
    members: payload.members.map((row: unknown) => {
      if (!isRecord(row) || typeof row.userId !== 'string' || typeof row.name !== 'string') throw unreadable();
      return {
        userId: row.userId,
        name: row.name,
        githubLogin: typeof row.githubLogin === 'string' ? row.githubLogin : null,
        role: readRole(row.role),
      };
    }),
    invitations: payload.invitations.map((row: unknown) => {
      if (!isRecord(row) || typeof row.invitationId !== 'string' || typeof row.githubLogin !== 'string')
        throw unreadable();
      return {
        invitationId: row.invitationId,
        githubLogin: row.githubLogin,
        role: readRole(row.role),
        createdAt: typeof row.createdAt === 'string' ? row.createdAt : null,
      };
    }),
  };
}

function readApp(row: unknown, unreadable: string): ConnectedApp {
  if (!isRecord(row) || typeof row.clientId !== 'string' || typeof row.name !== 'string')
    throw new UnreadableAnswer(unreadable);
  return {
    clientId: row.clientId,
    name: row.name,
    redirectUris: Array.isArray(row.redirectUris)
      ? row.redirectUris.filter((uri): uri is string => typeof uri === 'string')
      : [],
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : null,
    connectedAt: typeof row.connectedAt === 'string' ? row.connectedAt : null,
  };
}

/** A repository as `GET` and `PATCH /api/tasks/repositories` answer it. */
function readRepository(row: unknown, unreadable: string): TaskRepository {
  if (!isRecord(row) || typeof row.repository !== 'string' || typeof row.mergesLive !== 'boolean')
    throw new UnreadableAnswer(unreadable);
  return { repository: row.repository, mergesLive: row.mergesLive };
}

/** The webhook in an answer of `GET` or `POST /api/access/github`; `unreadable` says what failed when it is not there. */
function readGitHubWebhook(payload: unknown, unreadable: string): GitHubWebhook {
  const row = isRecord(payload) ? payload.github : null;
  if (!isRecord(row) || typeof row.url !== 'string' || typeof row.secretSaved !== 'boolean')
    throw new UnreadableAnswer(unreadable);
  const app = isRecord(row.app) ? row.app : null;
  const text = (value: unknown) => (typeof value === 'string' ? value : '');
  return {
    url: row.url,
    secretSaved: row.secretSaved,
    deployChecks: Array.isArray(row.deployChecks)
      ? row.deployChecks.filter((name): name is string => typeof name === 'string')
      : [],
    updatedAt: typeof row.updatedAt === 'string' ? row.updatedAt : null,
    app:
      app === null || typeof app.slug !== 'string'
        ? null
        : {
            slug: app.slug,
            url: text(app.url),
            createdAt: text(app.createdAt),
            installUrl: text(app.installUrl),
            accountInstallUrl: text(app.accountInstallUrl),
          },
    installations: (Array.isArray(row.installations) ? row.installations : []).flatMap(
      (entry: unknown): GitHubInstallation[] =>
        isRecord(entry) && typeof entry.installationId === 'number' && typeof entry.account === 'string'
          ? [
              {
                installationId: entry.installationId,
                account: entry.account,
                accountType: text(entry.accountType),
                createdAt: text(entry.createdAt),
              },
            ]
          : [],
    ),
    detected: (Array.isArray(row.detected) ? row.detected : []).flatMap((entry: unknown): DetectedDeploy[] =>
      isRecord(entry) && typeof entry.name === 'string' && typeof entry.on === 'boolean'
        ? [{ name: entry.name, on: entry.on, seenAt: text(entry.seenAt) }]
        : [],
    ),
  };
}

function readServiceCredential(row: unknown, unreadable: string): ServiceCredential {
  if (!isRecord(row) || typeof row.id !== 'string' || typeof row.name !== 'string')
    throw new UnreadableAnswer(unreadable);
  return {
    id: row.id,
    name: row.name,
    createdAt: typeof row.createdAt === 'string' ? row.createdAt : '',
    revokedAt: typeof row.revokedAt === 'string' ? row.revokedAt : null,
    grants: (Array.isArray(row.grants) ? row.grants : []).flatMap((grant: unknown): ServiceGrant[] =>
      isRecord(grant) && typeof grant.projectId === 'string' && (grant.access === 'read' || grant.access === 'write')
        ? [{ projectId: grant.projectId, access: grant.access }]
        : [],
    ),
    backup: row.backup === true,
    restore: row.restore === true,
  };
}

function readApps(payload: unknown): ConnectedApp[] {
  const unreadable = 'The app list could not be read.';
  if (!isRecord(payload) || !Array.isArray(payload.apps)) throw new UnreadableAnswer(unreadable);
  return payload.apps.map((row: unknown) => readApp(row, unreadable));
}

/**
 * The agents as the server lists them, each with what it may do gathered by
 * workspace. A row that cannot be read fails the list, so no agent that has
 * access is left out of it without a word.
 */
function readAgents(payload: unknown): AgentList {
  const unreadable = 'The agent list could not be read.';
  if (!isRecord(payload) || !Array.isArray(payload.agents)) throw new UnreadableAnswer(unreadable);
  const agents = payload.agents.map((row: unknown): ConnectedAgent => {
    if (!isRecord(row) || typeof row.clientId !== 'string' || typeof row.approvedAt !== 'string')
      throw new UnreadableAnswer(unreadable);
    const reach: AgentReach[] = [];
    const granted = (grants: unknown, areaOf: (grant: Record<string, unknown>) => unknown) => {
      if (!Array.isArray(grants)) throw new UnreadableAnswer(unreadable);
      for (const grant of grants as unknown[]) {
        if (!isRecord(grant)) throw new UnreadableAnswer(unreadable);
        const { workspaceId, access } = grant;
        const areaId = areaOf(grant);
        if (
          typeof workspaceId !== 'string' ||
          (access !== 'read' && access !== 'write') ||
          (areaId !== null && typeof areaId !== 'string')
        )
          throw new UnreadableAnswer(unreadable);
        const known = reach.find((entry) => entry.workspaceId === workspaceId && entry.access === access);
        if (known === undefined) reach.push({ workspaceId, access, areaIds: areaId === null ? null : [areaId] });
        else if (areaId === null) known.areaIds = null;
        else known.areaIds?.push(areaId);
      }
    };
    granted(row.allAreas ?? [], () => null);
    granted(row.grants, (grant) => grant.projectId);
    return {
      clientId: row.clientId,
      name: typeof row.name === 'string' && row.name.trim() !== '' ? row.name : null,
      approvedAt: row.approvedAt,
      reach,
    };
  });
  return {
    agents,
    more: payload.more === true,
    ...(typeof payload.cursor === 'string' && payload.cursor ? { cursor: payload.cursor } : {}),
  };
}

/** Waits for `promise`, or stops waiting when `signal` aborts. The promise
 * itself runs on, so a cancelled caller never fails its other waiters. */
function until<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason as Error);
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(signal.reason as Error);
    signal.addEventListener('abort', stop, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', stop);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener('abort', stop);
        reject(error as Error);
      },
    );
  });
}

/** `fetch`, with every request naming `workspace`. */
function inWorkspace(fetch: Fetch, workspace: string | null): Fetch {
  if (workspace === null) return fetch;
  return (input, init = {}) => {
    const headers = new Headers(init.headers);
    headers.set(WORKSPACE_HEADER, workspace);
    return fetch(input, { ...init, headers });
  };
}

async function readJson<T>(fetch: Fetch, path: string, what: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(path, { headers: JSON_READ, ...(signal ? { signal } : {}) });
  if (!response.ok) throw await refusal(response, what);
  return (await answerJson(response, `${what}: the answer could not be read.`)) as T;
}

/** For writes that support retry keys, reuse the caller's key or issue one. */
async function writeJson(
  fetch: Fetch,
  method: 'POST' | 'PATCH',
  path: string,
  body: Record<string, unknown>,
  what: string,
  options: WriteOptions | 'versioned' = {},
): Promise<Response> {
  const { keepalive, idempotencyKey } = options === 'versioned' ? {} : options;
  const response = await fetch(path, {
    method,
    headers: {
      ...JSON_READ,
      'content-type': 'application/json',
      ...(options === 'versioned' ? {} : { 'idempotency-key': idempotencyKey ?? newRequestId() }),
    },
    body: JSON.stringify(body),
    ...(keepalive ? { keepalive: true } : {}),
  });
  if (!response.ok) throw await refusal(response, what);
  return response;
}

/** The Tasks API over HTTP, on the page's own origin. */
export function createHttpTasksApi(
  fetch: Fetch,
  answerOrigin?: string,
): TasksApi & AreaCalls & PlanningCalls & WorkspaceOptionalReads & RuleWrites {
  let selected: string | null = null;
  /** Each workspace's calls, made once, so each keeps its own project list. */
  const scopes = new Map<string | null, WorkspaceCalls>();

  function callsIn(workspaceId: string | null): WorkspaceCalls {
    let calls = scopes.get(workspaceId);
    if (calls === undefined) {
      calls = workspaceCalls(inWorkspace(fetch, workspaceId));
      scopes.set(workspaceId, calls);
    }
    return calls;
  }

  /** The calls in the workspace selected now. */
  const scope = () => callsIn(selected);

  return {
    ...(answerOrigin ? { answerOrigin } : {}),
    selectWorkspace(workspaceId) {
      selected = workspaceId;
    },
    async workspaces(signal) {
      return readWorkspaces(await readJson<unknown>(fetch, '/api/workspaces', 'The workspace list', signal));
    },
    async account(signal) {
      return readAccount(await readJson<unknown>(fetch, '/api/access/me', 'The sign-in', signal));
    },
    async createWorkspace(name, options) {
      const response = await writeJson(fetch, 'POST', '/api/workspaces', { name }, 'The new workspace', options);
      const unreadable = 'The workspace was created, but the answer could not be read.';
      const created = await answerJson(response, unreadable);
      return readWorkspace(isRecord(created) ? created.workspace : null, unreadable);
    },
    async renameWorkspace(workspaceId, name, options) {
      const body = { workspaceId, name };
      const response = await writeJson(fetch, 'PATCH', '/api/workspaces', body, 'The new name', options);
      const unreadable = 'The workspace was renamed, but the answer could not be read.';
      const renamed = await answerJson(response, unreadable);
      return readWorkspace(isRecord(renamed) ? renamed.workspace : null, unreadable);
    },
    async setTimeZone(timeZone) {
      const response = await writeJson(fetch, 'PATCH', '/api/access/me', { timeZone }, 'The time zone');
      return readAccount(await answerJson(response, 'The time zone was saved, but the answer could not be read.'));
    },
    async agents(signal, before) {
      const path = '/api/access/agents' + (before ? '?before=' + encodeURIComponent(before) : '');
      return readAgents(await readJson<unknown>(fetch, path, 'The agent list', signal));
    },
    async revokeAgent(clientId) {
      const path = `/api/access/agents/${encodeURIComponent(clientId)}/revoke`;
      const response = await writeJson(fetch, 'POST', path, {}, 'The agent');
      // A page put in the way, such as a sign-in page, can answer 200 too: only the server's own word counts.
      const unconfirmed = 'The server did not confirm that access ended.';
      const answer = await answerJson(response, unconfirmed);
      if (!isRecord(answer) || answer.revoked !== true) throw new UnreadableAnswer(unconfirmed);
    },
    capabilities: (signal) => scope().capabilities(signal),
    home: (signal) => scope().home(signal),
    rules: (signal) => scope().rules(signal),
    ruleActivity: (signal) => scope().ruleActivity(signal),
    rule: (id, signal) => scope().rule(id, signal),
    createRule: (input) => scope().createRule(input),
    changeRule: (id, input) => scope().changeRule(id, input),
    areaOverview: (area, page, signal) => scope().areaOverview(area, page, signal),
    goalDetail: (area, goalId, before, signal) => scope().goalDetail(area, goalId, before, signal),
    areas: (signal) => scope().areas(signal),
    createArea: (area, options) => scope().createArea(area, options),
    updateArea: (area, edit) => scope().updateArea(area, edit),
    areaIcon: (icon, signal) => scope().areaIcon(icon, signal),
    areaServiceCredentials: (signal) => scope().areaServiceCredentials(signal),
    createAreaServiceCredential: (input, options) => scope().createAreaServiceCredential(input, options),
    projects: (signal) => scope().projects(signal),
    board: (project, signal, fields) => scope().board(project, signal, fields),
    delivery: (project, signal) => scope().delivery(project, signal),
    requireChecks: (id, input) => scope().requireChecks!(id, input),
    task: (id, project, signal) => scope().task(id, project, signal),
    formerTask: (id, signal) => scope().formerTask(id, signal),
    async workspacesOfTask(id, workspaceIds, signal) {
      const reads = await Promise.allSettled(
        workspaceIds.map((workspaceId) => holdsTask(callsIn(workspaceId), id, signal)),
      );
      const holders = workspaceIds.filter((_, index) => {
        const read = reads[index];
        return read?.status === 'fulfilled' && read.value;
      });
      const failed = reads.find((read) => read.status === 'rejected');
      if (holders.length === 0 && failed !== undefined) throw failed.reason;
      return holders;
    },
    listProjects: (area, cursor, signal) => scope().listProjects!(area, cursor, signal),
    getProject: (area, id, page, signal) => scope().getProject!(area, id, page, signal),
    closedChildren: (id, project, after, signal) => scope().closedChildren!(id, project, after, signal),
    decisionImpact: (id, project, options, signal) => scope().decisionImpact!(id, project, options, signal),
    search: (text, signal, area) => scope().search(text, signal, area),
    fields: (project, signal) => scope().fields(project, signal),
    taskTemplates: (signal) => scope().taskTemplates!(signal),
    changes: (after, signal) => scope().changes(after, signal),
    wins: (options, signal) => scope().wins(options, signal),
    burndown: (options, signal) => scope().burndown(options, signal),
    createTask: (input, options) => scope().createTask(input, options),
    updateTask: (id, project, edit, options) => scope().updateTask(id, project, edit, options),
    moveTasks: (input, options) => scope().moveTasks(input, options),
    closeTask: (id, project, reason, options) => scope().closeTask(id, project, reason, options),
    comment: (id, project, text, options) => scope().comment(id, project, text, options),
    respond: (id, project, response, options) => scope().respond(id, project, response, options),
    choose: (id, project, option, note, options) => scope().choose(id, project, option, note, options),
    dismiss: (id, project, reason, options) => scope().dismiss(id, project, reason, options),
    accept: (id, project, met, options) => scope().accept(id, project, met, options),
    dispute: (id, project) => scope().dispute(id, project),
    markLive: (id) => scope().markLive(id),
    release: (id, project, shown) => scope().release(id, project, shown),
    pause: (id, project, shown, withdraw) => scope().pause(id, project, shown, withdraw),
    reviewLater: (id, project, at, options) => scope().reviewLater(id, project, at, options),
    resolveGate: (id, project, reason, options) => scope().resolveGate(id, project, reason, options),
    declineGate: (id, project, options) => scope().declineGate(id, project, options),
    reportPerformed: (id, project, note, options) => scope().reportPerformed(id, project, note, options),
    markStep: (id, project, marking, options) => scope().markStep(id, project, marking, options),
    createProject: (input, options) => scope().createProject(input, options),
    updateProject: (project, edit) => scope().updateProject(project, edit),
    projectIcon: (icon, signal) => scope().projectIcon(icon, signal),
    members: (signal) => scope().members(signal),
    invite: (input, options) => scope().invite(input, options),
    revokeInvitation: (invitationId, options) => scope().revokeInvitation(invitationId, options),
    removeMember: (userId, options) => scope().removeMember(userId, options),
    apps: (signal) => scope().apps(signal),
    registerApp: (input, options) => scope().registerApp(input, options),
    revokeApp: (clientId) => scope().revokeApp(clientId),
    removeApp: (clientId) => scope().removeApp(clientId),
    serviceCredentials: (signal) => scope().serviceCredentials(signal),
    createServiceCredential: (input, options) => scope().createServiceCredential(input, options),
    revokeServiceCredential: (id) => scope().revokeServiceCredential(id),
    githubWebhook: (signal) => scope().githubWebhook(signal),
    saveGitHubWebhook: (settings) => scope().saveGitHubWebhook(settings),
    removeGitHubWebhook: () => scope().removeGitHubWebhook(),
    connectGitHub: () => scope().connectGitHub(),
    disconnectGitHub: () => scope().disconnectGitHub(),
    setDeployCheck: (name, on) => scope().setDeployCheck(name, on),
    repositories: (signal) => scope().repositories(signal),
    setRepository: (repository, mergesLive) => scope().setRepository(repository, mergesLive),
  };
}

/** Whether the task's page opens in a workspace: its task, or one moved from this id, is read as that page reads it. */
async function holdsTask(calls: WorkspaceCalls, id: string, signal?: AbortSignal): Promise<boolean> {
  try {
    const area = (await calls.areas(signal)).find((row) => row.prefix === taskPrefix(id));
    await (area === undefined ? calls.formerTask(id, signal) : calls.task(id, area.key, signal));
    return true;
  } catch (error) {
    if (error instanceof ApiError && (error.status === 403 || error.status === 404)) return false;
    throw error;
  }
}

/** The calls in one workspace, each request made through `fetch`, which names it. */
function workspaceCalls(fetch: Fetch): WorkspaceCalls {
  // No one caller owns the signal for shared reads of workspace capabilities and its Areas.
  let capabilityRead: Promise<TasksCapabilities> | undefined;
  // Keep the answer's wire format for scoped calls, even between explicit capability reads.
  let areaSupport: boolean | undefined;
  // Whether the server knows the stage committed; one that does not refuses a read that names it.
  let listsUnpushed = false;
  let catalog: Promise<readonly TaskArea[]> | undefined;

  function rememberAreaSupport(canonical: boolean): void {
    if (areaSupport !== undefined && areaSupport !== canonical) catalog = undefined;
    areaSupport = canonical;
  }

  const noCapabilities = (error: unknown) =>
    error instanceof ApiError && (error.status === 404 || error.status === 405 || error.status === 501);

  async function readCurrentCapabilities(): Promise<TasksCapabilities> {
    try {
      const answer = await readJson<unknown>(fetch, '/api/tasks/capabilities', 'What this sign-in may do');
      const result = readCapabilities(answer);
      rememberAreaSupport(result.areas === true);
      listsUnpushed = result.unpushedWork === true;
      return result;
    } catch (error) {
      if (noCapabilities(error)) rememberAreaSupport(false);
      throw error;
    } finally {
      capabilityRead = undefined;
    }
  }

  function capabilities(signal?: AbortSignal): Promise<TasksCapabilities> {
    if (signal?.aborted) return Promise.reject(signal.reason as Error);
    return until((capabilityRead ??= readCurrentCapabilities()), signal);
  }

  async function usesAreas(signal?: AbortSignal): Promise<boolean> {
    if (areaSupport !== undefined) return areaSupport;
    try {
      return (await capabilities(signal)).areas === true;
    } catch (error) {
      if (noCapabilities(error)) return false;
      throw error;
    }
  }

  /** Refresh the catalog so new Areas appear. */
  function readCatalog(): Promise<readonly TaskArea[]> {
    const reading = (async () => {
      const canonical = await usesAreas();
      const answer = await readJson<unknown>(fetch, canonical ? '/api/areas' : '/api/tasks/projects', 'The Area list');
      return readAreas(answer, canonical);
    })();
    catalog = reading;
    void reading.catch(() => {
      if (catalog === reading) catalog = undefined;
    });
    return reading;
  }

  async function areaId(area: string, signal?: AbortSignal): Promise<string> {
    let found = (await until(catalog ?? readCatalog(), signal)).find((row) => row.key === area);
    found ??= (await until(readCatalog(), signal)).find((row) => row.key === area);
    if (!found) throw new ApiError(`No Area named ${area}.`, 404, 'unknown_project');
    return found.areaId;
  }

  async function formerTask(id: string, signal?: AbortSignal) {
    try {
      return await read<LiveTaskDetail>(taskPath(id), `Task ${id}`, signal);
    } catch (error) {
      // Older Workers require an Area on every task detail read.
      if (error instanceof ApiError && error.status === 400)
        throw new ApiError(`No task with id ${id}.`, 404, 'not_found');
      throw error;
    }
  }

  async function queryScope(area: string, signal?: AbortSignal): Promise<Record<string, string>> {
    const [canonical, id] = await Promise.all([usesAreas(signal), areaId(area, signal)]);
    return { [canonical ? 'area' : 'project']: id };
  }

  async function bodyScope(area: string): Promise<Record<string, string>> {
    const [canonical, id] = await Promise.all([usesAreas(), areaId(area)]);
    return { [canonical ? 'areaId' : 'projectId']: id };
  }

  const read = <T>(path: string, what: string, signal?: AbortSignal) => readJson<T>(fetch, path, what, signal);
  const write = (
    method: 'POST' | 'PATCH',
    path: string,
    body: Record<string, unknown>,
    what: string,
    options?: WriteOptions,
  ) => writeJson(fetch, method, path, body, what, options);

  async function createArea({ key, name, prefix }: NewArea, options?: WriteOptions): Promise<void> {
    const canonical = await usesAreas();
    const path = canonical ? '/api/areas' : '/api/tasks/projects';
    await write(
      'POST',
      path,
      { name, prefix, ...(canonical || key !== prefix ? { key } : {}) },
      'The new Area',
      options,
    );
    catalog = undefined;
  }

  async function updateArea(area: string, edit: AreaEdit): Promise<TaskArea> {
    const canonical = await usesAreas();
    const id = await areaId(area);
    const path = canonical ? '/api/areas' : '/api/tasks/projects';
    const body = canonical ? { ...edit, areaId: id } : { ...projectEditOf(edit), projectId: id };
    const response = await write('PATCH', path, body, area);
    catalog = undefined;
    const unreadable = `${area} was saved, but the answer could not be read.`;
    const answer = await answerJson(response, unreadable);
    const row = isRecord(answer) ? answer[canonical ? 'area' : 'project'] : null;
    return canonical ? readArea(row, unreadable) : areaFromProject(readProject(row, unreadable));
  }

  async function areaIcon(icon: string, signal?: AbortSignal): Promise<Blob> {
    const response = await fetch(icon, { headers: { accept: 'image/*' }, ...(signal ? { signal } : {}) });
    if (!response.ok) throw await refusal(response, 'The Area icon');
    return response.blob();
  }

  async function serviceCredentials(signal?: AbortSignal) {
    const unreadable = 'The service credentials could not be read.';
    const answer = await read<unknown>('/api/access/services', 'The service credentials', signal);
    if (!isRecord(answer) || !Array.isArray(answer.services)) throw new UnreadableAnswer(unreadable);
    return answer.services.map((row: unknown) => readServiceCredential(row, unreadable));
  }

  async function createServiceCredential(
    input: NewServiceCredential | NewAreaServiceCredential,
    options?: WriteOptions,
  ): Promise<MadeServiceCredential> {
    const response = await write('POST', '/api/access/services', { ...input }, 'The service credential', options);
    const unreadable = 'The credential was made, but the answer could not be read.';
    const answer = await answerJson(response, unreadable);
    const service = isRecord(answer) ? answer.service : null;
    const made = readServiceCredential(service, unreadable);
    if (!isRecord(service) || typeof service.token !== 'string') throw new UnreadableAnswer(unreadable);
    return { ...made, token: service.token };
  }

  const taskPath = (id: string, action?: string) =>
    `/api/tasks/${encodeURIComponent(id)}${action === undefined ? '' : `/${action}`}`;

  async function act(
    id: string,
    project: string,
    action: string,
    payload: Record<string, unknown>,
    options?: WriteOptions,
  ): Promise<void> {
    await write('POST', taskPath(id, action), { ...payload, ...(await bodyScope(project)) }, `Task ${id}`, options);
  }

  /** The body fields naming the hold a page showed: its holder, and its assignment when the server sent one. */
  function heldAs({ holder, assignment }: ShownHold) {
    return { holder, ...(typeof assignment === 'number' ? { assignment } : {}) };
  }

  /** The body field naming the proposal version an answer's page showed, when it names one. */
  function shownIn({ proposalVersion }: AnswerOptions) {
    return typeof proposalVersion === 'string' ? { proposalVersion } : {};
  }

  function ended(resolution: TaskResolution | undefined, unmarked: TaskResolution, duplicateOf: string | undefined) {
    return {
      ...(resolution === undefined || resolution === unmarked ? {} : { resolution }),
      ...(duplicateOf === undefined ? {} : { duplicateOf }),
    };
  }

  return {
    capabilities,
    async rules(signal) {
      const { rules } = await read<{ rules: readonly Rule[] }>('/api/rules', 'Rules', signal);
      if (
        !Array.isArray(rules) ||
        !rules.every((rule) => isRecord(rule) && typeof rule.id === 'string' && RULE_ID.test(rule.id))
      )
        throw new UnreadableAnswer('Rules could not be read.');
      return rules;
    },
    async ruleActivity(signal) {
      const { events, actors } = await read<{ events: readonly RuleActivityEntry[] } & NamesActors>(
        '/api/rules/activity',
        'Rule activity',
        signal,
      );
      if (!Array.isArray(events)) throw new UnreadableAnswer('Rule activity could not be read.');
      return actors === undefined ? events : events.map((entry) => ({ ...entry, actors }));
    },
    async rule(id, signal) {
      const answer = await read<unknown>(`/api/rules/${encodeURIComponent(id)}`, 'The rule', signal);
      return readRule(answer, 'The rule could not be read.');
    },
    createRule: (input) => writeRule(fetch, '/api/rules', 'POST', input),
    changeRule: (id, input) => writeRule(fetch, `/api/rules/${encodeURIComponent(id)}`, 'PATCH', input),
    async home(signal) {
      try {
        const answer = await read<unknown>('/api/home', 'Home', signal);
        if (
          !isRecord(answer) ||
          !Array.isArray(answer.asks) ||
          !Array.isArray(answer.areas) ||
          !Array.isArray(answer.outcomes) ||
          typeof answer.canDecide !== 'boolean' ||
          typeof answer.canManageAreas !== 'boolean' ||
          typeof answer.moreAsks !== 'boolean'
        )
          throw new UnreadableAnswer('Home could not be read.');
        return answer as unknown as HomePage & NamesActors;
      } catch (error) {
        if (error instanceof ApiError && [404, 405, 501].includes(error.status)) return null;
        throw error;
      }
    },
    async areaOverview(area, page, signal) {
      const id = encodeURIComponent(await areaId(area, signal));
      const query = new URLSearchParams();
      if (page?.cursor !== undefined) query.set('cursor', page.cursor);
      if (page?.goalId !== undefined) query.set('goalId', page.goalId);
      return read<AreaOverview & NamesActors>(`/api/areas/${id}/overview?${query}`, 'The Area overview', signal);
    },
    async goalDetail(area, goalId, before, signal) {
      const id = encodeURIComponent(await areaId(area, signal));
      const query = new URLSearchParams({ history: '1' });
      if (before !== undefined) query.set('before', String(before));
      return read<GoalDetail>(`/api/areas/${id}/goals/${encodeURIComponent(goalId)}?${query}`, 'The Goal', signal);
    },
    areas: (signal) => until(readCatalog(), signal),
    async projects(signal) {
      return Object.freeze((await until(readCatalog(), signal)).map((area) => Object.freeze(projectFromArea(area))));
    },
    // The task page reads a task's external links, so a board leaves them out.
    async board(project, signal, fields = {}) {
      const params = new URLSearchParams({ ...(await queryScope(project, signal)), externalLinks: 'none' });
      for (const [key, value] of Object.entries(fields)) params.append(`field.${key}`, value);
      return read<LiveTasksPayload>(`/api/tasks?${params}`, 'The task list', signal);
    },
    async delivery(project, signal) {
      // Naming the Area has read what the server supports, when nothing had yet.
      const scope = await queryScope(project, signal);
      const params = new URLSearchParams({
        ...scope,
        stage: listsUnpushed ? 'committed,built,merged' : 'built,merged',
        externalLinks: 'none',
      });
      return read<LiveTasksPayload>(`/api/tasks?${params}`, 'The task list', signal);
    },
    async fields(project, signal) {
      const params = new URLSearchParams(await queryScope(project, signal));
      return readFields(await read<unknown>(`/api/fields?${params}`, `The fields of ${project}`, signal), project);
    },
    async taskTemplates(signal) {
      const answer = await read<unknown>('/api/task-templates', 'The task templates', signal);
      const rows = isRecord(answer) ? answer.templates : undefined;
      if (
        !Array.isArray(rows) ||
        !rows.every((row) => isRecord(row) && typeof row.name === 'string' && isRecord(row.task))
      )
        throw new UnreadableAnswer('The task templates could not be read.');
      return rows as unknown as readonly TaskTemplate[];
    },
    async changes(after, signal) {
      const page = await read<unknown>(
        `/api/changes?${new URLSearchParams({ after: String(after) })}`,
        'The change list',
        signal,
      );
      if (!isRecord(page) || !Array.isArray(page.events) || typeof page.lastSeq !== 'number') {
        throw new UnreadableAnswer('The change list could not be read.');
      }
      return page as unknown as ChangesPage;
    },
    async task(id, project, signal) {
      const params = new URLSearchParams(await queryScope(project, signal));
      return read<LiveTaskDetail>(`${taskPath(id)}?${params}`, `Task ${id}`, signal);
    },
    formerTask,
    async closedChildren(id, project, after, signal) {
      const params = new URLSearchParams(await queryScope(project, signal));
      params.set('after', after);
      return read<ClosedChildrenPage>(`${taskPath(id)}/closed-children?${params}`, 'Completed tasks', signal);
    },
    async listProjects(area, cursor, signal) {
      const id = await areaId(area, signal);
      const query = cursor === undefined ? '' : `?${new URLSearchParams({ cursor })}`;
      return read<ProjectsPage>(`/api/areas/${encodeURIComponent(id)}/projects${query}`, 'Projects', signal);
    },
    async getProject(area, id, { parent, cursor, includeClosed }, signal) {
      let owner: string;
      try {
        owner = await areaId(area, signal);
      } catch (error) {
        // A moved Project can outlive access to its original Area. Only a
        // server-confirmed alias for the Project root may change this URL.
        if (!(error instanceof ApiError && error.code === 'unknown_project')) throw error;
        const detail = await formerTask(id, signal);
        if (detail.task.id === id || detail.planning?.project?.id !== detail.task.id) throw error;
        owner = await areaId(detail.project, signal);
        id = detail.task.id;
      }
      const params = new URLSearchParams();
      if (parent !== undefined) params.set('parent', parent);
      if (cursor !== undefined) params.set('cursor', cursor);
      if (includeClosed !== undefined) params.set('includeClosed', String(includeClosed));
      const query = params.size > 0 ? `?${params}` : '';
      return read<ProjectPage & NamesActors>(
        `/api/areas/${encodeURIComponent(owner)}/projects/${encodeURIComponent(id)}${query}`,
        'Project',
        signal,
      );
    },
    async decisionImpact(id, project, { after, answered }, signal) {
      const params = new URLSearchParams(await queryScope(project, signal));
      if (after !== null) params.set('after', after);
      if (answered) params.set('answered', 'true');
      return read<DecisionImpactPage & NamesActors>(
        `${taskPath(id)}/decision-impact?${params}`,
        'Affected tasks',
        signal,
      );
    },
    async wins({ project, before, timeZone }, signal) {
      const params = new URLSearchParams(project === undefined ? undefined : await queryScope(project, signal));
      if (before !== undefined) params.set('before', before);
      if (timeZone !== undefined) params.set('timeZone', timeZone);
      const query = params.size > 0 ? `?${params}` : '';
      const page = await read<unknown>(`/api/tasks/wins${query}`, 'The wins', signal);
      if (!isRecord(page) || !Array.isArray(page.wins) || !Array.isArray(page.days) || !isRecord(page.totals)) {
        throw new UnreadableAnswer('The wins could not be read.');
      }
      return page as unknown as WinsPage;
    },
    async burndown({ project, timeZone }, signal) {
      const params = new URLSearchParams(project === undefined ? undefined : await queryScope(project, signal));
      if (timeZone !== undefined) params.set('timeZone', timeZone);
      const query = params.size > 0 ? `?${params}` : '';
      const page = await read<unknown>(`/api/tasks/burndown${query}`, 'The open tasks by day', signal);
      if (!isRecord(page) || !Array.isArray(page.days))
        throw new UnreadableAnswer('The open tasks by day could not be read.');
      return page as unknown as BurndownPage;
    },
    async search(text, signal, area) {
      const query = new URLSearchParams({ q: text });
      if (area !== undefined) query.set('area', await areaId(area, signal));
      const found = await read<unknown>(`/api/tasks/search?${query}`, 'The search', signal);
      if (!isRecord(found) || !Array.isArray(found.tasks) || typeof found.total !== 'number') {
        throw new UnreadableAnswer('The search could not be read.');
      }
      return found as unknown as TaskSearch;
    },
    async createTask({ project, ...input }, options) {
      const response = await write(
        'POST',
        '/api/tasks',
        { ...input, ...(await bodyScope(project)) },
        'The new task',
        options,
      );
      const unreadable = 'The new task was filed, but its id could not be read.';
      const created = await answerJson(response, unreadable);
      if (!isRecord(created) || typeof created.id !== 'string') throw new UnreadableAnswer(unreadable);
      return { id: created.id, project };
    },
    async requireChecks(id, input) {
      await writeJson(fetch, 'POST', taskPath(id, 'verification'), { ...input }, 'Independent checks', 'versioned');
    },
    async updateTask(id, project, edit, options) {
      await write('PATCH', taskPath(id), { ...edit, ...(await bodyScope(project)) }, `Task ${id}`, options);
    },
    async moveTasks({ ids, project, parent, withChildren }, options) {
      const body = {
        tasks: [...ids],
        ...(await bodyScope(project)),
        ...(parent === undefined ? {} : { parent: parent ?? '' }),
        ...(withChildren === undefined ? {} : { withChildren }),
      };
      const what = ids.length === 1 ? `Task ${ids[0]}` : 'The move';
      const response = await write('POST', '/api/tasks/move', body, what, options);
      const unreadable = 'The move was made, but the answer could not be read.';
      const answer = await answerJson(response, unreadable);
      const moved = isRecord(answer) ? answer.moved : null;
      if (!isRecord(moved) || !Object.values(moved).every((id) => typeof id === 'string'))
        throw new UnreadableAnswer(unreadable);
      return { moved: Object.freeze({ ...(moved as Record<string, string>) }) };
    },
    async closeTask(id, project, reason, { resolution, duplicateOf, checks, ...sending } = {}) {
      await act(
        id,
        project,
        'close',
        { reason, ...(checks ? { checks } : {}), ...ended(resolution, 'done', duplicateOf) },
        sending,
      );
    },
    async comment(id, project, text, options) {
      await act(id, project, 'comments', { text }, options);
    },
    async respond(id, project, response, sending = {}) {
      await act(id, project, 'respond', { response, ...shownIn(sending) }, sending);
    },
    async choose(id, project, option, note, sending = {}) {
      await act(
        id,
        project,
        'choose',
        { option, ...(note === undefined || note.trim() === '' ? {} : { note }), ...shownIn(sending) },
        sending,
      );
    },
    async dismiss(id, project, reason, { resolution, duplicateOf, ...sending } = {}) {
      await act(
        id,
        project,
        'dismiss',
        {
          ...(reason === undefined ? {} : { reason }),
          ...ended(resolution, 'wont-do', duplicateOf),
          ...shownIn(sending),
        },
        sending,
      );
    },
    async accept(id, project, met, { reason, ...sending } = {}) {
      await act(
        id,
        project,
        'accept',
        { met, ...(reason === undefined ? {} : { reason }), ...shownIn(sending) },
        sending,
      );
    },
    async markLive(id) {
      const response = await write('POST', '/api/delivery', { stage: 'live', tasks: [id] }, id);
      const unreadable = `${id} was marked live, but the answer could not be read.`;
      const answer = await answerJson(response, unreadable);
      if (!isRecord(answer) || !Array.isArray(answer.moved)) throw new UnreadableAnswer(unreadable);
      const moved = answer.moved.find((row: unknown) => isRecord(row) && row.id === id);
      return isRecord(moved) && (moved.stage === 'merged' || moved.stage === 'live') ? moved.stage : null;
    },
    async dispute(id, project) {
      await act(id, project, 'dispute', {});
    },
    async release(id, project, shown) {
      await act(id, project, 'release', heldAs(shown));
    },
    async pause(id, project, shown, withdraw = false) {
      await act(id, project, 'pause', { ...heldAs(shown), ...(withdraw ? { withdraw: true } : {}) });
    },
    async reviewLater(id, project, at, shown = {}) {
      const response = await write(
        'POST',
        taskPath(id, 'review-later'),
        { at, ...shownIn(shown), ...(await bodyScope(project)) },
        `Task ${id}`,
      );
      const { reviewLater } = (await response.json()) as { reviewLater?: unknown };
      return typeof reviewLater === 'string' ? reviewLater : null;
    },
    async resolveGate(id, project, reason, sending = {}) {
      const path = `/api/gates/${encodeURIComponent(id)}/resolve`;
      await write(
        'POST',
        path,
        { ...(reason === undefined ? {} : { reason }), ...shownIn(sending), ...(await bodyScope(project)) },
        `Approval ${id}`,
        sending,
      );
    },
    async reportPerformed(id, project, note, sending = {}) {
      const path = `/api/gates/${encodeURIComponent(id)}/performed`;
      await write(
        'POST',
        path,
        { ...(note === undefined ? {} : { note }), ...shownIn(sending), ...(await bodyScope(project)) },
        `Approval ${id}`,
        sending,
      );
    },
    async declineGate(id, project, sending = {}) {
      await write(
        'POST',
        `/api/gates/${encodeURIComponent(id)}/decline`,
        { ...shownIn(sending), ...(await bodyScope(project)) },
        `Approval ${id}`,
        sending,
      );
    },
    async markStep(id, project, marking, sending = {}) {
      const path = `/api/gates/${encodeURIComponent(id)}/steps`;
      await write(
        'POST',
        path,
        { ...marking, ...shownIn(sending), ...(await bodyScope(project)) },
        `Step ${marking.step} of ${id}`,
        sending,
      );
    },
    createArea,
    updateArea,
    areaIcon,
    createProject: ({ name, prefix }, options) => createArea({ name, prefix, key: prefix }, options),
    async updateProject(project, { displayName, ...settings }) {
      return projectFromArea(
        await updateArea(project, {
          ...settings,
          ...(displayName === undefined ? {} : { name: displayName }),
        }),
      );
    },
    projectIcon: areaIcon,
    async members(signal) {
      return readMembers(await read<unknown>('/api/access/members', 'The member list', signal));
    },
    async invite({ githubLogin, role }, options) {
      await write('POST', '/api/access/invitations', { githubLogin, role }, 'The invitation', options);
    },
    async revokeInvitation(invitationId, options) {
      const path = `/api/access/invitations/${encodeURIComponent(invitationId)}/revoke`;
      await write('POST', path, {}, 'The invitation', options);
    },
    async removeMember(userId, options) {
      const path = `/api/access/members/${encodeURIComponent(userId)}/remove`;
      await write('POST', path, {}, 'The member', options);
    },
    async apps(signal) {
      return readApps(await read<unknown>('/api/access/apps', 'The app list', signal));
    },
    async registerApp({ name, redirectUris }, options) {
      const response = await write('POST', '/api/access/apps', { name, redirectUris }, 'The app', options);
      const unreadable = 'The app was registered, but the answer could not be read.';
      const answer = await answerJson(response, unreadable);
      return readApp(isRecord(answer) ? answer.app : null, unreadable);
    },
    async revokeApp(clientId) {
      await write('POST', `/api/access/apps/${encodeURIComponent(clientId)}/revoke`, {}, 'The app');
    },
    async removeApp(clientId) {
      await write('POST', `/api/access/apps/${encodeURIComponent(clientId)}/remove`, {}, 'The app');
    },
    serviceCredentials,
    createServiceCredential,
    async areaServiceCredentials(signal) {
      return (await serviceCredentials(signal)).map(areaServiceFromLegacy);
    },
    async createAreaServiceCredential(input, options) {
      const body = (await usesAreas()) ? input : { ...input, grants: legacyGrantsOf(input.grants) };
      return areaServiceFromLegacy(await createServiceCredential(body, options));
    },
    async revokeServiceCredential(id) {
      await write('POST', `/api/access/services/${encodeURIComponent(id)}/revoke`, {}, 'The service credential');
    },
    async githubWebhook(signal) {
      const answer = await read<unknown>('/api/access/github', 'The GitHub webhook', signal);
      return readGitHubWebhook(answer, 'The GitHub webhook could not be read.');
    },
    async saveGitHubWebhook(settings) {
      const response = await write('POST', '/api/access/github', { ...settings }, 'The GitHub webhook');
      const unreadable = 'The GitHub webhook was saved, but the answer could not be read.';
      return readGitHubWebhook(await answerJson(response, unreadable), unreadable);
    },
    async removeGitHubWebhook() {
      await write('POST', '/api/access/github/remove', {}, 'The GitHub webhook');
    },
    async connectGitHub() {
      const response = await write('POST', '/api/access/github/app', {}, 'Connect GitHub');
      const unreadable = 'GitHub could not be connected: the answer could not be read.';
      const answer = await answerJson(response, unreadable);
      if (!isRecord(answer) || typeof answer.action !== 'string' || typeof answer.manifest !== 'string')
        throw new UnreadableAnswer(unreadable);
      return { action: answer.action, manifest: answer.manifest };
    },
    async disconnectGitHub() {
      await write('POST', '/api/access/github/app/remove', {}, 'The GitHub App');
    },
    async setDeployCheck(name, on) {
      const response = await write('POST', '/api/access/github/checks', { name, on }, name);
      const unreadable = 'The deploy check was changed, but the answer could not be read.';
      return readGitHubWebhook(await answerJson(response, unreadable), unreadable);
    },
    async repositories(signal) {
      const unreadable = 'The repositories could not be read.';
      const answer = await read<unknown>('/api/tasks/repositories', 'The repositories', signal);
      if (!isRecord(answer) || !Array.isArray(answer.repositories)) throw new UnreadableAnswer(unreadable);
      return answer.repositories.map((row: unknown) => readRepository(row, unreadable));
    },
    async setRepository(repository, mergesLive) {
      const body = { repository, mergesLive };
      const response = await write('PATCH', '/api/tasks/repositories', body, repository);
      const unreadable = `${repository} was saved, but the answer could not be read.`;
      const answer = await answerJson(response, unreadable);
      if (!isRecord(answer) || !Array.isArray(answer.moved)) throw new UnreadableAnswer(unreadable);
      return {
        repository: readRepository(answer.repository, unreadable),
        moved: answer.moved.flatMap((row: unknown) => (isRecord(row) && typeof row.id === 'string' ? [row.id] : [])),
      };
    },
  };
}
