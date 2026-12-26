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
  BackupTable,
  DeliveryMove,
  DeliveryOptions,
  DeliverySignal,
  HeldTask,
  Task,
  TaskEngine,
} from '@ntasks/domain';
import { NEXT_LABEL, nextPlacementOf } from '@ntasks/domain';
import { DurableObject } from 'cloudflare:workers';
import { signInSecrets, storedOrigin } from '../access/config.ts';
import { serveApi } from '../api.ts';
import { tellGitHub, TELL_REQUESTS } from '../approval-github.ts';
import type { Principal } from '../auth.ts';
import { reportDelivery } from '../delivery.ts';
import { deliverySignal } from '../engine/validate.ts';
import { createEngine, type StoreEngine } from '../engine/index.ts';
import { checkGitHubWork, REQUESTS, type DeployScan } from '../github-check.ts';
import { heldBy, runTaskTool, type ToolAnswer } from '../mcp/server.ts';
import { endNextPlaces } from '../next-ends.ts';
import { returnParked } from '../parked.ts';
import { Refused } from '../refused.ts';
import { closeMerged, deployOpenGitHubMerges, fromEngine, type MergeCloses } from '../task-writes.ts';
import { storeName, type Workspace } from '../workspaces.ts';
import { readBackupPage, type BackupAnswer } from './backup.ts';
import { cachedReads } from './cache.ts';
import { abortLoad, beginLoad, commitLoad, stageRows, type LoadAnswer } from './load.ts';
import { loadRows, readRows, type ImportResult } from './import.ts';
import { migrate } from './schema.ts';
import { newMeter, objectDatabase, type Meter } from './sqlite.ts';
import { untoldAnswer, untoldAnswers, updateUntold, type UntoldAnswer } from './untold.ts';

/** The bindings a workspace's store is reached through. */
export interface StoreBinding {
  readonly TASK_STORE: DurableObjectNamespace<TaskStore>;
}

/** How long after a close with a pull request, or a delivery that moved a task, the store asks GitHub about waiting work: a few in a row share one check. */
const CHECK_DELAY_MS = 5_000;

const MINUTE_MS = 60_000;
/**
 * How long the store waits to ask GitHub again after a check in which GitHub
 * missed a read of merged work, or an attempt at posting an approval's answer
 * it did not confirm: the first retry waits the first delay, and every retry
 * after the last delay waits the last. A deploy check stops retrying after a
 * day from its merge, late close or open merge observation, and an answer
 * after a day from when it was given.
 */
export const GITHUB_RETRY_DELAYS_MS: readonly number[] = Object.freeze([
  MINUTE_MS,
  5 * MINUTE_MS,
  15 * MINUTE_MS,
  60 * MINUTE_MS,
]);
/** How long the store waits to return a parked task again after its return was refused. */
const PARK_RETRY_MS = 60 * MINUTE_MS;
/** The storage key of how many checks in a row GitHub missed a read in. */
const GITHUB_RETRIES = 'githubRetries';
const GITHUB_DEPLOY_CONTINUATION = 'githubDeployContinuation';

/** The most answers to approvals one alarm posts on GitHub, so its requests stay within one check's. */
const ANSWERS_PER_ALARM = Math.floor(REQUESTS / TELL_REQUESTS);

/**
 * When the next attempt at posting an answer on GitHub is due. The first is
 * made as it lands; one that did not end was interrupted once the first
 * delay, which is longer than its requests may take together, has passed.
 */
const dueAt = (answer: UntoldAnswer): number => answer.notBefore ?? Date.parse(answer.at) + GITHUB_RETRY_DELAYS_MS[0]!;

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
  #tasks: StoreEngine;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Synchronous, so it finishes before the object takes any request.
    migrate(ctx.storage);
    this.#tasks = this.#newEngine();
    // Parks whose date passed, and places in Next whose end passed, while no alarm was set, such as before this
    // code ran, are handled on the next alarm. A failure is logged rather than thrown, which would reset the
    // object; the next write or alarm sets it.
    void ctx.blockConcurrencyWhile(() =>
      this.#armTimedWork().catch((error: unknown) =>
        console.error('Setting the alarm for parked tasks and Next ends failed', error),
      ),
    );
  }

  /** The engine every request uses, with its reads cached. Every write must
   * go through it, or the cache would serve answers from before the write;
   * an import, which writes beside it, replaces it with a new one. */
  get tasks(): TaskEngine {
    return this.#tasks;
  }

  #newEngine(): StoreEngine {
    const now = () => new Date().toISOString();
    const store = createEngine(objectDatabase(this.ctx.storage, this.meter), {
      now,
      origin: async () => signInSecrets(this.env)?.app?.origin ?? storedOrigin(this.env.DB),
    });
    const engine = cachedReads(store, now);
    // A close as done with a pull request, or with a commit pushed before it: GitHub may have merged or deployed it already.
    // A task parked until a date comes back on that date, and a place in Next with an end ends then.
    const checked = async <R extends { readonly task: Task }>(result: R): Promise<R> => {
      if (waitsOnGitHub(result.task)) await this.#checkGitHubIn(CHECK_DELAY_MS);
      if (result.task.status === 'deferred' && result.task.deferUntil !== null)
        await this.#alarmBy(Date.parse(result.task.deferUntil));
      const until = result.task.labels.includes(NEXT_LABEL) ? nextPlacementOf(result.task)?.until : null;
      if (until) await this.#alarmBy(Date.parse(until));
      return result;
    };
    return Object.freeze({
      ...engine,
      openGitHubMerges: store.openGitHubMerges,
      openGitHubDeploys: store.openGitHubDeploys,
      pushHeads: store.pushHeads,
      nextParkReturn: store.nextParkReturn,
      dueParks: store.dueParks,
      nextNextEnd: store.nextNextEnd,
      dueNextEnds: store.dueNextEnds,
      createTask: async (...args: Parameters<TaskEngine['createTask']>) => checked(await engine.createTask(...args)),
      // An Area turned back on can hold parks whose date passed while it was off, and places in Next that ended.
      updateArea: async (...args: Parameters<TaskEngine['updateArea']>) => {
        const area = await engine.updateArea(...args);
        await this.#armTimedWork();
        return area;
      },
      writeTask: async (...args: Parameters<TaskEngine['writeTask']>) => {
        // Set before the answer lands, so that one a stop leaves untold is always followed by an alarm.
        if (args[2].answered !== undefined)
          await this.#alarmBy(Date.now() + GITHUB_RETRY_DELAYS_MS[0]! + CHECK_DELAY_MS);
        const result = await checked(await engine.writeTask(...args));
        // A write can close other tasks of its Area beside its own, which may wait on GitHub as well.
        const [areaId, , write] = args;
        const closed = (write.others ?? []).flatMap((other) => (other.close === undefined ? [] : [other.taskId]));
        if (closed.length > 0 && !result.replayed && !waitsOnGitHub(result.task)) {
          const others = await engine.getTasks(areaId, closed);
          if (others.some(waitsOnGitHub)) await this.#checkGitHubIn(CHECK_DELAY_MS);
        }
        // Another task it parks, or one whose date it moves, can come back sooner than the alarm is set for.
        if (
          !result.replayed &&
          (write.others ?? []).some((other) => other.set?.status === 'deferred' || other.set?.deferUntil)
        )
          await this.#armTimedWork();
        return result;
      },
    } satisfies StoreEngine);
  }

  /** Sets the alarm that asks GitHub about waiting work `delay` milliseconds from now, unless one is set sooner. */
  async #checkGitHubIn(delay: number): Promise<void> {
    await this.#alarmBy(Date.now() + delay);
  }

  /** Sets the alarm for `at`, in milliseconds since the epoch, unless one is set sooner. */
  async #alarmBy(at: number): Promise<void> {
    const set = await this.ctx.storage.getAlarm();
    if (set === null || set > at) await this.ctx.storage.setAlarm(at);
  }

  /** Sets the alarm for the earliest date a parked task waits for, a place in Next ends at or an answer to an
   * approval is posted on GitHub again. Each of the first two waits no sooner than its own `notBefore`, so a
   * refused return backs off without holding up a due end, and the other way round. */
  async #armTimedWork(notBefore: { readonly parks?: number; readonly ends?: number } = {}): Promise<void> {
    const answers = untoldAnswers(this.ctx.storage).map(dueAt);
    const kinds: [string | null, number][] = [
      [await this.#tasks.nextParkReturn(), notBefore.parks ?? 0],
      [await this.#tasks.nextNextEnd(), notBefore.ends ?? 0],
    ];
    const due = kinds.flatMap(([time, after]) => (time === null ? [] : [Math.max(Date.parse(time), after)]));
    if (due.length + answers.length > 0) await this.#alarmBy(Math.min(...due, ...answers));
  }

  /** The workspace this store holds, from its name (storeName); null for an object no workspace names. */
  #workspaceId(): string | null {
    const name = this.ctx.id.name;
    return name?.startsWith('workspace:') ? name.slice('workspace:'.length) : null;
  }

  /** Posts the untold answer to the approval `gateId` on its pull request (approval-github.ts), and keeps it for a
   * later alarm when GitHub did not answer. */
  readonly #approvalAnswered = async (gateId: string, retry = false): Promise<void> => {
    const workspaceId = this.#workspaceId();
    const answer = untoldAnswer(this.ctx.storage, gateId);
    if (workspaceId === null || answer === undefined) return;
    const keep = (progress: Partial<UntoldAnswer> | null) => updateUntold(this.ctx.storage, answer, progress);
    if (await tellGitHub(this.env, workspaceId, this.tasks, answer, keep, retry)) return keep(null);
    const tries = answer.tries ?? 0;
    const delay = GITHUB_RETRY_DELAYS_MS[Math.min(tries, GITHUB_RETRY_DELAYS_MS.length - 1)]!;
    keep({ tries: tries + 1, notBefore: Date.now() + delay });
    await this.#alarmBy(Date.now() + delay);
  };

  /** Asks GitHub about the workspace's waiting work now, as when an owner installs the workspace's GitHub App (github.ts). */
  async checkGitHub(): Promise<void> {
    await this.#checkGitHubIn(0);
  }

  /**
   * The alarm, which keeps two clocks. First it returns the parked tasks
   * whose date has come to open (parked.ts) and takes out of Next the tasks
   * whose place there ended (next-ends.ts); a refused change waits
   * PARK_RETRY_MS, so one task the engine refuses cannot keep the alarm
   * firing. Then it posts the answers to approvals that GitHub was not told
   * of, or with none due asks GitHub about waiting work (askGitHub), which
   * otherwise waits for the next alarm and its own requests. An alarm set
   * for timed work can ask GitHub sooner than its own schedule would have,
   * which only asks the same questions earlier.
   */
  override async alarm(): Promise<void> {
    const workspaceId = this.#workspaceId();
    if (workspaceId === null) return;
    const now = new Date().toISOString();
    const parks = await returnParked(this.#tasks, now).catch((error: unknown) => {
      console.error('Returning parked tasks failed', error);
      return null;
    });
    const ends = await endNextPlaces(this.#tasks, now).catch((error: unknown) => {
      console.error('Ending places in Next failed', error);
      return null;
    });
    const backoff = (run: { readonly refused: readonly string[] } | null) =>
      run === null || run.refused.length > 0 ? Date.now() + PARK_RETRY_MS : 0;
    const untold = untoldAnswers(this.ctx.storage).filter((answer) => dueAt(answer) <= Date.now());
    try {
      for (const { gateId } of untold.slice(0, ANSWERS_PER_ALARM)) await this.#approvalAnswered(gateId, true);
      if (untold.length > 0) await this.#checkGitHubIn(CHECK_DELAY_MS);
      else await this.#askGitHub(workspaceId);
    } finally {
      await this.#armTimedWork({ parks: backoff(parks), ends: backoff(ends) });
    }
  }

  /**
   * Asks GitHub whether the pull requests of work waiting for a merge
   * merged, and whether merged work deployed (github-check.ts). When GitHub
   * missed a read of merged work, it sets the next check itself, after the
   * next of GITHUB_RETRY_DELAYS_MS, rather than throwing: the platform reruns
   * a throwing alarm only six times, which an outage of an hour outlasts.
   * They end with the first check that GitHub answers every read of, which
   * is also the first once no merged work waits on a deploy.
   */
  async #askGitHub(workspaceId: string): Promise<void> {
    const continuation = await this.ctx.storage.get<GitHubDeployContinuation>(GITHUB_DEPLOY_CONTINUATION);
    if (continuation?.notBefore !== undefined && Date.now() < continuation.notBefore) {
      await this.ctx.storage.setAlarm(continuation.notBefore);
      return;
    }
    const since = continuation?.since ?? new Date().toISOString();
    const checked = await checkGitHubWork(this.env, workspaceId, this.#tasks, continuation);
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
      // The rows may hold tasks parked until a date, or in Next until a time.
      await this.#armTimedWork();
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
      // The rows may hold tasks parked until a date, or in Next until a time.
      await this.#armTimedWork();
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
      const context = { engine: this.#tasks, principal, now: () => new Date().toISOString() };
      const trusted = deliverySignal(signal);
      const { observed, ...closes } = await closeMerged(context, trusted, pullRequestHead);
      const { recorded } = await deployOpenGitHubMerges(context, trusted, options);
      const moved = await reportDelivery(context, trusted, undefined, options);
      // A merge may have deployed before its event came, and a deploy may ship earlier merges than the one it names.
      if (observed || recorded > 0 || moved.length > 0) await this.#checkGitHubIn(CHECK_DELAY_MS);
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
