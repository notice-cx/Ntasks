/**
 * The task store: one Durable Object for each workspace, which holds the
 * workspace's tasks in its own SQLite database and runs the engine beside it.
 * The Worker signs each request in, picks its workspace and hands it to that
 * workspace's store with the sender scoped to it; the object answers it with
 * no network trip per query, and serves repeated reads from memory (cache.ts).
 */
import type {
  Area,
  BackupRows,
  TaskWrite,
  BackupTable,
  DeliveryMove,
  DeliveryOptions,
  DeliverySignal,
  HeldTask,
  Task,
  TaskEngine,
} from '@ntasks/domain';
import { DurableObject } from 'cloudflare:workers';
import { serveApi } from '../api.ts';
import { tellGitHub } from '../approval-github.ts';
import { mayReachArea, type Principal } from '../auth.ts';
import { githubPullOf, reportDelivery } from '../delivery.ts';
import { deliverySignal } from '../engine/validate.ts';
import { createEngine } from '../engine/index.ts';
import { checkGitHubWork, type DeployScan } from '../github-check.ts';
import { heldBy, runTaskTool, type ToolAnswer } from '../mcp/server.ts';
import { Refused } from '../refused.ts';
import {
  actorOf,
  changing,
  closeMerged,
  fromEngine,
  type ApprovalAnswer,
  type MergeCloses,
  type WriteContext,
} from '../task-writes.ts';
import { storeName, type Workspace } from '../workspaces.ts';
import { readBackupPage, type BackupAnswer } from './backup.ts';
import { cachedReads } from './cache.ts';
import { abortLoad, beginLoad, commitLoad, stageRows, type LoadAnswer } from './load.ts';
import { loadRows, readRows, type ImportResult } from './import.ts';
import { migrate } from './schema.ts';
import { newMeter, objectDatabase, type Meter } from './sqlite.ts';

/** The bindings a workspace's store is reached through. */
export interface StoreBinding {
  readonly TASK_STORE: DurableObjectNamespace<TaskStore>;
}

/** How long after a close with a pull request, or a delivery that moved a task, the store asks GitHub about waiting work: a few in a row share one check. */
const CHECK_DELAY_MS = 5_000;

const MINUTE_MS = 60_000;
/**
 * How long the store waits to ask GitHub again after a check in which GitHub
 * missed a read of merged work: the first retry waits the first delay, and
 * every retry after the last delay waits the last. A merged task leaves the
 * check's deploy window a day after its merge, which bounds the retries.
 */
export const GITHUB_RETRY_DELAYS_MS: readonly number[] = Object.freeze([
  MINUTE_MS,
  5 * MINUTE_MS,
  15 * MINUTE_MS,
  60 * MINUTE_MS,
]);
/** The storage key of how many checks in a row GitHub missed a read in. */
const GITHUB_RETRIES = 'githubRetries';
const GITHUB_DEPLOY_CONTINUATION = 'githubDeployContinuation';

const PENDING_GITHUB_KEYS = 'pending-github-deploy-keys';
const PENDING_GITHUB_LIMIT = 128;
const PENDING_GITHUB_AGE_MS = 7 * 24 * 60 * MINUTE_MS;

interface PendingGitHubKey {
  readonly key: string;
  readonly until: number;
}

interface PendingGitHubMerge {
  readonly task: string;
  readonly area: Area['id'];
  readonly merge: NonNullable<TaskWrite['githubMerge']>;
}

function pendingGitHubKey(repository: string, commit: string): string {
  return `pending-github-deploy:${repository}:${commit}`;
}

interface GitHubDeployContinuation extends DeployScan {
  readonly retry: boolean;
  readonly notBefore?: number;
}

/**
 * Whether a task waits on GitHub for something GitHub may already have done:
 * the merge of its pull request, or the deploy of a commit pushed before the
 * task closed, which moved it to merged at its close.
 */
function waitsOnGitHub(task: Task): boolean {
  const delivery = task.delivery;
  if (delivery === null) return false;
  if (delivery.stage === 'built') return delivery.pullRequest !== null;
  return delivery.stage === 'merged' && delivery.repository !== null;
}

/** The task store of one workspace. Workspaces never share a store. */
export function workspaceStore(env: StoreBinding, workspaceId: string): DurableObjectStub<TaskStore> {
  return env.TASK_STORE.getByName(storeName(workspaceId));
}

export class TaskStore extends DurableObject<Env> {
  /** The rows the store's statements have read and written since it started. */
  readonly meter: Meter = newMeter();
  /** Names this run of the object, which a backup's pages must all come from (backup.ts). */
  readonly #run = crypto.randomUUID();
  #tasks: TaskEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Synchronous, so it finishes before the object takes any request.
    migrate(ctx.storage);
    this.#tasks = this.#newEngine();
  }

  /** The engine every request uses, with its reads cached. Every write must
   * go through it, or the cache would serve answers from before the write;
   * an import, which writes beside it, replaces it with a new one. */
  get tasks(): TaskEngine {
    return this.#tasks;
  }

  #newEngine(): TaskEngine {
    const now = () => new Date().toISOString();
    const engine = cachedReads(createEngine(objectDatabase(this.ctx.storage, this.meter), { now }), now);
    // A close as done with a pull request, or with a commit pushed before it: GitHub may have merged or deployed it already.
    const checked = async <R extends { readonly task: Task }>(result: R): Promise<R> => {
      if (waitsOnGitHub(result.task)) await this.#checkGitHubIn(CHECK_DELAY_MS);
      return result;
    };
    return Object.freeze({
      ...engine,
      createTask: async (...args: Parameters<TaskEngine['createTask']>) => checked(await engine.createTask(...args)),
      writeTask: async (...args: Parameters<TaskEngine['writeTask']>) => {
        const result = await checked(await engine.writeTask(...args));
        // A write can close other tasks of its Area beside its own, which may wait on GitHub as well.
        const [areaId, , write] = args;
        const closed = (write.others ?? []).flatMap((other) => (other.close === undefined ? [] : [other.taskId]));
        if (closed.length > 0 && !result.replayed && !waitsOnGitHub(result.task)) {
          const others = await engine.getTasks(areaId, closed);
          if (others.some(waitsOnGitHub)) await this.#checkGitHubIn(CHECK_DELAY_MS);
        }
        return result;
      },
    } satisfies TaskEngine);
  }

  /** Sets the alarm that asks GitHub about waiting work `delay` milliseconds from now, unless one is set sooner. */
  async #checkGitHubIn(delay: number): Promise<void> {
    const at = Date.now() + delay;
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) await this.ctx.storage.setAlarm(at);
  }

  /** The workspace this store holds, from its name (storeName); null for an object no workspace names. */
  #workspaceId(): string | null {
    const name = this.ctx.id.name;
    return name?.startsWith('workspace:') ? name.slice('workspace:'.length) : null;
  }

  /** Posts an answer to an approval that gates a pull request on GitHub, once it landed (approval-github.ts). */
  readonly #approvalAnswered = async (answer: ApprovalAnswer): Promise<void> => {
    const workspaceId = this.#workspaceId();
    if (workspaceId !== null) await tellGitHub(this.env, workspaceId, this.tasks, answer);
  };

  /** Asks GitHub about the workspace's waiting work now, as when an owner installs the workspace's GitHub App (github.ts). */
  async checkGitHub(): Promise<void> {
    await this.#checkGitHubIn(0);
  }

  /**
   * The alarm: asks GitHub whether the pull requests of work waiting for a
   * merge merged, and whether merged work deployed (github-check.ts). When
   * GitHub missed a read of merged work, it sets the next check itself, after
   * the next of GITHUB_RETRY_DELAYS_MS, rather than throwing: the platform
   * reruns a throwing alarm only six times, which an outage of an hour
   * outlasts. They end with the first check that GitHub answers every read
   * of, which is also the first once no merged work waits on a deploy.
   */
  override async alarm(): Promise<void> {
    const workspaceId = this.#workspaceId();
    if (workspaceId === null) return;
    const continuation = await this.ctx.storage.get<GitHubDeployContinuation>(GITHUB_DEPLOY_CONTINUATION);
    if (continuation?.notBefore !== undefined && Date.now() < continuation.notBefore) {
      await this.ctx.storage.setAlarm(continuation.notBefore);
      return;
    }
    const since = continuation?.since ?? new Date().toISOString();
    const checked = await checkGitHubWork(
      this.env,
      workspaceId,
      this.tasks,
      continuation,
      this.#rememberPendingGitHubMerge,
    );
    const retry = checked.retry || continuation?.retry === true;
    const { next } = checked;
    if (next !== null) {
      const at = Date.now() + (retry ? GITHUB_RETRY_DELAYS_MS[0]! : CHECK_DELAY_MS);
      await this.ctx.storage.transaction(async (txn) => {
        await txn.put(GITHUB_DEPLOY_CONTINUATION, { next, since, retry, ...(retry ? { notBefore: at } : {}) });
        const alarm = await txn.getAlarm();
        if (alarm === null || alarm > at || (retry && alarm < at)) await txn.setAlarm(at);
      });
      return;
    }
    if (continuation !== undefined) await this.ctx.storage.delete(GITHUB_DEPLOY_CONTINUATION);
    if (checked.rescan) await this.#checkGitHubIn(CHECK_DELAY_MS);
    const retries = await this.ctx.storage.get<number>(GITHUB_RETRIES);
    if (!retry) {
      if (retries !== undefined) await this.ctx.storage.delete(GITHUB_RETRIES);
      return;
    }
    const done = retries ?? 0;
    await this.ctx.storage.put(GITHUB_RETRIES, done + 1);
    await this.#checkGitHubIn(GITHUB_RETRY_DELAYS_MS[Math.min(done, GITHUB_RETRY_DELAYS_MS.length - 1)]!);
  }

  /** Loads an import from Beads, or a backup, into this store, which must
   * hold no Areas or tasks (import.ts). No route reaches it. */
  async importRows(rows: BackupRows): Promise<ImportResult> {
    try {
      return loadRows(this.ctx.storage, rows, this.meter);
    } finally {
      // Whether it landed or was refused, no answer cached before it may be served.
      this.#tasks = this.#newEngine();
    }
  }

  /** One table's rows, for verifying an import against the export it came from. No route reaches it. */
  async tableRows(table: BackupTable): Promise<Record<string, SqlStorageValue>[]> {
    return readRows(this.ctx.storage, table);
  }

  /** One page of a backup of the whole store (backup.ts): the first when
   * `token` is null. Only senders with the backup scope reach it. */
  async backupPage(token: string | null): Promise<BackupAnswer> {
    return readBackupPage(this.ctx.storage, this.#run, token, () => new Date().toISOString());
  }

  /** Begins a load into this store, which must be empty (load.ts). Only
   * senders with the restore scope reach it. */
  async loadBegin(migrations: unknown, by: string, format?: unknown): Promise<LoadAnswer<{ readonly load: string }>> {
    return beginLoad(this.ctx.storage, migrations, by, () => new Date().toISOString(), format);
  }

  /** Adds a page of rows to the waiting load. */
  async loadRows(load: unknown, table: unknown, rows: unknown): Promise<ReturnType<typeof stageRows>> {
    return stageRows(this.ctx.storage, load, table, rows);
  }

  /** Writes the waiting load's rows in one transaction. */
  async loadCommit(load: unknown, counts: unknown): Promise<ReturnType<typeof commitLoad>> {
    try {
      return commitLoad(this.ctx.storage, load, counts, this.meter);
    } finally {
      // Whether it landed or was refused, no answer cached before it may be served.
      this.#tasks = this.#newEngine();
    }
  }

  /** Drops the waiting load. */
  async loadAbort(load: unknown): Promise<ReturnType<typeof abortLoad>> {
    return abortLoad(this.ctx.storage, load);
  }

  /** Every Area, for the Worker's consent and access routes. */
  async areas(): Promise<readonly Area[]> {
    return this.tasks.listAreas();
  }

  /** Runs one MCP task tool for `principal`, whom the Worker signed in and
   * scoped to `workspace`, this store's. `args` no longer holds the workspace. */
  async callTool(
    name: string,
    args: Record<string, unknown>,
    principal: Principal,
    workspace: Workspace,
  ): Promise<ToolAnswer> {
    const now = () => new Date().toISOString();
    return runTaskTool(
      { engine: this.tasks, workspace, principal, now, approvalAnswered: this.#approvalAnswered },
      name,
      args,
    );
  }

  /** The open tasks `principal` holds in the Areas it reads here, which
   * the MCP endpoint lists when an agent connects. */
  async heldTasks(principal: Principal): Promise<readonly HeldTask[]> {
    return heldBy({ engine: this.tasks, principal });
  }

  /** Temporary exact-SHA lookup for tasks whose merge preceded acceptance. A
   * deployment received after the merge consumes it and leaves proof in task history. */
  readonly #rememberPendingGitHubMerge = async (task: Task, merge: PendingGitHubMerge['merge']): Promise<void> => {
    const repository = githubPullOf(merge.pullRequest)?.repository;
    if (repository === undefined) return;
    const key = pendingGitHubKey(repository, merge.commit);
    const now = Date.now();
    await this.ctx.storage.transaction(async (txn) => {
      const index = (await txn.get<PendingGitHubKey[]>(PENDING_GITHUB_KEYS)) ?? [];
      const listed = index.find((entry) => entry.key === key && entry.until > now);
      const pending = listed ? ((await txn.get<PendingGitHubMerge[]>(key)) ?? []) : [];
      if (pending.some((entry) => entry.task === task.id)) return;

      const recent = index.filter((entry) => entry.until > now);
      if (listed === undefined) recent.push({ key, until: now + PENDING_GITHUB_AGE_MS });
      const kept = recent.slice(-PENDING_GITHUB_LIMIT);
      const drop = index.filter((entry) => entry.key !== key && !kept.some((entryKept) => entryKept.key === entry.key));
      if (drop.length > 0) await txn.delete(drop.map((entry) => entry.key));
      await txn.put(PENDING_GITHUB_KEYS, kept);
      await txn.put(key, [...pending, { task: task.id, area: task.areaId, merge }]);
    });
  };

  async #deployPendingGitHubMerges(
    context: WriteContext,
    signal: DeliverySignal,
    options: DeliveryOptions | undefined,
  ): Promise<void> {
    if (signal.stage !== 'live' || signal.repository === undefined) return;
    const now = context.now();
    const deployedAt = signal.at && signal.at < now ? signal.at : now;
    const actor = actorOf(context.principal, undefined);
    const index = (await this.ctx.storage.get<PendingGitHubKey[]>(PENDING_GITHUB_KEYS)) ?? [];
    for (const commit of signal.commits) {
      const key = pendingGitHubKey(signal.repository, commit);
      if (!index.some((entry) => entry.key === key && entry.until > Date.now())) continue;
      const pending = await this.ctx.storage.get<PendingGitHubMerge[]>(key);
      if (pending === undefined) continue;
      const remaining: PendingGitHubMerge[] = [];
      for (const { task, area, merge } of pending) {
        if (
          !mayReachArea(context.principal, area, 'write') ||
          deployedAt < merge.at ||
          (signal.mergedBy !== undefined && signal.mergedBy < merge.at)
        ) {
          remaining.push({ task, area, merge });
          continue;
        }
        let current = await this.tasks.getTask(area, task);
        if (current === null) {
          const [moved] = await this.tasks.formerIds([task]);
          if (moved && !mayReachArea(context.principal, moved.areaId, 'write')) {
            remaining.push({ task, area, merge });
            continue;
          }
          if (moved) current = await this.tasks.getTask(moved.areaId, moved.taskId);
        }
        if (current === null || current.status === 'closed') continue;
        let project = await this.tasks.area(current.areaId);
        if (project === null) continue;
        if (
          !project.deploys &&
          options?.turnOnDeploys !== undefined &&
          !options.turnOnDeploys.except.includes(project.id)
        )
          project = await this.tasks.updateArea(project.id, { deploys: true });
        if (!project.deploys) continue;
        await changing(context, project, current, actor, undefined, async (latest) =>
          latest.status === 'closed'
            ? null
            : {
                expectedVersion: latest.version,
                comment: `GitHub reported that ${merge.commit} deployed while this task was waiting for acceptance.`,
                githubMerge: { ...merge, deployedAt },
              },
        );
      }
      await this.ctx.storage.transaction(async (txn) => {
        // Another verified merge for this SHA may have arrived while the writes ran.
        const standing = (await txn.get<PendingGitHubMerge[]>(key)) ?? [];
        const kept = [...remaining, ...standing.filter((entry) => !pending.some((item) => item.task === entry.task))];
        if (kept.length > 0) {
          await txn.put(key, kept);
        } else {
          const indexed = (await txn.get<PendingGitHubKey[]>(PENDING_GITHUB_KEYS)) ?? [];
          await txn.delete(key);
          await txn.put(
            PENDING_GITHUB_KEYS,
            indexed.filter((entry) => entry.key !== key),
          );
        }
      });
    }
  }

  /** Answers a signal GitHub sent, for `principal`, the workspace's GitHub
   * webhook once the Worker checked a delivery's signature (github.ts): a
   * merge first closes the tasks in progress whose work names its pull
   * request (closeMerged), which only GitHub's own word does; then the
   * closed tasks it names move. A move has the store ask GitHub a few
   * seconds later about merged work a deploy shipped that no delivery named.
   * Names the Areas `options` turned on as deploying. A refusal comes
   * back as its sentence, since an error's class does not survive the call
   * from the Worker. */
  async deliver(
    signal: DeliverySignal,
    principal: Principal,
    options?: DeliveryOptions,
    pullRequestHead?: string,
  ): Promise<
    | ({ readonly moved: readonly DeliveryMove[]; readonly turnedOn: readonly string[] } & MergeCloses)
    | { readonly refused: string }
  > {
    try {
      const deployed = async () =>
        new Set((await this.tasks.listAreas()).filter((area) => area.deploys).map((area) => area.id));
      const before = options?.turnOnDeploys === undefined ? null : await deployed();
      const context = { engine: this.tasks, principal, now: () => new Date().toISOString() };
      const trusted = deliverySignal(signal);
      const closes = await closeMerged(context, trusted, this.#rememberPendingGitHubMerge, pullRequestHead);
      await this.#deployPendingGitHubMerges(context, trusted, options);
      const moved = await reportDelivery(context, trusted, undefined, options);
      // A merge may have deployed before its event came, and a deploy may ship earlier merges than the one it names.
      if (moved.length > 0) await this.#checkGitHubIn(CHECK_DELAY_MS);
      const after = before === null ? null : await deployed();
      return { moved, turnedOn: after === null ? [] : [...after].filter((id) => !before?.has(id)), ...closes };
    } catch (error) {
      const failure = fromEngine(error);
      if (failure instanceof Refused) return { refused: failure.detail };
      throw failure;
    }
  }

  /** Answers one HTTP API request, sent by `principal`, whom the Worker signed in and scoped to this store's workspace. */
  async serve(request: Request, principal: Principal): Promise<Response> {
    return serveApi(request, principal, {
      engine: this.tasks,
      now: () => new Date().toISOString(),
      approvalAnswered: this.#approvalAnswered,
      backup: (token) => this.backupPage(token),
      load: {
        begin: (migrations, by, format) => this.loadBegin(migrations, by, format),
        rows: (load, table, rows) => this.loadRows(load, table, rows),
        commit: (load, counts) => this.loadCommit(load, counts),
        abort: (load) => this.loadAbort(load),
      },
    });
  }
}
