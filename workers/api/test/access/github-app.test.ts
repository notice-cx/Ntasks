// Connect GitHub through the Worker, from a fresh workspace: the owner makes
// the workspace's GitHub App through GitHub's manifest flow, installs it, and
// the installation's events move a closed task to merged and then live with
// no deploy check typed and no project ticked. Events from an installation
// no owner made are refused.
import { runDurableObjectAlarm, runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { AreaId, Task } from '@ntasks/domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hex, randomSecret } from '../../src/access/crypto.ts';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { githubSender } from '../../src/github-check.ts';
import type { TaskStore } from '../../src/store/index.ts';
import { closeTask, createTask, requestApproval } from '../../src/task-writes.ts';
import { turnOnAutoMerge, UNCONFIRMED } from '../../src/access/github-api.ts';
import { pullRequestComment } from '../../src/approval-github.ts';
import { proposalVersionOf } from '../../src/views.ts';
import { WORKSPACE_HEADER } from '../../src/workspaces.ts';
import { store as workspaceStore } from '../store.ts';
import { addMember, Browser, call, ORIGIN, OWNER_GITHUB_ID, userIdOf } from './client.ts';
import { convertedWebhookSecret, manifestCodeFor, standInForGitHub, type StandInCheckRun } from './github.ts';

const github = standInForGitHub();
let workspace: { id: string; name: string };
const store = () => workspaceStore(workspace.id);

beforeEach(() => {
  workspace = { id: crypto.randomUUID(), name: 'GitHub test workspace' };
});

async function ownerBrowser(): Promise<Browser> {
  const owner = new Browser({ joinTestWorkspace: false });
  await owner.signInAsOwner();
  await addMember(workspace, (await userIdOf(OWNER_GITHUB_ID))!, 'owner');
  return owner;
}

async function createProject(name: string): Promise<AreaId> {
  const id = crypto.randomUUID();
  const prefix = `p${id.slice(0, 8)}`;
  const area = await runInDurableObject(store(), (instance: TaskStore) =>
    instance.tasks.createArea({ id, key: `${prefix}.example.com`, prefix, name }),
  );
  return area.id;
}

// A close or a delivery sets the store's check for a few seconds later. Left
// set, it would still be there when the next test reads the alarm.
afterEach(async () => {
  await runInDurableObject(store(), (_instance: TaskStore, state) => state.storage.deleteAlarm());
});

const APP_SECRET = convertedWebhookSecret(OWNER_GITHUB_ID);
const SLUG = `ntasks-${OWNER_GITHUB_ID}`;
const REPOSITORY = 'example/site';
const encoder = new TextEncoder();

type Body = Record<string, unknown>;

/** Sends `json` from `browser` in the test workspace and reads the answer. */
async function inWorkspace(browser: Browser, method: string, path: string, json?: Body) {
  const response = await browser.fetch(path, {
    method,
    ...(json === undefined ? {} : { json }),
    headers: { [WORKSPACE_HEADER]: workspace.id },
  });
  return { status: response.status, body: await response.json<Body>() };
}

/** Presses Connect GitHub as `owner`: the action and manifest the browser posts to GitHub, and GitHub's state. */
async function connect(owner: Browser) {
  const started = await inWorkspace(owner, 'POST', '/api/access/github/app', {});
  expect(started.status).toBe(200);
  const action = new URL(started.body.action as string);
  return {
    action,
    manifest: JSON.parse(started.body.manifest as string) as Body,
    state: action.searchParams.get('state')!,
  };
}

/** GitHub's return to Ntasks once the person pressed Create GitHub App. */
function returnFromGitHub(browser: Browser, code: string, state: string): Promise<Response> {
  return browser.fetch(`/api/access/github/app/created?code=${code}&state=${encodeURIComponent(state)}`);
}

/** The owner, signed in, with the workspace's app made through the manifest flow. */
async function connected(): Promise<Browser> {
  const owner = await ownerBrowser();
  const { state } = await connect(owner);
  expect((await returnFromGitHub(owner, manifestCodeFor(OWNER_GITHUB_ID), state)).status).toBe(302);
  return owner;
}

/** X-Hub-Signature-256 of `body` under `secret`, as GitHub signs a delivery. */
async function signatureOf(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return `sha256=${hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body))))}`;
}

/** Sends one delivery from the app, signed with its webhook secret, and reads the answer. */
async function deliver(event: string, payload: Body, secret = APP_SECRET): Promise<{ status: number; body: Body }> {
  const body = JSON.stringify(payload);
  const response = await call(`/api/github/${workspace.id}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-github-event': event,
      'x-github-delivery': crypto.randomUUID(),
      'x-hub-signature-256': await signatureOf(secret, body),
    },
    body,
  });
  return { status: response.status, body: await response.json<Body>() };
}

/** GitHub's installation event: `sender` installed the app on `account` as installation `id`. */
function installation(id: number, action: string, sender: number, account = 'example') {
  return {
    action,
    installation: { id, account: { login: account, type: 'Organization' } },
    sender: { id: sender, login: `person-${sender}` },
  };
}

/** An installation id no other test uses. */
function newInstallation(): number {
  return 1 + (crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000_000);
}

/** A commit's hexadecimal name, a new one each time. */
function newCommit(): string {
  return hex(crypto.getRandomValues(new Uint8Array(20)));
}

/** A delivery's repository, whose default branch is main. */
const repository = { full_name: REPOSITORY, default_branch: 'main' };

/** A merged pull request's event, from installation `id`. */
function merged(id: number, number: number, mergeCommit: string) {
  return {
    action: 'closed',
    installation: { id },
    pull_request: {
      html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
      merged: true,
      merge_commit_sha: mergeCommit,
      base: { ref: 'main' },
    },
    repository,
  };
}

/** A check run that passed on main, from installation `id`. */
function passed(
  id: number,
  name: string,
  sha: string,
  branch = 'main',
  startedAt = new Date().toISOString(),
  runId?: number,
) {
  return {
    action: 'completed',
    installation: { id },
    check_run: {
      ...(runId === undefined ? {} : { id: runId }),
      name,
      head_sha: sha,
      conclusion: 'success',
      started_at: startedAt,
      check_suite: { head_branch: branch },
    },
    repository,
  };
}

/** A task of `projectId` closed with this pull request; answers its id. */
async function closedWithPullRequest(
  owner: Browser,
  projectId: AreaId,
  number: number,
  repo = REPOSITORY,
): Promise<string> {
  const created = await inWorkspace(owner, 'POST', '/api/tasks', { projectId, title: 'Ship the page' });
  const id = created.body.id as string;
  const pullRequest = `https://github.com/${repo}/pull/${number}`;
  expect(
    (await inWorkspace(owner, 'POST', `/api/tasks/${id}/close`, { projectId, reason: 'Done.', pullRequest })).status,
  ).toBe(200);
  return id;
}

/** A task of `projectId` closed with a commit that is not pushed; answers its id. */
async function closedUnpushed(owner: Browser, projectId: AreaId, commit: string): Promise<string> {
  const { body } = await inWorkspace(owner, 'POST', '/api/tasks', { projectId, title: 'Ship the page' });
  const id = body.id as string;
  const proof = { projectId, reason: 'Done.', commit, pushed: false };
  expect((await inWorkspace(owner, 'POST', `/api/tasks/${id}/close`, proof)).status).toBe(200);
  return id;
}

const FILER: Principal = Object.freeze({
  id: 'person:filer',
  name: 'filer',
  scopes: [SCOPES.read, SCOPES.write],
  areas: 'all',
});

/** A task of `projectId` closed with each of these pull requests, filed
 * inside the store in one call; answers their ids. Through the API, each
 * would be two signed-in requests, which on a busy CI runner take most of a
 * test's five seconds. */
async function closedWithPullRequests(projectId: AreaId, numbers: readonly number[]): Promise<string[]> {
  return runInDurableObject(store(), async (instance: TaskStore) => {
    const context = { engine: instance.tasks, principal: FILER, now: () => new Date().toISOString() };
    const ids: string[] = [];
    for (const number of numbers) {
      const pullRequest = `https://github.com/${REPOSITORY}/pull/${number}`;
      const done = { reason: 'Done.', pullRequest };
      ids.push((await createTask(context, projectId, { title: 'Ship the page', done }, undefined)).result.task.id);
    }
    return ids;
  });
}

/** The signal each of these merges sends once the receiver has checked its delivery, sent inside the store in one call. */
async function mergedInStore(merges: readonly { readonly number: number; readonly commit: string }[]): Promise<void> {
  await runInDurableObject(store(), async (instance: TaskStore) => {
    for (const { number, commit } of merges) {
      const pullRequests = [`https://github.com/${REPOSITORY}/pull/${number}`];
      const answer = await instance.deliver(
        { stage: 'merged', pullRequests, commits: [commit] },
        githubSender(workspace.id),
      );
      if ('refused' in answer) throw new Error(answer.refused);
    }
  });
}

/** A project of the test workspace that does not deploy yet, and one task closed in it with this pull request. */
async function taskWithPullRequest(
  owner: Browser,
  number: number,
  repo = REPOSITORY,
): Promise<{ projectId: AreaId; id: string }> {
  const projectId = await createProject('Site');
  return { projectId, id: await closedWithPullRequest(owner, projectId, number, repo) };
}

/** A project whose changes go live by a deploy, as an earlier deploy or its owner turned it on. */
async function deployingProject(owner: Browser): Promise<AreaId> {
  const projectId = await createProject('Site');
  expect((await inWorkspace(owner, 'PATCH', '/api/tasks/projects', { projectId, deploys: true })).status).toBe(200);
  return projectId;
}

/** A merged pull request's event that names GitHub's merge time. */
function mergedAt(id: number, number: number, mergeCommit: string, at: string) {
  const event = merged(id, number, mergeCommit);
  return { ...event, pull_request: { ...event.pull_request, merged_at: at } };
}

/** The time `ms` milliseconds before now, as GitHub writes one. */
function ago(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

async function taskOf(projectId: AreaId, id: string): Promise<Task> {
  const task = await runInDurableObject(store(), (instance: TaskStore) => instance.tasks.getTask(projectId, id));
  if (!task) throw new Error(`no task ${id}`);
  return task;
}

async function deploys(projectId: AreaId): Promise<boolean | undefined> {
  const projects = await runInDurableObject(store(), (instance: TaskStore) => instance.tasks.listAreas());
  return projects.find((project) => project.id === projectId)?.deploys;
}

describe('Connect GitHub', () => {
  it('makes the app from a manifest, stores its credentials encrypted and sends the owner on to install it', async () => {
    const owner = await ownerBrowser();
    const before = await inWorkspace(owner, 'GET', '/api/access/github');
    expect(before.body).toMatchObject({ github: { app: null, installations: [], detected: [] } });

    const { action, manifest, state } = await connect(owner);
    expect(`${action.origin}${action.pathname}`).toBe('https://github.com/settings/apps/new');
    expect(manifest).toMatchObject({
      url: ORIGIN,
      hook_attributes: { url: `${ORIGIN}/api/github/${workspace.id}`, active: true },
      redirect_url: `${ORIGIN}/api/access/github/app/created`,
      setup_url: `${ORIGIN}/tasks/settings/github`,
      public: true,
      default_permissions: {
        metadata: 'read',
        contents: 'write',
        pull_requests: 'write',
        checks: 'read',
        deployments: 'read',
      },
      default_events: ['pull_request', 'push', 'check_run', 'deployment_status'],
    });
    expect((manifest.name as string).length).toBeLessThanOrEqual(34);

    const back = await returnFromGitHub(owner, manifestCodeFor(OWNER_GITHUB_ID), state);
    expect(back.status).toBe(302);
    expect(back.headers.get('location')).toBe(
      `https://github.com/apps/${SLUG}/installations/new/permissions?target_id=${OWNER_GITHUB_ID}`,
    );
    const stored = await env.DB.prepare(
      'SELECT app_id, slug, credentials FROM access_github_apps WHERE workspace_id = ?',
    )
      .bind(workspace.id)
      .first<{ app_id: number; slug: string; credentials: string }>();
    expect(stored).toMatchObject({ app_id: 9000 + OWNER_GITHUB_ID, slug: SLUG });
    expect(stored?.credentials).not.toContain(APP_SECRET);
    expect(stored?.credentials).not.toContain('PRIVATE KEY');
    expect((await inWorkspace(owner, 'GET', '/api/access/github')).body).toMatchObject({
      github: {
        app: {
          slug: SLUG,
          url: `https://github.com/apps/${SLUG}`,
          installUrl: `https://github.com/apps/${SLUG}/installations/new`,
          accountInstallUrl: `https://github.com/apps/${SLUG}/installations/new/permissions?target_id=${OWNER_GITHUB_ID}`,
        },
        installations: [],
      },
    });
  });

  it('sends the browser back to Settings and stores nothing for a state from elsewhere or a code GitHub refuses', async () => {
    const owner = await ownerBrowser();
    await inWorkspace(owner, 'POST', '/api/access/github/app/remove', {});
    const { state } = await connect(owner);
    const other = await ownerBrowser();
    for (const [browser, code, given] of [
      [other, manifestCodeFor(OWNER_GITHUB_ID), state],
      [owner, manifestCodeFor(OWNER_GITHUB_ID), `${state}x`],
      [owner, 'not-a-manifest-code', state],
    ] as const) {
      const back = await returnFromGitHub(browser, code, given);
      expect(back.status).toBe(302);
      expect(back.headers.get('location')).toBe(`${ORIGIN}/tasks/settings/github?github=retry`);
    }
    expect((await inWorkspace(owner, 'GET', '/api/access/github')).body).toMatchObject({ github: { app: null } });
  });

  it('is for the workspace’s owners alone', async () => {
    const member = new Browser({ joinTestWorkspace: false });
    await member.signInWithGitHub(1003);
    await addMember(workspace, (await userIdOf(1003))!, 'member');
    for (const path of ['/api/access/github/app', '/api/access/github/app/remove', '/api/access/github/checks']) {
      expect(await inWorkspace(member, 'POST', path, {})).toMatchObject({ status: 403, body: { error: 'owner_only' } });
    }
  });
});

describe('the app’s deliveries', () => {
  it('reads an installation an owner made and refuses one anyone else made', async () => {
    const owner = await connected();
    const mine = newInstallation();
    const theirs = newInstallation();
    expect(await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID, 'example'))).toMatchObject({
      status: 200,
      body: { moved: [], ignored: expect.stringMatching(/example's repositories/u) },
    });
    expect(await deliver('installation', installation(theirs, 'created', 4242, 'stranger'))).toMatchObject({
      status: 403,
      body: { error: 'not_an_owner' },
    });
    expect((await inWorkspace(owner, 'GET', '/api/access/github')).body).toMatchObject({
      github: { installations: [{ installationId: mine, account: 'example', accountType: 'Organization' }] },
    });

    const { projectId, id } = await taskWithPullRequest(owner, 31);
    expect(await deliver('pull_request', merged(theirs, 31, newCommit()))).toMatchObject({
      status: 403,
      body: { error: 'unknown_installation' },
    });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('built');

    expect(await deliver('installation', installation(mine, 'deleted', OWNER_GITHUB_ID))).toMatchObject({
      status: 200,
    });
    expect(await deliver('pull_request', merged(mine, 31, newCommit()))).toMatchObject({
      status: 403,
      body: { error: 'unknown_installation' },
    });
  });

  it('moves a task to merged and then live, detecting the deploy check and turning the project on', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const { projectId, id } = await taskWithPullRequest(owner, 32);
    expect(await deploys(projectId)).toBe(false);
    const merge = newCommit();

    expect((await deliver('pull_request', merged(mine, 32, merge))).body).toEqual({ moved: [{ id, stage: 'merged' }] });
    expect((await deliver('check_run', passed(mine, 'Lint', merge))).body).toMatchObject({
      moved: [],
      ignored: 'Lint is not a deploy',
    });
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge))).body).toEqual({
      moved: [{ id, stage: 'live' }],
    });
    expect(await deploys(projectId)).toBe(true);
    expect((await inWorkspace(owner, 'GET', '/api/access/github')).body).toMatchObject({
      github: {
        detected: expect.arrayContaining([{ name: 'Workers Builds: site', on: true, seenAt: expect.any(String) }]),
      },
    });
  });

  it('counts a deploy of a commit the merge queue landed, and not a preview of it', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const { projectId, id } = await taskWithPullRequest(owner, 38);
    const merge = newCommit();
    // GitHub merged two minutes before its event reached Ntasks; the merge time is GitHub's.
    const mergedAt = new Date(Date.now() - 120_000).toISOString();
    const event = merged(mine, 38, merge);
    await deliver('pull_request', { ...event, pull_request: { ...event.pull_request, merged_at: mergedAt } });
    expect((await taskOf(projectId, id)).delivery?.mergedAt).toBe(mergedAt);
    const queue = 'gh-readonly-queue/main/pr-38-0123abc';
    const beforeMerge = new Date(Date.now() - 180_000).toISOString();
    const afterMerge = new Date(Date.now() - 60_000).toISOString();

    // GitHub names a commit's check suite for the branch first pushed with it: the queue's, for a queued merge.
    const otherQueue = passed(
      mine,
      'Workers Builds: site',
      merge,
      'gh-readonly-queue/release/pr-38-0123abc',
      afterMerge,
    );
    expect((await deliver('check_run', otherQueue)).body).toMatchObject({
      moved: [],
      ignored: expect.stringMatching(/not the default branch/u),
    });
    // A build of the queue's branch that started before the merge was a preview, which ships nothing.
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge, queue, beforeMerge))).body).toEqual({
      moved: [],
    });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
    // One that started after GitHub's merge counts, even before Ntasks heard of the merge.
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge, queue, afterMerge))).body).toEqual({
      moved: [{ id, stage: 'live' }],
    });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('live');
  });

  it('counts a queue deploy that started in the same second as the merge', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const { projectId, id } = await taskWithPullRequest(owner, 39);
    const merge = newCommit();
    // GitHub gives both times to the second. A merge queue merges only once its checks pass on the
    // queue's branch, which takes minutes, so a preview there starts well before the merge, never in its second.
    const second = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000).toISOString().replace('.000Z', 'Z');
    const event = merged(mine, 39, merge);
    await deliver('pull_request', { ...event, pull_request: { ...event.pull_request, merged_at: second } });
    const queue = 'gh-readonly-queue/main/pr-39-0123abc';
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge, queue, second))).body).toEqual({
      moved: [{ id, stage: 'live' }],
    });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('live');
  });

  it('keeps a project off once its owner turns it off, and a deploy check off once switched off', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const first = await taskWithPullRequest(owner, 33);
    const merge = newCommit();
    await deliver('pull_request', merged(mine, 33, merge));
    await deliver('check_run', passed(mine, 'Workers Builds: docs', merge));
    expect(await deploys(first.projectId)).toBe(true);

    // The owner turns the project off again: a later deploy leaves it off, and its task at merged.
    expect(
      (await inWorkspace(owner, 'PATCH', '/api/tasks/projects', { projectId: first.projectId, deploys: false })).status,
    ).toBe(200);
    const created = await inWorkspace(owner, 'POST', '/api/tasks', { projectId: first.projectId, title: 'Again' });
    const again = created.body.id as string;
    const pullRequest = `https://github.com/${REPOSITORY}/pull/34`;
    await inWorkspace(owner, 'POST', `/api/tasks/${again}/close`, {
      projectId: first.projectId,
      reason: 'Done.',
      pullRequest,
    });
    const second = newCommit();
    await deliver('pull_request', merged(mine, 34, second));
    await deliver('check_run', passed(mine, 'Workers Builds: docs', second));
    expect(await deploys(first.projectId)).toBe(false);
    expect((await taskOf(first.projectId, again)).delivery?.stage).toBe('merged');

    // A switched-off check moves nothing.
    const off = await inWorkspace(owner, 'POST', '/api/access/github/checks', {
      name: 'Workers Builds: docs',
      on: false,
    });
    expect(off.body).toMatchObject({
      github: {
        detected: expect.arrayContaining([expect.objectContaining({ name: 'Workers Builds: docs', on: false })]),
      },
    });
    const third = await taskWithPullRequest(owner, 35);
    const merge3 = newCommit();
    await deliver('pull_request', merged(mine, 35, merge3));
    expect((await deliver('check_run', passed(mine, 'Workers Builds: docs', merge3))).body).toMatchObject({
      moved: [],
      ignored: expect.stringMatching(/switched off in Settings/u),
    });
    expect((await taskOf(third.projectId, third.id)).delivery?.stage).toBe('merged');
    expect(
      await inWorkspace(owner, 'POST', '/api/access/github/checks', { name: 'Never seen', on: false }),
    ).toMatchObject({ status: 404, body: { field: 'name' } });
  });

  it('moves a merge to live once every deploy check on its commit passed, such as an app’s and its website’s', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 40);
    const merge = newCommit();
    await deliver('pull_request', merged(mine, 40, merge));
    const startedAt = ago(60_000);
    github.checkRuns.set(merge, [
      { name: 'Workers Builds: site', conclusion: 'success', startedAt, completedAt: ago(30_000) },
      { name: 'Workers Builds: app', conclusion: null, startedAt, completedAt: null },
      // A build its host skipped deploys nothing, so it holds nothing back.
      { name: 'Workers Builds: docs', conclusion: 'skipped', startedAt, completedAt: startedAt },
    ]);

    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge))).body).toMatchObject({ moved: [] });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
    // GitHub's list may not show the app's own run finished when its event comes.
    expect((await deliver('check_run', passed(mine, 'Workers Builds: app', merge))).body).toEqual({
      moved: [{ id, stage: 'live' }],
    });
  });

  it('moves every task whose commit was in a pull request when it merged, and none whose commit had left it', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await createProject('Site');
    const commits = Array.from({ length: 130 }, () => newCommit());
    const [first, last, dropped] = [
      await closedUnpushed(owner, projectId, commits[0]!),
      await closedUnpushed(owner, projectId, commits.at(-1)!),
      await closedUnpushed(owner, projectId, newCommit()),
    ];
    const pullRequest = `https://github.com/${REPOSITORY}/pull/45`;
    const opened = {
      action: 'opened',
      installation: { id: mine },
      pull_request: {
        number: 45,
        commits: commits.length + 1,
        html_url: pullRequest,
        head: { sha: commits.at(-1), repo: { full_name: REPOSITORY } },
        base: { ref: 'main' },
      },
      repository,
    };
    const merge = (number: number, count: number) => {
      const event = merged(mine, number, newCommit());
      return { ...event, pull_request: { ...event.pull_request, number, commits: count } };
    };

    // Until it merges, a push can still take a commit out of it, so only its newest commit counts and nothing is read.
    const reads = github.installationTokens.length;
    expect((await deliver('pull_request', opened)).body.moved).toEqual([{ id: last, stage: 'built' }]);
    expect(github.installationTokens).toHaveLength(reads);

    // GitHub does not answer the read at the merge: the merge still moves the task that names the pull request.
    const event = merge(45, commits.length);
    expect((await deliver('pull_request', event)).body.moved).toEqual([{ id: last, stage: 'merged' }]);
    expect((await taskOf(projectId, first)).delivery?.stage).toBe('committed');

    // The same delivery, sent again, reads the commits it merged with.
    github.pullCommits.set(`${REPOSITORY}#45`, commits);
    expect((await deliver('pull_request', event)).body.moved).toEqual([
      { id: first, stage: 'built' },
      { id: first, stage: 'merged' },
    ]);
    const mergeCommit = event.pull_request.merge_commit_sha;
    for (const id of [first, last])
      expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'merged', pullRequest, mergeCommit });
    expect((await taskOf(projectId, dropped)).delivery).toMatchObject({ stage: 'committed', pullRequest: null });

    // One commit is the one its earlier events named, so nothing is read.
    const after = github.installationTokens.length;
    await deliver('pull_request', merge(46, 1));
    expect(github.installationTokens).toHaveLength(after);
  });

  it('never moves a merge to live once a deploy check on its commit failed, whatever the others do', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 41);
    const merge = newCommit();
    const startedAt = ago(60_000);
    const completedAt = ago(30_000);
    github.checkRuns.set(merge, [
      { name: 'Workers Builds: app', conclusion: 'failure', startedAt, completedAt },
      { name: 'Workers Builds: site', conclusion: 'success', startedAt, completedAt },
    ]);
    await deliver('pull_request', mergedAt(mine, 41, merge, ago(120_000)));

    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge))).body).toMatchObject({ moved: [] });
    // Nor does the check that the merge set off, which reads the same checks.
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(github.checkReads).toContain(merge);
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
  });

  it('moves nothing while GitHub does not answer for the commit’s other deploy checks, and reads them again', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 42);
    const merge = newCommit();
    const startedAt = ago(60_000);
    const completedAt = ago(30_000);
    github.checkRuns.set(merge, [
      { name: 'Workers Builds: app', conclusion: 'success', startedAt, completedAt },
      { name: 'Workers Builds: site', conclusion: 'success', startedAt, completedAt },
    ]);
    await deliver('pull_request', mergedAt(mine, 42, merge, ago(120_000)));
    await runInDurableObject(store(), (_instance: TaskStore, state) => state.storage.deleteAlarm());
    github.checkOutages.add(merge);

    expect(await deliver('check_run', passed(mine, 'Workers Builds: site', merge))).toMatchObject({
      status: 503,
      body: { error: 'unavailable' },
    });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
    // An answer in part, with an error, leaves the other checks as unread as no answer does.
    github.checkOutages.clear();
    github.checkErrors.add(merge);
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge))).status).toBe(503);
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
    github.checkErrors.clear();
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'live', liveAt: completedAt });
  });

  it('holds a passing deploy while a later run of the same check, such as a rerun, has not passed', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 44);
    const merge = newCommit();
    await deliver('pull_request', merged(mine, 44, merge));
    const first = ago(120_000);
    github.checkRuns.set(merge, [
      { name: 'Workers Builds: site', conclusion: 'success', startedAt: first, completedAt: ago(90_000) },
      { name: 'Workers Builds: site', conclusion: null, startedAt: ago(30_000), completedAt: null },
    ]);

    // The first run's delivery comes after its rerun started.
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge, 'main', first))).body).toMatchObject(
      { moved: [] },
    );
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
  });

  it('tells the passing run from another run of its check that started in the same second, by its id', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 46);
    const merge = newCommit();
    await deliver('pull_request', merged(mine, 46, merge));
    const at = ago(60_000);
    const run = (runId: number, conclusion: 'success' | null) => ({
      id: runId,
      name: 'Workers Builds: site',
      conclusion,
      startedAt: at,
      completedAt: conclusion === null ? null : ago(30_000),
    });

    // GitHub's list shows neither run finished yet when run 7's delivery comes.
    github.checkRuns.set(merge, [run(7, null), run(8, null)]);
    const first = await deliver('check_run', passed(mine, 'Workers Builds: site', merge, 'main', at, 7));
    expect(first.body).toMatchObject({ moved: [] });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
    github.checkRuns.set(merge, [run(7, 'success'), run(8, null)]);
    const second = await deliver('check_run', passed(mine, 'Workers Builds: site', merge, 'main', at, 8));
    expect(second.body).toEqual({ moved: [{ id, stage: 'live' }] });
  });

  it('reads the commit again once the deploy its tasks waited on completes as skipped', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 45);
    const merge = newCommit();
    const startedAt = ago(60_000);
    const completedAt = ago(30_000);
    const site = { name: 'Workers Builds: site', conclusion: 'success' as const, startedAt, completedAt };
    github.checkRuns.set(merge, [
      site,
      { name: 'Workers Builds: app', conclusion: null, startedAt, completedAt: null },
    ]);
    await deliver('pull_request', mergedAt(mine, 45, merge, ago(120_000)));
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge))).body).toMatchObject({ moved: [] });
    // The check the merge set off runs while the app's deploy still runs.
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');

    github.checkRuns.set(merge, [site, { name: 'Workers Builds: app', conclusion: 'skipped', startedAt, completedAt }]);
    const run = passed(mine, 'Workers Builds: app', merge);
    expect(
      (await deliver('check_run', { ...run, check_run: { ...run.check_run, conclusion: 'skipped' } })).body,
    ).toMatchObject({ moved: [] });
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'live', liveAt: completedAt });
  });

  it('moves a pushed task to live once the deploy it waited on completes as skipped', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const commit = newCommit();
    const created = await inWorkspace(owner, 'POST', '/api/tasks', { projectId, title: 'Fix the footer' });
    const id = created.body.id as string;
    expect(
      (await inWorkspace(owner, 'POST', `/api/tasks/${id}/close`, { projectId, reason: 'Done.', commit })).status,
    ).toBe(200);
    const pushed = { id: commit, message: 'Fix the footer' };
    const push = { ref: 'refs/heads/main', after: commit, commits: [pushed], installation: { id: mine }, repository };
    expect((await deliver('push', push)).body).toMatchObject({ moved: [{ id, stage: 'merged' }] });
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ mergeCommit: commit, repository: REPOSITORY });

    // Both deploy checks start after the push: the site's passes while the app's still runs.
    const startedAt = new Date().toISOString();
    const site = { name: 'Workers Builds: site', conclusion: 'success' as const, startedAt, completedAt: startedAt };
    github.checkRuns.set(commit, [
      site,
      { name: 'Workers Builds: app', conclusion: null, startedAt, completedAt: null },
    ]);
    expect(
      (await deliver('check_run', passed(mine, 'Workers Builds: site', commit, 'main', startedAt))).body,
    ).toMatchObject({
      moved: [],
    });
    github.checkRuns.set(commit, [
      site,
      { name: 'Workers Builds: app', conclusion: 'skipped', startedAt, completedAt: startedAt },
    ]);
    const run = passed(mine, 'Workers Builds: app', commit, 'main', startedAt);
    expect(
      (await deliver('check_run', { ...run, check_run: { ...run.check_run, conclusion: 'skipped' } })).body,
    ).toMatchObject({ moved: [] });
    // The skipped check's own delivery moves nothing; the store's check reads the commit through the pushed repository.
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('live');
    expect(github.checkReads).toContain(commit);
  });

  describe('a task closed with a commit pushed before the close', () => {
    async function closedWithCommit(owner: Browser, projectId: AreaId, commit: string): Promise<string> {
      const created = await inWorkspace(owner, 'POST', '/api/tasks', { projectId, title: 'Fix the footer' });
      const id = created.body.id as string;
      const closed = await inWorkspace(owner, 'POST', `/api/tasks/${id}/close`, { projectId, reason: 'Done.', commit });
      expect(closed.status).toBe(200);
      return id;
    }
    const pushOf = (id: number, ...commits: string[]) => ({
      ref: 'refs/heads/main',
      after: commits.at(-1),
      commits: commits.map((commit) => ({ id: commit, message: 'Fix the footer' })),
      installation: { id },
      repository,
    });

    it('moves to merged at its close, with the push’s newest commit, and to live once that commit’s deploy passed', async () => {
      const owner = await connected();
      const mine = newInstallation();
      await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
      const projectId = await deployingProject(owner);
      const [mine1, newest] = [newCommit(), newCommit()];
      expect((await deliver('push', pushOf(mine, mine1, newest))).body).toMatchObject({ moved: [] });
      // The deploy of the push's newest commit passed before the task closed, so its event moved nothing either.
      const startedAt = new Date().toISOString();
      github.checkRuns.set(newest, [
        { name: 'Workers Builds: site', conclusion: 'success', startedAt, completedAt: startedAt },
      ]);
      expect(
        (await deliver('check_run', passed(mine, 'Workers Builds: site', newest, 'main', startedAt))).body,
      ).toMatchObject({ moved: [] });

      const id = await closedWithCommit(owner, projectId, mine1.slice(0, 12));
      expect((await taskOf(projectId, id)).delivery).toMatchObject({
        stage: 'merged',
        mergeCommit: newest,
        repository: REPOSITORY,
      });
      // The close sets off the check, which reads the deploy of the push's newest commit.
      expect(await runDurableObjectAlarm(store())).toBe(true);
      expect((await taskOf(projectId, id)).delivery?.stage).toBe('live');
    });

    it('moves to live through the check when another task’s write closes it', async () => {
      const owner = await connected();
      const mine = newInstallation();
      await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
      const projectId = await deployingProject(owner);
      const pushed = newCommit();
      await deliver('push', pushOf(mine, pushed));
      const startedAt = new Date().toISOString();
      github.checkRuns.set(pushed, [
        { name: 'Workers Builds: site', conclusion: 'success', startedAt, completedAt: startedAt },
      ]);
      const ids: string[] = [];
      for (const title of ['Approve the footer', 'Fix the footer']) {
        ids.push((await inWorkspace(owner, 'POST', '/api/tasks', { projectId, title })).body.id as string);
      }
      const [primary, other] = ids as [string, string];
      const [first, second] = [await taskOf(projectId, primary), await taskOf(projectId, other)];
      // The check the install set off runs first, so only the write below can set the next one.
      await runDurableObjectAlarm(store());
      expect(await runInDurableObject(store(), (_: TaskStore, state) => state.storage.getAlarm())).toBeNull();
      // The write leaves its own task open and closes the other one with the pushed commit.
      await runInDurableObject(store(), (instance: TaskStore) =>
        instance.tasks.writeTask(
          projectId,
          primary,
          {
            expectedVersion: first.version,
            comment: 'Shipped with the footer fix.',
            others: [
              {
                taskId: other,
                expectedVersion: second.version,
                close: { reason: 'Done.', resolution: 'done', commit: pushed },
              },
            ],
          },
          { name: 'Person 1001' },
        ),
      );
      expect((await taskOf(projectId, other)).delivery?.stage).toBe('merged');
      expect(await runDurableObjectAlarm(store())).toBe(true);
      expect((await taskOf(projectId, other)).delivery?.stage).toBe('live');
    });

    it('recognizes a first deploy before a close and respects a later opt-out', async () => {
      const owner = await connected();
      const mine = newInstallation();
      await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
      const projectId = await createProject('Site');
      const prepared = async () => {
        const commit = newCommit();
        await deliver('push', pushOf(mine, commit));
        const at = new Date().toISOString();
        github.checkRuns.set(commit, [
          { name: 'Workers Builds: site', conclusion: 'success', startedAt: at, completedAt: at },
        ]);
        await deliver('check_run', passed(mine, 'Workers Builds: site', commit, 'main', at));
        return { commit, id: await closedWithCommit(owner, projectId, commit) };
      };
      const first = await prepared();
      expect((await taskOf(projectId, first.id)).delivery?.stage).toBe('merged');
      expect(await runDurableObjectAlarm(store())).toBe(true);
      expect((await taskOf(projectId, first.id)).delivery?.stage).toBe('live');
      expect((await inWorkspace(owner, 'PATCH', '/api/tasks/projects', { projectId, deploys: false })).status).toBe(
        200,
      );
      const next = await prepared();
      github.checkReads.length = 0;
      expect(await runDurableObjectAlarm(store())).toBe(true);
      expect((await taskOf(projectId, next.id)).delivery?.stage).toBe('merged');
      expect(await deploys(projectId)).toBe(false);
      expect(github.checkReads).not.toContain(next.commit);
    });

    it('stays at built when no push brought its commit onto the default branch', async () => {
      const owner = await connected();
      const mine = newInstallation();
      await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
      const projectId = await deployingProject(owner);
      const branched = { ...pushOf(mine, newCommit()), ref: 'refs/heads/feature' };
      await deliver('push', branched);
      const id = await closedWithCommit(owner, projectId, branched.after!);
      expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'built', mergeCommit: null });
      const later = await closedWithCommit(owner, projectId, newCommit());
      expect((await taskOf(projectId, later)).delivery?.stage).toBe('built');
    });

    it('moves to merged at a close weeks after its push, and stays at built once the store no longer keeps the push', async () => {
      const owner = await connected();
      const mine = newInstallation();
      await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
      const projectId = await deployingProject(owner);
      const [recent, old] = [newCommit(), newCommit()];
      await deliver('push', pushOf(mine, recent));
      await deliver('push', pushOf(mine, old));
      const day = 86_400_000;
      await runInDurableObject(store(), (_: TaskStore, state) => {
        const pushedAt = (commit: string, at: string) =>
          state.storage.sql.exec('UPDATE pushed_commits SET pushed_at = ? WHERE commit_sha = ?', at, commit);
        pushedAt(recent, ago(10 * day));
        pushedAt(old, ago(29 * day));
      });

      const id = await closedWithCommit(owner, projectId, recent);
      expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'merged', mergeCommit: recent });
      const late = await closedWithCommit(owner, projectId, old);
      expect((await taskOf(projectId, late)).delivery).toMatchObject({ stage: 'built', mergeCommit: null });
    });

    it('moves to live at its close in a repository whose merges go live', async () => {
      const owner = await connected();
      const mine = newInstallation();
      await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
      const projectId = await deployingProject(owner);
      const tool = 'example/push-tool';
      const pushedTo = (...commits: string[]) => ({
        ...pushOf(mine, ...commits),
        repository: { full_name: tool, default_branch: 'main' },
      });
      const [first, second] = [newCommit(), newCommit()];
      await deliver('push', pushedTo(first));
      // Its close at merged adds the repository, which the owner then says has no deploy.
      const shown = await closedWithCommit(owner, projectId, first);
      expect((await taskOf(projectId, shown)).delivery?.stage).toBe('merged');
      const turned = await inWorkspace(owner, 'PATCH', '/api/tasks/repositories', {
        repository: tool,
        mergesLive: true,
      });
      expect(turned.body.moved).toEqual([{ id: shown, stage: 'live' }]);

      await deliver('push', pushedTo(second));
      const id = await closedWithCommit(owner, projectId, second);
      const delivery = (await taskOf(projectId, id)).delivery;
      expect(delivery).toMatchObject({ stage: 'live', mergeCommit: second, repository: tool });
      expect(delivery?.liveAt).toBe(delivery?.mergedAt);
    });
  });

  it('holds a deploy that a webhook set up by hand reports, reading its commit through the app on the repository’s account', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const secret = randomSecret();
    expect((await inWorkspace(owner, 'POST', '/api/access/github', { secret, deployChecks: [] })).status).toBe(200);
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 43);
    const merge = newCommit();
    await deliver('pull_request', merged(mine, 43, merge));
    const startedAt = ago(60_000);
    github.checkRuns.set(merge, [
      { name: 'Workers Builds: site', conclusion: 'success', startedAt, completedAt: ago(30_000) },
      { name: 'Workers Builds: app', conclusion: null, startedAt, completedAt: null },
    ]);
    // A rate limit's 403 is no answer, not a repository the installation does not reach.
    github.checkRateLimits.add(merge);
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge), secret)).status).toBe(503);
    github.checkRateLimits.clear();

    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge), secret)).body).toMatchObject({
      moved: [],
    });
    expect(github.checkReads).toContain(merge);
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
  });

  it('counts a successful deployment to production as a deploy, and one to preview as none', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const { projectId, id } = await taskWithPullRequest(owner, 36);
    const merge = newCommit();
    await deliver('pull_request', merged(mine, 36, merge));
    const deployment = (environment: string, production: boolean) => ({
      installation: { id: mine },
      deployment_status: { state: 'success' },
      deployment: { environment, sha: merge, production_environment: production },
      repository,
    });
    expect((await deliver('deployment_status', deployment('Preview', false))).body).toMatchObject({ moved: [] });
    expect((await deliver('deployment_status', deployment('web', true))).body).toEqual({
      moved: [{ id, stage: 'live' }],
    });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('live');
  });

  it('counts a production deployment to an unnamed environment, and lists no name for it', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const { projectId, id } = await taskWithPullRequest(owner, 37);
    const merge = newCommit();
    await deliver('pull_request', merged(mine, 37, merge));
    const unnamed = {
      installation: { id: mine },
      deployment_status: { state: 'success' },
      deployment: { sha: merge, production_environment: true },
      repository,
    };
    expect(await deliver('deployment_status', unnamed)).toEqual({
      status: 200,
      body: { moved: [{ id, stage: 'live' }] },
    });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('live');
    const { body } = await inWorkspace(owner, 'GET', '/api/access/github');
    expect((body.github as { detected: { name: string }[] }).detected.map((check) => check.name)).not.toContain('');
  });

  it('refuses the app’s deliveries once the owner disconnects it', async () => {
    const owner = await connected();
    expect(await deliver('ping', { zen: 'Speak like a human.', hook_id: 1 })).toMatchObject({ status: 200 });
    expect(await inWorkspace(owner, 'POST', '/api/access/github/app/remove', {})).toEqual({
      status: 200,
      body: { removed: true },
    });
    expect(await deliver('ping', { zen: 'Speak like a human.', hook_id: 1 })).toMatchObject({
      status: 401,
      body: { error: 'bad_signature' },
    });
  });
});

describe('work waiting for a merge GitHub already made', () => {
  it('records merged shortly after a close names a pull request that already merged', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID, 'example'));
    // The installation's own check: nothing of this test waits yet.
    await runDurableObjectAlarm(store());
    const merge = newCommit();
    const mergedAt = new Date(Date.now() - 300_000).toISOString();
    github.pulls.set(`${REPOSITORY}#50`, { merged: true, mergeCommit: merge, base: 'main', mergedAt });

    const { projectId, id } = await taskWithPullRequest(owner, 50);
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('built');
    expect(await runDurableObjectAlarm(store())).toBe(true);
    // Merged as GitHub merged it, five minutes before the check asked.
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'merged', mergeCommit: merge, mergedAt });
    expect(github.installationTokens).toContain(mine);
  });

  it('moves work closed before the app was installed once an owner installs it, and only work merged into main', async () => {
    const owner = await connected();
    const merged = await taskWithPullRequest(owner, 51);
    const open = await taskWithPullRequest(owner, 52);
    const elsewhere = await taskWithPullRequest(owner, 53);
    github.pulls.set(`${REPOSITORY}#51`, { merged: true, mergeCommit: newCommit(), base: 'main' });
    github.pulls.set(`${REPOSITORY}#52`, { merged: false, mergeCommit: null, base: 'main' });
    github.pulls.set(`${REPOSITORY}#53`, { merged: true, mergeCommit: newCommit(), base: 'release' });
    // The closes' check finds no installation to ask through.
    await runDurableObjectAlarm(store());
    expect((await taskOf(merged.projectId, merged.id)).delivery?.stage).toBe('built');

    await deliver('installation', installation(newInstallation(), 'created', OWNER_GITHUB_ID, 'example'));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(merged.projectId, merged.id)).delivery?.stage).toBe('merged');
    expect((await taskOf(open.projectId, open.id)).delivery?.stage).toBe('built');
    expect((await taskOf(elsewhere.projectId, elsewhere.id)).delivery?.stage).toBe('built');
  });

  it('asks only about repositories an installation of selected repositories reaches', async () => {
    const owner = await connected();
    const left = 'example/private';
    const selected = await taskWithPullRequest(owner, 60);
    const leftOut = await taskWithPullRequest(owner, 61, left);
    github.pulls.set(`${REPOSITORY}#60`, { merged: true, mergeCommit: newCommit(), base: 'main' });
    github.pulls.set(`${left}#61`, { merged: true, mergeCommit: newCommit(), base: 'main' });
    // The closes' check finds no installation to ask through.
    await runDurableObjectAlarm(store());

    const mine = newInstallation();
    github.repositories.set(mine, [REPOSITORY]);
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID, 'example'));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(selected.projectId, selected.id)).delivery?.stage).toBe('merged');
    expect((await taskOf(leftOut.projectId, leftOut.id)).delivery?.stage).toBe('built');
    expect(github.pullReads).toContain(`${REPOSITORY}#60`);
    expect(github.pullReads).not.toContain(`${left}#61`);
  });

  it('lists the selected repositories of an installation across pages', async () => {
    const owner = await connected();
    const outside = 'example/elsewhere';
    const listed = await taskWithPullRequest(owner, 70);
    const notListed = await taskWithPullRequest(owner, 71, outside);
    github.pulls.set(`${REPOSITORY}#70`, { merged: true, mergeCommit: newCommit(), base: 'main' });
    github.pulls.set(`${outside}#71`, { merged: true, mergeCommit: newCommit(), base: 'main' });
    await runDurableObjectAlarm(store());

    // 150 selected repositories, the task's on the second page of 100.
    const mine = newInstallation();
    github.repositories.set(mine, [...Array.from({ length: 149 }, (_, i) => `example/repo-${i}`), REPOSITORY]);
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID, 'example'));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(listed.projectId, listed.id)).delivery?.stage).toBe('merged');
    expect((await taskOf(notListed.projectId, notListed.id)).delivery?.stage).toBe('built');
    expect(github.pullReads).not.toContain(`${outside}#71`);
  });

  /** A task an agent holds in progress for each number, its work naming that pull request and a branch, filed inside the store. */
  async function heldNaming(
    projectId: AreaId,
    numbers: readonly number[],
    labels: string[] = [],
    acceptance = '',
  ): Promise<string[]> {
    const builder = { name: 'agent:Builder' };
    return runInDurableObject(store(), async (instance: TaskStore) => {
      const ids: string[] = [];
      for (const number of numbers) {
        const { task } = await instance.tasks.createTask(
          projectId,
          { title: 'Build it', claim: true, labels, acceptance },
          builder,
        );
        const work = { pr: `https://github.com/${REPOSITORY}/pull/${number}`, branch: `claude/build-${number}` };
        await instance.tasks.writeTask(projectId, task.id, { expectedVersion: task.version, set: { work } }, builder);
        ids.push(task.id);
      }
      return ids;
    });
  }

  it('closes work in progress whose pull request merged before the app was installed, as its merge event would', async () => {
    await connected();
    const projectId = await createProject('Site');
    const [finished = '', open = ''] = await heldNaming(projectId, [54, 55]);
    const [kept = ''] = await heldNaming(projectId, [56], ['keep-open']);
    const merge = newCommit();
    github.pulls.set(`${REPOSITORY}#54`, { merged: true, mergeCommit: merge, base: 'main' });
    github.pulls.set(`${REPOSITORY}#55`, { merged: false, mergeCommit: null, base: 'main' });
    github.pulls.set(`${REPOSITORY}#56`, { merged: true, mergeCommit: newCommit(), base: 'main' });

    await deliver('installation', installation(newInstallation(), 'created', OWNER_GITHUB_ID, 'example'));
    expect(await runDurableObjectAlarm(store())).toBe(true);

    const pullRequest = `https://github.com/${REPOSITORY}/pull/54`;
    expect(await taskOf(projectId, finished)).toMatchObject({
      status: 'closed',
      close: { resolution: 'done', by: 'service:GitHub' },
      work: {},
      delivery: { stage: 'merged', pullRequest, commit: merge, mergeCommit: merge },
    });
    const [comment] = await runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.listComments(projectId, finished),
    );
    expect(comment).toMatchObject({ author: 'service:GitHub', text: expect.stringContaining('claude/build-54') });
    expect((await taskOf(projectId, open)).status).toBe('in_progress');
    // Labelled keep-open, as with a merge event: its holder closes it.
    expect((await taskOf(projectId, kept)).status).toBe('in_progress');
  });

  it('recovers missed production deploys while acceptance holds a task open and after a late close', async () => {
    const owner = await connected();
    const projectId = await deployingProject(owner);
    const mine = newInstallation();
    const mergeTime = ago(25 * 60 * 60_000);
    const deployedAt = ago(30_000);
    const numbers = [57, 58, 59, 60];
    const ids = await heldNaming(projectId, numbers, [], '- [ ] Verify on a phone.');
    const commits = numbers.map(() => newCommit());
    for (const [index, number] of numbers.entries()) {
      github.pulls.set(`${REPOSITORY}#${number}`, {
        merged: true,
        mergeCommit: commits[index]!,
        base: 'main',
        mergedAt: index === 3 ? ago(26 * 60 * 60_000) : mergeTime,
      });
    }
    github.checkRuns.set(commits[1]!, [
      {
        name: 'Workers Builds: site',
        conclusion: 'success',
        branch: 'preview',
        startedAt: ago(60_000),
        completedAt: deployedAt,
      },
    ]);
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID, 'example'));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, ids[0]!)).status).toBe('in_progress');
    expect(github.checkReads).toContain(commits[1]);
    const comments = (id: string) =>
      runInDurableObject(store(), (instance: TaskStore) => instance.tasks.listComments(projectId, id));
    expect(await comments(ids[1]!)).toHaveLength(1);
    await deliver('deployment_status', {
      installation: { id: mine },
      repository,
      deployment_status: { state: 'success', created_at: deployedAt },
      deployment: { environment: 'Production', sha: commits[0] },
    });
    const production = {
      id: 58,
      environment: 'Production',
      production: true,
      createdAt: ago(60_000),
      finishedAt: deployedAt,
      state: 'SUCCESS' as const,
    };
    github.deployments.set(commits[1]!, [production]);

    const closeAfterVerification = (id: string) =>
      runInDurableObject(store(), (instance: TaskStore) =>
        closeTask(
          {
            engine: instance.tasks,
            principal: {
              id: 'agent:Builder',
              name: 'agent:Builder',
              areas: 'all',
              scopes: [SCOPES.read, SCOPES.write],
            },
            now: () => new Date().toISOString(),
          },
          projectId,
          id,
          {
            reason: 'Verified on a phone.',
            checks: [{ criterion: 'Verify on a phone.', evidence: 'Checked at 390px.' }],
          },
          undefined,
        ),
      );
    await closeAfterVerification(ids[2]!);
    expect((await taskOf(projectId, ids[2]!)).delivery?.stage).toBe('merged');
    // The host built only the later commit. Its task still needs acceptance.
    github.histories.set(commits[0]!, [commits[3]!]);
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(await comments(ids[3]!)).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('deployed while') })]),
    );
    expect((await taskOf(projectId, ids[1]!)).status).toBe('in_progress');
    expect(await comments(ids[1]!)).toEqual(
      expect.arrayContaining([expect.objectContaining({ text: expect.stringContaining('deployed while') })]),
    );
    // The first check after a late close found no production deploy. Its webhook never arrived.
    expect((await taskOf(projectId, ids[2]!)).delivery?.stage).toBe('merged');
    github.deployments.set(commits[2]!, [{ ...production, id: 59 }]);
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, ids[2]!)).delivery).toMatchObject({ stage: 'live', liveAt: deployedAt });

    await closeAfterVerification(ids[3]!);
    expect((await taskOf(projectId, ids[3]!)).delivery?.stage).toBe('live');
    await closeAfterVerification(ids[0]!);
    await closeAfterVerification(ids[1]!);
    expect((await taskOf(projectId, ids[0]!)).delivery).toMatchObject({
      stage: 'live',
      mergeCommit: commits[0],
      mergedAt: mergeTime,
    });
    expect((await taskOf(projectId, ids[1]!)).delivery).toMatchObject({
      stage: 'live',
      mergeCommit: commits[1],
      mergedAt: mergeTime,
      liveAt: deployedAt,
    });
  });

  it('asks GitHub at most 45 times when more work in progress names a pull request than one check reads', async () => {
    await connected();
    const projectId = await createProject('Site');
    await heldNaming(
      projectId,
      Array.from({ length: 50 }, (_, index) => 300 + index),
    );
    await deliver('installation', installation(newInstallation(), 'created', OWNER_GITHUB_ID, 'example'));
    github.apiRequests.length = 0;

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(github.apiRequests.length).toBeLessThanOrEqual(45);
    // Newest first: the last task filed is the first asked about.
    expect(github.pullReads).toContain(`${REPOSITORY}#349`);
  });

  it('never asks about work in progress that no merge closes, which would take the check from older work', async () => {
    await connected();
    const projectId = await createProject('Site');
    const [older = ''] = await heldNaming(projectId, [398]);
    const numbers = Array.from({ length: 45 }, (_, index) => 400 + index);
    await heldNaming(projectId, numbers, ['keep-open']);
    for (const number of [398, ...numbers])
      github.pulls.set(`${REPOSITORY}#${number}`, { merged: true, mergeCommit: newCommit(), base: 'main' });

    await deliver('installation', installation(newInstallation(), 'created', OWNER_GITHUB_ID, 'example'));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, older)).status).toBe('closed');
    expect(github.pullReads.filter((read) => numbers.some((number) => read === `${REPOSITORY}#${number}`))).toEqual([]);
  });
});

describe('merged work a deploy shipped that no delivery named', () => {
  it('counts a production deployment status that arrived before the merge and skips previews', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const before = ago(120_000);
    const completedAt = ago(30_000);
    for (const [number, environment, production] of [
      [200, 'Preview', false],
      [201, 'Production', true],
      [202, 'Web', true],
    ] as const) {
      const id = await closedWithPullRequest(owner, projectId, number);
      const commit = newCommit();
      if (environment !== 'Web')
        expect(
          (
            await deliver('deployment_status', {
              installation: { id: mine },
              repository,
              deployment_status: { state: 'success' },
              deployment: { environment, sha: commit },
            })
          ).body,
        ).toMatchObject({ moved: [] });
      github.deployments.set(commit, [
        { id: number, environment, production, createdAt: ago(60_000), finishedAt: completedAt, state: 'SUCCESS' },
      ]);
      await deliver('pull_request', mergedAt(mine, number, commit, before));
      expect(await runDurableObjectAlarm(store())).toBe(true);
      expect((await taskOf(projectId, id)).delivery).toMatchObject(
        production ? { stage: 'live', liveAt: completedAt } : { stage: 'merged' },
      );
    }
  });
  it('moves both merges to live when the host built only the second', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await createProject('Site');
    const first = await closedWithPullRequest(owner, projectId, 80);
    const second = await closedWithPullRequest(owner, projectId, 81);
    const a = newCommit();
    const b = newCommit();
    github.histories.set(b, [a]);
    await deliver('pull_request', merged(mine, 80, a));
    await deliver('pull_request', merged(mine, 81, b));

    // The deploy names only the commit it built.
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', b))).body).toEqual({
      moved: [{ id: second, stage: 'live' }],
    });
    expect((await taskOf(projectId, first)).delivery?.stage).toBe('merged');
    // The store's check finds the first merge in the deployed commit's history.
    expect(await runDurableObjectAlarm(store())).toBe(true);
    const shipped = (await taskOf(projectId, second)).delivery;
    expect((await taskOf(projectId, first)).delivery).toMatchObject({ stage: 'live', liveAt: shipped?.liveAt });
    expect(github.apiRequests).toContain(`GET /repos/${REPOSITORY}/compare/${b}...${a}`);
  });

  it('moves a merge to live by the deploy of the newest commit its push landed, which no task names', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 84);
    const [own, newest] = [newCommit(), newCommit()];
    await deliver('pull_request', mergedAt(mine, 84, own, ago(120_000)));
    await deliver('push', {
      installation: { id: mine },
      repository,
      ref: 'refs/heads/main',
      after: newest,
      commits: [own, newest].map((commit) => ({ id: commit, message: 'Change it' })),
    });
    const completedAt = ago(30_000);
    github.checkRuns.set(newest, [
      { name: 'Workers Builds: site', conclusion: 'success', startedAt: ago(60_000), completedAt },
    ]);

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({
      stage: 'live',
      mergeCommit: own,
      liveAt: completedAt,
    });
  });

  it('leaves at merged a merge that is not in the deployed commit’s history', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await createProject('Site');
    const elsewhere = await closedWithPullRequest(owner, projectId, 82);
    const deployed = await closedWithPullRequest(owner, projectId, 83);
    const c = newCommit();
    const b = newCommit();
    await deliver('pull_request', merged(mine, 82, c));
    await deliver('pull_request', merged(mine, 83, b));
    await deliver('check_run', passed(mine, 'Workers Builds: site', b));

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, deployed)).delivery?.stage).toBe('live');
    expect((await taskOf(projectId, elsewhere)).delivery?.stage).toBe('merged');
    // Its own merge commit has no deploy check either.
    expect(github.apiRequests).toContain(`GET /repos/${REPOSITORY}/compare/${b}...${c}`);
    expect(github.checkReads).toContain(c);
  });

  it('moves a task to live when its deploy was reported before its merge', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 84);
    const merge = newCommit();
    const startedAt = ago(90_000);
    const completedAt = ago(60_000);

    // No task names the deploy's commit until the merge event records it.
    expect((await deliver('check_run', passed(mine, 'Workers Builds: site', merge, 'main', startedAt))).body).toEqual({
      moved: [],
    });
    github.checkRuns.set(merge, [
      { name: 'Lint', conclusion: 'success', startedAt, completedAt },
      { name: 'Workers Builds: site', conclusion: 'success', startedAt, completedAt },
    ]);
    expect((await deliver('pull_request', mergedAt(mine, 84, merge, ago(120_000)))).body).toEqual({
      moved: [{ id, stage: 'merged' }],
    });
    expect(await runDurableObjectAlarm(store())).toBe(true);
    // Live when the deploy completed.
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'live', liveAt: completedAt });
  });

  it('leaves at merged a task whose only deploy check started before its merge', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 85);
    const merge = newCommit();
    // A preview of the merge queue's branch, before the merge, and a check that is not a deploy, after it.
    github.checkRuns.set(merge, [
      {
        name: 'Workers Builds: site',
        conclusion: 'success',
        startedAt: ago(180_000),
        completedAt: ago(150_000),
        branch: `gh-readonly-queue/main/pr-85-${merge}`,
      },
      { name: 'Lint', conclusion: 'success', startedAt: ago(60_000), completedAt: ago(30_000) },
    ]);
    await deliver('pull_request', mergedAt(mine, 85, merge, ago(120_000)));

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
    expect(github.checkReads).toContain(merge);
  });

  it('counts a deploy check on the merge queue’s branch after the merge, and not one on another branch', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const queued = await closedWithPullRequest(owner, projectId, 86);
    const previewed = await closedWithPullRequest(owner, projectId, 87);
    const landed = newCommit();
    const branched = newCommit();
    const deploy = { name: 'Workers Builds: site', conclusion: 'success' as const };
    const completedAt = ago(30_000);
    github.checkRuns.set(landed, [
      { ...deploy, startedAt: ago(60_000), completedAt, branch: `gh-readonly-queue/main/pr-86-${landed}` },
    ]);
    // A preview build of a branch pushed at the merge commit, which a delivery of it would not count either.
    github.checkRuns.set(branched, [{ ...deploy, startedAt: ago(60_000), completedAt, branch: 'preview' }]);
    await deliver('pull_request', mergedAt(mine, 86, landed, ago(120_000)));
    await deliver('pull_request', mergedAt(mine, 87, branched, ago(110_000)));

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, queued)).delivery).toMatchObject({ stage: 'live', liveAt: completedAt });
    expect((await taskOf(projectId, previewed)).delivery?.stage).toBe('merged');
    expect(github.checkReads).toEqual(expect.arrayContaining([landed, branched]));
  });

  it('counts a merge queue deploy once GitHub deleted its branch, for a task closed after it, and not one before the merge', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    await runDurableObjectAlarm(store());
    const projectId = await deployingProject(owner);
    const [landed, previewed] = [newCommit(), newCommit()];
    const mergeTime = ago(600_000);
    for (const [number, commit] of [
      [91, landed],
      [92, previewed],
    ] as const) {
      github.pulls.set(`${REPOSITORY}#${number}`, {
        merged: true,
        mergeCommit: commit,
        base: 'main',
        mergedAt: mergeTime,
      });
    }
    // GitHub names no branch for a suite once it deletes the queue's branch, after the commit lands.
    const deploy = { name: 'Workers Builds: site', conclusion: 'success' as const, branch: null };
    const completedAt = ago(540_000);
    github.checkRuns.set(landed, [{ ...deploy, startedAt: ago(590_000), completedAt }]);
    github.checkRuns.set(previewed, [{ ...deploy, startedAt: ago(660_000), completedAt: ago(630_000) }]);
    const shipped = await closedWithPullRequest(owner, projectId, 91);
    const early = await closedWithPullRequest(owner, projectId, 92);

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, shipped)).delivery).toMatchObject({ stage: 'live', liveAt: completedAt });
    expect((await taskOf(projectId, early)).delivery?.stage).toBe('merged');
  });

  it('moves to live a task an agent reported merged by its pull request before GitHub’s word', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    await runDurableObjectAlarm(store());
    const projectId = await deployingProject(owner);
    const merge = newCommit();
    const mergeTime = ago(120_000);
    const completedAt = ago(60_000);
    github.pulls.set(`${REPOSITORY}#93`, { merged: true, mergeCommit: merge, base: 'main', mergedAt: mergeTime });
    github.checkRuns.set(merge, [
      { name: 'Workers Builds: site', conclusion: 'success', startedAt: ago(100_000), completedAt, branch: null },
    ]);
    const id = await closedWithPullRequest(owner, projectId, 93);
    // Sent before the check the close set off asks GitHub, it names no merge commit.
    const reported = await inWorkspace(owner, 'POST', '/api/delivery', {
      repository: REPOSITORY,
      stage: 'merged',
      pullRequests: [93],
    });
    expect(reported.body).toMatchObject({ moved: [{ id, stage: 'merged' }] });
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'merged', mergeCommit: null });

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({
      stage: 'live',
      mergeCommit: merge,
      mergedAt: mergeTime,
      liveAt: completedAt,
    });
  });

  it('keeps requests for a merged task’s deploy when open pull requests could take them all', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    // More tasks waiting on open pull requests than one check reads.
    await closedWithPullRequests(
      projectId,
      Array.from({ length: 45 }, (_, index) => 150 + index),
    );
    const id = await closedWithPullRequest(owner, projectId, 200);
    const merge = newCommit();
    const completedAt = ago(30_000);
    github.checkRuns.set(merge, [
      { name: 'Workers Builds: site', conclusion: 'success', startedAt: ago(60_000), completedAt },
    ]);
    await deliver('pull_request', mergedAt(mine, 200, merge, ago(120_000)));
    github.apiRequests.length = 0;

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'live', liveAt: completedAt });
    expect(github.apiRequests.length).toBeLessThanOrEqual(45);
  });

  it('runs the check again when GitHub fails to answer for a merged task’s deploy', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const id = await closedWithPullRequest(owner, projectId, 88);
    const merge = newCommit();
    const completedAt = ago(30_000);
    github.checkRuns.set(merge, [
      { name: 'Workers Builds: site', conclusion: 'success', startedAt: ago(60_000), completedAt },
    ]);
    github.checkOutages.add(merge);
    await deliver('pull_request', mergedAt(mine, 88, merge, ago(120_000)));

    // Longer than the platform's six reruns of a throwing alarm: each check sets the next one itself.
    const waits: number[] = [];
    for (let check = 0; check < 8; check += 1) {
      expect(await runDurableObjectAlarm(store())).toBe(true);
      const next = await runInDurableObject(store(), (_: TaskStore, state) => state.storage.getAlarm());
      expect(next).not.toBeNull();
      waits.push(Math.round((next! - Date.now()) / 60_000));
    }
    expect(waits).toEqual([1, 5, 15, 60, 60, 60, 60, 60]);
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');

    // With no other event, the next check reads the deploy once GitHub answers, and sets no further one.
    github.checkOutages.clear();
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'live', liveAt: completedAt });
    expect(await runInDurableObject(store(), (_: TaskStore, state) => state.storage.getAlarm())).toBeNull();
  });

  it('starts its retries from the first delay again after a check GitHub answered', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const check: StandInCheckRun = {
      name: 'Workers Builds: site',
      conclusion: 'success',
      startedAt: ago(60_000),
      completedAt: ago(30_000),
    };
    const nextWait = async () => {
      const next = await runInDurableObject(store(), (_: TaskStore, state) => state.storage.getAlarm());
      return next === null ? null : Math.round((next - Date.now()) / 60_000);
    };
    const first = newCommit();
    github.checkRuns.set(first, [check]);
    github.checkOutages.add(first);
    await closedWithPullRequest(owner, projectId, 89);
    await deliver('pull_request', mergedAt(mine, 89, first, ago(120_000)));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(await nextWait()).toBe(5);
    github.checkOutages.clear();
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(await nextWait()).toBeNull();

    const second = newCommit();
    github.checkRuns.set(second, [check]);
    github.checkOutages.add(second);
    await closedWithPullRequest(owner, projectId, 90);
    await deliver('pull_request', mergedAt(mine, 90, second, ago(60_000)));
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(await nextWait()).toBe(1);
  });

  it('asks GitHub at most 45 times in one check', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    // Each merge takes two requests: whether the later live merge has it, then its own check runs.
    const numbers = Array.from({ length: 24 }, (_, index) => 100 + index);
    const waiting = await closedWithPullRequests(projectId, numbers);
    await mergedInStore(numbers.map((number) => ({ number, commit: newCommit() })));
    await closedWithPullRequest(owner, projectId, 124);
    const last = newCommit();
    await deliver('pull_request', merged(mine, 124, last));
    await deliver('check_run', passed(mine, 'Workers Builds: site', last));
    github.apiRequests.length = 0;

    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(github.apiRequests.length).toBeLessThanOrEqual(45);
    for (const id of waiting) expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(await runInDurableObject(store(), (_: TaskStore, state) => state.storage.getAlarm())).toBeNull();
  });

  it('continues through consecutive alarms until every passing deploy is recorded', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const numbers = Array.from({ length: 48 }, (_, index) => 400 + index);
    const ids = await closedWithPullRequests(projectId, numbers);
    const merges = numbers.map((number) => ({ number, commit: newCommit() }));
    await mergedInStore(merges);
    const at = new Date().toISOString();
    for (const { commit } of merges)
      github.checkRuns.set(commit, [
        { name: 'Workers Builds: site', conclusion: 'success', startedAt: at, completedAt: at },
      ]);
    for (let count = 0; count < 3; count += 1) {
      github.apiRequests.length = 0;
      expect(await runDurableObjectAlarm(store())).toBe(true);
      expect(github.apiRequests.length).toBeLessThanOrEqual(45);
      if (count === 0) {
        const commit = newCommit();
        ids.push(...(await closedWithPullRequests(projectId, [499])));
        await mergedInStore([{ number: 499, commit }]);
        const startedAt = new Date().toISOString();
        github.checkRuns.set(commit, [
          { name: 'Workers Builds: site', conclusion: 'success', startedAt, completedAt: startedAt },
        ]);
      }
    }
    expect(await runInDurableObject(store(), (_: TaskStore, state) => state.storage.getAlarm())).toBeNull();
    const delivered = await runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.getTasks(projectId, ids),
    );
    expect(delivered).toHaveLength(ids.length);
    expect(delivered.every((task) => task.delivery?.stage === 'live')).toBe(true);
  });

  it('backs off a budget-limited continuation after a production lookup is rate limited', async () => {
    const owner = await connected();
    const mine = newInstallation();
    await deliver('installation', installation(mine, 'created', OWNER_GITHUB_ID));
    const projectId = await deployingProject(owner);
    const numbers = Array.from({ length: 48 }, (_, index) => 500 + index);
    await closedWithPullRequests(projectId, numbers);
    await mergedInStore(numbers.map((number) => ({ number, commit: newCommit() })));
    const newest = newCommit();
    const id = await closedWithPullRequest(owner, projectId, 599);
    await deliver('pull_request', merged(mine, 599, newest));
    const startedAt = new Date().toISOString();
    github.deployments.set(newest, [
      { id: 599, environment: 'Web', production: true, createdAt: startedAt, finishedAt: startedAt, state: 'SUCCESS' },
    ]);
    github.deploymentRefusals.set(newest, { 'x-ratelimit-remaining': '0' });
    const before = Date.now();
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(await taskOf(projectId, id)).toMatchObject({ delivery: { stage: 'merged' } });
    const next = await runInDurableObject(store(), (_: TaskStore, state) => state.storage.getAlarm());
    expect(next).toBeGreaterThanOrEqual(before + 60_000);

    github.apiRequests.length = 0;
    expect(await runDurableObjectAlarm(store())).toBe(true);
    expect(github.apiRequests).toEqual([]);
    expect(await runInDurableObject(store(), (_: TaskStore, state) => state.storage.getAlarm())).toBe(next);
  });
});

describe('an answer to an approval that gates a pull request', () => {
  const WAITING: Principal = Object.freeze({
    id: 'agent:waiting',
    name: 'agent:waiting',
    scopes: [SCOPES.read, SCOPES.write],
    areas: 'all',
    person: 'Person 1001',
  });

  /** The owner, with the app installed on the repository's account. */
  async function installed(): Promise<{ owner: Browser; installation: number }> {
    const owner = await connected();
    const id = newInstallation();
    await deliver('installation', installation(id, 'created', OWNER_GITHUB_ID));
    return { owner, installation: id };
  }

  /** A task of a new project waiting on an approval that gates pull request `number` of the repository, or none. */
  async function approvalFor(number: number | null): Promise<{ projectId: AreaId; gate: string }> {
    const projectId = await createProject('Site');
    return runInDurableObject(store(), async (instance: TaskStore) => {
      const context = { engine: instance.tasks, principal: WAITING, now: () => new Date().toISOString() };
      const task = (await createTask(context, projectId, { title: 'Ship the migration' }, undefined)).result.task;
      const pullRequest = number === null ? {} : { pullRequest: `https://github.com/${REPOSITORY}/pull/${number}` };
      const request = { title: 'Approve merging the migration', reason: 'You: press Approve.', ...pullRequest };
      const { gate } = await requestApproval(context, projectId, task.id, request);
      return { projectId, gate: gate.id };
    });
  }

  /** The owner's answer, relayed by the waiting agent through reconcile_task. */
  async function relay(projectId: AreaId, gate: string, action: 'approved' | 'declined' | 'owner_performed') {
    const answer = await runInDurableObject(store(), async (instance: TaskStore) => {
      const current = await instance.tasks.getTask(projectId, gate);
      const args = {
        task: gate,
        action,
        proposal_version: await proposalVersionOf(current!),
        quote: 'Go ahead.',
        source: 'test:conversation',
      };
      return instance.callTool('reconcile_task', args, WAITING, workspace);
    });
    expect(answer.ok).toBe(true);
  }

  /** The approval's comments by service:GitHub: what GitHub did. */
  async function recorded(projectId: AreaId, gate: string): Promise<string[]> {
    const comments = await runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.listComments(projectId, gate),
    );
    return comments.filter((comment) => comment.author === 'service:GitHub').map((comment) => comment.text);
  }

  it('turns on auto-merge when a person approves, and posts one comment naming them and the approval', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#51`, {});
    const { projectId, gate } = await approvalFor(51);
    expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId })).status).toBe(200);

    expect(github.autoMerges).toEqual([{ pull: `${REPOSITORY}#51`, method: 'SQUASH' }]);
    expect(github.merges).toEqual([]);
    expect(github.comments).toHaveLength(1);
    const [posted] = github.comments;
    const approver = (await taskOf(projectId, gate)).close?.by ?? '';
    expect(posted?.pull).toBe(`${REPOSITORY}#51`);
    expect(posted?.body).toContain(`[${gate}](${ORIGIN}/tasks/${gate}?workspace=${workspace.id})`);
    expect(posted?.body).toContain(approver);
    expect(await recorded(projectId, gate)).toHaveLength(1);
  });

  it('merges at once a pull request GitHub can merge already, and leaves a merge queue to choose its own method', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#52`, { mergeStateStatus: 'CLEAN' });
    github.mergeables.set(`${REPOSITORY}#53`, { mergeStateStatus: 'CLEAN', mergeQueue: true });
    for (const number of [52, 53]) {
      const { projectId, gate } = await approvalFor(number);
      expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId })).status).toBe(200);
    }
    expect(github.merges).toEqual([{ pull: `${REPOSITORY}#52`, method: 'SQUASH' }]);
    expect(github.autoMerges).toEqual([{ pull: `${REPOSITORY}#53`, method: null }]);
    expect(github.comments.map((comment) => comment.pull)).toEqual([`${REPOSITORY}#52`, `${REPOSITORY}#53`]);
  });

  it.each([
    ['a relayed approval', 'approved'],
    ['a relayed decline', 'declined'],
    ['a relayed report that the owner did it', 'owner_performed'],
  ] as const)(
    'posts %s on the pull request, naming the owner and the agent, and turns on no auto-merge',
    async (_, action) => {
      await installed();
      github.mergeables.set(`${REPOSITORY}#54`, {});
      const { projectId, gate } = await approvalFor(54);
      await relay(projectId, gate, action);

      expect(github.autoMerges).toEqual([]);
      expect(github.merges).toEqual([]);
      expect(github.comments).toHaveLength(1);
      expect(github.comments[0]?.body).toContain(WAITING.person);
      expect(github.comments[0]?.body).toContain(WAITING.name);
      expect(github.comments[0]?.body).toContain(gate);
      expect(await recorded(projectId, gate)).toHaveLength(1);
    },
  );

  it('posts a person’s report that they did it themselves, and turns on no auto-merge', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#55`, {});
    const { projectId, gate } = await approvalFor(55);
    expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/performed`, { projectId })).status).toBe(200);

    expect(github.autoMerges).toEqual([]);
    expect(github.comments.map((comment) => comment.pull)).toEqual([`${REPOSITORY}#55`]);
  });

  it('records on the approval that GitHub refused for lack of permission, with the links that give it', async () => {
    const { owner, installation: id } = await installed();
    github.mergeables.set(`${REPOSITORY}#56`, {});
    github.readOnly = true;
    const { projectId, gate } = await approvalFor(56);
    expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId })).status).toBe(200);

    expect(github.autoMerges).toEqual([]);
    expect(github.comments).toEqual([]);
    const [record = ''] = await recorded(projectId, gate);
    expect(record).toContain(`https://github.com/settings/apps/${SLUG}/permissions`);
    expect(record).toContain(`https://github.com/organizations/example/settings/installations/${id}`);
    // The approval stands whatever GitHub refused.
    expect((await taskOf(projectId, gate)).close?.resolution).toBe('done');
  });

  it('posts an approval’s title and its people as plain words, linking and mentioning nothing', async () => {
    const { projectId, gate: id } = await approvalFor(57);
    const gate = { ...(await taskOf(projectId, id)), title: 'Merge [this](https://x.example) @team' };
    const comment = pullRequestComment(
      gate,
      {
        pullRequest: `https://github.com/${REPOSITORY}/pull/57`,
        answer: 'declined',
        by: '@owner',
        relayedBy: null,
      },
      null,
      ORIGIN,
      workspace.id,
    );
    expect(comment).not.toContain('[this](https://x.example)');
    expect(comment).not.toMatch(/@(team|owner)/u);
    expect(comment).toContain(`[${gate.id}](${ORIGIN}/tasks/${gate.id}?workspace=${workspace.id})`);
  });

  it('counts a change whose answer broke off after its status as unconfirmed, not as made', async () => {
    github.mergeables.set(`${REPOSITORY}#58`, {});
    github.mergeables.set(`${REPOSITORY}#59`, { mergeStateStatus: 'CLEAN' });
    github.changeAnswersBreak = true;
    expect(await turnOnAutoMerge('installation-token-1', REPOSITORY, 58, () => true)).toBe(UNCONFIRMED);
    expect(await turnOnAutoMerge('installation-token-1', REPOSITORY, 59, () => true)).toBe(UNCONFIRMED);
    // GitHub made both changes; only their answers were lost.
    expect(github.autoMerges.map((entry) => entry.pull)).toEqual([`${REPOSITORY}#58`]);
    expect(github.merges.map((entry) => entry.pull)).toEqual([`${REPOSITORY}#59`]);
  });

  /** Runs the store's alarm as `minutes` from now. */
  async function alarmAfter(minutes: number): Promise<void> {
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + minutes * 60_000);
    try {
      expect(await runDurableObjectAlarm(store())).toBe(true);
    } finally {
      clock.mockRestore();
    }
  }

  it('posts one comment without merging a later revision after a store restart', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#60`, {});
    const { projectId, gate } = await approvalFor(60);
    const stop = await runInDurableObject(store(), (_: TaskStore, state) => () => state.abort('restart'));
    github.beforeAnswer = () => {
      stop();
      return new Response(null, { status: 502 });
    };
    await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId }).catch(() => undefined);
    github.beforeAnswer = null;
    expect((await taskOf(projectId, gate)).close?.resolution).toBe('done');
    expect([github.autoMerges, github.comments, await recorded(projectId, gate)]).toEqual([[], [], []]);

    github.mergeables.set(`${REPOSITORY}#60`, { head: 'b'.repeat(40), mergeStateStatus: 'CLEAN' });
    await alarmAfter(2);
    await alarmAfter(3);
    expect([github.autoMerges, github.merges]).toEqual([[], []]);
    expect(github.comments[0]?.body).toContain('could not confirm');
    expect(github.comments.map((comment) => comment.pull)).toEqual([`${REPOSITORY}#60`]);
    expect(await recorded(projectId, gate)).toHaveLength(1);
  });

  it('repeats no change GitHub made when its answers were lost', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#61`, {});
    const { projectId, gate } = await approvalFor(61);
    github.changeAnswersLost = true;
    expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId })).status).toBe(200);
    // Auto-merge is on, which Ntasks does not know yet, so the comment that would say so waits.
    expect([github.autoMerges.length, github.comments.length]).toEqual([1, 0]);
    await alarmAfter(2);
    expect([github.autoMerges.length, github.comments.length]).toEqual([1, 1]);

    github.changeAnswersLost = false;
    await alarmAfter(10);
    expect([github.autoMerges.length, github.comments.length]).toEqual([1, 1]);
    expect(github.comments[0]?.body).toContain('Auto-merge is on for this pull request.');
    const [waiting, done, ...more] = await recorded(projectId, gate);
    expect(waiting).toContain('Ntasks tries again');
    expect(done).toContain(`Posted this answer on ${REPOSITORY}#61.`);
    expect(more).toEqual([]);
  });

  it('respects a maintainer switching auto-merge off after GitHub lost the reply', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#64`, {});
    const { projectId, gate } = await approvalFor(64);
    github.changeAnswersLost = true;
    expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId })).status).toBe(200);
    expect(github.autoMerges).toHaveLength(1);
    github.autoMerges.length = 0;
    github.changeAnswersLost = false;
    await alarmAfter(2);
    expect([github.autoMerges, github.merges]).toEqual([[], []]);
    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]?.body).toContain('could not confirm');
  });

  it('stops before any new GitHub action after one day, even if GitHub recovers', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#62`, { mergeStateStatus: 'CLEAN' });
    const { projectId, gate } = await approvalFor(62);
    github.beforeAnswer = () => new Response(null, { status: 502 });
    expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId })).status).toBe(200);
    await alarmAfter(23 * 60);
    expect(await recorded(projectId, gate)).toHaveLength(1);
    github.beforeAnswer = null;
    await alarmAfter(25 * 60);
    expect(await recorded(projectId, gate)).toEqual([
      expect.stringContaining('Ntasks tries again'),
      expect.stringContaining('stopped trying to reach GitHub after one day'),
    ]);

    await alarmAfter(26 * 60);
    expect([github.autoMerges, github.merges, github.comments]).toEqual([[], [], []]);
  });

  it('retains a confirmed merge when the comment expires and the local history write fails once', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#65`, { mergeStateStatus: 'CLEAN' });
    const { projectId, gate } = await approvalFor(65);
    github.beforeAnswer = (request) =>
      request.endsWith('/comments') ? new Response(null, { status: 502 }) : undefined;
    expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId })).status).toBe(200);
    github.beforeAnswer = null;
    expect(github.merges).toHaveLength(1);

    await runInDurableObject(store(), (_, state) => {
      state.storage.sql.exec(
        "CREATE TRIGGER fail_history BEFORE INSERT ON task_comments BEGIN SELECT RAISE(ABORT, 'history unavailable'); END",
      );
    });
    try {
      await alarmAfter(25 * 60);
    } finally {
      await runInDurableObject(store(), (_, state) => {
        state.storage.sql.exec('DROP TRIGGER fail_history');
      });
    }
    expect(await recorded(projectId, gate)).toHaveLength(1);
    await alarmAfter(26 * 60);
    const history = await recorded(projectId, gate);
    expect(history).toHaveLength(2);
    expect(history[1]).toContain(`Merged ${REPOSITORY}#65`);
    expect(history[1]).toContain('did not confirm the comment');
    expect(github.merges).toHaveLength(1);
    expect(github.comments).toEqual([]);
  });

  it('posts only the newest answer when GitHub missed the one before it', async () => {
    const { owner } = await installed();
    github.mergeables.set(`${REPOSITORY}#63`, {});
    const { projectId, gate } = await approvalFor(63);
    github.beforeAnswer = () => new Response(null, { status: 502 });
    await relay(projectId, gate, 'approved');
    github.beforeAnswer = null;
    expect((await inWorkspace(owner, 'POST', `/api/tasks/${gate}/dispute`, { projectId })).status).toBe(200);
    await alarmAfter(2);

    expect(github.comments).toHaveLength(1);
    expect(github.comments[0]?.body).toContain('Approval withdrawn');
  });

  it('asks nothing of GitHub for an approval that gates no pull request', async () => {
    const { owner } = await installed();
    github.apiRequests.length = 0;
    const { projectId, gate } = await approvalFor(null);
    expect((await inWorkspace(owner, 'POST', `/api/gates/${gate}/resolve`, { projectId })).status).toBe(200);

    expect(github.apiRequests).toEqual([]);
    expect(await recorded(projectId, gate)).toEqual([]);
  });
});
