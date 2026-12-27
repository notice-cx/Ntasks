/**
 * The Tasks API answered from data held in the page: the package's
 * development server (`vite --mode fixture`), its tests and a host's run
 * against it, as `@notice-cx/ntasks-ui/fixture`. Every change
 * lives until the page reloads. It keeps the rules the pages rely on: one
 * claim wins, a closed task leaves ready work, a decision closes on its
 * answer, and a task waits while anything it depends on is open. Each
 * workspace holds its own projects, members and invitations, and only an
 * owner manages them.
 */
import {
  ACCEPTED_REASON,
  addDays,
  burndownDays,
  burndownWindow,
  canQueueNext,
  criteriaOf,
  isDay,
  isTimeZone,
  zoneDays,
  isExternalLinkKind,
  isTaskId,
  isTaskStatus,
  isTaskType,
  markedStep,
  nextCheck,
  NEXT_LABEL,
  PARENT_CONTEXT_LIMITS,
  partOfTask,
  readTemplate,
  pauseRequestComment,
  pauseWithdrawnComment,
  PROVED_TYPES,
  releaseComment,
  returnsToAgentsAfterGate,
  reviewLaterUntil,
  reopenChecks,
  verifiedChecklist,
  TASK_LIMITS,
  RULE_CATALOG,
  type AreaId,
  type CreateRuleInput,
  type DecisionImpactPage,
  type HomeAsk,
  type HomePage,
  type HomeProject,
  type Rule,
  type TaskResolution,
  type TaskType,
} from '@ntasks/domain';
import bugTemplate from '../../../../skills/ntasks/templates/bug.md?raw';
import taskTemplate from '../../../../skills/ntasks/templates/task.md?raw';
import { inboxAsk } from '../lib/task-model';
import { fieldMatches, httpUrl, isCalendarDate } from '../lib/custom-fields';
import { ApiError, type TasksApi } from './client';
import {
  emptySeed,
  FIXTURE_ACTOR,
  FIXTURE_DARK_ICON_PNG,
  FIXTURE_ICON_PNG,
  fixtureIconPath,
  FIXTURE_ACTORS,
  FIXTURE_USER,
  fixtureAgents,
  fixtureWorkspaces,
  type FixtureSeed,
  type FixtureTask,
  type FixtureWorkspace,
} from './fixture-data';
import type {
  ConnectedAgent,
  ConnectedApp,
  GitHubWebhook,
  FieldFilters,
  LiveEpic,
  LiveTask,
  ParentContext,
  ServiceCredential,
  TaskChange,
  TaskComment,
  TaskEdit,
  TaskField,
  TaskFieldValue,
  TaskProject,
  Win,
  WinTask,
  ShippedWin,
  Workspace,
} from './types';

/** A project's prefix starts its task ids: lowercase letters and digits, as `@ntasks/domain`'s task ids take them. */
const PREFIX = /^[a-z0-9]{1,16}$/u;
/** GitHub's rule for a username: letters, digits and single hyphens between them, at most 39. */
const GITHUB_LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/u;
const NAME_LIMIT = 80;
/** A connected app's name, as the Worker takes it. */
const APP_NAME = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,63}$/u;
/** A GitHub webhook's secret and deploy checks, as the Worker takes them. */
const WEBHOOK_SECRET = /^[\x21-\x7e]{32,255}$/u;
const DEPLOY_CHECKS = 20;

/** A redirect address the Worker takes: https on a public host, or http on this machine, with a path. */
function redirectAddress(value: string): boolean {
  try {
    const url = new URL(value);
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    return (
      value.startsWith(`${url.origin}/`) &&
      !value.includes('#') &&
      ((url.protocol === 'https:' && !local) || (url.protocol === 'http:' && local))
    );
  } catch {
    return false;
  }
}
/** A workspace's name, as the Worker's `workspaceNameOf` takes it: one line of 1 to 128 characters, trimmed. */
const WORKSPACE_NAME_LIMIT = 128;

/** How far back a board's closed tasks reach. */
const CLOSED_DAYS = 7;
/** The days one read of wins covers, and how far back they reach, as the Worker's (docs/api.md, "Wins"). */
const WIN_DAYS = 7;
const WIN_HISTORY_DAYS = 56;
const DAY = 24 * 3_600_000;
/** The most tasks a search answers, and the longest text it takes, as the Worker's search route. */
const SEARCH_PAGE = 100;
const SEARCH_TEXT = 512;
/** The most tasks one move names, as the Worker's move route. */
const MOVE_LIMIT = 50;
/** Every write the fixture takes, as an Ntasks lists them for a person who may change its projects. */
const FIXTURE_OPERATIONS: readonly string[] = Object.freeze([
  'create',
  'update',
  'comment',
  'close',
  'move',
  'deliver',
  'next',
  'respond',
  'dismiss',
  'resolve',
  'decline',
  'performed',
  'choose',
  'dispute',
  'step',
  'accept',
  'release',
  'pause',
  'reviewLater',
]);
const ID_CHARACTERS = 'abcdefghijklmnopqrstuvwxyz0123456789';

function randomKey(length: number): string {
  return Array.from(
    crypto.getRandomValues(new Uint8Array(length)),
    (byte) => ID_CHARACTERS[byte % ID_CHARACTERS.length],
  ).join('');
}

function copy<T>(value: T): T {
  return structuredClone(value);
}

/** A GitHub pull request's page, as the Worker records one. */
const GITHUB_PULL = /^https:\/\/github\.com\/[a-z0-9-]+\/[a-z0-9._-]+\/pull\/\d{1,9}$/u;

/** The repository a task's change reached, as the Worker reads it: the one its delivery records, or else the one its
 * GitHub pull request is in; null before it merged. */
function repositoryOf(task: FixtureTask): string | null {
  const delivery = task.delivery;
  if (!delivery || (delivery.stage !== 'merged' && delivery.stage !== 'live')) return null;
  if (delivery.repository) return delivery.repository;
  return (
    /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9._-]+)\/pull\/\d+$/u.exec(delivery.pullRequest ?? '')?.[1] ?? null
  );
}

/** The pull request an approval gates, as the Worker reads it: the approval's first link of kind pull-request on
 * GitHub; null on any other task, a request to do steps included. */
function gatedPullRequest(task: FixtureTask): string | null {
  if (task.issueType !== 'gate' || (task.steps ?? null) !== null) return null;
  return task.externalLinks?.find((link) => link.kind === 'pull-request' && GITHUB_PULL.test(link.url))?.url ?? null;
}

export interface FixtureOptions {
  /** The actor making calls against the shared sample data. */
  actor?: string;
  /** Called when this client records a task change. */
  onTaskChange?: () => void;
  /** The seed's clock and every change's time. */
  now?: () => number;
  /** The first workspace's projects and tasks. */
  seed?: FixtureSeed;
  /** Every workspace the sign-in reaches, `fixtureWorkspaces` unless given. The first is selected at the start. */
  workspaces?: FixtureWorkspace[];
  /** The agents the sign-in allowed, `fixtureAgents` unless given. */
  agents?: ConnectedAgent[];
  /** The sign-in is one of the deployment's admins, who may create workspaces. */
  deploymentAdmin?: boolean;
  /** Fails every call, as a server that cannot be reached would. */
  unreachable?: boolean;
  /** Offers the workspace Rules pages in the fixture app. */
  rules?: boolean;
}

/** The words of a text as the server's search compares them: letters and digits, without case or accents. */
function spaced(text: string): string {
  const words =
    text
      .normalize('NFD')
      .replaceAll(/\p{M}/gu, '')
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  return words.map((word) => ` ${word}`).join('');
}

/** How good a match a task is for a search, 0 the best, in the order the server ranks the texts it looks in; null when
 * some word starts no word of any of them, or there is none to look for. */
function matchPlace(
  task: FixtureTask,
  comments: readonly { readonly text: string }[],
  words: readonly string[],
): number | null {
  const texts = [
    [task.id, task.title],
    task.labels,
    [task.description, task.acceptance],
    [task.notes ?? '', task.design ?? '', ...comments.map(({ text }) => text)],
  ].map((group) => group.map(spaced));
  const places = words.map((word) => texts.findIndex((group) => group.some((text) => text.includes(spaced(word)))));
  return places.length === 0 || places.includes(-1) ? null : Math.max(...places);
}

export function createFixtureTasksApi({
  actor: sender = FIXTURE_ACTOR,
  onTaskChange,
  now = Date.now,
  seed,
  workspaces: given,
  agents: allowed,
  deploymentAdmin = false,
  unreachable = false,
  rules: offersRules = false,
}: FixtureOptions = {}): TasksApi & {
  /** The selected workspace's data as it stands, for tests to read back what a press wrote. */
  readonly state: FixtureSeed;
} {
  const spaces = given ?? fixtureWorkspaces(now(), seed);
  const offersHome = spaces.some((item) => item.seed.home !== undefined);
  const offersPlanning = spaces.some((item) => item.seed.home?.planning !== undefined);
  let agents = allowed ?? fixtureAgents(now());
  let selected: string | null = spaces[0]?.workspaceId ?? null;
  /** The time zone the person chose in Settings; null uses the browser's. */
  let timeZone: string | null = null;
  let space: FixtureWorkspace | null = spaces[0] ?? null;
  let state = space?.seed ?? emptySeed();
  let made = 0;
  /** Names each icon read, as the server's icon addresses do. */
  let iconVersion = 1;
  /** Each retry key's write and its answer: the same write again gets the
   * answer without being applied twice, and a different write is refused. */
  const receipts = new Map<string, { write: string; answer: unknown }>();

  /** The recorded answer to this write, or undefined when the key is new. */
  function receipt(key: string | undefined, write: unknown): { answer: unknown } | undefined {
    if (key === undefined) return undefined;
    const found = receipts.get(key);
    if (found === undefined) return undefined;
    if (found.write !== JSON.stringify(write)) {
      throw new ApiError('This retry key was used for a different change.', 409, 'idempotency_conflict');
    }
    return { answer: found.answer };
  }

  function record(key: string | undefined, write: unknown, answer: unknown): void {
    if (key !== undefined) receipts.set(key, { write: JSON.stringify(write), answer });
  }

  /** Applies a write once per retry key: the same write sent again gets the
   * first answer without being applied again. A refused write records nothing. */
  function once<T>(key: string | undefined, write: unknown, apply: () => T): T {
    const replay = receipt(key, write);
    if (replay !== undefined) return replay.answer as T;
    const answer = apply();
    record(key, write, answer);
    return answer;
  }

  function reachServer(): void {
    if (unreachable) throw new ApiError('The task list: the server answered 503.', 503, null);
  }

  /** The selected workspace, or the server's refusal when none is selected or it is not one the sign-in reaches. */
  function reach(): FixtureWorkspace {
    reachServer();
    if (space !== null) return space;
    if (selected === null) throw new ApiError('Name the workspace in x-ntasks-workspace.', 400, 'workspace_required');
    throw new ApiError('No such workspace.', 404, 'not_found');
  }

  /** The selected workspace, when the sign-in owns it. */
  function owned(): FixtureWorkspace {
    const workspace = reach();
    if (workspace.role !== 'owner') throw new ApiError('Only an owner of the workspace may do that.', 403, 'forbidden');
    return workspace;
  }

  function listed({ workspaceId, name, role }: Workspace): Workspace {
    return { workspaceId, name, role };
  }

  /** A workspace's name as creating and renaming one take it, or the Worker's refusal of it. */
  function workspaceName(name: string): string {
    const trimmed = name.trim();
    if (trimmed === '' || trimmed.length > WORKSPACE_NAME_LIMIT || /[\u0000-\u001f\u007f]/u.test(trimmed))
      throw new ApiError(`name is one line of 1 to ${WORKSPACE_NAME_LIMIT} characters`, 400, 'invalid_request', 'name');
    return trimmed;
  }

  function project(key: string): TaskProject {
    const found = state.projects.find((row) => row.logicalKey === key);
    if (!found) throw new ApiError(`No project named ${key}.`, 404, 'unknown_project');
    return found;
  }

  function find(id: string, key: string): FixtureTask {
    // A moved task's old id names it in the project it moved to, as the Worker reads it.
    const current = state.aliases?.get(id);
    const moved = current === undefined ? undefined : state.tasks.find((row) => row.id === current);
    if (moved !== undefined) return moved;
    project(key);
    const task = state.tasks.find((row) => row.id === id && row.project === key);
    if (!task) throw new ApiError(`Task ${id}: not found.`, 404, null);
    return task;
  }

  function ready(task: FixtureTask, except?: string): boolean {
    if (task.status !== 'open' || task.issueType === 'gate') return false;
    const parent = (child: FixtureTask) => state.tasks.find((row) => row.id === child.parent);
    const deferred = (row?: FixtureTask) => row?.deferUntil && Date.parse(row.deferUntil) > now();
    if (deferred(task) || deferred(parent(task))) return false;
    const personal = task.issueType !== 'epic' && task.labels.includes('human');
    const visited = new Set<string>();
    for (
      let current: FixtureTask | undefined = task;
      current && current.status !== 'closed';
      current = parent(current)
    ) {
      if (visited.has(current.id)) return false;
      visited.add(current.id);
      if (
        current.dependencies.some(
          (edge) =>
            edge.type === 'blocks' &&
            edge.id !== except &&
            state.tasks.find((row) => row.id === edge.id)?.status !== 'closed',
        )
      )
        return false;
      if (personal) break;
    }
    return true;
  }

  /** The task a gate is part of, by the rule the Worker keeps (partOfTask). */
  function partOf(gate: FixtureTask): string | null {
    const waiting = state.tasks.filter((row) =>
      row.dependencies.some((edge) => edge.type === 'blocks' && edge.id === gate.id),
    );
    return partOfTask(
      { type: gate.issueType as TaskType, awaitType: gate.awaitType, area: gate.project },
      waiting.map((row) => ({ id: row.id, type: row.issueType as TaskType, area: row.project })),
    );
  }

  function withLinks(task: FixtureTask): LiveTask {
    const { project: _key, continuation: _continuation, ...row } = task;
    const requests = task.dependencies.flatMap((edge) => {
      const gate = edge.type === 'blocks' ? state.tasks.find((candidate) => candidate.id === edge.id) : undefined;
      if (gate === undefined || gate.status === 'closed' || partOf(gate) !== task.id) return [];
      return [
        {
          id: gate.id,
          kind: gate.steps ? ('steps' as const) : ('approval' as const),
          title: gate.title,
          status: gate.status,
        },
      ];
    });
    return {
      ...row,
      version: versionOf(task),
      partOf: task.issueType === 'gate' ? partOf(task) : null,
      requests: requests.sort((a, b) => (a.id < b.id ? -1 : 1)),
      ready: ready(task),
      pullRequest: gatedPullRequest(task),
      comments: state.comments.get(task.id)?.length ?? 0,
      dependencies: task.dependencies.map((edge) => {
        const other = state.tasks.find((candidate) => candidate.id === edge.id);
        return { ...edge, title: other?.title ?? null, status: other?.status ?? null };
      }),
    };
  }

  function decisionImpactPage(
    decision: FixtureTask,
    answered: boolean,
    limit: number,
    after: string | null,
  ): DecisionImpactPage {
    const waiting = state.tasks.filter(
      (task) =>
        task.project === decision.project &&
        task.id > (after ?? '') &&
        task.issueType !== 'gate' &&
        task.status !== 'closed' &&
        task.dependencies.some((edge) => edge.type === 'blocks' && edge.id === decision.id),
    );
    waiting.sort((left, right) => (left.id < right.id ? -1 : 1));
    const tasks = waiting.slice(0, limit).map((task) => ({
      id: task.id,
      title: task.title,
      ready: ready(task, answered ? undefined : decision.id),
    }));
    return { tasks, next: waiting.length > limit ? (tasks.at(-1)?.id ?? null) : null };
  }

  function homeProjectFor(task: FixtureTask, project: HomeProject | null | undefined): HomeAsk['project'] {
    if (!project) return null;
    let parent = task.parent;
    while (parent !== null) {
      if (parent === project.id) return { id: project.id, title: project.title };
      parent = state.tasks.find((candidate) => candidate.id === parent)?.parent ?? null;
    }
    return null;
  }

  function progressUnder(id: string): HomeProject['progress'] {
    const children = new Map<string, FixtureTask[]>();
    for (const task of state.tasks) {
      if (!task.parent) continue;
      const siblings = children.get(task.parent) ?? [];
      siblings.push(task);
      children.set(task.parent, siblings);
    }
    const pending = [id];
    const seen = new Set<string>();
    let done = 0,
      total = 0,
      retired = 0,
      inProgress = 0,
      waiting = 0,
      blocked = 0,
      parked = 0;
    while (pending.length) {
      const parent = pending.pop()!;
      if (seen.has(parent)) continue;
      seen.add(parent);
      for (const task of children.get(parent) ?? []) {
        pending.push(task.id);
        if (!(PROVED_TYPES as readonly string[]).includes(task.issueType)) continue;
        if (task.status === 'closed' && (task.resolution ?? 'done') !== 'done') {
          retired++;
          continue;
        }
        if (task.status === 'deferred') {
          parked++;
          continue;
        }
        total++;
        const linked = task.status === 'closed' ? null : withLinks(task);
        if (linked === null) done++;
        else if (inboxAsk(linked) !== null || (linked.requests ?? []).length > 0) waiting++;
        else if (task.status === 'blocked' || (task.status === 'open' && !ready(task))) blocked++;
        else if (task.status === 'in_progress') inProgress++;
      }
    }
    return {
      done,
      total,
      retired,
      ...(inProgress ? { inProgress } : {}),
      ...(waiting ? { waiting } : {}),
      ...(blocked ? { blocked } : {}),
      ...(parked ? { parked } : {}),
    };
  }

  function currentProject(key: string): HomeProject | null {
    const seed = state.home?.planning?.[key]?.project;
    if (!seed) return null;
    function current<T extends HomeProject['phases'][number]>(row: T): T {
      const task = state.tasks.find((task) => task.id === row.id && task.project === key);
      return task
        ? {
            ...row,
            title: task.title,
            status: isTaskStatus(task.status) ? task.status : row.status,
            progress: progressUnder(task.id),
          }
        : row;
    }
    return { ...current(seed), phases: seed.phases.map(current) };
  }

  function epics(key: string): LiveEpic[] {
    const root = currentProject(key);
    return state.tasks
      .filter((task) => task.project === key && task.issueType === 'epic')
      .map((epic) => {
        const children = state.tasks.filter((task) => task.parent === epic.id);
        const closed = children.filter((task) => task.status === 'closed').length;
        return {
          id: epic.id,
          title: epic.title,
          status: epic.status,
          priority: epic.priority,
          total: children.length,
          closed,
          ...(root?.id === epic.id ? { projectProgress: root.progress } : {}),
          eligibleForClose: epic.status !== 'closed' && children.length > 0 && closed === children.length,
        };
      });
  }

  /** Every change, in order, as the change feed lists it. */
  const changes: TaskChange[] = [];

  /** A person's time to review a request again, with the request as they set it aside. */
  interface FixtureReviewTime {
    at: string;
    proposalVersion: string;
    priority: number;
    /** The request's status, due date and whether it waits on a person, which the server's triggers watch. */
    standing: string;
  }

  /** The signed-in person's times to review requests again, by workspace and then task id, as each workspace's
   * store keeps one set for each person. */
  const reviewTimes = new Map<string, Map<string, FixtureReviewTime>>();

  function reviewTimesHere(): Map<string, FixtureReviewTime> {
    const key = space?.workspaceId ?? '';
    const found = reviewTimes.get(key);
    if (found !== undefined) return found;
    const fresh = new Map<string, FixtureReviewTime>();
    reviewTimes.set(key, fresh);
    return fresh;
  }

  /** What the person was asked, so an edit to it brings a request back early, as the server's proposal version
   * does: the fixture's own proposalVersion stays as seeded when a task is edited. A tick on a step is no edit, and
   * a change to the pull request an approval gates is one. */
  function proposalOf(task: FixtureTask): string {
    return JSON.stringify([
      task.proposalVersion ?? null,
      task.issueType,
      task.title,
      task.description,
      task.acceptance ?? null,
      task.choices ?? null,
      task.steps?.map((step) => [step.text, step.command ?? null]) ?? null,
      gatedPullRequest(task),
    ]);
  }

  function standingOf(task: FixtureTask): string {
    return JSON.stringify([task.status, task.dueAt ?? null, task.labels.includes('human')]);
  }

  /** As the server's triggers do on each write: a request whose proposal, status or due date changed, whose
   * priority rose or that was handed back loses its time, so undoing the change does not set it aside again. Only
   * the selected workspace's, whose task this is. */
  function returnChanged(task: FixtureTask): void {
    const times = reviewTimesHere();
    const time = times.get(task.id);
    if (time === undefined) return;
    if (
      time.proposalVersion !== proposalOf(task) ||
      time.standing !== standingOf(task) ||
      task.priority < time.priority
    )
      times.delete(task.id);
  }

  /** Until when a request stays in the person's Later list, as the server reads it; null once it is back. */
  function laterUntil(task: FixtureTask): string | null {
    const time = reviewTimesHere().get(task.id);
    if (time === undefined || inboxAsk(withLinks(task)) === null || time.standing !== standingOf(task)) return null;
    return reviewLaterUntil(
      time,
      { priority: task.priority, dueAt: task.dueAt ?? null },
      proposalOf(task),
      new Date(now()).toISOString(),
    );
  }

  function laterOf(tasks: readonly FixtureTask[]): Record<string, string> {
    return Object.fromEntries(
      tasks.flatMap((task) => {
        const until = laterUntil(task);
        return until === null ? [] : [[task.id, until]];
      }),
    );
  }

  function logChange(task: FixtureTask, kind = 'updated', fields: Record<string, unknown> = {}): void {
    const projectId = state.projects.find((row) => row.logicalKey === task.project)?.projectId ?? task.project;
    const at = new Date(now()).toISOString();
    changes.push({
      seq: changes.length + 1,
      projectId,
      taskId: task.id,
      kind,
      actor: sender,
      model: null,
      at,
      changes: fields,
    });
    onTaskChange?.();
  }

  /** A seeded or new task is at version 1 until its first change. */
  const versionOf = (task: FixtureTask) => task.version ?? 1;

  /** Records a change by the fixture's sign-in, which is the holder's activity when it holds the task. */
  function touch(task: FixtureTask, kind = 'updated', fields: Record<string, unknown> = {}): string {
    const at = new Date(now()).toISOString();
    task.updatedAt = at;
    if (kind !== 'commented') task.version = versionOf(task) + 1;
    // A change to the task, which a comment is not, comes after every drop it relied on, as the Worker counts them.
    if (kind !== 'commented') task.reliesOnDropped = [];
    returnChanged(task);
    if (task.assignee === sender) task.lastActivityAt = at;
    logChange(task, kind, fields);
    return at;
  }

  /** A release or a hand-on ends the holder's work: its helper, details, assignment and any pause request go. A
   * close keeps the activity. */
  function endWork(task: FixtureTask, closing = false): void {
    task.for = null;
    task.work = {};
    task.pause = null;
    if (!closing) {
      task.lastActivityAt = null;
      task.assignment = null;
    }
  }

  /** The fixture's assignments count up across tasks; the Worker's are the task's version at the claim. */
  let assignments = 100;

  /** Refuses a write that names a hold other than the one the task has now, as the Worker refuses it. */
  function sameHold(task: FixtureTask, holder: string, shown: { holder: string; assignment?: number | null }): void {
    if (holder !== shown.holder)
      throw new ApiError(
        `${holder} took ${task.id} after this page showed it. Read it again; nothing changed.`,
        409,
        'task_refused',
      );
    if (typeof shown.assignment === 'number' && shown.assignment !== (task.assignment ?? null))
      throw new ApiError(
        `${holder} took ${task.id} again after this page showed it. Read it again; nothing changed.`,
        409,
        'task_refused',
      );
  }

  /** What the task's parent holds for it, as the Worker answers it (PARENT_CONTEXT_LIMITS). */
  function parentContext(task: FixtureTask): ParentContext | null {
    const parent = task.parent === null ? undefined : state.tasks.find((row) => row.id === task.parent);
    if (parent === undefined) return null;
    // Newest first, as the Worker orders them, whatever order the seed lists them in. At the same
    // time, pinned comments go newest id first and closed tasks lowest id first, as the Worker's
    // queries break those ties.
    const pinned = (state.comments.get(parent.id) ?? [])
      .filter((comment) => comment.pinned === true)
      .toSorted((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '') || b.id.localeCompare(a.id))
      .map(({ id, author, text, createdAt }) => ({ id, author, text, createdAt }));
    const closed = state.tasks
      .filter((row) => row.parent === parent.id && row.id !== task.id && row.status === 'closed')
      .toSorted((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '') || a.id.localeCompare(b.id));
    return {
      id: parent.id,
      title: parent.title,
      type: parent.issueType,
      status: parent.status,
      pinned: pinned.slice(0, PARENT_CONTEXT_LIMITS.pinned),
      pinnedTotal: pinned.length,
      closedSiblings: closed.slice(0, PARENT_CONTEXT_LIMITS.closedSiblings).map((row) => ({
        id: row.id,
        title: row.title,
        resolution: row.resolution ?? 'done',
        closedAt: row.closedAt ?? '',
        closedBy: row.closedBy ?? null,
        closeReason: row.closeReason ?? null,
        commit: row.delivery?.commit ?? null,
        pullRequest: row.delivery?.pullRequest ?? null,
        closeLink: row.closeLink ?? null,
      })),
      closedSiblingsTotal: closed.length,
    };
  }

  function addComment(task: FixtureTask, text: string): void {
    const list = state.comments.get(task.id) ?? [];
    const comment: TaskComment = {
      id: `c${list.length + 1}-${task.id}`,
      author: sender,
      text,
      createdAt: touch(task, 'commented', { text }),
      pinned: false,
    };
    state.comments.set(task.id, [...list, comment]);
  }

  /** A place's end as the API reads it: `YYYY-MM-DD` or an ISO time with its offset; NaN for anything else. */
  function nextEnd(until: string): number {
    const valid =
      /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?$/u.test(until) &&
      isDay(until.slice(0, 10));
    return valid ? Date.parse(until) : Number.NaN;
  }

  /** Takes a task out of Next, with any end or source its place had. */
  function leaveNext(task: FixtureTask): void {
    task.labels = task.labels.filter((label) => label !== NEXT_LABEL);
    task.nextPlace = null;
  }

  /** Reopening keeps the required checks, but their previous results no longer count. */
  function clearClose(task: FixtureTask): void {
    const plan = task.continuation?.verification;
    if (plan) {
      plan.results = [];
      task.acceptance = reopenChecks(task.acceptance, plan.required);
    }
    task.closedAt = null;
    task.closeReason = null;
    task.closeLink = null;
    task.closeTest = null;
    task.resolution = null;
    task.duplicateOf = null;
    task.closeAcceptance = null;
    task.delivery = null;
    task.proof = null;
  }

  function close(task: FixtureTask, reason: string, resolution: TaskResolution = 'done', duplicateOf?: string): void {
    if (task.status === 'closed') throw new ApiError(`Task ${task.id} is already closed.`, 409, 'task_refused');
    if (resolution === 'duplicate' && (duplicateOf === undefined || !isTaskId(duplicateOf))) {
      throw new ApiError('A duplicate names the other task.', 409, 'task_refused');
    }
    const at = touch(task, 'closed', { status: 'closed' });
    endWork(task, true);
    task.status = 'closed';
    if (task.continuation) delete task.continuation.previous;
    // touch ran before the status changed, so the close is what drops a review time here.
    returnChanged(task);
    leaveNext(task);
    task.closedAt = at;
    task.closeReason = reason;
    task.resolution = resolution;
    task.duplicateOf = resolution === 'duplicate' ? (duplicateOf ?? null) : null;
    // A verified close takes its commit and pull request from the check plan in closeTask.
    task.proof = resolution === 'done' && (PROVED_TYPES as readonly string[]).includes(task.issueType) ? 'none' : null;
    task.closeAcceptance = null;
    task.metadata = { ...task.metadata, noticeos_closed_by: sender, noticeos_closed_at: at };
  }

  /** A person's own answer to an approval, recorded on it as the Worker records one. */
  function answerHere(task: FixtureTask, option: 'approve' | 'decline' | 'done', quote: string | null): void {
    task.answer = {
      option,
      quote,
      source: null,
      recordedBy: sender,
      relayed: false,
      proposalVersion: task.proposalVersion ?? null,
      at: task.closedAt ?? new Date(now()).toISOString(),
      disputedBy: null,
    };
  }

  /** An answered question goes back to ready work without its `human` label. */
  function handBack(task: FixtureTask): void {
    task.labels = task.labels.filter((label) => label !== 'human');
    touch(task);
  }

  /** Notify the open work waiting on a request, and return eligible human work to agents. */
  function handBackWaiting(request: FixtureTask, notice: string): void {
    for (const waiting of state.tasks) {
      if (
        waiting.status === 'closed' ||
        !waiting.dependencies.some((edge) => edge.type === 'blocks' && edge.id === request.id)
      )
        continue;
      addComment(waiting, notice);
      if (returnsToAgentsAfterGate(waiting.labels, waiting.issueType, (waiting.choices ?? null) !== null)) {
        if (waiting.assignee !== null) endWork(waiting);
        waiting.assignee = null;
        waiting.status = 'open';
        handBack(waiting);
        returnChanged(waiting);
      }
    }
  }

  function waitsOnPerson(task: FixtureTask): void {
    const asked = task.issueType === 'gate' || task.labels.includes('human');
    if (!asked || task.status === 'closed')
      throw new ApiError(`Task ${task.id} is not waiting on a person.`, 409, 'task_refused');
  }

  /** Refuses a person's answer to a proposal that changed after their page showed it, as the
   * server does, so nothing changes; `shown` null names no version and checks none. */
  function sameProposal(task: FixtureTask, shown: string | null): void {
    if (shown !== null && shown !== task.proposalVersion)
      throw new ApiError(
        `${task.id} changed after this page showed it. Read it again, then answer; your answer was not recorded.`,
        409,
        'task_refused',
        'proposalVersion',
      );
  }

  function invalid(detail: string): never {
    throw new ApiError(detail, 400, 'invalid_request');
  }

  function fieldOf(key: string, name: string, at: string): TaskField {
    return (
      state.fields.get(key)?.find((field) => field.key === name) ??
      invalid(`${at}${name}: the project has no field ${name}`)
    );
  }

  /** A value as the API keeps it, or the API's refusal: of its field's type, and never a new value of a retired field. */
  function fieldValue(field: TaskField, value: TaskFieldValue): TaskFieldValue {
    const refuse = (rule: string): never =>
      invalid(`fields.${field.key} must be ${rule}: ${field.name} is a ${field.type} field`);
    if (field.retiredAt !== null) invalid(`fields.${field.key}: ${field.name} is retired and takes no new values`);
    const options = field.options ?? [];
    switch (field.type) {
      case 'number':
        return typeof value === 'number' && Number.isFinite(value) ? value : refuse('a number');
      case 'date':
        return typeof value === 'string' && isCalendarDate(value) ? value : refuse('a date as YYYY-MM-DD');
      case 'single-choice':
        return typeof value === 'string' && options.includes(value) ? value : refuse(`one of ${options.join(', ')}`);
      case 'multiple-choice':
        return Array.isArray(value) && value.length > 0 && value.every((option) => options.includes(option))
          ? options.filter((option) => value.includes(option))
          : refuse('a list of its options');
      case 'url':
        return (typeof value === 'string' ? httpUrl(value) : null) ?? refuse('an http or https URL');
      case 'yes-no':
        return typeof value === 'boolean' ? value : refuse('true or false');
      default:
        return typeof value === 'string' && value.trim() !== '' && value.length <= TASK_LIMITS.fieldText
          ? value
          : refuse(`text of 1 to ${TASK_LIMITS.fieldText} characters`);
    }
  }

  /** The new fields an edit sets, as `updateTask` applies them. */
  function applyFields(task: FixtureTask, edit: TaskEdit): void {
    if (edit.notes !== undefined) task.notes = edit.notes;
    if (edit.design !== undefined) task.design = edit.design;
    if (edit.estimateMinutes !== undefined) {
      const minutes = edit.estimateMinutes;
      if (minutes !== null && !(Number.isInteger(minutes) && minutes >= 0 && minutes <= TASK_LIMITS.estimateMinutes))
        invalid(`estimateMinutes must be whole minutes from 0 to ${TASK_LIMITS.estimateMinutes}`);
      task.estimateMinutes = minutes;
    }
    if (edit.dueAt !== undefined) {
      if (edit.dueAt !== null && !isCalendarDate(edit.dueAt)) invalid('dueAt must be a date as YYYY-MM-DD');
      task.dueAt = edit.dueAt === null ? null : `${edit.dueAt}T00:00:00.000Z`;
    }
    if (edit.removeExternalLinks || edit.addExternalLinks) {
      const links = new Map((task.externalLinks ?? []).map((link) => [link.url, link]));
      for (const url of edit.removeExternalLinks ?? []) links.delete(httpUrl(url) ?? url);
      for (const link of edit.addExternalLinks ?? []) {
        const url = httpUrl(link.url) ?? invalid('addExternalLinks: each url must be an http or https URL');
        const title = link.title.trim();
        if (title === '' || title.length > TASK_LIMITS.externalLinkTitle || /\n/.test(title))
          invalid(`addExternalLinks: each title is one line of 1 to ${TASK_LIMITS.externalLinkTitle} characters`);
        if (link.kind !== undefined && !isExternalLinkKind(link.kind))
          invalid('addExternalLinks: kind must be pull-request, document or other');
        links.set(url, { url, title, kind: link.kind ?? null });
      }
      if (links.size > TASK_LIMITS.externalLinks) invalid(`a task links to at most ${TASK_LIMITS.externalLinks} pages`);
      task.externalLinks = [...links.values()].sort((a, b) => (a.url < b.url ? -1 : a.url > b.url ? 1 : 0));
    }
    if (edit.fields !== undefined) {
      const values = { ...task.fields };
      for (const [name, value] of Object.entries(edit.fields)) {
        const field = fieldOf(task.project, name, 'fields.');
        if (value === null) delete values[name];
        else values[name] = fieldValue(field, value);
      }
      task.fields = values;
    }
  }

  /** Sets and removes links between `task` and others as the API does: one link a pair, no waiting loop,
   * waiting only inside a project, and a link to or from a person's decision kept until they decide. */
  function applyLinks(task: FixtureTask, edit: TaskEdit): void {
    const refused = (detail: string): never => {
      throw new ApiError(detail, 409, 'task_refused');
    };
    const decides = (row: FixtureTask) => row.issueType === 'gate' || row.labels.includes('human');
    const pair = (other: FixtureTask) =>
      task.dependencies.some((edge) => edge.id === other.id) || other.dependencies.some((edge) => edge.id === task.id);
    // Takes the pair's link off, and answers what puts it back. Another project's link onto this task is changed there.
    const unlink = (other: FixtureTask) => {
      if (other.project !== task.project && other.dependencies.some((edge) => edge.id === task.id))
        refused(`${other.id} links to ${task.id} from another project; change it there.`);
      const before = [task.dependencies, other.dependencies] as const;
      task.dependencies = task.dependencies.filter((edge) => edge.id !== other.id);
      other.dependencies = other.dependencies.filter((edge) => edge.id !== task.id);
      return () => {
        [task.dependencies, other.dependencies] = before;
      };
    };
    // Whether `from` waits on `to`, directly or through the tasks it waits on.
    const waits = (from: string, to: string, seen = new Set<string>()): boolean => {
      if (from === to) return true;
      if (seen.has(from)) return false;
      seen.add(from);
      const row = state.tasks.find((candidate) => candidate.id === from);
      return (row?.dependencies ?? []).some((edge) => edge.type === 'blocks' && waits(edge.id, to, seen));
    };
    const other = (id: string, type: string) => {
      if (id === task.id) invalid('addLinks and removeLinks (another task than this one)');
      const row = state.tasks.find((candidate) => candidate.id === id);
      const reach = ['related', 'duplicates', 'supersedes', 'merges-after'].includes(type);
      if (!row || (!reach && row.project !== task.project))
        throw new ApiError(`${id} is not a task in this project.`, 404, 'not_found');
      return row;
    };
    for (const id of edit.removeLinks ?? []) {
      const row = other(id, 'related');
      if (pair(row) && (decides(task) || decides(row)))
        refused(`${decides(task) ? task.id : id} is a person's decision.`);
      unlink(row);
    }
    for (const link of edit.addLinks ?? []) {
      const row = other(link.taskId, link.type);
      if (task.dependencies.some((edge) => edge.id === row.id && edge.type === link.type)) continue;
      if (pair(row) && (decides(task) || decides(row)))
        refused(`${decides(task) ? task.id : row.id} is a person's decision.`);
      const restore = unlink(row);
      if (link.type === 'blocks' && waits(row.id, task.id)) {
        restore();
        refused(`${row.id} already waits on ${task.id}, so ${task.id} cannot wait on it.`);
      }
      task.dependencies = [...task.dependencies, { id: row.id, type: link.type, title: null, status: null }];
      touch(row);
    }
  }

  /** Whether a task holds every value a board's filter names. */
  function holds(task: FixtureTask, filters: FieldFilters): boolean {
    return Object.entries(filters).every(([name, wanted]) =>
      fieldMatches(fieldOf(task.project, name, 'field.'), task.fields?.[name], wanted),
    );
  }

  /** Whether `id` is free for a moved task: no task holds it and no moved task held it, so an old id never names two tasks. */
  function free(id: string): boolean {
    return !state.tasks.some((row) => row.id === id) && !(state.aliases?.has(id) ?? false);
  }

  /** The id a task takes in the project it moves to: its new parent's next child id, else the prefix and a new key. */
  function movedId(prefix: string, parent: string | null): string {
    if (parent !== null) {
      let child = state.tasks.filter((row) => row.parent === parent).length + 1;
      while (!free(`${parent}.${child}`)) child += 1;
      return `${parent}.${child}`;
    }
    let id = `${prefix}-${randomKey(4)}`;
    while (!free(id)) id = `${prefix}-${randomKey(4)}`;
    return id;
  }

  /** Every other record that names a moved task by id names its new id: parents, links, duplicates, comments and former ids. */
  function repoint(renamed: ReadonlyMap<string, string>): void {
    const to = (id: string) => renamed.get(id) ?? id;
    for (const task of state.tasks) {
      if (task.parent !== null) task.parent = to(task.parent);
      if (task.duplicateOf) task.duplicateOf = to(task.duplicateOf);
      task.dependencies = task.dependencies.map((edge) => ({ ...edge, id: to(edge.id) }));
    }
    for (const [from, id] of renamed) {
      const comments = state.comments.get(from);
      if (comments !== undefined) {
        state.comments.delete(from);
        state.comments.set(id, comments);
      }
    }
    const aliases = (state.aliases ??= new Map());
    for (const [alias, id] of aliases) aliases.set(alias, to(id));
    for (const [from, id] of renamed) aliases.set(from, id);
  }

  /**
   * Moves the named tasks, with every task under them when `withChildren`, as
   * the Worker does. A task that changes project takes an id under its new
   * parent or with the project's prefix, and the tasks under it follow it.
   */
  function move(ids: readonly string[], key: string, parent: string | null, withChildren: boolean) {
    if (ids.length === 0 || ids.length > MOVE_LIMIT) invalid(`tasks names 1 to ${MOVE_LIMIT} task ids`);
    const destination = project(key);
    if (destination.disabled === true)
      throw new ApiError(
        `${destination.displayName} is disabled, so it takes no new tasks. An owner can enable it in Settings.`,
        409,
        'task_refused',
      );
    const roots = ids.map((id) => {
      // A former id names the task it moved to, as the Worker's move reads it.
      const current = state.aliases?.get(id) ?? id;
      const found = state.tasks.find((row) => row.id === current);
      if (!found) throw new ApiError(`Task ${id}: not found.`, 404, 'not_found');
      return found;
    });
    // Parents before the tasks under them, so each child's new parent id is known when it moves.
    const moving: FixtureTask[] = [...roots];
    for (let at = 0; withChildren && at < moving.length; at++) {
      const above = moving[at]!;
      moving.push(...state.tasks.filter((row) => row.parent === above.id && !moving.includes(row)));
    }
    const under = parent === null ? null : find(parent, key);
    if (under !== null && moving.includes(under))
      throw new ApiError(`${under.id} is one of the tasks moving, so they cannot move under it.`, 409, 'cycle');
    const leaving = new Set(moving.filter((task) => task.project !== key).map((task) => task.id));
    if (
      state.rules?.some(
        (rule) => rule.status === 'draft' && leaving.has(state.aliases?.get(rule.taskId) ?? rule.taskId),
      )
    )
      throw new ApiError('A draft review must stay in its original Area while it is open.', 409, 'task_refused');
    const left = state.tasks.find((row) => !moving.includes(row) && row.parent !== null && leaving.has(row.parent));
    if (left !== undefined)
      throw new ApiError(`${left.parent} has tasks under it: move them with it.`, 409, 'task_refused');

    const renamed = new Map<string, string>();
    for (const task of moving) {
      const next = roots.includes(task)
        ? (under?.id ?? null)
        : task.parent === null
          ? null
          : (renamed.get(task.parent) ?? task.parent);
      if (task.project !== key) {
        const id = movedId(destination.prefix, next);
        renamed.set(task.id, id);
        task.id = id;
        task.project = key;
      }
      task.parent = next;
      touch(task);
    }
    repoint(renamed);
    return { moved: Object.fromEntries(renamed) };
  }

  async function home(): Promise<HomePage> {
    const workspace = reach();
    const available = state.projects.filter((area) => !area.disabled);
    const areaByKey = new Map(available.map((area) => [area.logicalKey, area]));
    const asks = state.tasks.flatMap((task): HomeAsk[] => {
      const area = areaByKey.get(task.project);
      const kind = inboxAsk(withLinks(task));
      // A request the person set aside is left out before the top three are picked, as the server does.
      if (!area || !kind || laterUntil(task) !== null) return [];
      const pullRequest = gatedPullRequest(task);
      const otherBlocker =
        task.issueType === 'gate'
          ? state.tasks
              .filter(
                (work) =>
                  work.project === task.project &&
                  work.status !== 'closed' &&
                  work.dependencies.some((edge) => edge.type === 'blocks' && edge.id === task.id),
              )
              .flatMap((work) => work.dependencies)
              .filter((edge) => edge.type === 'blocks' && edge.id !== task.id)
              .map((edge) =>
                state.tasks.find(
                  (other) => other.id === edge.id && other.project === task.project && other.status !== 'closed',
                ),
              )
              .find(Boolean)
          : undefined;
      const recommendation = task.choices?.options.find((option) => option.recommended === true);
      return [
        {
          taskId: task.id,
          ...(pullRequest ? { pullRequest } : {}),
          ...(otherBlocker
            ? {
                otherBlocker: {
                  id: otherBlocker.id,
                  title: otherBlocker.title,
                  assignee: otherBlocker.assignee ?? null,
                },
              }
            : {}),
          areaKey: task.project,
          areaName: area.displayName,
          title: task.title,
          kind,
          question: task.choices?.question ?? task.title,
          ...(task.filedBy ? { filedBy: task.filedBy } : {}),
          context: task.description || null,
          recommendation: recommendation
            ? {
                key: recommendation.key,
                label: recommendation.label,
                detail: recommendation.detail ?? null,
              }
            : null,
          impact: task.issueType === 'decision' ? decisionImpactPage(task, false, 3, null).tasks : [],
          createdAt: task.createdAt ?? task.updatedAt ?? new Date(now()).toISOString(),
          project: homeProjectFor(task, state.home?.planning?.[task.project]?.project),
          canDecide: true,
        },
      ];
    });
    const areas = available.slice(0, 12).map((area) => {
      const standalone = state.tasks.find(
        (task) =>
          task.project === area.logicalKey &&
          task.parent === null &&
          task.status === 'in_progress' &&
          task.issueType !== 'epic' &&
          task.issueType !== 'gate',
      );
      const planning = state.home?.planning?.[area.logicalKey];
      return {
        id: area.projectId as AreaId,
        key: area.logicalKey,
        name: area.displayName,
        prefix: area.prefix,
        iconUrl: area.icon ?? null,
        darkIconUrl: area.darkIcon ?? null,
        goal: planning?.goal ?? null,
        project: currentProject(area.logicalKey),
        standalone: standalone
          ? {
              id: standalone.id,
              title: standalone.title,
              status: 'in_progress' as const,
              assignee: standalone.assignee,
            }
          : null,
      };
    });
    return copy({
      asks: asks.slice(0, 3),
      moreAsks: asks.length > 3,
      hasTasks: state.tasks.some((task) => areas.some((area) => area.key === task.project)),
      areas,
      outcomes: (state.home?.outcomes ?? []).filter((outcome) => areaByKey.has(outcome.areaKey)).slice(0, 3),
      canDecide: true,
      canManageAreas: workspace.role === 'owner',
    });
  }

  const planning: Pick<TasksApi, 'areaOverview' | 'goalDetail' | 'getProject'> = {
    async areaOverview(key, page) {
      reach();
      const areaId = project(key).projectId as AreaId;
      const selected = state.home?.planning?.[key];
      const goal = selected?.goal;
      const root = currentProject(key);
      const summary = root && { id: root.id, areaId, title: root.title, status: root.status, progress: root.progress };
      const roots = state.tasks.filter((task) => task.project === key && task.parent === null);
      const item = (task: FixtureTask) => ({
        id: task.id,
        title: task.title,
        type: isTaskType(task.issueType) ? task.issueType : ('task' as const),
        status: isTaskStatus(task.status) ? task.status : ('open' as const),
        resolution: task.resolution ?? null,
        project: task.id === summary?.id ? summary : null,
      });
      return copy({
        areaId,
        goals:
          goal && page?.goalId !== 'loose'
            ? [
                {
                  goal,
                  roots: { items: roots.filter(({ id }) => id === root?.id).map(item), nextCursor: null },
                },
              ]
            : [],
        loose:
          page?.goalId && page.goalId !== 'loose'
            ? null
            : {
                items: roots.filter((task) => !goal || task.id !== root?.id).map(item),
                nextCursor: null,
              },
        nextCursor: null,
        lastSeq: changes.at(-1)?.seq ?? 0,
        updatedAt: goal?.updatedAt ?? null,
      });
    },
    async goalDetail(key, id) {
      reach();
      const goal = state.home?.planning?.[key]?.goal;
      if (!goal || goal.id !== id) throw new ApiError('Goal not found.', 404, 'not_found');
      return copy({ goal, history: [], next: null });
    },
    async getProject(key, id, { parent, includeClosed }) {
      reach();
      const areaId = project(key).projectId as AreaId;
      const selected = state.home?.planning?.[key];
      const summary = currentProject(key);
      if (!summary || summary.id !== id) throw new ApiError('Project not found.', 404, 'not_found');
      const root = find(id, key);
      const children = state.tasks
        .filter((task) => task.parent === (parent ?? id))
        .flatMap((task) => {
          const hasChildren = state.tasks.some((child) => child.parent === task.id);
          if (includeClosed === false && task.status === 'closed' && !hasChildren) return [];
          const available = ready(task);
          return [
            {
              id: task.id,
              title: task.title,
              type: isTaskType(task.issueType) ? task.issueType : ('task' as const),
              status: isTaskStatus(task.status) ? task.status : ('open' as const),
              ready: available,
              blocked: task.status === 'blocked' || (task.status === 'open' && !available),
              awaitingHuman: inboxAsk(withLinks(task)) !== null,
              hasChildren,
              closedAt: task.closedAt,
              resolution: task.resolution ?? null,
              assignee: task.assignee,
              progress: task.issueType === 'epic' ? progressUnder(task.id) : null,
            },
          ];
        });
      const goal = selected?.goal;
      return copy({
        ...(parent === undefined
          ? {
              project: {
                id: summary.id,
                title: summary.title,
                status: summary.status,
                progress: summary.progress,
                areaId,
                description: root.description,
                acceptance: root.acceptance,
                goal: goal ?? null,
              },
            }
          : {}),
        children,
        nextCursor: null,
      });
    },
  };

  function knownRule(seed: FixtureSeed, id: string): Rule {
    const rule = seed.rules?.find((rule) => rule.id === id);
    if (!rule) throw new ApiError('Rule not found.', 404, 'not_found');
    return rule;
  }

  // A rule and its review task change together, even when two saves overlap.
  let pendingRuleWrite: Promise<unknown> = Promise.resolve();
  function writeRule(save: () => Promise<Rule>): Promise<Rule> {
    const workspace = state;
    const result = pendingRuleWrite.then(() => {
      if (workspace !== state) throw new ApiError('The workspace changed.', 409, 'conflict');
      return save();
    });
    pendingRuleWrite = result.catch(() => undefined);
    return result;
  }

  async function draftRule(input: CreateRuleInput, previous?: Rule): Promise<Rule> {
    const current = owned().seed;
    const project = current.projects.find(
      (project) => project.projectId === input.areaIds[0] && project.disabled !== true,
    );
    if (project === undefined) throw new ApiError('Choose an enabled Area.', 400, 'invalid_request');
    const entries = (current.rules ??= []);
    const id = previous?.id ?? `rule-${1 + entries.reduce((max, rule) => Math.max(max, Number(rule.id.slice(5))), 0)}`;
    const version = previous === undefined ? 1 : previous.version + 1;
    const at = new Date(now()).toISOString();
    const title = RULE_CATALOG.find((entry) => entry.action === input.action)?.title ?? 'Instruction';
    const work = {
      title: `Review rule: ${title}`,
      description: input.instruction,
      acceptance: 'Record the rule’s scope, Area details and evidence.',
    };
    let taskId: string;
    if (previous?.status === 'draft') {
      if (previous.areaIds[0] !== input.areaIds[0])
        throw new ApiError('Keep the Area that holds the open review first.', 400, 'invalid_request');
      taskId = previous.taskId;
      await api.updateTask(taskId, project.logicalKey, work);
    } else {
      const added = await api.createTask({ ...work, project: project.logicalKey, metadata: { ruleId: id } });
      taskId = added.id;
    }
    const lastApproved = previous?.summary
      ? (previous.previous ?? {
          version: previous.version,
          summary: previous.summary,
          instruction: previous.instruction,
          areaIds: previous.areaIds,
          applies: previous.status === 'active' && previous.effect !== 'allow',
        })
      : previous?.previous;
    const rule: Rule = {
      ...input,
      id,
      version,
      taskId,
      status: 'draft',
      updatedAt: at,
      author: sender,
      summary: null,
      evidence: null,
      reviewer: null,
      adaptations: [],
      ...(lastApproved ? { previous: lastApproved } : {}),
      history: [
        { version, at, actor: sender, kind: 'draft', detail: `Review requested for ${title}.` },
        ...(previous?.history ?? []),
      ],
    };
    if (previous) entries.splice(entries.indexOf(previous), 1, rule);
    else entries.push(rule);
    return copy(rule);
  }

  const api: TasksApi & { readonly state: FixtureSeed } = {
    answerOrigin: 'https://fixture.test',
    get state() {
      return state;
    },
    selectWorkspace(workspaceId) {
      // A sender who reaches exactly one workspace may leave it unnamed.
      const named = workspaceId ?? (spaces.length === 1 ? (spaces[0]?.workspaceId ?? null) : null);
      selected = named;
      space = spaces.find((workspace) => workspace.workspaceId === named) ?? null;
      state = space?.seed ?? emptySeed();
    },
    async workspaces() {
      reachServer();
      return copy(spaces.map(listed));
    },
    async account() {
      reachServer();
      return {
        name: sender,
        userId: 'fixture-person',
        ...(offersRules ? { session: 'browser' as const } : {}),
        deploymentAdmin,
        timeZone,
      };
    },
    async setTimeZone(zone) {
      reachServer();
      if (zone !== null && !isTimeZone(zone))
        throw new ApiError(
          'timeZone is an IANA time zone, such as America/Los_Angeles.',
          400,
          'invalid_request',
          'timeZone',
        );
      timeZone = zone;
      return {
        name: sender,
        userId: 'fixture-person',
        ...(offersRules ? { session: 'browser' as const } : {}),
        deploymentAdmin,
        timeZone,
      };
    },
    async agents() {
      reachServer();
      return { agents: copy(agents), more: false };
    },
    async revokeAgent(clientId) {
      reachServer();
      if (!agents.some((agent) => agent.clientId === clientId))
        throw new ApiError('no such connected agent', 404, 'not_found');
      agents = agents.filter((agent) => agent.clientId !== clientId);
    },
    async createWorkspace(name, options) {
      reachServer();
      return once(options?.idempotencyKey, ['workspace', name], () => {
        if (!deploymentAdmin)
          throw new ApiError("Only the deployment's admins may create a workspace.", 403, 'forbidden');
        const created: FixtureWorkspace = {
          workspaceId: crypto.randomUUID(),
          name: workspaceName(name),
          role: 'owner',
          seed: emptySeed(),
          members: [FIXTURE_USER],
          invitations: [],
        };
        spaces.push(created);
        return listed(created);
      });
    },
    async renameWorkspace(workspaceId, name) {
      reachServer();
      const workspace = spaces.find((row) => row.workspaceId === workspaceId);
      if (!workspace) throw new ApiError('No such workspace.', 404, 'not_found');
      if (workspace.role !== 'owner')
        throw new ApiError('Only an owner of this workspace may do this.', 403, 'insufficient_scope');
      workspace.name = workspaceName(name);
      return listed(workspace);
    },
    ...(offersHome ? { home } : {}),
    ...(offersPlanning ? planning : {}),
    ...(offersRules
      ? {
          async rules() {
            return (reach().seed.rules ?? [])
              .filter((rule) => rule.status !== 'removed')
              .map((rule) => ({ ...rule, history: [] }));
          },
          async ruleActivity() {
            return copy(
              (reach().seed.rules ?? [])
                .flatMap((rule) => rule.history.map((event) => ({ ruleId: rule.id, event })))
                .sort((left, right) => right.event.at.localeCompare(left.event.at))
                .slice(0, 30),
            );
          },
          async rule(id) {
            return copy(knownRule(reach().seed, id));
          },
          createRule: (input) => writeRule(() => draftRule(input)),
          changeRule: (id, change) =>
            writeRule(async () => {
              const data = owned().seed;
              const previous = knownRule(data, id);
              if (previous.version !== change.version || previous.status === 'removed')
                throw new ApiError('This rule has changed. Open the current version and try again.', 409, 'conflict');
              if (change.operation === 'edit') return draftRule(change.draft, previous);
              if (change.operation === 'resume') return draftRule(previous, previous);
              const status = change.operation === 'remove' ? 'removed' : 'paused';
              const at = new Date(now()).toISOString();
              if (previous.status === 'draft' && status === 'removed') {
                const reviewId = data.aliases?.get(previous.taskId) ?? previous.taskId;
                const review = data.tasks.find((task) => task.id === reviewId);
                if (review && review.status !== 'closed')
                  close(review, 'The owner removed the rule.', 'no-longer-needed');
              }
              const rule: Rule = {
                ...previous,
                ...(previous.previous && { previous: { ...previous.previous, applies: false } }),
                status,
                version: previous.version + 1,
                updatedAt: at,
                history: [
                  {
                    version: previous.version + 1,
                    at,
                    actor: sender,
                    kind: status,
                    detail: status === 'removed' ? 'The owner removed this rule.' : 'The owner paused this rule.',
                  },
                  ...previous.history,
                ],
              };
              const entries = data.rules!;
              entries.splice(entries.indexOf(previous), 1, rule);
              return copy(rule);
            }),
        }
      : {}),
    async capabilities() {
      reach();
      return {
        live: true,
        writable: true,
        projectSelection: true,
        decisionImpact: true,
        taskTemplates: true,
        unpushedWork: true,
        ...(offersPlanning ? { boundedProjects: true, projectTaskVisibility: true } : {}),
        operations: FIXTURE_OPERATIONS,
        reason: null,
        ...(offersRules ? { rules: true } : {}),
      };
    },
    async projects() {
      reach();
      return copy(state.projects);
    },
    async board(key, _signal, fields = {}) {
      reach();
      const { prefix, logicalKey } = project(key);
      for (const name of Object.keys(fields)) fieldOf(key, name, 'field.');
      const since = now() - CLOSED_DAYS * DAY;
      const read = state.tasks
        .filter((task) => task.project === key)
        .filter((task) => task.status !== 'closed' || Date.parse(task.closedAt ?? '') >= since)
        .filter((task) => holds(task, fields));
      const tasks = read.map(withLinks);
      return copy({
        project: logicalKey,
        prefix,
        repo: '',
        readAt: new Date(now()).toISOString(),
        closedSince: new Date(since).toISOString(),
        lastSeq: changes.length,
        tasks,
        epics: epics(key),
        actors: FIXTURE_ACTORS,
        // As the Worker's board, only for the tasks the read holds.
        reviewLater: laterOf(read),
      });
    },
    async delivery(key) {
      reach();
      const { prefix, logicalKey } = project(key);
      const stages: readonly (string | undefined)[] = ['committed', 'built', 'merged'];
      const tasks = state.tasks
        .filter((task) => task.project === key && task.status === 'closed' && stages.includes(task.delivery?.stage))
        .map(withLinks);
      return copy({
        project: logicalKey,
        prefix,
        repo: '',
        readAt: new Date(now()).toISOString(),
        lastSeq: changes.length,
        tasks,
        epics: null,
        actors: FIXTURE_ACTORS,
      });
    },
    async wins({ project: key, before, timeZone = 'UTC' } = {}) {
      reach();
      if (!isTimeZone(timeZone))
        throw new ApiError('timeZone must be an IANA time zone, such as America/Los_Angeles.', 400, 'invalid_request');
      const projects = key === undefined ? state.projects : [project(key)];
      const ids = new Map(projects.map((row) => [row.logicalKey, row.projectId]));
      // Seven days ending before `before`, or with today, cut at midnight in the zone; no further back than
      // eight weeks, as the Worker.
      const { dayIn, dayStart } = zoneDays(timeZone);
      const tomorrow = addDays(dayIn(now()), 1);
      const endDay = before ?? tomorrow;
      const startDay = isDay(endDay) ? addDays(endDay, -WIN_DAYS) : '';
      const earliest = addDays(tomorrow, -WIN_HISTORY_DAYS);
      if (!isDay(endDay) || endDay > tomorrow || startDay < earliest)
        throw new ApiError('before must be a day as YYYY-MM-DD, from 7 to 56 days back.', 400, 'invalid_request');
      const start = dayStart(startDay);
      const end = dayStart(endDay);
      const within = (at: string | null | undefined): at is string =>
        typeof at === 'string' && Date.parse(at) >= start && Date.parse(at) < end;
      const tasks = state.tasks.filter((task) => ids.has(task.project));
      const done = (task: FixtureTask) => task.status === 'closed' && (task.resolution ?? 'done') === 'done';
      const wins: Win[] = [];
      const changes = new Map<string, ShippedWin & { tasks: WinTask[] }>();
      let approved = 0;
      for (const task of tasks) {
        const projectId = ids.get(task.project)!;
        const delivery = task.delivery;
        const shipped =
          delivery && (delivery.stage === 'merged' || delivery.stage === 'live')
            ? (delivery.mergedAt ?? delivery.liveAt)
            : null;
        if (delivery && within(shipped)) {
          const change = `${projectId} ${delivery.pullRequest ?? delivery.mergeCommit ?? delivery.commit ?? task.id}`;
          const found = changes.get(change);
          if (found) found.tasks.push({ id: task.id, title: task.title });
          else
            changes.set(change, {
              kind: 'shipped',
              at: shipped,
              projectId,
              stage: delivery.stage,
              pullRequest: delivery.pullRequest,
              commit: delivery.pullRequest === null ? (delivery.mergeCommit ?? delivery.commit) : null,
              tasks: [{ id: task.id, title: task.title }],
            });
        }
        if (task.choice && within(task.choice.at))
          wins.push({
            kind: 'decided',
            at: task.choice.at,
            projectId,
            id: task.id,
            title: task.title,
            option: task.choice.option,
            label: task.choice.label,
            by: task.choice.by,
          });
        if (done(task) && within(task.closedAt)) {
          if (task.issueType === 'epic') {
            const children = tasks.filter((child) => child.parent === task.id && done(child)).length;
            wins.push({
              kind: 'finished',
              at: task.closedAt,
              projectId,
              id: task.id,
              title: task.title,
              done: children,
            });
          } else if (task.issueType === 'gate') approved++;
        }
      }
      wins.push(...changes.values());
      wins.sort((a, b) => b.at.localeCompare(a.at));
      const days = Array.from({ length: WIN_DAYS }, (_, i) => ({
        day: addDays(startDay, i),
        shipped: 0,
        decided: 0,
        finished: 0,
      }));
      for (const win of wins) {
        const day = days.find((row) => row.day === dayIn(Date.parse(win.at)));
        if (day) day[win.kind]++;
      }
      const count = (kind: Win['kind']) => wins.filter((win) => win.kind === kind).length;
      return copy({
        readAt: new Date(now()).toISOString(),
        timeZone,
        from: new Date(start).toISOString(),
        to: new Date(end).toISOString(),
        earlier: addDays(startDay, -WIN_DAYS) >= earliest ? startDay : null,
        projects: projects.length,
        shippedBefore: tasks.some((task) => {
          const delivery = task.delivery;
          const at = delivery?.mergedAt ?? delivery?.liveAt ?? null;
          return at !== null && Date.parse(at) < start;
        }),
        totals: { shipped: count('shipped'), decided: count('decided'), finished: count('finished'), approved },
        days,
        wins,
      });
    },
    async burndown({ project: key, timeZone = 'UTC' } = {}) {
      reach();
      if (!isTimeZone(timeZone))
        throw new ApiError('timeZone must be an IANA time zone, such as America/Los_Angeles.', 400, 'invalid_request');
      const projects = key === undefined ? state.projects : [project(key)];
      const keys = new Set(projects.map((row) => row.logicalKey));
      const covered = burndownWindow(now(), timeZone);
      const from = Date.parse(covered.from);
      const tasks = state.tasks.filter((task) => keys.has(task.project));
      const closedAt = (task: FixtureTask) => (task.status === 'closed' ? task.closedAt : null);
      // A task with no time of creation has no day to count on.
      const items = tasks.flatMap((task) => {
        const closed = closedAt(task);
        if (task.createdAt === null || (closed !== null && Date.parse(closed) < from)) return [];
        const resolution = task.status === 'closed' ? (task.resolution ?? 'done') : null;
        return [{ createdAt: task.createdAt, closedAt: closed, resolution }];
      });
      const closedBefore = tasks.some((task) => {
        const closed = closedAt(task);
        return closed !== null && Date.parse(closed) < from;
      });
      // The fixture records no project's creation, so a project's first record is its oldest task.
      const counted = burndownDays({ items, closedBefore }, [], covered);
      return copy({
        readAt: new Date(now()).toISOString(),
        timeZone,
        from: covered.from,
        to: covered.to,
        projects: projects.length,
        ...counted,
      });
    },
    async changes(after) {
      reach();
      const events = changes.filter((change) => change.seq > after).slice(0, 100);
      return copy({ events, lastSeq: events.at(-1)?.seq ?? after });
    },
    async workspacesOfTask(id, workspaceIds) {
      reachServer();
      const holds = ({ seed: held }: FixtureWorkspace) =>
        held.tasks.some((row) => row.id === id) || held.aliases?.has(id) === true;
      return workspaceIds.filter((given) => spaces.some((row) => row.workspaceId === given && holds(row)));
    },
    async task(id, key) {
      reach();
      const task = find(id, key);
      const { prefix, logicalKey } = project(task.project);
      const selected = state.home?.planning?.[logicalKey];
      const root = selected?.project;
      const planned = root?.id === task.id ? root : homeProjectFor(task, root);
      const goal = selected?.goal;
      return copy({
        ...(planned ? { planning: { project: { id: planned.id, title: planned.title }, goal: goal ?? null } } : {}),
        project: logicalKey,
        prefix,
        repo: '',
        readAt: new Date(now()).toISOString(),
        task: withLinks(task),
        ...(task.continuation ? { continuation: task.continuation } : {}),
        comments: (state.comments.get(task.id) ?? []).map((comment) => ({
          ...comment,
          pinned: comment.pinned === true,
        })),
        actors: FIXTURE_ACTORS,
        proposalVersion: task.proposalVersion ?? null,
        reviewLater: laterUntil(task),
        parent: parentContext(task),
      });
    },
    async decisionImpact(id, key, { after, answered }) {
      reach();
      const decision = find(id, key);
      if (decision.issueType !== 'decision') throw new ApiError(`Decision ${id}: not found.`, 404, null);
      if ((decision.status === 'closed') !== answered) return { tasks: [], next: null };
      return decisionImpactPage(decision, answered, 6, after);
    },
    async search(text) {
      reach();
      const query = text.trim().toLowerCase();
      if (query === '' || query.length > SEARCH_TEXT)
        invalid(`q must hold 1 to ${SEARCH_TEXT} characters besides spaces`);
      const words = query.split(/\s+/u).filter((word) => spaced(word) !== '');
      const since = now() - CLOSED_DAYS * DAY;
      const named = isTaskId(query) ? state.tasks.find((task) => task.id === query) : undefined;
      const matched = state.tasks
        .filter((task) => task !== named && (task.status !== 'closed' || Date.parse(task.closedAt ?? '') >= since))
        .map((task) => ({ task, place: matchPlace(task, state.comments.get(task.id) ?? [], words) }))
        .filter(({ place }) => place !== null)
        .sort((a, b) => a.place! - b.place! || a.task.priority - b.task.priority)
        .map(({ task }) => task);
      const found = [...(named === undefined ? [] : [named]), ...matched];
      return copy({
        readAt: new Date(now()).toISOString(),
        total: found.length,
        tasks: found.slice(0, SEARCH_PAGE).map((task) => ({ ...withLinks(task), project: task.project })),
      });
    },
    async fields(key) {
      reach();
      const { logicalKey } = project(key);
      return copy({ project: logicalKey, fields: state.fields.get(key) ?? [] });
    },
    async taskTemplates() {
      reach();
      return [readTemplate('task', taskTemplate)!, readTemplate('bug', bugTemplate)!];
    },
    async createTask(input, options) {
      reach();
      return once(options?.idempotencyKey, ['create', input], () => {
        const { prefix, displayName, disabled } = project(input.project);
        if (disabled === true)
          throw new ApiError(
            `${displayName} is disabled, so it takes no new tasks. An owner can enable it in Settings.`,
            409,
            'task_refused',
          );
        const title = input.title.trim();
        if (title === '') throw new ApiError('A task needs a title.', 400, 'invalid');
        let id: string;
        if (input.parent) {
          const parent = find(input.parent, input.project);
          const children = state.tasks.filter((task) => task.parent === parent.id).length;
          id = `${parent.id}.${children + 1}`;
        } else {
          made += 1;
          id = `${prefix}-n${made.toString(36)}${(now() % 1296).toString(36).padStart(2, '0')}`;
        }
        const at = new Date(now()).toISOString();
        state.tasks.push({
          project: input.project,
          id,
          title,
          status: 'open',
          priority: input.priority ?? 2,
          issueType: input.type ?? 'task',
          assignee: null,
          updatedAt: at,
          closedAt: null,
          createdAt: at,
          parent: input.parent ?? null,
          deferUntil: null,
          choices: null,
          choice: null,
          resolution: null,
          duplicateOf: null,
          description: input.description ?? '',
          acceptance: input.acceptance ?? '',
          labels: input.labels ?? [],
          fields: Object.fromEntries(
            Object.entries(input.fields ?? {}).map(([name, value]) => [
              name,
              fieldValue(fieldOf(input.project, name, 'fields.'), value),
            ]),
          ),
          ready: true,
          dependencies: [],
          comments: 0,
          metadata: { ...input.metadata },
          filedBy: sender,
          filedModel: null,
          startedAt: null,
          closeReason: null,
          awaitType: null,
        });
        const filed = state.tasks.at(-1);
        if (filed) logChange(filed);
        return { id, project: input.project };
      });
    },
    async updateTask(id, key, edit, options) {
      reach();
      once(options?.idempotencyKey, ['update', id, key, edit], () => {
        const task = find(id, key);
        if (edit.expectedVersion !== undefined && edit.expectedVersion !== versionOf(task))
          throw new ApiError(
            `${task.id} changed since you read it: your edit was made from version ${edit.expectedVersion}, and it is at version ${versionOf(task)} now. Nothing was saved.`,
            409,
            'version_conflict',
            'expectedVersion',
          );
        const plan = task.continuation?.verification;
        if (plan && edit.acceptance !== undefined) {
          const before = criteriaOf(task.acceptance);
          const after = criteriaOf(edit.acceptance);
          if (
            plan.required.some(
              (n) => before[n - 1]?.text !== after[n - 1]?.text || before[n - 1]?.ticked !== after[n - 1]?.ticked,
            )
          )
            throw new ApiError(
              'An owner must change the required checks before editing, moving or ticking a protected item.',
              409,
              'task_refused',
            );
        }
        if (edit.next !== undefined) {
          const { queued, reopen = false, note, until, source } = edit.next;
          // As the API does: a change naming a source acts only on that source's own place.
          const place = task.labels.includes(NEXT_LABEL) ? (task.nextPlace ?? null) : null;
          const othersPlace = source !== undefined && task.labels.includes(NEXT_LABEL) && place?.source !== source;
          const refuseSource = (rest: string): never => {
            const setter = place === null ? 'Someone else' : (place.source ?? place.by);
            throw new ApiError(
              `refused: source: ${setter} put ${task.id} in Next; ${rest}`,
              409,
              'task_refused',
              'source',
            );
          };
          if (queued) {
            if (until !== undefined && !(nextEnd(until) > now()))
              invalid('invalid arguments: until (a time after now)');
            if (!canQueueNext({ type: task.issueType, labels: task.labels }))
              invalid('Only tasks for agents can be added to Next.');
            if (task.status === 'in_progress') invalid('This task is already in progress.');
            if (reopen !== (task.status === 'closed')) invalid('The task changed. Check its current status.');
            if (othersPlace) refuseSource('that place stays as it is.');
            if (reopen) {
              endWork(task, true);
              clearClose(task);
              task.status = 'open';
              task.assignee = null;
              task.deferUntil = null;
            }
            // A place with no end and no source shows as none, as the API shows it.
            task.nextPlace =
              until !== undefined || source !== undefined
                ? {
                    until: until === undefined ? null : new Date(nextEnd(until)).toISOString(),
                    source: source ?? null,
                    by: 'You',
                    at: new Date(now()).toISOString(),
                  }
                : null;
            task.labels = [...new Set([...task.labels, NEXT_LABEL])];
          } else {
            if (othersPlace) refuseSource('only a change from that source, or one that names no source, takes it out.');
            leaveNext(task);
          }
          touch(task, reopen ? 'reopened' : 'updated', { labels: task.labels });
          if (note !== undefined) addComment(task, note);
          return;
        }
        // As the API does, links go in a change of their own, refused whole before anything is written.
        const others = Object.keys(edit).filter((name) => name !== 'addLinks' && name !== 'removeLinks');
        if ((edit.addLinks !== undefined || edit.removeLinks !== undefined) && others.length > 0)
          invalid(`unknown ${others.join(', ')}`);
        const held = task.assignee;
        const wasClosed = task.status === 'closed';
        if (edit.claim) {
          if (task.status === 'closed') throw new ApiError(`Task ${id} is closed.`, 409, 'task_refused');
          if (task.assignee !== null && task.assignee !== sender) {
            throw new ApiError(`Task ${id} is held by ${task.assignee}.`, 409, 'task_refused');
          }
          if (task.assignee !== sender) {
            endWork(task);
            task.assignment = ++assignments;
          }
          task.assignee = sender;
          task.status = 'in_progress';
          task.startedAt ??= new Date(now()).toISOString();
        }
        if (edit.status !== undefined) {
          if (edit.status === 'closed')
            throw new ApiError('Close a task with Close, which records why.', 409, 'task_refused');
          task.status = edit.status;
          if (edit.status !== 'deferred') task.deferUntil = null;
        }
        if (edit.priority !== undefined) task.priority = edit.priority;
        if (edit.assignee !== undefined) {
          const next = edit.assignee === '' ? null : edit.assignee;
          if (next !== task.assignee) {
            endWork(task);
            if (next !== null) task.assignment = ++assignments;
          }
          task.assignee = next;
        }
        if (edit.parent !== undefined) task.parent = edit.parent === '' ? null : edit.parent;
        if (edit.defer !== undefined) {
          task.deferUntil = edit.defer === '' ? null : edit.defer;
          if (edit.defer === '' && task.status === 'deferred') task.status = 'open';
          if (edit.defer !== '') task.status = 'deferred';
        }
        if (wasClosed && task.status !== 'closed') clearClose(task);
        if (edit.title !== undefined) task.title = edit.title;
        if (edit.description !== undefined) task.description = edit.description;
        if (edit.acceptance !== undefined) task.acceptance = edit.acceptance;
        if (edit.addLabels) task.labels = [...new Set([...task.labels, ...edit.addLabels])];
        if (edit.removeLabels) task.labels = task.labels.filter((label) => !edit.removeLabels?.includes(label));
        if (edit.claim || edit.status === 'in_progress' || !task.labels.includes(NEXT_LABEL)) leaveNext(task);
        applyFields(task, edit);
        applyLinks(task, edit);
        touch(task, 'updated', held === task.assignee ? {} : { assignee: task.assignee });
      });
    },
    async moveTasks({ ids, project: key, parent, withChildren = false }, options) {
      reach();
      const write = ['move', [...ids], key, parent ?? null, withChildren];
      return copy(once(options?.idempotencyKey, write, () => move(ids, key, parent ?? null, withChildren)));
    },
    async closeTask(id, key, reason, { resolution, duplicateOf, idempotencyKey } = {}) {
      reach();
      once(idempotencyKey, ['close', id, key, reason, resolution ?? 'done', duplicateOf ?? null], () => {
        if (reason.trim() === '') throw new ApiError('A close needs its reason.', 409, 'task_refused');
        const task = find(id, key);
        const plan = task.continuation?.verification;
        if (plan && (resolution ?? 'done') === 'done') {
          const missing = nextCheck(plan, criteriaOf(task.acceptance));
          if (missing) throw new ApiError(missing, 409, 'task_refused');
        }
        close(task, reason, resolution, duplicateOf);
        if (plan?.commit && task.resolution === 'done') {
          task.delivery = {
            stage: 'built',
            commit: plan.commit,
            pullRequest: plan.pr,
            mergeCommit: null,
            builtAt: task.closedAt!,
            mergedAt: null,
            liveAt: null,
          };
          task.proof = null;
          if (criteriaOf(task.acceptance).every((item, i) => item.ticked || plan.required.includes(i + 1))) {
            task.acceptance = verifiedChecklist(task.acceptance);
          }
        }
      });
    },
    async comment(id, key, text, options) {
      reach();
      once(options?.idempotencyKey, ['comment', id, key, text], () => addComment(find(id, key), text));
    },
    async respond(id, key, response, options) {
      reach();
      const shown = options?.proposalVersion ?? null;
      once(options?.idempotencyKey, ['respond', id, key, response, shown], () => {
        const task = find(id, key);
        waitsOnPerson(task);
        sameProposal(task, shown);
        addComment(task, response);
        if (task.issueType === 'decision') close(task, response);
        else handBack(task);
      });
    },
    async choose(id, key, option, note, options) {
      reach();
      const shown = options?.proposalVersion ?? null;
      once(options?.idempotencyKey, ['choose', id, key, option, note ?? null, shown], () => {
        const task = find(id, key);
        waitsOnPerson(task);
        sameProposal(task, shown);
        const picked = task.choices?.options.find((entry) => entry.key === option);
        if (!picked) throw new ApiError(`Task ${id} offers no option ${option}.`, 409, 'task_refused');
        task.choice = {
          option,
          label: picked.label,
          by: sender,
          at: new Date(now()).toISOString(),
          ...(note ? { note } : {}),
        };
        if (task.issueType === 'decision') close(task, `Chose (${option}) ${picked.label}`);
        else handBack(task);
      });
    },
    async dismiss(id, key, reason, { resolution = 'wont-do', duplicateOf, idempotencyKey, proposalVersion } = {}) {
      reach();
      const shown = proposalVersion ?? null;
      once(idempotencyKey, ['dismiss', id, key, reason ?? null, resolution, duplicateOf ?? null, shown], () => {
        const task = find(id, key);
        waitsOnPerson(task);
        sameProposal(task, shown);
        close(task, reason ? `Dismissed: ${reason}` : 'Dismissed', resolution, duplicateOf);
      });
    },
    async accept(id, key, met, { reason, idempotencyKey, proposalVersion } = {}) {
      reach();
      const shown = proposalVersion ?? null;
      once(idempotencyKey, ['accept', id, key, [...met], reason ?? null, shown], () => {
        const task = find(id, key);
        if (task.issueType === 'gate')
          throw new ApiError(`${id} is a request to you: approve it instead.`, 409, 'task_refused');
        sameProposal(task, shown);
        const criteria = criteriaOf(task.acceptance);
        if (met.some((place) => place < 1 || place > criteria.length))
          throw new ApiError(`${id} has criteria 1 to ${criteria.length}.`, 400, 'invalid_request', 'met');
        close(task, reason ?? ACCEPTED_REASON);
        task.proof = null;
        task.closeAcceptance = {
          by: sender,
          criteria: criteria.map(({ text }, index) => ({ text, met: met.includes(index + 1) })),
        };
      });
    },
    /** Moves it as the Worker does: a project that does not deploy stops at merged, and nothing moves back. */
    async markLive(id) {
      reach();
      const task = state.tasks.find((row) => row.id === id);
      const delivery = task?.delivery;
      if (!task || task.status !== 'closed' || !delivery || delivery.stage === 'live') return null;
      // As the Worker reads it, at any stage: the delivery's repository, or else its GitHub pull request's.
      const merging =
        delivery.repository ??
        /^https:\/\/github\.com\/([a-z0-9-]+\/[a-z0-9._-]+)\/pull\/\d+$/u.exec(delivery.pullRequest ?? '')?.[1] ??
        null;
      const live =
        state.projects.find((row) => row.logicalKey === task.project)?.deploys === true ||
        (merging !== null && state.mergesLive?.has(merging) === true);
      if (!live && delivery.stage === 'merged') return null;
      const at = new Date(now()).toISOString();
      task.delivery = live
        ? { ...delivery, stage: 'live', liveAt: at }
        : { ...delivery, stage: 'merged', mergedAt: delivery.mergedAt ?? at };
      touch(task);
      return task.delivery.stage === 'live' ? 'live' : 'merged';
    },
    async dispute(id, key) {
      reach();
      const task = find(id, key);
      const relayedAcceptance = task.closeAcceptance?.relayed !== undefined;
      if ((task.issueType !== 'gate' && !relayedAcceptance) || task.status !== 'closed')
        throw new ApiError(`Task ${id} is not an answer an agent recorded.`, 409, 'task_refused');
      task.status = 'open';
      clearClose(task);
      touch(task);
    },
    async release(id, key, shown) {
      reach();
      const task = find(id, key);
      const holder = task.assignee;
      if (task.status === 'closed' || holder === null) throw new ApiError(`Nobody holds ${id}.`, 409, 'task_refused');
      sameHold(task, holder, shown);
      // Written before the work details go, as the Worker writes it.
      const comment = releaseComment(
        {
          id,
          holder,
          helper: task.for ?? null,
          lastActivityAt: task.lastActivityAt ?? null,
          work: task.work ?? {},
        },
        state.comments.get(id) ?? [],
        sender,
      );
      addComment(task, comment);
      endWork(task);
      task.assignee = null;
      if (task.status === 'in_progress') task.status = 'open';
      touch(task, 'updated', { assignee: null });
    },
    async pause(id, key, shown, withdraw = false) {
      reach();
      const task = find(id, key);
      const holder = task.assignee;
      if (task.status === 'closed' || holder === null)
        throw new ApiError(`Nobody holds ${id}, so there is no one to ask to pause.`, 409, 'task_refused');
      sameHold(task, holder, shown);
      const asked = task.pause ?? null;
      if (withdraw) {
        if (asked === null) throw new ApiError(`Nobody asked ${holder} to pause ${id}.`, 409, 'task_refused');
        addComment(task, pauseWithdrawnComment(id, sender, holder, asked.code));
        task.pause = null;
        return;
      }
      if (asked?.state === 'requested')
        throw new ApiError(
          `${holder} was already asked to pause ${id} and has not replied. Wait for the reply, or withdraw the request.`,
          409,
          'task_refused',
        );
      const code = randomKey(5);
      addComment(task, pauseRequestComment(id, sender, holder, code));
      task.pause = {
        state: 'requested',
        code,
        requestedBy: sender,
        requestedAt: new Date(now()).toISOString(),
        holder,
        assignment: task.assignment ?? null,
        reply: null,
      };
    },
    async reviewLater(id, key, at, options) {
      reach();
      const task = find(id, key);
      if (at === null) {
        reviewTimesHere().delete(task.id);
        return null;
      }
      if (inboxAsk(withLinks(task)) === null)
        throw new ApiError(
          `${task.id} waits on nobody, so there is no request to review later.`,
          409,
          'task_refused',
          'at',
        );
      const ms = Date.parse(at);
      if (!(ms > now()) || ms - now() > 366 * DAY)
        throw new ApiError('at must be a time after now and at most 366 days ahead', 400, 'invalid_request', 'at');
      sameProposal(task, options?.proposalVersion ?? null);
      reviewTimesHere().set(task.id, {
        at: new Date(ms).toISOString(),
        proposalVersion: proposalOf(task),
        priority: task.priority,
        standing: standingOf(task),
      });
      return laterUntil(task);
    },
    async resolveGate(id, key, reason, options) {
      reach();
      const shown = options?.proposalVersion ?? null;
      once(options?.idempotencyKey, ['resolve', id, key, reason ?? null, shown], () => {
        const task = find(id, key);
        if (task.issueType !== 'gate' || (task.steps ?? null) !== null)
          throw new ApiError(`Task ${id} is not an approval.`, 409, 'task_refused');
        if (task.status === 'closed') throw new ApiError(`${id} is already closed.`, 409, 'task_refused');
        sameProposal(task, shown);
        close(task, reason ? `Approved: ${reason}` : 'Approved');
        answerHere(task, 'approve', reason ?? null);
      });
    },
    async reportPerformed(id, key, note, options) {
      reach();
      const shown = options?.proposalVersion ?? null;
      once(options?.idempotencyKey, ['performed', id, key, note ?? null, shown], () => {
        const task = find(id, key);
        if (task.issueType !== 'gate') throw new ApiError(`${id} is not an approval.`, 409, 'task_refused');
        sameProposal(task, shown);
        close(task, note ? `Did it myself: ${note}` : 'Did it myself');
        answerHere(task, 'done', note ?? null);
        handBackWaiting(
          task,
          `${sender} did the action of ${task.id} themselves, so no agent does it. Check the result yourself before continuing.`,
        );
      });
    },
    async declineGate(id, key, options) {
      reach();
      const shown = options?.proposalVersion ?? null;
      once(options?.idempotencyKey, ['decline', id, key, shown], () => {
        const task = find(id, key);
        if (task.issueType !== 'gate' || (task.steps ?? null) !== null)
          throw new ApiError(`${id} is not an approval.`, 409, 'task_refused');
        sameProposal(task, shown);
        close(task, 'Declined', 'wont-do');
        answerHere(task, 'decline', null);
        handBackWaiting(task, `Approval request ${task.id} declined. The action requires a new approval.`);
      });
    },
    async markStep(id, key, marking, options) {
      reach();
      const shown = options?.proposalVersion ?? null;
      once(options?.idempotencyKey, ['step', id, key, marking, shown], () => {
        const task = find(id, key);
        const steps = task.steps ?? null;
        if (steps === null) throw new ApiError(`${id} has no steps to tick.`, 409, 'task_refused');
        if (task.status === 'closed') throw new ApiError(`${id} is already closed.`, 409, 'task_refused');
        sameProposal(task, shown);
        const step = steps[marking.step - 1];
        if (step === undefined)
          throw new ApiError(`${id} has steps 1 to ${steps.length}.`, 400, 'invalid_request', 'step');
        const next = markedStep(step, marking, { by: sender, at: new Date(now()).toISOString() });
        if (next === step) return;
        task.steps = steps.map((entry, index) => (index === marking.step - 1 ? next : entry));
        if (task.steps.every((entry) => entry.done !== null)) close(task, 'Every step done');
        else touch(task);
      });
    },
    async createProject({ name, prefix }, options) {
      const workspace = owned();
      once(options?.idempotencyKey, ['project', workspace.workspaceId, name, prefix], () => {
        const displayName = name.trim();
        if (displayName === '' || displayName.length > NAME_LIMIT)
          throw new ApiError(`Name must be 1 to ${NAME_LIMIT} characters.`, 400, 'invalid_request', 'name');
        if (!PREFIX.test(prefix))
          throw new ApiError('Prefix must be 1 to 16 lowercase letters or digits.', 400, 'invalid_request', 'prefix');
        const taken = state.projects.find((row) => row.prefix === prefix);
        if (taken)
          throw new ApiError(`Prefix ${prefix} is taken by ${taken.displayName}.`, 409, 'project_exists', 'prefix');
        state.projects.push({
          projectId: `p-${prefix}`,
          logicalKey: prefix,
          displayName,
          prefix,
          deploys: false,
          disabled: false,
          websiteUrl: null,
          icon: null,
          darkIcon: null,
        });
        state.fields.set(prefix, []);
      });
    },
    async updateProject(key, edit) {
      owned();
      const found = project(key);
      const name = edit.displayName?.trim();
      if (name !== undefined && (name === '' || name.length > NAME_LIMIT))
        throw new ApiError('the name is one line of 1 to 128 characters', 400, 'invalid_request', 'displayName');
      let website: string | null | undefined = edit.websiteUrl;
      if (typeof website === 'string' && website.trim() !== '') {
        const typed = website.trim();
        website = httpUrl(/^[a-z][a-z0-9+.-]*:/iu.test(typed) ? typed : `https://${typed}`);
        if (website === null)
          throw new ApiError(
            'the website is an http or https address, such as https://example.com',
            400,
            'invalid_request',
            'websiteUrl',
          );
      } else if (website !== undefined) website = null;
      if (name !== undefined) found.displayName = name;
      if (edit.deploys !== undefined) found.deploys = edit.deploys;
      if (edit.disabled !== undefined) found.disabled = edit.disabled;
      if (website !== undefined) {
        found.websiteUrl = website;
        iconVersion += 1;
        // Every invented website under example.com serves the fixture's light and dark icons; any other serves none.
        const served = website !== null && /(^|\.)example\.com$/u.test(new URL(website).hostname);
        found.icon = served ? fixtureIconPath(found.projectId, iconVersion) : null;
        found.darkIcon = served ? fixtureIconPath(found.projectId, iconVersion, 'dark') : null;
      }
      return copy(found);
    },
    async projectIcon(icon) {
      reach();
      const dark = state.projects.some((row) => row.darkIcon === icon);
      if (!dark && !state.projects.some((row) => row.icon === icon))
        throw new ApiError('This project has no icon.', 404, 'not_found');
      const png = dark ? FIXTURE_DARK_ICON_PNG : FIXTURE_ICON_PNG;
      return new Blob([Uint8Array.from(atob(png), (char) => char.charCodeAt(0))], { type: 'image/png' });
    },
    async members() {
      const { members, invitations } = owned();
      return copy({ members, invitations });
    },
    async invite({ githubLogin, role }, options) {
      const workspace = owned();
      once(options?.idempotencyKey, ['invite', workspace.workspaceId, githubLogin, role], () => {
        if (!GITHUB_LOGIN.test(githubLogin))
          throw new ApiError('No GitHub username has that form.', 400, 'invalid_request', 'githubLogin');
        const login = githubLogin.toLowerCase();
        if (workspace.members.some((member) => member.githubLogin?.toLowerCase() === login))
          throw new ApiError(`${githubLogin} is already a member.`, 409, 'already_member', 'githubLogin');
        if (workspace.invitations.some((invitation) => invitation.githubLogin.toLowerCase() === login))
          throw new ApiError(`${githubLogin} is already invited.`, 409, 'already_invited', 'githubLogin');
        workspace.invitations.push({
          invitationId: crypto.randomUUID(),
          githubLogin,
          role,
          createdAt: new Date(now()).toISOString(),
        });
      });
    },
    async revokeInvitation(invitationId) {
      const workspace = owned();
      const at = workspace.invitations.findIndex((invitation) => invitation.invitationId === invitationId);
      if (at < 0) throw new ApiError('The invitation: not found.', 404, 'not_found');
      workspace.invitations.splice(at, 1);
    },
    async removeMember(userId) {
      const workspace = owned();
      const member = workspace.members.find((row) => row.userId === userId);
      if (!member) throw new ApiError('The member: not found.', 404, 'not_found');
      if (member.role === 'owner' && workspace.members.filter((row) => row.role === 'owner').length === 1)
        throw new ApiError('A workspace keeps at least one owner.', 409, 'last_owner');
      workspace.members.splice(workspace.members.indexOf(member), 1);
    },
    async apps() {
      return copy(reach().apps ?? []);
    },
    async registerApp({ name, redirectUris }, options) {
      const workspace = owned();
      return once(options?.idempotencyKey, ['app', workspace.workspaceId, name, redirectUris], () => {
        const trimmed = name.trim();
        if (!APP_NAME.test(trimmed))
          throw new ApiError(
            'Name is 1 to 64 letters, digits, spaces, dots, dashes or underscores.',
            400,
            'invalid_request',
            'name',
          );
        if (redirectUris.length === 0 || !redirectUris.every(redirectAddress))
          throw new ApiError(
            'Use an https address with a path, such as https://app.example.com/callback.',
            400,
            'invalid_request',
            'redirectUris',
          );
        made += 1;
        const app: ConnectedApp = {
          clientId: `c-fixture-${made}`,
          name: trimmed,
          redirectUris: [...redirectUris],
          createdAt: new Date(now()).toISOString(),
          connectedAt: null,
        };
        workspace.apps = [app, ...(workspace.apps ?? [])];
        return copy(app);
      });
    },
    async revokeApp(clientId) {
      const app = (reach().apps ?? []).find((row) => row.clientId === clientId);
      if (!app || app.connectedAt === null)
        throw new ApiError('You are not signed in to such an app here.', 404, 'not_found');
      app.connectedAt = null;
    },
    async removeApp(clientId) {
      const workspace = owned();
      const apps = workspace.apps ?? [];
      if (!apps.some((row) => row.clientId === clientId))
        throw new ApiError('This workspace has no such app.', 404, 'not_found');
      workspace.apps = apps.filter((row) => row.clientId !== clientId);
    },
    async serviceCredentials() {
      return copy(owned().services ?? []);
    },
    /**
     * Makes a credential as the Worker does: its name and grant rules, a name
     * a revoked credential keeps, and no replay of a retried request, which
     * the Worker refuses as a taken name since it never shows a token twice.
     */
    async createServiceCredential({ name, grants, backup, restore }) {
      const workspace = owned();
      const trimmed = name.trim();
      if (!APP_NAME.test(trimmed))
        throw new ApiError(
          'name is 1 to 64 letters, digits, spaces, dots, dashes or underscores',
          400,
          'invalid_request',
          'name',
        );
      if (trimmed.toLowerCase() === 'ntasks')
        throw new ApiError(
          `name ${trimmed} is the one Ntasks records its own changes under`,
          400,
          'invalid_request',
          'name',
        );
      if ((grants.length === 0 && !backup && !restore) || grants.length > 200)
        throw new ApiError('grants must list 1 to 200 projects', 400, 'invalid_request', 'grants');
      if (new Set(grants.map((grant) => grant.projectId)).size !== grants.length)
        throw new ApiError(
          'each grant names a project once, with access read or write',
          400,
          'invalid_request',
          'grants',
        );
      const known = new Set(workspace.seed.projects.map((row) => row.projectId));
      if (!grants.every((grant) => known.has(grant.projectId)))
        throw new ApiError('a grant names a project that does not exist', 400, 'unknown_project', 'grants');
      const services = workspace.services ?? [];
      if (services.some((row) => row.name === trimmed))
        throw new ApiError('a service credential in this workspace already has this name', 409, 'name_taken', 'name');
      const service: ServiceCredential = {
        id: crypto.randomUUID(),
        name: trimmed,
        createdAt: new Date(now()).toISOString(),
        revokedAt: null,
        grants: grants.map((grant) => ({ ...grant })),
        backup,
        restore,
      };
      workspace.services = [service, ...services];
      return { ...copy(service), token: `ntasks_service.${service.id}.${crypto.randomUUID().replaceAll('-', '')}` };
    },
    async revokeServiceCredential(id) {
      const service = (owned().services ?? []).find((row) => row.id === id);
      if (!service || service.revokedAt !== null)
        throw new ApiError('no such unrevoked service credential', 404, 'not_found');
      service.revokedAt = new Date(now()).toISOString();
    },
    async githubWebhook() {
      return webhookOf(owned());
    },
    /** Saves as the Worker does: the rules it checks, and settings without a secret only once one is saved. */
    async saveGitHubWebhook({ secret, deployChecks }) {
      const workspace = owned();
      if (secret !== undefined && !WEBHOOK_SECRET.test(secret))
        throw new ApiError(
          'secret is 32 to 255 letters, digits and punctuation, with no spaces, as you enter it in GitHub',
          400,
          'invalid_request',
          'secret',
        );
      const names = deployChecks?.map((name) => name.trim());
      if (names !== undefined && (names.length > DEPLOY_CHECKS || names.some((name) => name.length === 0)))
        throw new ApiError(
          `deployChecks is a list of at most ${DEPLOY_CHECKS} names`,
          400,
          'invalid_request',
          'deployChecks',
        );
      const kept = secret ?? workspace.github?.secret;
      if (kept === undefined)
        throw new ApiError(
          'save a secret first: GitHub signs every delivery with it',
          400,
          'invalid_request',
          'secret',
        );
      workspace.github = {
        secret: kept,
        deployChecks: names === undefined ? (workspace.github?.deployChecks ?? []) : [...new Set(names)],
        updatedAt: new Date(now()).toISOString(),
      };
      return webhookOf(workspace);
    },
    /** Removes the webhook, refused as the Worker refuses one when none is saved. */
    async removeGitHubWebhook() {
      const workspace = owned();
      if (workspace.github === undefined) throw new ApiError('this workspace has no GitHub webhook', 404, 'not_found');
      delete workspace.github;
    },
    /** Starts Connect GitHub. Nothing comes back from GitHub here: a workspace seeded with githubApp shows the app made. */
    async connectGitHub() {
      const workspace = owned();
      return {
        action: 'https://github.com/settings/apps/new?state=fixture',
        manifest: JSON.stringify({ name: 'Ntasks fixture', url: webhookOf(workspace).url }),
      };
    },
    async disconnectGitHub() {
      const workspace = owned();
      if (workspace.githubApp === undefined) throw new ApiError('this workspace has no GitHub App', 404, 'not_found');
      delete workspace.githubApp;
    },
    async setDeployCheck(name, on) {
      const workspace = owned();
      const check = workspace.githubApp?.detected.find((entry) => entry.name === name);
      if (check === undefined)
        throw new ApiError('no delivery showed a deploy check with this name', 404, 'not_found', 'name');
      check.on = on;
      return webhookOf(workspace);
    },
    async repositories() {
      owned();
      const live = state.mergesLive ?? new Set<string>();
      const seen = new Set(state.tasks.flatMap((task) => repositoryOf(task) ?? []));
      return [...seen].sort().map((repository) => ({ repository, mergesLive: live.has(repository) }));
    },
    /** Sets it as the Worker does: turned on, the repository's tasks at merged go live at the time they merged. */
    async setRepository(repository, mergesLive) {
      owned();
      const name = repository.toLowerCase();
      if (!state.tasks.some((task) => repositoryOf(task) === name))
        throw new ApiError(`No change in ${name} moved a task here.`, 404, 'not_found', 'repository');
      state.mergesLive ??= new Set();
      if (mergesLive) state.mergesLive.add(name);
      else state.mergesLive.delete(name);
      const moved: string[] = [];
      for (const task of state.tasks) {
        const delivery = task.delivery;
        if (!mergesLive || !delivery || delivery.stage !== 'merged' || repositoryOf(task) !== name) continue;
        task.delivery = { ...delivery, stage: 'live', liveAt: delivery.mergedAt ?? new Date(now()).toISOString() };
        moved.push(task.id);
      }
      return { repository: { repository: name, mergesLive }, moved };
    },
  };
  return api;
}

/** The GitHub connection as the Worker shows it: where GitHub sends, the app, and never a secret. */
function webhookOf(workspace: FixtureWorkspace): GitHubWebhook {
  const origin = globalThis.location?.origin ?? 'https://ntasks.example.com';
  const app = workspace.githubApp;
  const page = app === undefined ? null : `https://github.com/apps/${app.slug}`;
  return {
    url: `${origin}/api/github/${workspace.workspaceId}`,
    secretSaved: workspace.github !== undefined,
    deployChecks: [...(workspace.github?.deployChecks ?? [])],
    updatedAt: workspace.github?.updatedAt ?? null,
    app:
      app === undefined || page === null
        ? null
        : {
            slug: app.slug,
            url: page,
            createdAt: app.createdAt,
            installUrl: `${page}/installations/new`,
            accountInstallUrl: `${page}/installations/new/permissions?target_id=1`,
          },
    installations: copy(app?.installations ?? []),
    detected: copy(app?.detected ?? []),
  };
}
