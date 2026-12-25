/**
 * Work that waits on GitHub after its signal moved nothing: a task closed
 * after its pull request merged, whose merge event came before the close;
 * tasks that waited since before the workspace connected GitHub; a task in
 * progress whose merge event never came, which closes as that event would
 * have closed it (closeMerged in task-writes.ts); a merged task whose deploy
 * GitHub reported before its merge; a merged task whose own build a later
 * merge's deploy replaced; and a task whose merge was reported before
 * GitHub's own word, with no merge commit for its deploy to name, for a day
 * after that merge or its close. The workspace's task store asks GitHub
 * about them itself, as the workspace's GitHub App, a few seconds
 * after a close as done with a pull request or a delivery that moved a task,
 * and once an owner installs the app (store/index.ts). It records each pull
 * request merged into its repository's default branch as merged, then each
 * merged task GitHub shows deployed as live.
 */
import { COMMIT_SHA, type DeliverySignal, type Task } from '@ntasks/domain';
import { signInSecrets } from './access/config.ts';
import {
  appToken,
  checksOf,
  inHistoryOf,
  installationRepositories,
  installationSelection,
  installationToken,
  productionDeploymentIds,
  pullRequestState,
  REPOSITORY_PAGES,
  RETRY,
} from './access/github-api.ts';
import {
  deployBranchOf,
  deployOf,
  detectedOf,
  githubAppOf,
  heldBy,
  installationsByAccount,
  isDeployCheck,
  recordDetected,
  type Detected,
} from './access/github-app.ts';
import { githubWebhookOf } from './access/github-webhook.ts';
import { SCOPES, type Principal } from './auth.ts';
import { GITHUB_DELIVERY_ACTOR, pullRequestUrl, reportDelivery } from './delivery.ts';
import type { StoreEngine } from './engine/index.ts';
import { closeMerged, deployOpenGitHubMerges, neverClosedByMerge, type WriteContext } from './task-writes.ts';

/**
 * The most requests one check makes to GitHub: installation tokens, the
 * pages of their repositories, then one for each waiting task's pull
 * request, then up to three for each merged commit's deploy. It stays within
 * the 50 requests to other servers that one invocation may make on the free
 * plan.
 */
export const REQUESTS = 45;

/** What a check did: how many tasks it moved, and whether GitHub missed a read that another try may answer. */
export interface GitHubCheck {
  readonly moved: number;
  readonly retry: boolean;
  /** The first deploy left to check when this invocation ran out of requests. */
  readonly next: string | null;
  readonly rescan: boolean;
}

const NOTHING: GitHubCheck = { moved: 0, retry: false, next: null, rescan: false };

export interface DeployScan {
  readonly next: string;
  readonly since: string;
}

const DAY_MS = 86_400_000;
/**
 * How long after its merge a task at merged is looked for among deploys. A
 * deploy follows its merge within minutes; a task merged before this that is
 * still at merged, such as one of a repository that does not deploy, is left
 * as it is.
 */
const DEPLOY_WINDOW_MS = DAY_MS;
/** How far back the closes read for deploys reach: a task can close well before its pull request merges. */
const CLOSED_LOOKBACK_MS = 28 * DAY_MS;

/** A GitHub pull request's URL, as a task's delivery records it. */
const PULL = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d{1,9})$/u;

/** The sender GitHub's word acts as: a service that may change every project of the workspace. */
export function githubSender(workspaceId: string): Principal {
  return Object.freeze({
    id: `github:${workspaceId}`,
    name: GITHUB_DELIVERY_ACTOR,
    scopes: [SCOPES.read, SCOPES.write],
    areas: 'all',
  });
}

/** A repository on GitHub, and the installation of the workspace's app that reaches its owner. */
interface Reached {
  /** owner/name, in lowercase: GitHub's names ignore case. */
  readonly repository: string;
  readonly installation: number;
}

/** A task's pull request on GitHub, and the installation that reaches its repository. */
interface Pull extends Reached {
  readonly url: string;
  readonly number: number;
}

/**
 * The pull request a task waits on, when it is on GitHub and an installation
 * reaches its owner: the one a task closed with, or for a task in progress,
 * the one its work names.
 */
function pullOf(task: Task, installations: ReadonlyMap<string, number>): Pull | null {
  const named = task.status === 'in_progress' && task.work.pr !== undefined ? pullRequestUrl(task.work.pr) : null;
  const url = named ?? task.delivery?.pullRequest ?? '';
  const [, owner = '', name = '', number = ''] = PULL.exec(url) ?? [];
  const installation = installations.get(owner.toLowerCase());
  return installation === undefined
    ? null
    : { url, repository: `${owner}/${name}`.toLowerCase(), number: Number(number), installation };
}

/**
 * The repository a task's change reached, when an installation reaches its
 * owner: its pull request's, or for a task closed with only a commit, the one
 * its merge's signal named, such as a push's.
 */
function reachedOf(task: Task, installations: ReadonlyMap<string, number>): Reached | null {
  const pull = pullOf(task, installations);
  if (pull !== null) return pull;
  const repository = task.delivery?.repository?.toLowerCase();
  const installation = installations.get(repository?.split('/')[0] ?? '');
  return repository === undefined || installation === undefined ? null : { repository, installation };
}

/** A merged change and the times it merged and went live. */
interface Change extends Reached {
  readonly mergeCommit: string;
  readonly mergedAt: string;
  readonly liveAt: string | null;
  readonly updatedAt: string;
  readonly lateClose?: boolean;
}

const commitKey = (change: Change): string => `${change.repository} ${change.mergeCommit}`;

const deployPosition = (change: Change): string => `${change.mergedAt} ${change.repository} ${change.mergeCommit}`;

interface Changes {
  readonly waiting: readonly Change[];
  readonly live: readonly Change[];
  /** Recent merged tasks with no merge commit, which no deploy can name until their pull request's merge gives one. */
  readonly unrecorded: readonly Task[];
  readonly open: ReadonlySet<string>;
  readonly next: string | null;
  readonly rescan: boolean;
}

/**
 * The changes of the projects that deploy, newest merge first: recent merges
 * or closes that wait for a deploy, and changes whose deploys establish what
 * shipped; and the recent merges reported with no merge commit, such as by an
 * agent naming only a pull request before GitHub's own word came.
 */
async function changesOf(
  engine: StoreEngine,
  installations: ReadonlyMap<string, number>,
  now: number,
  detected: Detected,
  scan: DeployScan | undefined,
): Promise<Changes> {
  const closedSince = new Date(now - CLOSED_LOOKBACK_MS).toISOString();
  const mergedSince = new Date(now - DEPLOY_WINDOW_MS).toISOString();
  const optedOut = new Set(detected.projects);
  const deploying = (await engine.listAreas()).filter((project) => project.deploys || !optedOut.has(project.id));
  const knownDeploys = new Set(deploying.filter((area) => area.deploys).map((area) => area.id));
  const tasks: Task[] = [];
  for (const project of deploying) {
    tasks.push(
      ...(await engine.listBoard(project.id, {
        statuses: [],
        stages: ['merged', 'live'],
        closedSince,
        withoutExternalLinks: true,
      })),
    );
  }
  const recent = (at: string | null | undefined) => at !== null && at !== undefined && at >= mergedSince;
  const unrecorded = tasks.filter(
    ({ delivery }) =>
      delivery?.stage === 'merged' &&
      delivery.mergeCommit === null &&
      (recent(delivery.mergedAt) || recent(delivery.builtAt)),
  );
  const changes = tasks.flatMap((task): Change[] => {
    const reached = reachedOf(task, installations);
    const { mergeCommit = null, mergedAt = null, liveAt = null, builtAt = null } = task.delivery ?? {};
    if (reached === null || mergeCommit === null || !COMMIT_SHA.test(mergeCommit) || mergedAt === null) return [];
    const { repository, installation } = reached;
    // Acceptance can put a close outside the merge's first deploy window.
    if (liveAt === null && mergedAt < mergedSince && (builtAt === null || builtAt < mergedSince)) return [];
    return [
      {
        repository,
        installation,
        mergeCommit,
        mergedAt,
        liveAt: task.delivery?.stage === 'live' ? liveAt : null,
        updatedAt: task.updatedAt,
        lateClose: builtAt !== null && builtAt > mergedAt && knownDeploys.has(task.areaId),
      },
    ];
  });
  const open = await engine.openGitHubDeploys(
    deploying.map((project) => project.id),
    [...installations.keys()],
    mergedSince,
    scan,
    REQUESTS + 1,
  );
  // An inaccessible repository may cost no GitHub requests. Keep a cursor
  // for the next page even when the current page fits the request budget.
  const pending = new Set<string>();
  let next: string | null = null;
  for (const { repository, mergeCommit, mergedAt, updatedAt, liveAt, position } of open.changes) {
    const installation = installations.get(repository.split('/')[0]!);
    if (installation === undefined) continue;
    const change = { repository, installation, mergeCommit, mergedAt, updatedAt, liveAt };
    if (liveAt === null) {
      if (pending.size === REQUESTS) {
        next = position;
        continue;
      }
      pending.add(commitKey(change));
    }
    changes.push(change);
  }
  changes.sort((a, b) => (deployPosition(a) < deployPosition(b) ? 1 : deployPosition(a) > deployPosition(b) ? -1 : 0));
  // Tasks closed with one pull request share its merge commit, and one signal moves them all.
  const seen = new Set<string>();
  let rescan = open.rescan;
  const waiting = changes.filter((change) => {
    const position = deployPosition(change);
    const key = commitKey(change);
    if (change.liveAt !== null || seen.has(key) || (next !== null && position <= next)) return false;
    seen.add(key);
    if (scan !== undefined && position > scan.next) {
      // Work recorded while older commits were being checked needs a fresh pass.
      if (change.updatedAt > scan.since) rescan = true;
      return false;
    }
    return true;
  });
  return {
    waiting,
    live: changes.filter((change) => change.liveAt !== null),
    unrecorded,
    open: pending,
    next,
    rescan,
  };
}

/** An installation's token, and the repositories it reaches. */
interface Reach {
  readonly token: string;
  readonly repositories: ReadonlySet<string> | 'all';
}

/**
 * Asks GitHub about the workspace's work that waits on it, in repositories an
 * installation of its app reaches: each task waiting for a merge of its pull
 * request moves to merged once GitHub merged it into the default branch, with
 * its merge commit, and a task in progress whose work names such a pull
 * request first closes as a merge event closes it; then each merged task of
 * a project that deploys moves to live once GitHub shows it deployed.
 * Answers how many tasks it moved, and
 * whether a read of a merged task's deploy may be answered on another try;
 * nothing without an app or an installation.
 */
export async function checkGitHubWork(
  env: Env,
  workspaceId: string,
  engine: StoreEngine,
  scan?: DeployScan,
): Promise<GitHubCheck> {
  const secrets = signInSecrets(env);
  if (!secrets) return NOTHING;
  const app = await githubAppOf(env.DB, secrets.secret, workspaceId);
  if (app === null) return NOTHING;
  const installations = await installationsByAccount(env.DB, workspaceId);
  if (installations.size === 0) return NOTHING;
  // Closed work waiting for its merge, and work in progress whose merge GitHub's event, missed in an outage or
  // sent before the app was installed, never closed.
  const waiting = [
    ...(await engine.listBoard(null, { statuses: [], stages: ['built'], withoutExternalLinks: true })),
    // Work no merge closes, such as a task labelled keep-open, is left out: asked about on every check, enough of
    // it would take the whole budget from the work after it.
    ...(await engine.listBoard(null, { statuses: ['in_progress'], withoutExternalLinks: true })).filter(
      (task) => neverClosedByMerge(task) === null,
    ),
  ];
  const detected = await detectedOf(env.DB, workspaceId);
  let changes = await changesOf(engine, installations, Date.now(), detected, scan);
  // A merge recorded with no merge commit is asked about too: the merge GitHub reports fills it in (reportDelivery).
  waiting.push(...changes.unrecorded);
  // Newest first: a pull request still open keeps waiting, and must not keep a task closed after it from being asked about.
  const newest = waiting.sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0));
  // Each pull request once, however many tasks name it: one signal answers them all.
  const pulls = [
    ...new Map(newest.flatMap((task) => pullOf(task, installations) ?? []).map((pull) => [pull.url, pull])).values(),
  ];
  if (pulls.length === 0 && changes.waiting.length === 0)
    return { ...NOTHING, next: changes.next, rescan: changes.rescan };
  const jwt = await appToken(app.appId, app.privateKey);
  if (jwt === null) return NOTHING;
  // Each installation's token, and the repositories it reaches, so a task in
  // a repository an installation of selected repositories leaves out takes
  // no place among the ones asked about. On continuation, installations
  // with deploys left to check take the first places in the budget.
  let requests = 0;
  const reach = new Map<number, Reach>();
  const first = scan === undefined ? [...pulls, ...changes.waiting] : [...changes.waiting, ...pulls];
  const deferredInstallations = new Set(first.map(({ installation }) => installation));
  for (const installation of deferredInstallations) {
    if (requests + 2 + REPOSITORY_PAGES > REQUESTS - 6) break;
    deferredInstallations.delete(installation);
    const selection = await installationSelection(jwt, installation);
    const token = selection === null ? null : await installationToken(jwt, installation);
    requests += selection === null ? 1 : 2;
    if (token === null) continue;
    if (selection === 'all') {
      reach.set(installation, { token, repositories: 'all' });
      continue;
    }
    const listed = await installationRepositories(token);
    requests += listed.requests;
    if (listed.repositories !== null) reach.set(installation, { token, repositories: listed.repositories });
  }
  const tokenOf = (reached: Reached): string | null => {
    const found = reach.get(reached.installation);
    if (found === undefined) return null;
    return found.repositories === 'all' || found.repositories.has(reached.repository) ? found.token : null;
  };
  const context = { engine, principal: githubSender(workspaceId), now: () => new Date().toISOString() };
  // Merged tasks waiting for a deploy keep three requests each, up to half of
  // what is left, so pull requests still open cannot take all of it.
  const reserved = Math.min(3 * changes.waiting.length, Math.floor((REQUESTS - requests) / 2));
  let merged = 0;
  let observed = false;
  for (const pull of pulls) {
    const token = tokenOf(pull);
    if (token === null) continue;
    if (requests >= REQUESTS - reserved) break;
    requests += 1;
    const state = await pullRequestState(token, pull.repository, pull.number);
    if (!state?.merged || state.base === null || state.base !== state.defaultBranch) continue;
    const merge = state.mergeCommit?.toLowerCase();
    const commits = merge !== undefined && COMMIT_SHA.test(merge) ? [merge] : [];
    // GitHub's merge time, which tells a deploy that followed the merge from a preview before it.
    const signal = {
      stage: 'merged' as const,
      pullRequests: [pull.url],
      commits,
      ...(state.mergedAt === null ? {} : { at: state.mergedAt }),
    };
    // As a merge event would: first the work in progress the merge finishes closes, then the closed tasks move.
    const closes = await closeMerged(context, signal, state.headCommit ?? undefined);
    merged += closes.closed.length;
    observed ||= closes.observed;
    merged += (await reportDelivery(context, signal)).length;
  }
  // A task that just merged may have deployed before Ntasks heard of its merge.
  if (merged > 0 || observed) changes = await changesOf(engine, installations, Date.now(), detected, scan);
  const deployed = await moveDeployed(
    env,
    secrets.secret,
    workspaceId,
    context,
    changes,
    tokenOf,
    REQUESTS - requests,
    detected,
    deferredInstallations,
  );
  return { ...deployed, next: deployed.next ?? changes.next, moved: merged + deployed.moved, rescan: changes.rescan };
}

/**
 * Moves to live each merged change GitHub shows deployed, newest merge
 * first, making at most `budget` requests. A change is deployed when a later
 * merge in its repository is live and has it in its history, as when the
 * host built only the last of several merges in a row; or else when a deploy
 * check on the newest commit of the push that brought it, or on its merge
 * commit when no push did, passed on the default branch or the merge queue's
 * and started at or after its merge, as when GitHub reported the deploy
 * before the merge, and no other deploy check on that commit is still running
 * or failed (heldBy). Answers how many tasks it moved, and whether a read may
 * be answered on another try.
 */
async function moveDeployed(
  env: Env,
  secret: string,
  workspaceId: string,
  context: WriteContext & { readonly engine: StoreEngine },
  changes: Changes,
  tokenOf: (reached: Reached) => string | null,
  budget: number,
  detected: Detected,
  deferredInstallations: ReadonlySet<number>,
): Promise<Omit<GitHubCheck, 'rescan'>> {
  if (changes.waiting.length === 0) return NOTHING;
  let requests = 0;
  let moved = 0;
  let retry = false;
  const webhook = await githubWebhookOf(env.DB, secret, workspaceId);
  const names = { typed: webhook?.deployChecks ?? [], detected: detected.checks };
  const deploying = new Set<string>(
    (await context.engine.listAreas()).filter((project) => project.deploys).map((project) => project.id),
  );
  const live = async (change: Change, signal: Omit<DeliverySignal, 'stage' | 'pullRequests'>) => {
    const delivery = { stage: 'live' as const, pullRequests: [], ...signal };
    const options = { turnOnDeploys: { except: detected.projects } };
    const open = changes.open.has(commitKey(change)) ? await deployOpenGitHubMerges(context, delivery, options) : null;
    const delivered = await reportDelivery(context, delivery, undefined, options);
    const turnedOn = [
      ...new Set([
        ...(open?.turnedOn ?? []),
        ...delivered.filter((move) => move.stage === 'live' && !deploying.has(move.areaId)).map((move) => move.areaId),
      ]),
    ];
    if (turnedOn.length > 0) {
      await recordDetected(env.DB, workspaceId, { projects: turnedOn });
      for (const project of turnedOn) deploying.add(project);
    }
    moved += delivered.length + (open?.recorded ?? 0);
  };
  // A deploy runs on the newest commit of a push, which may have landed several merges.
  const heads = new Map(
    (await context.engine.pushHeads(changes.waiting.map((change) => change.mergeCommit))).map((push) => [
      `${push.repository} ${push.commit}`,
      push.head,
    ]),
  );
  for (const change of changes.waiting) {
    if (deferredInstallations.has(change.installation)) return { moved, retry, next: deployPosition(change) };
    const token = tokenOf(change);
    if (token === null) continue;
    // The live changes come newest merge first: the first one merged since this one has the longest history.
    const later = changes.live.find(
      (shipped) =>
        shipped.repository === change.repository &&
        shipped.mergeCommit !== change.mergeCommit &&
        shipped.mergedAt >= change.mergedAt,
    );
    // A comparison can leave this commit needing its checks and a production flag lookup.
    if (requests + (later === undefined ? 2 : 3) > budget) return { moved, retry, next: deployPosition(change) };
    if (later !== undefined) {
      requests += 1;
      const shipped = await inHistoryOf(token, change.repository, later.mergeCommit, change.mergeCommit);
      if (shipped === RETRY) retry = true;
      if (shipped === true) {
        // Live when the later merge went live, the deploy that shipped both.
        await live(change, {
          repository: change.repository,
          commits: [change.mergeCommit],
          ...(later.liveAt === null ? {} : { at: later.liveAt }),
        });
        continue;
      }
    }
    requests += 1;
    const built = heads.get(commitKey(change)) ?? change.mergeCommit;
    const checks = await checksOf(token, change.repository, built, true);
    // The build may still be running when the merge or a late close triggers the first check.
    const retryPending = change.lateClose || changes.open.has(commitKey(change));
    if (checks === RETRY) retry = true;
    if (checks === RETRY || checks === null) continue;
    const deploys = checks.runs.flatMap((run) => {
      // On the default branch or the merge queue's, as a delivery of it counts it; a preview elsewhere moves nothing.
      if (run.conclusion !== 'success' || run.startedAt === null) return [];
      if (deployBranchOf(run.branch, checks.defaultBranch) === null) return [];
      const verdict = deployOf(run.name, names, isDeployCheck(run.name));
      return verdict === 'yes' || verdict === 'new' ? [{ ...run, startedAt: run.startedAt, verdict }] : [];
    });
    const unknown = checks.deployments.some(
      ({ id, environment }) => id !== null && deployOf(environment, names, /^production$/iu.test(environment)) === 'no',
    );
    const production = unknown ? await productionDeploymentIds(token, change.repository, built) : new Set<number>();
    if (unknown) requests += 1;
    if (production === RETRY) retry = true;
    const deployments = checks.deployments.flatMap((deployment) => {
      const name = deployment.environment;
      const flagged = production !== RETRY && deployment.id !== null && production.has(deployment.id);
      const verdict = deployOf(name, names, flagged || /^production$/iu.test(name));
      return verdict === 'yes' || verdict === 'new' ? [{ ...deployment, name, verdict }] : [];
    });
    if (deploys.length === 0 && deployments.length === 0) {
      retry ||= retryPending;
      continue;
    }
    // Listed in Settings as a delivery of it would list it, with its switch.
    const fresh = [
      ...new Set([...deploys, ...deployments].filter((run) => run.verdict === 'new').map((run) => run.name)),
    ];
    if (fresh.length > 0) await recordDetected(env.DB, workspaceId, { checks: fresh });
    // Another deploy of the commit is still running or failed, as the receiver would find for a delivery.
    const signals =
      heldBy(checks.runs, names, checks.defaultBranch).length > 0 ? deployments : [...deploys, ...deployments];
    if (signals.length === 0) {
      retry ||= retryPending;
      continue;
    }
    // The deploy that started last: one that started before the merge was a
    // preview of it, which the move leaves at merged, as a delivery would.
    const last = signals.reduce((a, b) => (b.startedAt > a.startedAt ? b : a));
    retry ||= retryPending && last.startedAt < change.mergedAt;
    await live(change, {
      repository: change.repository,
      commits: [change.mergeCommit],
      mergedBy: last.startedAt,
      ...(last.completedAt === null ? {} : { at: last.completedAt }),
    });
  }
  return { moved, retry, next: null };
}
