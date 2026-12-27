/**
 * The calls Ntasks makes to GitHub's API as a workspace's GitHub App
 * (github-app.ts): a JSON Web Token signed with the app's private key
 * (docs.github.com/en/apps/creating-github-apps/authenticating-with-a-github-app/generating-a-json-web-token-jwt-for-a-github-app),
 * exchanged for an installation's token, which reads a pull request and
 * whether one commit is in another's history from the REST API, and a
 * commit's passing check runs from the GraphQL API; and, for an answer to an
 * approval that gates a pull request, turns on its auto-merge through the
 * GraphQL API and comments on it through the REST API. GitHub
 * hands the key over in PKCS #1 PEM, which Web Crypto does not import, so it
 * is wrapped as PKCS #8 first.
 */
import { base64url } from './crypto.ts';

const API = 'https://api.github.com';
const HEADERS = {
  accept: 'application/vnd.github+json',
  'user-agent': 'Ntasks',
  'x-github-api-version': '2022-11-28',
};

const encoder = new TextEncoder();

/**
 * How long a request a person's answer waits on may take: past it the request
 * is abandoned, so GitHub not answering never holds the answer's reply. A
 * change abandoned so is UNCONFIRMED, since GitHub may still have made it.
 */
const ANSWER_DEADLINE_MS = 8_000;

/** A DER length: short form below 128, long form above. */
function derLength(length: number): number[] {
  if (length < 0x80) return [length];
  const bytes: number[] = [];
  for (let rest = length; rest > 0; rest >>= 8) bytes.unshift(rest & 0xff);
  return [0x80 | bytes.length, ...bytes];
}

function der(tag: number, content: Uint8Array): Uint8Array {
  return new Uint8Array([tag, ...derLength(content.length), ...content]);
}

/** PrivateKeyInfo's version 0 and the rsaEncryption algorithm (RFC 8017 appendix A.1, RFC 5208). */
const RSA_KEY_INFO_HEAD = new Uint8Array([
  0x02, 0x01, 0x00, 0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00,
]);

/** The DER of a PEM key, as PKCS #8: an `RSA PRIVATE KEY` (PKCS #1) wrapped, a `PRIVATE KEY` as it is. Null for anything else. */
export function pkcs8Of(pem: string): Uint8Array | null {
  const match = /-----BEGIN (RSA )?PRIVATE KEY-----([A-Za-z0-9+/=\s]+)-----END (RSA )?PRIVATE KEY-----/u.exec(pem);
  if (match === null || match[1] !== match[3]) return null;
  let body: Uint8Array;
  try {
    body = Uint8Array.from(atob(match[2]!.replace(/\s+/gu, '')), (char) => char.charCodeAt(0));
  } catch {
    return null;
  }
  if (match[1] === undefined) return body;
  return der(0x30, new Uint8Array([...RSA_KEY_INFO_HEAD, ...der(0x04, body)]));
}

/** A JSON Web Token for the app `appId`, signed with its key: GitHub accepts one for up to 10 minutes. */
export async function appToken(appId: number, privateKey: string, now = Date.now()): Promise<string | null> {
  const pkcs8 = pkcs8Of(privateKey);
  if (pkcs8 === null) return null;
  let key: CryptoKey;
  try {
    key = await crypto.subtle.importKey('pkcs8', pkcs8, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, [
      'sign',
    ]);
  } catch {
    return null;
  }
  const seconds = Math.floor(now / 1000);
  // Issued a minute early, since GitHub's clock may be behind this one.
  const part = (value: unknown) => base64url(encoder.encode(JSON.stringify(value)));
  const signed = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ iat: seconds - 60, exp: seconds + 540, iss: String(appId) })}`;
  const signature = new Uint8Array(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, encoder.encode(signed)));
  return `${signed}.${base64url(signature)}`;
}

/** An installation's token, which reads what the installation reaches for an hour; null when GitHub gives none. */
export async function installationToken(
  appJwt: string,
  installationId: number,
  deadline = AbortSignal.timeout(ANSWER_DEADLINE_MS),
): Promise<string | null> {
  const response = await fetch(`${API}/app/installations/${installationId}/access_tokens`, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${appJwt}` },
    signal: deadline,
  }).catch(() => null);
  if (response === null) return null;
  if (response.status !== 201) {
    await response.body?.cancel();
    return null;
  }
  const body: unknown = await response.json().catch(() => null);
  const token = body !== null && typeof body === 'object' ? (body as Record<string, unknown>).token : undefined;
  return typeof token === 'string' && token.length > 0 ? token : null;
}

/**
 * Whether an installation is on all of its account's repositories or on
 * selected ones, from its record (`GET /app/installations/{id}`, read with
 * the app's token), which always carries it; null when GitHub does not
 * answer.
 */
export async function installationSelection(
  appJwt: string,
  installationId: number,
): Promise<'all' | 'selected' | null> {
  const response = await fetch(`${API}/app/installations/${installationId}`, {
    headers: { ...HEADERS, authorization: `Bearer ${appJwt}` },
  }).catch(() => null);
  if (response === null) return null;
  if (response.status !== 200) {
    await response.body?.cancel();
    return null;
  }
  const body: unknown = await response.json().catch(() => null);
  const selection =
    body !== null && typeof body === 'object' ? (body as Record<string, unknown>).repository_selection : null;
  return selection === 'all' || selection === 'selected' ? selection : null;
}

/** The most pages of an installation's repositories read, 100 to a page. */
export const REPOSITORY_PAGES = 2;

/**
 * The selected repositories an installation reaches, read with its token, as
 * lowercase `owner/name`: up to REPOSITORY_PAGES pages of them, or null when
 * GitHub does not answer. Each page is one request.
 */
export async function installationRepositories(token: string): Promise<{
  readonly repositories: ReadonlySet<string> | null;
  readonly requests: number;
}> {
  const repositories = new Set<string>();
  for (let page = 1; page <= REPOSITORY_PAGES; page += 1) {
    const response = await fetch(`${API}/installation/repositories?per_page=100&page=${page}`, {
      headers: { ...HEADERS, authorization: `Bearer ${token}` },
    }).catch(() => null);
    if (response === null) return { repositories: null, requests: page };
    if (response.status !== 200) {
      await response.body?.cancel();
      return { repositories: null, requests: page };
    }
    const body: unknown = await response.json().catch(() => null);
    const listed = body !== null && typeof body === 'object' ? (body as Record<string, unknown>) : {};
    const total = typeof listed.total_count === 'number' ? listed.total_count : 0;
    for (const repository of Array.isArray(listed.repositories) ? listed.repositories : []) {
      const name =
        repository !== null && typeof repository === 'object'
          ? (repository as Record<string, unknown>).full_name
          : undefined;
      if (typeof name === 'string') repositories.add(name.toLowerCase());
    }
    if (repositories.size >= total) return { repositories, requests: page };
  }
  // More selected repositories than the pages read: the ones listed are the ones asked about.
  return { repositories, requests: REPOSITORY_PAGES };
}

/** A pull request as GitHub answers it: whether it merged, its merge commit, and the branch it merged into and the repository's default one. */
export interface PullRequestState {
  readonly merged: boolean;
  readonly mergeCommit: string | null;
  readonly headCommit: string | null;
  /** When GitHub merged it, as ISO 8601 text, or null. */
  readonly mergedAt: string | null;
  readonly base: string | null;
  readonly defaultBranch: string | null;
}

/** The pull request `number` of `repository` (owner/name), read with an installation's token; null when GitHub does not answer it. */
export async function pullRequestState(
  token: string,
  repository: string,
  number: number,
): Promise<PullRequestState | null> {
  const response = await fetch(`${API}/repos/${repository}/pulls/${number}`, {
    headers: { ...HEADERS, authorization: `Bearer ${token}` },
  }).catch(() => null);
  if (response === null) return null;
  if (response.status !== 200) {
    await response.body?.cancel();
    return null;
  }
  const body: unknown = await response.json().catch(() => null);
  if (body === null || typeof body !== 'object') return null;
  const pull = body as Record<string, unknown>;
  const base = pull.base !== null && typeof pull.base === 'object' ? (pull.base as Record<string, unknown>) : {};
  const head = pull.head !== null && typeof pull.head === 'object' ? (pull.head as Record<string, unknown>) : {};
  const repo = base.repo !== null && typeof base.repo === 'object' ? (base.repo as Record<string, unknown>) : {};
  return {
    merged: pull.merged === true,
    mergeCommit: typeof pull.merge_commit_sha === 'string' ? pull.merge_commit_sha : null,
    headCommit: typeof head.sha === 'string' ? head.sha : null,
    mergedAt: typeof pull.merged_at === 'string' ? pull.merged_at : null,
    base: typeof base.ref === 'string' ? base.ref : null,
    defaultBranch: typeof repo.default_branch === 'string' ? repo.default_branch : null,
  };
}

/** GitHub lists the first 250 commits of a pull request, 100 to a page. */
const PULL_COMMIT_PAGES = 3;

/** The commits of the pull request `number` of `repository` (owner/name), oldest first: the ones read before GitHub stopped answering or `deadline` passed, or none. */
export async function pullRequestCommits(
  token: string,
  repository: string,
  number: number,
  deadline: AbortSignal,
): Promise<string[]> {
  const commits: string[] = [];
  for (let page = 1; page <= PULL_COMMIT_PAGES; page += 1) {
    const response = await fetch(`${API}/repos/${repository}/pulls/${number}/commits?per_page=100&page=${page}`, {
      headers: { ...HEADERS, authorization: `Bearer ${token}` },
      signal: deadline,
    }).catch(() => null);
    if (response === null) break;
    if (response.status !== 200) {
      // A body that failed on its way refuses to be cancelled, and the pages before it still count.
      await response.body?.cancel().catch(() => undefined);
      break;
    }
    const body: unknown = await response.json().catch(() => null);
    if (!Array.isArray(body)) break;
    commits.push(
      ...body.flatMap((commit: unknown) => {
        const sha = at(commit, 'sha');
        return typeof sha === 'string' ? [sha] : [];
      }),
    );
    if (body.length < 100) break;
  }
  return commits;
}

/** A time GitHub gives, as UTC ISO 8601 text, or null when it gives none that reads as one. */
function timeOf(value: unknown): string | null {
  const parsed = typeof value === 'string' ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

/** What a read answers when GitHub did not answer it this time and may on another try: no response, a server error or too many requests. */
export const RETRY = 'retry';

/** Whether a read GitHub did not answer with 200 may be answered on another try. */
function retryable(response: Response | null): boolean {
  if (response === null || response.status === 429 || response.status >= 500) return true;
  return (
    response.status === 403 &&
    (response.headers.get('x-ratelimit-remaining') === '0' || response.headers.has('retry-after'))
  );
}

/** The value at `path` in an answer, or undefined when any step of it is missing. */
function at(value: unknown, ...path: readonly string[]): unknown {
  let found = value;
  for (const key of path) {
    if (found === null || typeof found !== 'object' || Array.isArray(found)) return undefined;
    found = (found as Record<string, unknown>)[key];
  }
  return found;
}

/** A check run of a commit: its name, the branch of its check suite, when it started and completed, and how it ended. */
export interface CheckRun {
  /** GitHub's id of the run, as a check_run event names it; null when GitHub gives none. */
  readonly id: number | null;
  readonly name: string;
  /** The branch GitHub ran its check suite for, or null when it no longer names one, as for a branch deleted since. */
  readonly branch: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  /** GitHub's conclusion in lowercase, such as success or failure; null while the run is queued or running. */
  readonly conclusion: string | null;
}

/** The check runs of a commit, and its repository's default branch, which tells a deploy from a preview. */
export interface CommitChecks {
  readonly defaultBranch: string;
  readonly runs: readonly CheckRun[];
  readonly deployments: readonly CommitDeployment[];
}

interface CommitDeployment {
  readonly id: number | null;
  readonly environment: string;
  readonly startedAt: string;
  readonly completedAt: string;
}

/** The most check suites of a commit read, and the most runs of each, in one request. */
const CHECK_SUITES = 50;
const CHECK_RUNS = 50;

// The REST API names a check run's suite by its id alone; the GraphQL API
// gives the suite's branch with its runs, so one request answers all of it.
const COMMIT_CHECKS = `query ($owner: String!, $name: String!, $commit: String!, $deployments: Boolean!) {
  repository(owner: $owner, name: $name) {
    defaultBranchRef { name }
    object(expression: $commit) {
      ... on Commit {
        deployments(last: 50) @include(if: $deployments) {
          nodes { databaseId createdAt latestEnvironment latestStatus { state createdAt environment } }
        }
        checkSuites(last: ${CHECK_SUITES}) {
          nodes {
            branch { name }
            checkRuns(last: ${CHECK_RUNS}, filterBy: { checkType: ALL }) {
              nodes { databaseId name startedAt completedAt conclusion }
            }
          }
        }
      }
    }
  }
}`;

/**
 * The check runs of `commit` in `repository`, finished or not, up to
 * CHECK_RUNS in each of up to CHECK_SUITES check suites, with the branch of
 * each run's suite and the repository's default branch, read with an
 * installation's token in one request; RETRY when GitHub may answer on
 * another try, and null when it does not answer.
 */
export async function checksOf(
  token: string,
  repository: string,
  commit: string,
  deployments = false,
): Promise<CommitChecks | typeof RETRY | null> {
  const [owner = '', name = ''] = repository.split('/');
  const response = await fetch(`${API}/graphql`, {
    method: 'POST',
    headers: {
      'user-agent': HEADERS['user-agent'],
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query: COMMIT_CHECKS, variables: { owner, name, commit, deployments } }),
  }).catch(() => null);
  if (response?.status !== 200) {
    await response?.body?.cancel();
    // GraphQL answers a repository the token does not reach with 200 and an
    // error, so its 403 is a rate limit, which GitHub may send without a
    // header that says so.
    return retryable(response) || response?.status === 403 ? RETRY : null;
  }
  const body: unknown = await response.json().catch(() => null);
  // GraphQL answers with 200 and errors: a rate limit as an error of type
  // RATE_LIMITED, and a part it could not read as null beside an error, so an
  // answer with any other error lacks runs, and one still running would read
  // as none.
  const errors = at(body, 'errors');
  if (Array.isArray(errors)) {
    if (errors.some((error) => at(error, 'type') === 'RATE_LIMITED')) return RETRY;
    // An older installation without deployment permission can still read check runs.
    if (
      errors.some((error) => {
        const path = at(error, 'path');
        return !Array.isArray(path) || !path.includes('deployments') || at(error, 'type') !== 'FORBIDDEN';
      })
    )
      return null;
  }
  const defaultBranch = at(body, 'data', 'repository', 'defaultBranchRef', 'name');
  if (typeof defaultBranch !== 'string') return null;
  const suites = at(body, 'data', 'repository', 'object', 'checkSuites', 'nodes');
  if (!Array.isArray(suites) || !suites.every((suite: unknown) => Array.isArray(at(suite, 'checkRuns', 'nodes'))))
    return null;
  const runs = suites.flatMap((suite: unknown) => {
    const branch = at(suite, 'branch', 'name');
    const nodes = at(suite, 'checkRuns', 'nodes') as unknown[];
    return nodes.flatMap((run: unknown): CheckRun[] => {
      const runName = at(run, 'name');
      if (typeof runName !== 'string') return [];
      const conclusion = at(run, 'conclusion');
      const id = at(run, 'databaseId');
      return [
        {
          id: typeof id === 'number' && Number.isSafeInteger(id) ? id : null,
          name: runName,
          branch: typeof branch === 'string' ? branch : null,
          startedAt: timeOf(at(run, 'startedAt')),
          completedAt: timeOf(at(run, 'completedAt')),
          conclusion: typeof conclusion === 'string' ? conclusion.toLowerCase() : null,
        },
      ];
    });
  });
  const nodes = at(body, 'data', 'repository', 'object', 'deployments', 'nodes');
  const finished = (Array.isArray(nodes) ? nodes : []).flatMap((node): CommitDeployment[] => {
    const latest = at(node, 'latestStatus');
    if (at(latest, 'state') !== 'SUCCESS') return [];
    const environment = at(latest, 'environment') ?? at(node, 'latestEnvironment');
    const id = at(node, 'databaseId');
    const startedAt = timeOf(at(node, 'createdAt'));
    const completedAt = timeOf(at(latest, 'createdAt'));
    return startedAt !== null && completedAt !== null
      ? [
          {
            id: typeof id === 'number' ? id : null,
            environment: typeof environment === 'string' ? environment : '',
            startedAt,
            completedAt,
          },
        ]
      : [];
  });
  return { defaultBranch, runs, deployments: finished };
}

/** GitHub exposes the production flag on REST deployments, including for custom environment names. */
export async function productionDeploymentIds(
  token: string,
  repository: string,
  commit: string,
): Promise<ReadonlySet<number> | typeof RETRY> {
  const response = await fetch(`${API}/repos/${repository}/deployments?sha=${commit}&per_page=50`, {
    headers: { ...HEADERS, authorization: `Bearer ${token}` },
  }).catch(() => null);
  if (response?.status !== 200) {
    await response?.body?.cancel();
    return retryable(response) ? RETRY : new Set();
  }
  const body: unknown = await response.json().catch(() => null);
  return new Set(
    (Array.isArray(body) ? body : []).flatMap((deployment) => {
      const id = at(deployment, 'id');
      return typeof id === 'number' && at(deployment, 'production_environment') === true ? [id] : [];
    }),
  );
}

/**
 * Whether `commit` is in the history of `head` in `repository`, read with an
 * installation's token in one request; RETRY when GitHub may answer on
 * another try, and null when it does not answer. GitHub compares
 * `head...commit`: `behind` or `identical` when it is.
 */
export async function inHistoryOf(
  token: string,
  repository: string,
  head: string,
  commit: string,
): Promise<boolean | typeof RETRY | null> {
  // Compared this way round, the answer lists only what `commit` adds after
  // the two commits' merge base, which is nothing when it is in head's
  // history, so the answer stays small however far apart they are.
  const response = await fetch(`${API}/repos/${repository}/compare/${head}...${commit}?per_page=1`, {
    headers: { ...HEADERS, authorization: `Bearer ${token}` },
  }).catch(() => null);
  if (response?.status !== 200) {
    await response?.body?.cancel();
    return retryable(response) ? RETRY : null;
  }
  const body: unknown = await response.json().catch(() => null);
  const status = body !== null && typeof body === 'object' ? (body as Record<string, unknown>).status : null;
  if (typeof status !== 'string') return null;
  return status === 'behind' || status === 'identical';
}

/** Why GitHub did not do what was asked: its own words, and whether it refused for lack of permission. */
export interface GitHubRefusal {
  readonly refused: string;
  /** GitHub answered that the app's installation lacks the permission, such as "Resource not accessible by integration". */
  readonly forbidden: boolean;
}

/** The most of GitHub's words a refusal keeps. */
const REFUSAL_LENGTH = 300;

/** A refusal from GitHub's words, which name a missing permission as "not accessible by integration". */
function refusalOf(message: unknown, forbidden = false): GitHubRefusal {
  const words = typeof message === 'string' && message.trim() !== '' ? message.trim() : 'GitHub gave no reason';
  return {
    refused: words.slice(0, REFUSAL_LENGTH),
    forbidden: forbidden || /not accessible by integration|permission/iu.test(words),
  };
}

/** One GraphQL request; RETRY when GitHub gave no answer, else its data or its refusal. */
async function graphql(
  token: string,
  query: string,
  variables: Record<string, unknown>,
): Promise<{ readonly data: unknown } | GitHubRefusal | typeof RETRY> {
  const response = await fetch(`${API}/graphql`, {
    method: 'POST',
    headers: {
      'user-agent': HEADERS['user-agent'],
      // A pull request's merge state is still a preview of GitHub's GraphQL API.
      accept: 'application/vnd.github.merge-info-preview+json',
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({ query, variables }),
    signal: AbortSignal.timeout(ANSWER_DEADLINE_MS),
  }).catch(() => null);
  if (response === null || retryable(response)) {
    await response?.body?.cancel();
    return RETRY;
  }
  const body: unknown = await response.json().catch(() => null);
  if (response.status !== 200) return refusalOf(at(body, 'message'));
  // A 200 whose body stalled past the deadline, or broke off, answered nothing.
  if (body === null || typeof body !== 'object') return RETRY;
  const errors = at(body, 'errors');
  if (Array.isArray(errors) && errors.length > 0) {
    const first: unknown = errors[0];
    if (at(first, 'type') === 'RATE_LIMITED') return RETRY;
    return refusalOf(at(first, 'message'), at(first, 'type') === 'FORBIDDEN');
  }
  return { data: at(body, 'data') };
}

const PULL_TO_MERGE = `query ($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    squashMergeAllowed
    mergeCommitAllowed
    rebaseMergeAllowed
    pullRequest(number: $number) {
      id
      headRefOid
      state
      isDraft
      isInMergeQueue
      isMergeQueueEnabled
      mergeStateStatus
      autoMergeRequest { enabledAt }
    }
  }
}`;

const ENABLE_AUTO_MERGE = `mutation ($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod) {
  enablePullRequestAutoMerge(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method }) { clientMutationId }
}`;

const MERGE_NOW = `mutation ($id: ID!, $head: GitObjectID!, $method: PullRequestMergeMethod!) {
  mergePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head, mergeMethod: $method }) { clientMutationId }
}`;

/** The merge states in which GitHub can merge a pull request now, where it refuses to turn on auto-merge. */
const MERGEABLE_NOW = new Set(['CLEAN', 'HAS_HOOKS', 'UNSTABLE']);

/**
 * What asking GitHub to merge a pull request once it may came to: `on`, its
 * auto-merge turned on, or it joined its merge queue; `merged`, GitHub could
 * merge it at once and did; `already`, its auto-merge was on or it was in the
 * queue; `merged-before` or `closed`, there was nothing left to merge; or why
 * GitHub refused; RETRY when it gave no answer before anything was asked to
 * change, and UNCONFIRMED when we cannot establish the result of a change.
 */
export type AutoMerge =
  'on' | 'merged' | 'already' | 'merged-before' | 'closed' | GitHubRefusal | typeof RETRY | typeof UNCONFIRMED;

/** What a write to GitHub answers when it was sent and no answer came: GitHub may have made it. */
export const UNCONFIRMED = 'unconfirmed';

/**
 * Turns on the auto-merge of the pull request `number` of `repository`, as
 * GitHub's Enable auto-merge does, read and changed with an installation's
 * token in two GraphQL requests. GitHub refuses auto-merge for a pull request
 * it can merge now, so one in that state is merged at once, as auto-merge
 * would merge it. The merge method is squash, else a merge commit, else
 * rebase, whichever the repository allows first; a merge queue uses its own.
 */
export async function turnOnAutoMerge(
  token: string,
  repository: string,
  number: number,
  mayMerge: () => boolean,
): Promise<AutoMerge> {
  const [owner = '', name = ''] = repository.split('/');
  const read = await graphql(token, PULL_TO_MERGE, { owner, name, number });
  if (read === RETRY || !('data' in read)) return read;
  const repo = at(read.data, 'repository');
  const pull = at(repo, 'pullRequest');
  const id = at(pull, 'id');
  if (typeof id !== 'string') return refusalOf(`GitHub shows no pull request ${repository}#${number} to the app`);
  const state = at(pull, 'state');
  if (state === 'MERGED') return 'merged-before';
  if (state === 'CLOSED') return 'closed';
  if (at(pull, 'autoMergeRequest') || at(pull, 'isInMergeQueue') === true) return 'already';
  const head = at(pull, 'headRefOid');
  // Only the original attempt can request a merge, and only for the commit we just read.
  if (typeof head !== 'string' || !head || !mayMerge()) return UNCONFIRMED;
  if (at(pull, 'isDraft') === true) return refusalOf('The pull request is a draft, and GitHub merges no draft');
  const queue = at(pull, 'isMergeQueueEnabled') === true;
  const method =
    at(repo, 'squashMergeAllowed') === true
      ? 'SQUASH'
      : at(repo, 'mergeCommitAllowed') === true
        ? 'MERGE'
        : at(repo, 'rebaseMergeAllowed') === true
          ? 'REBASE'
          : 'SQUASH';
  const now = !queue && MERGEABLE_NOW.has(String(at(pull, 'mergeStateStatus')));
  const changed = now
    ? await graphql(token, MERGE_NOW, { id, head, method })
    : await graphql(token, ENABLE_AUTO_MERGE, { id, head, method: queue ? null : method });
  if (changed === RETRY) return UNCONFIRMED;
  if (!('data' in changed)) return changed;
  // Only an answer that names the change confirms it.
  return at(changed.data, now ? 'mergePullRequest' : 'enablePullRequestAutoMerge')
    ? now
      ? 'merged'
      : 'on'
    : UNCONFIRMED;
}

/** Posts `body` as a comment on the pull request `number` of `repository`, with an installation's token: true once GitHub made it, UNCONFIRMED when no answer came. */
export async function commentOnPullRequest(
  token: string,
  repository: string,
  number: number,
  body: string,
): Promise<true | GitHubRefusal | typeof UNCONFIRMED> {
  const response = await fetch(`${API}/repos/${repository}/issues/${number}/comments`, {
    method: 'POST',
    headers: { ...HEADERS, authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({ body }),
    signal: AbortSignal.timeout(ANSWER_DEADLINE_MS),
  }).catch(() => null);
  if (response === null || retryable(response)) {
    await response?.body?.cancel();
    return UNCONFIRMED;
  }
  if (response.status === 201) {
    await response.body?.cancel();
    return true;
  }
  const answer: unknown = await response.json().catch(() => null);
  return refusalOf(at(answer, 'message'));
}

/** How far GitHub's clock may run behind this one, when a comment is looked for by the time it was asked for. */
const CLOCK_MS = 60_000;

/**
 * Whether the app `appId` already posted a comment starting with `start` on
 * the pull request `number` of `repository` since `since`, among the first
 * 100 posted since then; RETRY when GitHub does not list them.
 */
export async function commentedOnPullRequest(
  token: string,
  repository: string,
  number: number,
  appId: number,
  start: string,
  since: string,
): Promise<boolean | typeof RETRY> {
  const from = new Date(Date.parse(since) - CLOCK_MS).toISOString();
  const query = new URLSearchParams({ since: from, per_page: '100' }).toString();
  const response = await fetch(`${API}/repos/${repository}/issues/${number}/comments?${query}`, {
    headers: { ...HEADERS, authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(ANSWER_DEADLINE_MS),
  }).catch(() => null);
  if (response?.status !== 200) {
    await response?.body?.cancel();
    return RETRY;
  }
  const comments: unknown = await response.json().catch(() => null);
  if (!Array.isArray(comments)) return RETRY;
  return comments.some((comment: unknown) => {
    const body = at(comment, 'body');
    return (
      at(comment, 'performed_via_github_app', 'id') === appId && typeof body === 'string' && body.startsWith(start)
    );
  });
}
