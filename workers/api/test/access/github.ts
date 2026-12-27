// A stand-in for GitHub's OAuth endpoints, so sign-in runs end to end with
// no network. Better Auth calls GitHub through globalThis.fetch, which tests
// share with the Worker. An authorization code `github-user-<id>` signs in
// as the GitHub user with that numeric id and the login `person-<id>`, and
// `github-user-<id>.<login>` as that user under another login, as after a
// rename. A manifest code `manifest-<id>` converts into a GitHub App owned by
// the GitHub user with that id.
import { afterEach, beforeEach, vi } from 'vitest';

export const GITHUB_AUTHORIZE = 'https://github.com/login/oauth/authorize';

export function codeFor(githubId: number, login?: string): string {
  return login === undefined ? `github-user-${githubId}` : `github-user-${githubId}.${login}`;
}

/** The code GitHub returns once the GitHub user `ownerId` creates the app from the setup's manifest. */
export function manifestCodeFor(ownerId: number): string {
  return `manifest-${ownerId}`;
}

/** How the client id of an app a manifest converts into starts. */
const APP_CLIENT_PREFIX = 'Iv23-';

/** The credentials of the app a manifest code converts into. */
export function convertedApp(ownerId: number): { readonly clientId: string; readonly clientSecret: string } {
  return {
    clientId: `${APP_CLIENT_PREFIX}app-of-${ownerId}`,
    clientSecret: `app-secret-of-${ownerId}-0123456789abcdef`,
  };
}

/** The webhook secret GitHub hands back with the app a manifest code converts into. */
export function convertedWebhookSecret(ownerId: number): string {
  return `webhook-secret-of-${ownerId}-0123456789abcdef`;
}

/** A pull request as the stand-in answers it, by `owner/name#number`. */
export interface StandInPull {
  readonly merged: boolean;
  readonly mergeCommit: string | null;
  readonly mergedAt?: string;
  readonly base: string;
}

/** A pull request an approval gates, as the stand-in's GraphQL API answers it, by `owner/name#number`. */
export interface StandInMergeable {
  readonly head?: string;
  /** OPEN unless a test names another. */
  readonly state?: 'OPEN' | 'MERGED' | 'CLOSED';
  /** GitHub's merge state: BLOCKED, as while required checks run, unless a test names another. */
  readonly mergeStateStatus?: string;
  /** Whether its base branch has a merge queue. */
  readonly mergeQueue?: boolean;
}

/** What the Worker asked GitHub to do to a pull request an approval gates. */
export interface StandInMergeRequest {
  /** `owner/name#number`. */
  readonly pull: string;
  /** The merge method it named, or null when it named none. */
  readonly method: string | null;
}

/** A check run on a commit, as the stand-in lists it. */
export interface StandInCheckRun {
  /** GitHub's id of the run; none when a test names none. */
  readonly id?: number;
  readonly name: string;
  /** How it ended, or null while it runs. */
  readonly conclusion: 'success' | 'failure' | 'skipped' | null;
  readonly startedAt: string;
  readonly completedAt: string | null;
  /** The branch of its check suite; main when a test names none, and null for one GitHub deleted since, as GitHub then names none. */
  readonly branch?: string | null;
}

let appKeys: Promise<CryptoKeyPair> | undefined;

/** The RSA key of every app a manifest converts into, made the first time a test needs it. */
function appKeyPair(): Promise<CryptoKeyPair> {
  appKeys ??= crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  ) as Promise<CryptoKeyPair>;
  return appKeys;
}

/** A DER element's tag and where its content starts and ends. */
function derAt(bytes: Uint8Array, offset: number): { readonly start: number; readonly end: number } {
  let length = bytes[offset + 1]!;
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    length = 0;
    for (let i = 0; i < count; i += 1) length = length * 256 + bytes[start + i]!;
    start += count;
  }
  return { start, end: start + length };
}

/** The app's private key as GitHub hands it over: PKCS #1 PEM, taken out of the PKCS #8 that Web Crypto exports. */
async function appKeyPem(): Promise<string> {
  const pkcs8 = new Uint8Array(
    (await crypto.subtle.exportKey('pkcs8', (await appKeyPair()).privateKey)) as ArrayBuffer,
  );
  const outer = derAt(pkcs8, 0);
  const version = derAt(pkcs8, outer.start);
  const algorithm = derAt(pkcs8, version.end);
  const key = derAt(pkcs8, algorithm.end);
  const base64 = btoa(String.fromCharCode(...pkcs8.slice(key.start, key.end)));
  return `-----BEGIN RSA PRIVATE KEY-----\n${base64.replace(/(.{64})/gu, '$1\n')}\n-----END RSA PRIVATE KEY-----\n`;
}

/** Whether `jwt` is a token an app signed with the stand-in's key, unexpired. */
async function signedByApp(jwt: string): Promise<boolean> {
  const [header, payload, signature] = jwt.split('.');
  if (!header || !payload || !signature) return false;
  const decode = (part: string) =>
    Uint8Array.from(atob(part.replace(/-/gu, '+').replace(/_/gu, '/')), (c) => c.charCodeAt(0));
  const valid = await crypto.subtle.verify(
    'RSASSA-PKCS1-v1_5',
    (await appKeyPair()).publicKey,
    decode(signature),
    new TextEncoder().encode(`${header}.${payload}`),
  );
  const claims = JSON.parse(new TextDecoder().decode(decode(payload))) as { exp?: number };
  return valid && typeof claims.exp === 'number' && claims.exp * 1000 > Date.now();
}

/** What the Worker asked the stand-in, for the test that is running. */
interface StandInDeployment {
  environment: string;
  createdAt: string;
  finishedAt: string;
  state: string;
  id?: number;
  production?: boolean;
}

export interface GitHubCalls {
  /** Each token exchange's client id and secret, as `<id>:<secret>`. */
  readonly tokenClients: string[];
  /** Each manifest code the Worker converted. */
  readonly conversions: string[];
  /** The pull requests GitHub's API answers, by `owner/name#number`, which a test sets. */
  readonly pulls: Map<string, StandInPull>;
  /** Each installation an installation token was made for. */
  readonly installationTokens: number[];
  /** The repositories an installation reaches, by its id, which a test sets; without one, every repository of `pulls`. */
  readonly repositories: Map<number, string[]>;
  /** The commits of a pull request, oldest first, by `owner/name#number`, which a test sets; for one not set, GitHub's answer is an error whose body breaks off. */
  readonly pullCommits: Map<string, string[]>;
  /** Each pull request the Worker read, as `owner/name#number`. */
  readonly pullReads: string[];
  /** The check runs of each commit, which a test sets; a commit not set has none. */
  readonly checkRuns: Map<string, StandInCheckRun[]>;
  readonly deployments: Map<string, StandInDeployment[]>;
  readonly deploymentRefusals: Map<string, Record<string, string>>;
  /** Each commit whose check runs the Worker read. */
  readonly checkReads: string[];
  /** The commits whose check runs GitHub fails to answer, with a server error, which a test sets. */
  readonly checkOutages: Set<string>;
  /** The commits whose check runs GitHub answers in part, with an error and no check suites, which a test sets. */
  readonly checkErrors: Set<string>;
  /** The commits whose check runs GitHub refuses with a rate limit's 403 and no header, which a test sets. */
  readonly checkRateLimits: Set<string>;
  /** The earlier commits in each commit's history, which a test sets; a commit not set has none GitHub compares it with. */
  readonly histories: Map<string, string[]>;
  /** Each request the Worker made to GitHub's API, as `<method> <path>`. */
  readonly apiRequests: string[];
  /** The display name each GitHub user's profile gives, which a test sets; without one, `Person <id>`. */
  readonly names: Map<number, string>;
  /** The pull requests GitHub's GraphQL API shows for a merge, which a test sets. */
  readonly mergeables: Map<string, StandInMergeable>;
  /** Each pull request whose auto-merge the Worker turned on. */
  readonly autoMerges: StandInMergeRequest[];
  /** Each pull request the Worker merged at once. */
  readonly merges: StandInMergeRequest[];
  /** Each comment the Worker posted on a pull request, by `owner/name#number`, and when. */
  readonly comments: { readonly pull: string; readonly body: string; readonly at: number }[];
  /** Whether the app holds only read permissions, as before an owner accepts write ones: GitHub refuses every write. */
  readOnly: boolean;
  /** Whether GitHub makes a change asked for but its answer breaks off after the status, as one that stalls past a deadline does. */
  changeAnswersBreak: boolean;
  /** Whether GitHub makes a change asked for but no answer to it comes. */
  changeAnswersLost: boolean;
  /** Runs on each request to GitHub's API, before GitHub reads it: what it returns is answered in GitHub's place. */
  beforeAnswer: ((request: string) => Response | undefined) | null;
}

/** The stand-in's node id of a pull request, which its mutations name it by. */
function nodeIdOf(pull: string): string {
  return `PR_${pull}`;
}

/** The GraphQL answer to a read of a pull request to merge, or to turning on its auto-merge or merging it; null for any other query. */
function mergeAnswer(calls: GitHubCalls, query: string, variables: Record<string, unknown>): Response | null {
  const forbidden = () =>
    Response.json({ data: null, errors: [{ type: 'FORBIDDEN', message: 'Resource not accessible by integration' }] });
  if (query.includes('pullRequest(number:')) {
    const pull = `${String(variables.owner)}/${String(variables.name)}#${String(variables.number)}`;
    const found = calls.mergeables.get(pull);
    const enabled = calls.autoMerges.some((entry) => entry.pull === pull);
    return Response.json({
      data: {
        repository: {
          squashMergeAllowed: true,
          mergeCommitAllowed: true,
          rebaseMergeAllowed: false,
          pullRequest:
            found === undefined
              ? null
              : {
                  id: nodeIdOf(pull),
                  headRefOid: found.head ?? 'a'.repeat(40),
                  state: found.state ?? 'OPEN',
                  isDraft: false,
                  isInMergeQueue: false,
                  isMergeQueueEnabled: found.mergeQueue === true,
                  mergeStateStatus: found.mergeStateStatus ?? 'BLOCKED',
                  autoMergeRequest: enabled ? { enabledAt: new Date().toISOString() } : null,
                },
        },
      },
    });
  }
  const changed = /enablePullRequestAutoMerge|mergePullRequest/u.exec(query)?.[0];
  if (changed === undefined) return null;
  if (calls.readOnly) return forbidden();
  const pull = String(variables.id).replace(/^PR_/u, '');
  if (
    !query.includes('expectedHeadOid: $head') ||
    variables.head !== (calls.mergeables.get(pull)?.head ?? 'a'.repeat(40))
  )
    return forbidden();
  const method = typeof variables.method === 'string' ? variables.method : null;
  (changed === 'mergePullRequest' ? calls.merges : calls.autoMerges).push({ pull, method });
  if (calls.changeAnswersLost) throw new TypeError('no answer came');
  if (calls.changeAnswersBreak) {
    const broken = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"data":'));
        controller.error(new Error('the answer broke off'));
      },
    });
    return new Response(broken, { status: 200, headers: { 'content-type': 'application/json' } });
  }
  return Response.json({ data: { [changed]: { clientMutationId: null } } });
}

/** A fetch body as text, in whichever form the library passed it. */
async function bodyText(body: BodyInit | null | undefined): Promise<string> {
  if (body === null || body === undefined) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  return new Response(body).text();
}

/** The client a token exchange names, in its body or in Basic authentication. */
function tokenClient(form: URLSearchParams, authorization: string | null): string {
  const basic = /^Basic (.+)$/iu.exec(authorization ?? '')?.[1];
  if (basic) return atob(basic);
  return `${form.get('client_id') ?? ''}:${form.get('client_secret') ?? ''}`;
}

/** Answers GitHub's token, user, email and manifest endpoints for every test in the file. */
export function standInForGitHub(): GitHubCalls {
  const calls = {
    tokenClients: [] as string[],
    conversions: [] as string[],
    pulls: new Map<string, StandInPull>(),
    installationTokens: [] as number[],
    repositories: new Map<number, string[]>(),
    pullCommits: new Map<string, string[]>(),
    pullReads: [] as string[],
    checkRuns: new Map<string, StandInCheckRun[]>(),
    deployments: new Map<string, StandInDeployment[]>(),
    deploymentRefusals: new Map<string, Record<string, string>>(),
    checkReads: [] as string[],
    checkOutages: new Set<string>(),
    checkErrors: new Set<string>(),
    checkRateLimits: new Set<string>(),
    histories: new Map<string, string[]>(),
    apiRequests: [] as string[],
    names: new Map<number, string>(),
    mergeables: new Map<string, StandInMergeable>(),
    autoMerges: [] as StandInMergeRequest[],
    merges: [] as StandInMergeRequest[],
    comments: [] as { pull: string; body: string; at: number }[],
    readOnly: false,
    changeAnswersBreak: false,
    changeAnswersLost: false,
    beforeAnswer: null as GitHubCalls['beforeAnswer'],
  };
  const appTokens = new Set<string>();
  /** The id of the app each installation token was made for, by the token. */
  const appOf = new Map<string, number>();
  beforeEach(() => {
    calls.tokenClients.length = 0;
    calls.conversions.length = 0;
    calls.pulls.clear();
    calls.installationTokens.length = 0;
    calls.repositories.clear();
    calls.pullCommits.clear();
    calls.pullReads.length = 0;
    calls.checkRuns.clear();
    calls.deployments.clear();
    calls.deploymentRefusals.clear();
    calls.checkReads.length = 0;
    calls.checkOutages.clear();
    calls.checkErrors.clear();
    calls.checkRateLimits.clear();
    calls.histories.clear();
    calls.apiRequests.length = 0;
    calls.names.clear();
    calls.mergeables.clear();
    calls.autoMerges.length = 0;
    calls.merges.length = 0;
    calls.comments.length = 0;
    calls.readOnly = false;
    calls.changeAnswersBreak = false;
    calls.changeAnswersLost = false;
    calls.beforeAnswer = null;
    appTokens.clear();
    appOf.clear();
    const original = globalThis.fetch;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      if (url.origin === 'https://api.github.com') {
        const asked = `${request.method} ${url.pathname}`;
        calls.apiRequests.push(asked);
        const instead = calls.beforeAnswer?.(asked);
        if (instead !== undefined) return instead;
      }
      if (url.href === 'https://github.com/login/oauth/access_token') {
        const form = new URLSearchParams(await bodyText(init?.body));
        const client = tokenClient(form, request.headers.get('authorization'));
        calls.tokenClients.push(client);
        const code = form.get('code') ?? '';
        const user = /^github-user-(\d+(?:\.[A-Za-z0-9-]+)?)$/u.exec(code)?.[1];
        if (!user) return Response.json({ error: 'bad_verification_code' });
        // A setup's GitHub App asks for no permission, so GitHub refuses its tokens the account's emails.
        if (client.startsWith(APP_CLIENT_PREFIX)) appTokens.add(`stand-in-token-${user}`);
        return Response.json({
          access_token: `stand-in-token-${user}`,
          token_type: 'bearer',
          scope: 'read:user,user:email',
        });
      }
      const conversion = /^https:\/\/api\.github\.com\/app-manifests\/([^/]+)\/conversions$/u.exec(url.href)?.[1];
      if (conversion !== undefined && request.method === 'POST') {
        calls.conversions.push(conversion);
        const owner = /^manifest-(\d+)$/u.exec(conversion)?.[1];
        if (!owner) return Response.json({ message: 'Not Found' }, { status: 404 });
        const app = convertedApp(Number(owner));
        return Response.json(
          {
            id: 9000 + Number(owner),
            slug: `ntasks-${owner}`,
            owner: { id: Number(owner), login: `person-${owner}`, type: 'User' },
            client_id: app.clientId,
            client_secret: app.clientSecret,
            webhook_secret: convertedWebhookSecret(Number(owner)),
            pem: await appKeyPem(),
            html_url: `https://github.com/apps/ntasks-${owner}`,
          },
          { status: 201 },
        );
      }
      const user = /^Bearer stand-in-token-(\d+)(?:\.([A-Za-z0-9-]+))?$/iu.exec(
        request.headers.get('authorization') ?? '',
      );
      const id = user?.[1];
      // An installation's record says whether it is on all of its account's repositories or on selected ones.
      const record = /^https:\/\/api\.github\.com\/app\/installations\/(\d+)$/u.exec(url.href)?.[1];
      if (record !== undefined && request.method === 'GET') {
        const jwt = /^Bearer (.+)$/u.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
        if (!(await signedByApp(jwt))) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        const selection = calls.repositories.has(Number(record)) ? 'selected' : 'all';
        return Response.json({ id: Number(record), repository_selection: selection });
      }
      const installation = /^https:\/\/api\.github\.com\/app\/installations\/(\d+)\/access_tokens$/u.exec(
        url.href,
      )?.[1];
      if (installation !== undefined && request.method === 'POST') {
        const jwt = /^Bearer (.+)$/u.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
        if (!(await signedByApp(jwt))) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        calls.installationTokens.push(Number(installation));
        const { iss } = JSON.parse(atob(jwt.split('.')[1]!.replace(/-/gu, '+').replace(/_/gu, '/'))) as { iss: string };
        appOf.set(installation, Number(iss));
        return Response.json({ token: `installation-token-${installation}` }, { status: 201 });
      }
      const reading = /^Bearer installation-token-(\d+)$/u.exec(request.headers.get('authorization') ?? '')?.[1];
      if (url.origin + url.pathname === 'https://api.github.com/installation/repositories') {
        if (reading === undefined) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        const names = calls.repositories.get(Number(reading)) ?? [
          ...new Set([...calls.pulls.keys()].map((key) => key.slice(0, key.indexOf('#')))),
        ];
        const perPage = Number(url.searchParams.get('per_page') ?? '30');
        const page = Number(url.searchParams.get('page') ?? '1');
        return Response.json({
          total_count: names.length,
          repositories: names.slice((page - 1) * perPage, page * perPage).map((full_name) => ({ full_name })),
        });
      }
      const pull = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)$/u.exec(url.href);
      if (pull) {
        if (reading === undefined) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        calls.pullReads.push(`${pull[1]}#${pull[2]}`);
        const found = calls.pulls.get(`${pull[1]}#${pull[2]}`);
        if (!found) return Response.json({ message: 'Not Found' }, { status: 404 });
        return Response.json({
          number: Number(pull[2]),
          merged: found.merged,
          merge_commit_sha: found.mergeCommit,
          merged_at: found.mergedAt ?? null,
          base: { ref: found.base, repo: { full_name: pull[1], default_branch: 'main' } },
        });
      }
      const listed = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/pulls\/(\d+)\/commits$/u.exec(
        url.origin + url.pathname,
      );
      if (listed) {
        if (reading === undefined) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        const commits = calls.pullCommits.get(`${listed[1]}#${listed[2]}`);
        if (commits === undefined) {
          const broken = new ReadableStream({ start: (body) => body.error(new Error('connection reset')) });
          return new Response(broken, { status: 502 });
        }
        const perPage = Number(url.searchParams.get('per_page') ?? '30');
        const page = Number(url.searchParams.get('page') ?? '1');
        return Response.json(commits.slice((page - 1) * perPage, page * perPage).map((sha) => ({ sha })));
      }
      // GitHub's REST API for a comment on a pull request, which is an issue's comment there.
      const comment = /^https:\/\/api\.github\.com\/repos\/([^/]+\/[^/]+)\/issues\/(\d+)\/comments$/u.exec(
        url.origin + url.pathname,
      );
      if (comment && reading === undefined) return Response.json({ message: 'Bad credentials' }, { status: 401 });
      if (comment && request.method === 'GET') {
        const since = Date.parse(url.searchParams.get('since') ?? '');
        const app = { performed_via_github_app: { id: appOf.get(reading!) } };
        return Response.json(
          calls.comments
            .filter(({ pull, at }) => pull === `${comment[1]}#${comment[2]}` && !(at < since))
            .map(({ body }) => ({ body, ...app })),
        );
      }
      if (comment && request.method === 'POST') {
        if (calls.readOnly)
          return Response.json({ message: 'Resource not accessible by integration' }, { status: 403 });
        const { body } = (await request.json()) as { body: string };
        calls.comments.push({ pull: `${comment[1]}#${comment[2]}`, body, at: Date.now() });
        if (calls.changeAnswersLost) throw new TypeError('no answer came');
        return Response.json({ id: calls.comments.length, body }, { status: 201 });
      }
      const deployments = /^\/repos\/[^/]+\/[^/]+\/deployments$/u.test(url.pathname);
      if (url.origin === 'https://api.github.com' && deployments && request.method === 'GET') {
        if (reading === undefined) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        const commit = url.searchParams.get('sha') ?? '';
        const refusal = calls.deploymentRefusals.get(commit);
        if (refusal !== undefined) return new Response(null, { status: 403, headers: refusal });
        return Response.json(
          (calls.deployments.get(commit) ?? []).map(({ id, production }) => ({
            id,
            production_environment: production === true,
          })),
        );
      }
      // GitHub's GraphQL API: a pull request to merge, auto-merge turned on or a merge, and a commit's check runs.
      if (url.href === 'https://api.github.com/graphql' && request.method === 'POST') {
        if (reading === undefined) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        const sent = (await request.json()) as { query: string; variables: Record<string, unknown> };
        const merging = mergeAnswer(calls, sent.query, sent.variables);
        if (merging !== null) return merging;
        const variables = sent.variables as { commit: string; deployments?: boolean };
        calls.checkReads.push(variables.commit);
        if (calls.checkOutages.has(variables.commit)) return new Response('Bad gateway', { status: 502 });
        // A secondary rate limit, which GitHub may answer with no retry-after or rate-limit header.
        if (calls.checkRateLimits.has(variables.commit))
          return Response.json({ message: 'You have exceeded a secondary rate limit.' }, { status: 403 });
        // As GitHub answers a query past its resource limits: 200, the parts it read, and null for the rest.
        if (calls.checkErrors.has(variables.commit))
          return Response.json({
            data: { repository: { defaultBranchRef: { name: 'main' }, object: { checkSuites: null } } },
            errors: [{ type: 'MAX_NODE_LIMIT_EXCEEDED', message: 'This query requests too many nodes.' }],
          });
        const suites = new Map<string | null, StandInCheckRun[]>();
        for (const run of calls.checkRuns.get(variables.commit) ?? []) {
          const branch = run.branch === undefined ? 'main' : run.branch;
          suites.set(branch, [...(suites.get(branch) ?? []), run]);
        }
        return Response.json({
          data: {
            repository: {
              defaultBranchRef: { name: 'main' },
              object: {
                ...(variables.deployments === true
                  ? {
                      deployments: {
                        nodes: (calls.deployments.get(variables.commit) ?? []).map((deployment) => ({
                          databaseId: deployment.id ?? null,
                          createdAt: deployment.createdAt,
                          latestEnvironment: deployment.environment,
                          latestStatus: {
                            environment: deployment.environment,
                            state: deployment.state,
                            createdAt: deployment.finishedAt,
                          },
                        })),
                      },
                    }
                  : {}),
                checkSuites: {
                  nodes: [...suites].map(([branch, runs]) => ({
                    branch: branch === null ? null : { name: branch },
                    checkRuns: {
                      nodes: runs.map((run) => ({
                        databaseId: run.id ?? null,
                        name: run.name,
                        startedAt: run.startedAt,
                        completedAt: run.completedAt,
                        conclusion: run.conclusion?.toUpperCase() ?? null,
                      })),
                    },
                  })),
                },
              },
            },
          },
        });
      }
      // GitHub's comparison of base...head: whether head is ahead of base, behind it, the same commit, or neither.
      const compare = /^https:\/\/api\.github\.com\/repos\/[^/]+\/[^/]+\/compare\/([0-9a-f]+)\.\.\.([0-9a-f]+)$/u.exec(
        url.origin + url.pathname,
      );
      if (compare) {
        if (reading === undefined) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        const [, base = '', head = ''] = compare;
        const status =
          base === head
            ? 'identical'
            : calls.histories.get(base)?.includes(head)
              ? 'behind'
              : calls.histories.get(head)?.includes(base)
                ? 'ahead'
                : 'diverged';
        return Response.json({ status, commits: [], files: [] });
      }
      if (url.href === 'https://api.github.com/user') {
        if (!id) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        return Response.json({
          id: Number(id),
          login: user?.[2] ?? `person-${id}`,
          name: calls.names.get(Number(id)) ?? `Person ${id}`,
          email: null,
          avatar_url: null,
        });
      }
      if (url.href === 'https://api.github.com/user/emails') {
        if (!id) return Response.json({ message: 'Bad credentials' }, { status: 401 });
        const token = /^Bearer (.+)$/iu.exec(request.headers.get('authorization') ?? '')?.[1] ?? '';
        if (appTokens.has(token))
          return Response.json({ message: 'Resource not accessible by integration' }, { status: 403 });
        return Response.json([{ email: `person-${id}@example.com`, primary: true, verified: true }]);
      }
      return original(input, init);
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });
  return calls;
}
