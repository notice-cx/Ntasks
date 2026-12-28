// GitHub's deliveries through the Worker (src/github.ts): a signed
// pull_request, push, check_run or deployment_status event moves the closed tasks
// it names as POST /api/delivery would, and an unsigned or forged one is
// refused. The workspace's owner saves the secret and the deploy checks in
// Settings (POST /api/access/github).
import { runInDurableObject } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import type { AreaId, CreateTaskInput, Task, TaskWork, TaskWrite } from '@ntasks/domain';
import { describe, expect, it } from 'vitest';
import { hex, randomSecret } from '../../src/access/crypto.ts';
import { SCOPES } from '../../src/auth.ts';
import type { TaskStore } from '../../src/store/index.ts';
import { closeTask } from '../../src/task-writes.ts';
import { WORKSPACE_HEADER } from '../../src/workspaces.ts';
import { store, TEST_WORKSPACE } from '../store.ts';
import { addMember, Browser, call, connectAgent, createProject, ORIGIN, OWNER_GITHUB_ID, userIdOf } from './client.ts';
import { standInForGitHub } from './github.ts';

standInForGitHub();

const SECRET = randomSecret();
const DEPLOY_CHECK = 'Workers Builds: app';
const REPOSITORY = 'example/app';
const encoder = new TextEncoder();

type Body = Record<string, unknown>;

/** Sends `json` from the owner's browser, in the workspace `workspaceId` names, the test workspace by default. */
async function asOwner(
  owner: Browser,
  method: string,
  path: string,
  json?: Body,
  workspaceId = TEST_WORKSPACE.id,
): Promise<{ status: number; body: Body }> {
  const response = await owner.fetch(path, {
    method,
    ...(json === undefined ? {} : { json }),
    headers: { [WORKSPACE_HEADER]: workspaceId },
  });
  return { status: response.status, body: await response.json<Body>() };
}

/** The test workspace's owner, signed in, with the webhook's secret and deploy checks saved. */
async function ownerWithWebhook(): Promise<Browser> {
  const owner = new Browser();
  await owner.signInAsOwner();
  const saved = await asOwner(owner, 'POST', '/api/access/github', {
    secret: SECRET,
    deployChecks: [DEPLOY_CHECK, 'production'],
  });
  expect(saved.status).toBe(200);
  return owner;
}

/** A project of the test workspace whose changes go live by a deploy. */
async function deployingProject(): Promise<AreaId> {
  const projectId = await createProject('Hooks');
  await runInDurableObject(store(), (instance: TaskStore) => instance.tasks.updateArea(projectId, { deploys: true }));
  return projectId;
}

/** A task closed as done with this proof, through the API as the owner, whose work named `branch` while in progress. */
async function closedWith(owner: Browser, projectId: AreaId, proof: Body, branch?: string): Promise<string> {
  const created = await asOwner(owner, 'POST', '/api/tasks', { projectId, title: 'Ship it' });
  expect(created.status).toBe(200);
  const id = created.body.id as string;
  if (branch !== undefined) {
    const claimed = await asOwner(owner, 'PATCH', `/api/tasks/${id}`, { projectId, claim: true, work: { branch } });
    expect(claimed.status).toBe(200);
  }
  const closed = await asOwner(owner, 'POST', `/api/tasks/${id}/close`, { projectId, reason: 'Shipped.', ...proof });
  expect(closed.status).toBe(200);
  return id;
}

/** The task as the store holds it, read in the store itself. */
async function taskOf(projectId: AreaId, id: string): Promise<Task> {
  const task = await runInDurableObject(store(), (instance: TaskStore) => instance.tasks.getTask(projectId, id));
  if (!task) throw new Error(`no task ${id}`);
  return task;
}

/** A commit's hexadecimal name, a new one each time. */
function newCommit(): string {
  return hex(crypto.getRandomValues(new Uint8Array(20)));
}

/** A pull request number no other test uses. */
function newNumber(): number {
  return crypto.getRandomValues(new Uint32Array(1))[0]! % 1_000_000;
}

/** A delivery's `repository`, whose default branch is main. */
function repository(fullName = REPOSITORY) {
  return { full_name: fullName, default_branch: 'main' };
}

/** A `pull_request` delivery for a pull request merged into `base`, main unless named. */
function mergedPullRequest(number: number, mergeCommit: string, options: { repo?: string; base?: string } = {}) {
  const repo = options.repo ?? REPOSITORY;
  return {
    action: 'closed',
    number,
    pull_request: {
      number,
      html_url: `https://github.com/${repo}/pull/${number}`,
      merged: true,
      merge_commit_sha: mergeCommit,
      base: { ref: options.base ?? 'main' },
    },
    repository: repository(repo),
  };
}

/** A `pull_request` delivery for one opened at `head` into main, from a branch of the same repository, unless named. */
function openedPullRequest(number: number, head: string, options: { from?: string; base?: string } = {}) {
  return {
    action: 'opened',
    number,
    pull_request: {
      number,
      html_url: `https://github.com/${REPOSITORY}/pull/${number}`,
      merged: false,
      merge_commit_sha: null,
      head: { sha: head, repo: { full_name: options.from ?? REPOSITORY } },
      base: { ref: options.base ?? 'main' },
    },
    repository: repository(),
  };
}

/** A completed `check_run` delivery, a success on main unless the options say otherwise. */
function checkRun(name: string, sha: string, options: { branch?: string; conclusion?: string } = {}) {
  return {
    action: 'completed',
    check_run: {
      name,
      head_sha: sha,
      status: 'completed',
      conclusion: options.conclusion ?? 'success',
      check_suite: { head_branch: options.branch ?? 'main' },
    },
    repository: repository(),
  };
}

/** A `push` delivery of `commits`, oldest first, to `branch`, main unless named; its newest commit is the last. */
function push(
  commits: readonly { id: string; message?: string; distinct?: boolean }[],
  options: { branch?: string; deleted?: boolean; repo?: string } = {},
) {
  return {
    ref: `refs/heads/${options.branch ?? 'main'}`,
    after: commits.at(-1)?.id ?? '0'.repeat(40),
    deleted: options.deleted ?? false,
    commits: commits.map((commit) => ({
      id: commit.id,
      message: commit.message ?? 'Change it',
      distinct: commit.distinct ?? true,
    })),
    repository: repository(options.repo),
  };
}

/** A `deployment_status` delivery for a deployment of `sha` to `environment`. */
function deploymentStatus(environment: string, sha: string, state = 'success') {
  return { deployment_status: { state }, deployment: { environment, sha }, repository: repository() };
}

/** X-Hub-Signature-256 of `body` under `secret`, as GitHub signs a delivery. */
async function signatureOf(secret: string, body: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return `sha256=${hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body))))}`;
}

interface Delivery {
  /** The secret to sign with; null sends no signature. */
  readonly secret?: string | null;
  readonly signature?: string;
  readonly workspaceId?: string;
  readonly id?: string;
  readonly contentType?: string;
}

/** Sends one delivery to the receiver, signed as GitHub signs it, and reads the answer. */
async function deliver(
  event: string,
  payload: unknown,
  options: Delivery = {},
): Promise<{ status: number; body: Body; version: string | null }> {
  const json = JSON.stringify(payload);
  const form = options.contentType === 'application/x-www-form-urlencoded';
  const body = form ? new URLSearchParams({ payload: json }).toString() : json;
  const secret = options.secret === undefined ? SECRET : options.secret;
  const signature = options.signature ?? (secret === null ? undefined : await signatureOf(secret, body));
  const response = await call(`/api/github/${options.workspaceId ?? TEST_WORKSPACE.id}`, {
    method: 'POST',
    headers: {
      'content-type': options.contentType ?? 'application/json',
      'user-agent': 'GitHub-Hookshot/0000000',
      'x-github-event': event,
      'x-github-delivery': options.id ?? crypto.randomUUID(),
      ...(signature === undefined ? {} : { 'x-hub-signature-256': signature }),
    },
    body,
  });
  return {
    status: response.status,
    body: await response.json<Body>(),
    version: response.headers.get('x-ntasks-api-version'),
  };
}

describe('the GitHub receiver', () => {
  it('refuses a delivery that is unsigned, forged or for a workspace without the secret, and moves nothing', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await closedWith(owner, projectId, { pullRequest: `https://github.com/${REPOSITORY}/pull/${number}` });
    const event = mergedPullRequest(number, newCommit());
    const signed = JSON.stringify(event);

    expect(await deliver('pull_request', event, { secret: null })).toMatchObject({
      status: 401,
      body: { error: 'signature_required' },
    });
    const sha1 = `sha1=${'0'.repeat(40)}`;
    expect(await deliver('pull_request', event, { signature: sha1 })).toMatchObject({
      status: 401,
      body: { error: 'signature_required' },
    });
    for (const forged of [
      { secret: randomSecret() },
      { signature: await signatureOf(SECRET, `${signed} `) },
      { workspaceId: crypto.randomUUID() },
    ]) {
      expect(await deliver('pull_request', event, forged)).toMatchObject({
        status: 401,
        body: { error: 'bad_signature' },
      });
    }
    expect((await call(`/api/github/${TEST_WORKSPACE.id}`)).status).toBe(405);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'built', mergeCommit: null });
  });

  it('moves a task to merged when its pull request merges, recording the merge commit and GitHub as the actor', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await closedWith(owner, projectId, {
      commit: newCommit(),
      pullRequest: `https://github.com/Example/App/pull/${number}`,
    });
    const merge = newCommit();

    const answer = await deliver('pull_request', mergedPullRequest(number, merge));
    expect(answer).toEqual({ status: 200, body: { moved: [{ id, stage: 'merged' }] }, version: expect.any(String) });
    const task = await taskOf(projectId, id);
    expect(task.delivery).toMatchObject({ stage: 'merged', mergeCommit: merge });
    const [latest] = await runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.listHistory(projectId, id, { limit: 1 }),
    );
    expect(latest).toMatchObject({ actor: 'service:GitHub', version: task.version });
  });

  it('moves a merged task to live when a deploy check passes on the default branch, and for nothing else', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await closedWith(owner, projectId, { pullRequest: `https://github.com/${REPOSITORY}/pull/${number}` });
    const merge = newCommit();
    await deliver('pull_request', mergedPullRequest(number, merge));

    for (const [run, reason] of [
      [checkRun(DEPLOY_CHECK, merge, { branch: 'preview' }), /default branch/u],
      [checkRun('Lint', merge), /is not a deploy/u],
      [checkRun(DEPLOY_CHECK, merge, { conclusion: 'failure' }), /completed with success/u],
      [{ ...checkRun(DEPLOY_CHECK, merge), action: 'created' }, /completed with success/u],
    ] as const) {
      const answer = await deliver('check_run', run);
      expect(answer.status).toBe(200);
      expect(answer.body.moved).toEqual([]);
      expect(answer.body.ignored).toMatch(reason);
    }
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('merged');

    expect(await deliver('check_run', checkRun(DEPLOY_CHECK, merge))).toMatchObject({
      status: 200,
      body: { moved: [{ id, stage: 'live' }] },
    });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('live');
  });

  it('moves a task to live when a deployment to an environment named among the deploy checks succeeds', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const commit = newCommit();
    const id = await closedWith(owner, projectId, { commit });

    for (const status of [deploymentStatus('preview', commit), deploymentStatus('production', commit, 'failure')]) {
      expect((await deliver('deployment_status', status)).body.moved).toEqual([]);
    }
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('built');
    expect((await deliver('deployment_status', deploymentStatus('production', commit))).body).toEqual({
      moved: [{ id, stage: 'live' }],
    });
  });

  it('moves the tasks of a push to the default branch to merged, and the deploy of its newest commit to live', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const [earlier, newest] = [newCommit(), newCommit()];
    const first = await closedWith(owner, projectId, { commit: earlier.slice(0, 12) });
    const second = await closedWith(owner, projectId, { commit: newest });

    const answer = await deliver('push', push([{ id: earlier }, { id: newest }]));
    expect(answer.status).toBe(200);
    expect(answer.body.moved).toEqual(
      expect.arrayContaining([
        { id: first, stage: 'merged' },
        { id: second, stage: 'merged' },
      ]),
    );
    // The deploy check runs on the push's newest commit alone, and ships every commit of the push.
    expect((await taskOf(projectId, first)).delivery).toMatchObject({ stage: 'merged', mergeCommit: newest });
    const deployed = await deliver('check_run', checkRun(DEPLOY_CHECK, newest));
    expect(deployed.body.moved).toEqual(
      expect.arrayContaining([
        { id: first, stage: 'live' },
        { id: second, stage: 'live' },
      ]),
    );
  });

  it.each([0, 147])(
    'records each merge before or after deploy with %i intervening commits in one push',
    async (count) => {
      const owner = await ownerWithWebhook();
      const projectId = await deployingProject();
      const [early, late, newest] = [newCommit(), newCommit(), newCommit()];
      const closes = async (number: number) => ({
        number,
        id: await closedWith(owner, projectId, { pullRequest: `https://github.com/${REPOSITORY}/pull/${number}` }),
      });
      const [first, second, last] = [await closes(newNumber()), await closes(newNumber()), await closes(newNumber())];
      const other = newCommit();
      const separate = await closedWith(owner, projectId, { commit: other });
      await deliver('push', push([{ id: other }]));
      const landed = [
        { id: early, message: `Add a page (#${first.number})\n\nRefs: ${first.id}` },
        ...Array.from({ length: count }, () => ({ id: newCommit(), message: 'Another change' })),
        { id: late, message: `Fix a link (#${second.number})\n\nRefs: ${second.id}` },
        { id: newest, message: `Change a title (#${last.number})\n\nRefs: ${last.id}` },
      ];
      await deliver('push', push(landed));
      expect((await taskOf(projectId, first.id)).delivery).toMatchObject({ stage: 'merged', mergeCommit: newest });

      await deliver('pull_request', mergedPullRequest(first.number, early));
      await deliver('pull_request', mergedPullRequest(last.number, newest));
      expect((await taskOf(projectId, first.id)).delivery).toMatchObject({ stage: 'merged', mergeCommit: early });
      expect((await taskOf(projectId, second.id)).delivery).toMatchObject({ stage: 'merged', mergeCommit: newest });

      // The deploy check runs on the push's newest commit alone, and ships every commit of the push.
      await deliver('check_run', checkRun(DEPLOY_CHECK, newest));
      await deliver('pull_request', mergedPullRequest(second.number, late));
      // The same merge sent again, or one whose commit another push brought, changes nothing.
      expect((await deliver('pull_request', mergedPullRequest(second.number, late))).body.moved).toEqual([]);
      expect((await deliver('pull_request', mergedPullRequest(second.number, newCommit()))).body.moved).toEqual([]);
      for (const [{ id }, mergeCommit] of [
        [first, early],
        [second, late],
        [last, newest],
      ] as const)
        expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'live', mergeCommit });
      expect((await taskOf(projectId, separate)).delivery).toMatchObject({ stage: 'merged', mergeCommit: other });
    },
  );

  it('moves a task its pushed commit names on a Refs: line, though a rebase gave the commit a new name', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const named = await closedWith(owner, projectId, { commit: newCommit() });
    const mentioned = await closedWith(owner, projectId, { commit: newCommit() });
    const rebased = newCommit();

    const message = `Fix the sign-in form, as ${mentioned} asked\n\nRefs: ${named}, not-a-task!`;
    const answer = await deliver('push', push([{ id: rebased, message }]));
    // Only the Refs: line names tasks; an id elsewhere in the message moves nothing.
    expect(answer.body.moved).toEqual([{ id: named, stage: 'merged' }]);
    expect((await taskOf(projectId, named)).delivery).toMatchObject({ stage: 'merged', mergeCommit: rebased });
    expect((await taskOf(projectId, mentioned)).delivery?.stage).toBe('built');
  });

  it('moves the tasks of every commit of a push longer than one signal takes', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const commits = Array.from({ length: 150 }, () => ({ id: newCommit() }));
    const oldest = await closedWith(owner, projectId, { commit: commits[0]!.id });
    const newest = await closedWith(owner, projectId, { commit: commits[149]!.id });

    const answer = await deliver('push', push(commits));
    expect(answer.body.moved).toEqual(
      expect.arrayContaining([
        { id: oldest, stage: 'merged' },
        { id: newest, stage: 'merged' },
      ]),
    );
    // Every part records the push's newest commit, which its deploy then names.
    expect((await taskOf(projectId, oldest)).delivery).toMatchObject({ mergeCommit: commits[149]!.id });
  });

  it('moves a task whose commit was not pushed to built when a branch brings it, by its commit or its Refs: line', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const [commit, renamed, held] = [newCommit(), newCommit(), newCommit()];
    const first = await closedWith(owner, projectId, { commit, pushed: false });
    const rebased = await closedWith(owner, projectId, { commit: renamed, pushed: false }, 'feature');
    const elsewhere = await closedWith(owner, projectId, { commit: held, pushed: false }, 'feature');

    // The last commit reached GitHub earlier, by a merge from the default branch, so its line says nothing new.
    const answer = await deliver(
      'push',
      push(
        [
          { id: newCommit(), message: `Fix a link\n\nRefs: ${rebased}` },
          { id: newCommit(), message: `Add a page\n\nRefs: ${elsewhere}`, distinct: false },
          { id: commit },
        ],
        { branch: 'feature' },
      ),
    );
    expect(answer.status).toBe(200);
    expect(answer.body.moved).toHaveLength(2);
    expect(answer.body.moved).toEqual(
      expect.arrayContaining([
        { id: first, stage: 'built' },
        { id: rebased, stage: 'built' },
      ]),
    );
    expect((await taskOf(projectId, first)).delivery).toMatchObject({ stage: 'built', commit, repository: null });
    expect((await taskOf(projectId, elsewhere)).delivery?.stage).toBe('committed');
  });

  it('moves a task whose commit was not pushed to merged when it lands on the default branch, before or after the close', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const [before, after] = [newCommit(), newCommit()];
    const waiting = await closedWith(owner, projectId, { commit: before, pushed: false });
    const answer = await deliver('push', push([{ id: after }, { id: before }]));
    expect(answer.body.moved).toEqual([{ id: waiting, stage: 'merged' }]);
    // The store already knows this commit is on the default branch, whatever its closer says.
    const late = await closedWith(owner, projectId, { commit: after, pushed: false });
    expect((await taskOf(projectId, late)).delivery).toMatchObject({ stage: 'merged', mergeCommit: before });
  });

  it('records the pull request that shows a pushed commit, whose squash merge then moves the task', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const commit = newCommit();
    const number = newNumber();
    const id = await closedWith(owner, projectId, { commit, pushed: false });
    const pullRequest = `https://github.com/${REPOSITORY}/pull/${number}`;

    for (const other of [
      openedPullRequest(number, commit, { from: 'visitor/app' }),
      openedPullRequest(number, commit, { base: 'release' }),
    ]) {
      const answer = await deliver('pull_request', other);
      expect(answer.body.moved).toEqual([]);
      expect(answer.body.ignored).toMatch(/moves no task/u);
    }
    expect((await deliver('push', push([{ id: commit }], { branch: 'feature' }))).body.moved).toEqual([
      { id, stage: 'built' },
    ]);
    const opened = await deliver('pull_request', openedPullRequest(number, commit));
    expect(opened.body.moved).toEqual([{ id, stage: 'built' }]);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'built', commit, pullRequest });
    // Another pull request with the same commit replaces nothing.
    const second = await deliver('pull_request', openedPullRequest(newNumber(), commit));
    expect(second.body.moved).toEqual([]);

    const merge = newCommit();
    expect((await deliver('pull_request', mergedPullRequest(number, merge))).body.moved).toEqual([
      { id, stage: 'merged' },
    ]);
  });

  it('follows a commit that a rebase renamed before its first push to its pull request and merge', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const [local, earlier, renamed] = [newCommit(), newCommit(), newCommit()];
    const number = newNumber();
    const id = await closedWith(owner, projectId, { commit: local, pushed: false }, 'feature');

    const message = `Add a page\n\nRefs: ${id}`;
    const commits = [
      { id: earlier, message },
      { id: renamed, message },
    ];
    expect((await deliver('push', push(commits, { branch: 'feature' }))).body.moved).toEqual([{ id, stage: 'built' }]);
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'built', commit: renamed });

    // A pull request names only its newest commit, and its squash merge names neither commit nor task.
    expect((await deliver('pull_request', openedPullRequest(number, renamed))).body.moved).toEqual([
      { id, stage: 'built' },
    ]);
    expect((await deliver('pull_request', mergedPullRequest(number, newCommit()))).body.moved).toEqual([
      { id, stage: 'merged' },
    ]);
  });

  it('leaves a task at not pushed when only another commit that names it is pushed', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const [commit, number] = [newCommit(), newNumber()];
    const named = await closedWith(owner, projectId, { commit, pushed: false }, 'feature');
    const unnamed = await closedWith(owner, projectId, { commit: newCommit(), pushed: false });

    const message = `Fix a link\n\nRefs: ${named}, ${unnamed}`;
    for (const options of [
      { branch: 'other' },
      { branch: 'other', repo: 'example/site' },
      { branch: 'main' },
      { branch: 'main', repo: 'example/site' },
    ])
      expect((await deliver('push', push([{ id: newCommit(), message }], options))).body.moved).toEqual([]);
    for (const id of [named, unnamed])
      expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'committed', mergeCommit: null });

    // Nor on the branch of its work before a reopen: the commit it closed with since then may be from anywhere.
    const reopened = await asOwner(owner, 'PATCH', `/api/tasks/${named}`, { projectId, status: 'open' });
    expect(reopened.status).toBe(200);
    const again = { projectId, reason: 'Shipped.', commit, pushed: false };
    expect((await asOwner(owner, 'POST', `/api/tasks/${named}/close`, again)).status).toBe(200);
    const onOld = push([{ id: newCommit(), message }], { branch: 'feature' });
    expect((await deliver('push', onOld)).body.moved).toEqual([]);
    expect((await taskOf(projectId, named)).delivery).toMatchObject({ stage: 'committed', commit });

    // Its own commit's pull request and merge still reach it.
    await deliver('pull_request', openedPullRequest(number, commit));
    expect((await deliver('pull_request', mergedPullRequest(number, newCommit()))).body.moved).toEqual([
      { id: named, stage: 'merged' },
    ]);
  });

  it('follows a renamed commit that names the task by the id it had in another Area', async () => {
    const owner = await ownerWithWebhook();
    const [from, to] = [await deployingProject(), await deployingProject()];
    const former = await closedWith(owner, from, { commit: newCommit(), pushed: false }, 'feature');
    const moved = await asOwner(owner, 'POST', '/api/tasks/move', { tasks: [former], projectId: to });
    expect(moved.status).toBe(200);
    const id = (moved.body.moved as Record<string, string>)[former]!;
    const renamed = newCommit();

    const pushed = push([{ id: renamed, message: `Add a page\n\nRefs: ${former}` }], { branch: 'feature' });
    expect((await deliver('push', pushed)).body.moved).toEqual([{ id, stage: 'built' }]);
    expect((await taskOf(to, id)).delivery).toMatchObject({ stage: 'built', commit: renamed });

    // Two of its former ids, each named by another commit of the push: the newest of those commits is recorded.
    const move = async (task: string, projectId: string) =>
      ((await asOwner(owner, 'POST', '/api/tasks/move', { tasks: [task], projectId })).body.moved as Body)[
        task
      ] as string;
    const once = await closedWith(owner, from, { commit: newCommit(), pushed: false }, 'feature');
    const twice = await move(once, to);
    const last = await move(twice, from);
    const newest = newCommit();
    // The push names more tasks than one signal takes, so the two ids are in different parts of it.
    const others = Array.from({ length: 120 }, (_, index) => `web-${(1000 + index).toString(36)}`);
    const [early, late] = [once, twice].sort();
    const both = [
      { id: newCommit(), message: `Add a page\n\nRefs: ${late}, ${early}` },
      { id: newCommit(), message: `Add the other pages\n\nRefs: ${others.join(', ')}` },
      { id: newest, message: `Fix the page\n\nRefs: ${late}` },
    ];
    expect((await deliver('push', push(both, { branch: 'feature' }))).body.moved).toEqual([
      { id: last, stage: 'built' },
    ]);
    expect((await taskOf(from, last)).delivery).toMatchObject({ stage: 'built', commit: newest });
  });

  it('keeps the commit a task closed with when the push brings it, whichever commit names the task', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const commit = newCommit();
    const id = await closedWith(owner, projectId, { commit, pushed: false }, 'feature');
    const later = { id: newCommit(), message: `Fix a typo\n\nRefs: ${id}` };
    await deliver('push', push([{ id: commit }, later], { branch: 'feature' }));
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'built', commit });

    // Also in a push longer than one signal takes, where the two commits are in different parts.
    const first = newCommit();
    const long = await closedWith(owner, projectId, { commit: first, pushed: false }, 'feature');
    const rest = Array.from({ length: 149 }, () => ({ id: newCommit(), message: `Fix a typo\n\nRefs: ${long}` }));
    const answer = await deliver('push', push([{ id: first }, ...rest], { branch: 'feature' }));
    expect(answer.body.moved).toEqual([{ id: long, stage: 'built' }]);
    expect((await taskOf(projectId, long)).delivery).toMatchObject({ stage: 'built', commit: first });
  });

  it('moves no built task for a push to another branch, and nothing for a tag, a deleted branch or a push with no commits', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const commit = newCommit();
    const id = await closedWith(owner, projectId, { commit });
    for (const [delivery, reason] of [
      [{ ...push([{ id: commit }]), ref: 'refs/tags/v1' }, /push to a branch/u],
      [push([{ id: commit }], { deleted: true }), /deleted branch/u],
      [push([]), /no commits/u],
    ] as const) {
      const answer = await deliver('push', delivery);
      expect(answer.status).toBe(200);
      expect(answer.body.moved).toEqual([]);
      expect(answer.body.ignored).toMatch(reason);
    }
    const branch = await deliver('push', push([{ id: commit }], { branch: 'feature' }));
    expect(branch).toMatchObject({ status: 200, body: { moved: [] } });
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('built');
  });

  it('leaves a task alone when a pull request with its number merges in another repository', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await closedWith(owner, projectId, { pullRequest: `https://github.com/${REPOSITORY}/pull/${number}` });

    const elsewhere = await deliver('pull_request', mergedPullRequest(number, newCommit(), { repo: 'example/other' }));
    expect(elsewhere).toMatchObject({ status: 200, body: { moved: [] } });
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'built', mergeCommit: null });
  });

  it('moves nothing when GitHub sends the same delivery again', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await closedWith(owner, projectId, { pullRequest: `https://github.com/${REPOSITORY}/pull/${number}` });
    const event = mergedPullRequest(number, newCommit());
    const delivery = crypto.randomUUID();

    expect((await deliver('pull_request', event, { id: delivery })).body).toEqual({ moved: [{ id, stage: 'merged' }] });
    const version = (await taskOf(projectId, id)).version;
    expect(await deliver('pull_request', event, { id: delivery })).toMatchObject({
      status: 200,
      body: { moved: [] },
    });
    expect((await taskOf(projectId, id)).version).toBe(version);
  });

  it('never moves a task back a stage', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const commit = newCommit();
    const id = await closedWith(owner, projectId, {
      commit,
      pullRequest: `https://github.com/${REPOSITORY}/pull/${number}`,
    });
    expect((await deliver('check_run', checkRun(DEPLOY_CHECK, commit))).body).toEqual({
      moved: [{ id, stage: 'live' }],
    });

    expect((await deliver('pull_request', mergedPullRequest(number, newCommit()))).body).toEqual({ moved: [] });
    expect((await taskOf(projectId, id)).delivery).toMatchObject({ stage: 'live', mergeCommit: null });
  });

  it('reads a delivery sent as a form, as GitHub sends one by default', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await closedWith(owner, projectId, { pullRequest: `https://github.com/${REPOSITORY}/pull/${number}` });

    const answer = await deliver('pull_request', mergedPullRequest(number, newCommit()), {
      contentType: 'application/x-www-form-urlencoded',
    });
    expect(answer).toMatchObject({ status: 200, body: { moved: [{ id, stage: 'merged' }] } });
  });

  it('answers a ping, a pull request closed without merging or merged elsewhere, and other events, moving nothing', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await closedWith(owner, projectId, { pullRequest: `https://github.com/${REPOSITORY}/pull/${number}` });
    const unmerged = mergedPullRequest(number, newCommit());
    unmerged.pull_request.merged = false;

    for (const [event, payload, reason] of [
      ['ping', { zen: 'Keep it logically awesome.', hook_id: 1 }, /reaches Ntasks/u],
      ['pull_request', unmerged, /updated or merged pull request/u],
      ['pull_request', mergedPullRequest(number, newCommit(), { base: 'release' }), /release, not the default branch/u],
      ['issues', { action: 'opened', repository: repository() }, /not issues/u],
    ] as const) {
      const answer = await deliver(event, payload);
      expect(answer.status).toBe(200);
      expect(answer.body.moved).toEqual([]);
      expect(answer.body.ignored).toMatch(reason);
    }
    expect((await taskOf(projectId, id)).delivery?.stage).toBe('built');
  });
});

describe('a merge GitHub reports, for work still in progress', () => {
  const BUILDER = Object.freeze({ name: 'agent:Builder', model: 'example-model' });

  /** A task `BUILDER` holds in progress, its work naming `pr` and `work`'s other details. */
  async function heldNaming(
    projectId: AreaId,
    pr: string,
    task: Partial<CreateTaskInput> = {},
    work: TaskWork = {},
  ): Promise<string> {
    return runInDurableObject(store(), async (instance: TaskStore) => {
      const filed = await instance.tasks.createTask(projectId, { title: 'Build it', claim: true, ...task }, BUILDER);
      const { id, version } = filed.task;
      await instance.tasks.writeTask(
        projectId,
        id,
        { expectedVersion: version, set: { work: { ...work, pr } } },
        BUILDER,
      );
      return id;
    });
  }

  /** Writes `write` to the task as `BUILDER`, at the version it has now, and answers what the write made. */
  async function asBuilder(projectId: AreaId, id: string, write: Omit<TaskWrite, 'expectedVersion'>) {
    const { version } = await taskOf(projectId, id);
    return runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.writeTask(projectId, id, { expectedVersion: version, ...write }, BUILDER),
    );
  }

  it('closes the task whose work names the pull request as done by the merge, with its proof, at merged', async () => {
    await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const tested = newCommit();
    const id = await heldNaming(
      projectId,
      `https://github.com/Example/App/pull/${number}/files`,
      {},
      {
        branch: 'claude/build-it',
        commit: tested,
        next: 'Close the task once the merge queue merges it',
      },
    );
    const merge = newCommit();

    const answer = await deliver('pull_request', mergedPullRequest(number, merge));
    expect(answer).toMatchObject({ status: 200, body: { moved: [{ id, stage: 'merged' }], closed: [{ id }] } });
    expect(answer.body.kept).toBeUndefined();
    const task = await taskOf(projectId, id);
    const pullRequest = `https://github.com/example/app/pull/${number}`;
    expect(task).toMatchObject({
      status: 'closed',
      close: {
        resolution: 'done',
        by: 'service:GitHub',
        reason: expect.stringContaining(`${pullRequest} as ${merge.slice(0, 7)}`),
      },
      work: {},
      delivery: { stage: 'merged', pullRequest, commit: merge, mergeCommit: merge },
    });
    const [comment] = await runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.listComments(projectId, id),
    );
    expect(comment).toMatchObject({ author: 'service:GitHub' });
    for (const left of ['agent:Builder', 'branch: claude/build-it', `commit: ${tested}`, 'next: Close the task once'])
      expect(comment?.text).toContain(left);
    const history = await runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.listHistory(projectId, id, { limit: 10 }),
    );
    expect(history[0]).toMatchObject({ kind: 'updated', actor: 'service:GitHub', changes: { delivery: {} } });
    expect(history.filter((event) => event.kind === 'closed').map((event) => event.actor)).toEqual(['service:GitHub']);
  });

  it('closes the epic above the task a merge closes when that was its last open task', async () => {
    await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const epic = await runInDurableObject(store(), async (instance: TaskStore) => {
      const filed = await instance.tasks.createTask(projectId, { title: 'Launch', type: 'epic' }, BUILDER);
      return filed.task.id;
    });
    const last = await heldNaming(projectId, `https://github.com/${REPOSITORY}/pull/${number}`, { parentId: epic });

    const answer = await deliver('pull_request', mergedPullRequest(number, newCommit()));

    expect(answer.body.closed).toEqual([{ id: last }]);
    expect(await taskOf(projectId, epic)).toMatchObject({
      status: 'closed',
      close: { resolution: 'done', by: 'service:Ntasks', reason: expect.stringContaining(last) },
    });
  });

  it('remembers each GitHub delivery while acceptance keeps a task open', async () => {
    await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const pr = `https://github.com/${REPOSITORY}/pull/${number}`;
    const merge = newCommit();
    const squashHead = newCommit();
    const recordedWorkCommit = newCommit();
    const mergedAt = '2026-11-08T10:00:00.000Z';
    const event = mergedPullRequest(number, merge);
    const merged = {
      ...event,
      pull_request: { ...event.pull_request, merged_at: mergedAt, head: { sha: squashHead } },
    };
    const epic = await runInDurableObject(store(), async (instance: TaskStore) => {
      const filed = await instance.tasks.createTask(projectId, { title: 'Launch', type: 'epic' }, BUILDER);
      return filed.task.id;
    });
    const pending = await heldNaming(
      projectId,
      pr,
      { parentId: epic, acceptance: '## Dashboard\n- [x] The page loads.\n- [ ] Verify it on a phone.' },
      { next: 'Test on a phone', commit: recordedWorkCommit },
    );
    const checked = await heldNaming(projectId, pr, { acceptance: '## Dashboard\n- [x] The page loads.' });

    const delayedDeploy = await heldNaming(projectId, pr, { acceptance: '- [ ] Verify it on a phone.' });
    const changedProof = await heldNaming(projectId, pr, { acceptance: '- [ ] Verify it on a phone.' });
    const first = await deliver('pull_request', merged);
    // A replay without a merge timestamp or head still uses the original proof.
    const repeated = await deliver('pull_request', event);

    const kept = [pending, delayedDeploy, changedProof].map((id) => ({
      id,
      why: expect.stringContaining('acceptance criteria'),
    }));
    expect(first.body).toEqual({
      closed: [{ id: checked }],
      moved: [{ id: checked, stage: 'merged' }],
      kept: expect.arrayContaining(kept),
    });
    expect(repeated.body).toEqual({ moved: [], kept: expect.arrayContaining(kept) });
    const open = await taskOf(projectId, pending);
    expect(open).toMatchObject({
      status: 'in_progress',
      assignee: 'agent:Builder',
      close: null,
      delivery: null,
      work: { pr, next: 'Test on a phone' },
    });
    expect(await taskOf(projectId, epic)).toMatchObject({ status: 'open', close: null });
    const comments = await runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.listComments(projectId, pending),
    );
    expect(comments).toMatchObject([
      { author: 'service:GitHub', text: expect.stringContaining(`${pr} merged as ${merge}`) },
    ]);

    const closeAfterVerification = (id: string, chosenPullRequest: string, commit?: string) =>
      runInDurableObject(store(), (instance: TaskStore) =>
        closeTask(
          {
            engine: instance.tasks,
            principal: { id: BUILDER.name, name: BUILDER.name, areas: 'all', scopes: [SCOPES.read, SCOPES.write] },
            now: () => new Date().toISOString(),
          },
          projectId,
          id,
          {
            reason: 'Verified the dashboard on a phone.',
            pullRequest: chosenPullRequest,
            ...(commit === undefined ? {} : { commit }),
            checks: [{ criterion: 'Verify it on a phone.', evidence: 'Checked at 390px.' }],
          },
          undefined,
        ),
      );
    await closeAfterVerification(pending, pr, recordedWorkCommit);
    expect(await taskOf(projectId, pending)).toMatchObject({
      status: 'closed',
      close: { by: 'agent:Builder', resolution: 'done' },
      delivery: { stage: 'merged', pullRequest: pr, mergeCommit: merge, mergedAt },
    });

    const deployed = await deliver('deployment_status', deploymentStatus('production', merge));
    expect(deployed.body.moved).toEqual(
      expect.arrayContaining([
        { id: checked, stage: 'live' },
        { id: pending, stage: 'live' },
      ]),
    );
    expect(await taskOf(projectId, delayedDeploy)).toMatchObject({ status: 'in_progress', delivery: null });
    await closeAfterVerification(delayedDeploy, pr, squashHead);
    expect(await taskOf(projectId, delayedDeploy)).toMatchObject({
      status: 'closed',
      delivery: { stage: 'live', pullRequest: pr, mergeCommit: merge, mergedAt, liveAt: expect.any(String) },
    });

    const followUpCommit = newCommit();
    await asBuilder(projectId, changedProof, { set: { work: { pr, commit: followUpCommit } } });
    await expect(closeAfterVerification(changedProof, pr, followUpCommit)).rejects.toThrow(
      'The commit does not match this pull request’s recorded merge or work.',
    );
    expect(await taskOf(projectId, changedProof)).toMatchObject({ status: 'in_progress', delivery: null });
    const otherPullRequest = `https://github.com/${REPOSITORY}/pull/${(number + 1) % 1_000_000}`;
    await asBuilder(projectId, changedProof, {
      comment: `GitHub reported that ${otherPullRequest} merged as ${merge}.`,
    });
    await closeAfterVerification(changedProof, otherPullRequest);
    expect(await taskOf(projectId, changedProof)).toMatchObject({
      delivery: { stage: 'built', pullRequest: otherPullRequest, mergeCommit: null, mergedAt: null },
    });
    expect(await taskOf(projectId, epic)).toMatchObject({ status: 'closed' });
  });

  it('leaves in progress a task labelled keep-open, an epic and a task with open tasks under it, saying why', async () => {
    await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const pr = `https://github.com/${REPOSITORY}/pull/${number}`;
    const optedOut = await heldNaming(projectId, pr, { labels: ['keep-open'] });
    const epic = await heldNaming(projectId, pr, { type: 'epic' });
    const parent = await heldNaming(projectId, pr);
    const audit = await heldNaming(projectId, pr);
    const child = await runInDurableObject(store(), async (instance: TaskStore) => {
      await instance.tasks.createTask(
        projectId,
        {
          title: 'Review a finding',
          links: [{ taskId: audit, direction: 'depends-on', type: 'discovered-from' }],
        },
        BUILDER,
      );
      const filed = await instance.tasks.createTask(projectId, { title: 'Build the rest', parentId: parent }, BUILDER);
      return filed.task.id;
    });

    const answer = await deliver('pull_request', mergedPullRequest(number, newCommit()));
    expect(answer.body).toEqual({ moved: [], kept: expect.any(Array) });
    expect(answer.body.kept).toHaveLength(4);
    expect(answer.body.kept).toEqual(
      expect.arrayContaining([
        { id: audit, why: expect.stringContaining('independent') },
        { id: optedOut, why: expect.stringMatching(/labelled keep-open/u) },
        { id: epic, why: expect.stringMatching(/an epic/u) },
        { id: parent, why: `it has open tasks under it: ${child}` },
      ]),
    );
    for (const id of [optedOut, epic, parent, audit])
      expect(await taskOf(projectId, id)).toMatchObject({
        status: 'in_progress',
        assignee: 'agent:Builder',
        work: { pr },
      });
  });

  it('leaves in progress a task that waits on an open approval or a request to do steps', async () => {
    await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const pr = `https://github.com/${REPOSITORY}/pull/${number}`;
    const approving = await heldNaming(projectId, pr);
    const [approval] = (await asBuilder(projectId, approving, { requestApproval: { reason: 'Deploy to production.' } }))
      .created;
    const doing = await heldNaming(projectId, pr);
    const [steps] = (
      await asBuilder(projectId, doing, {
        requestAction: { title: 'Rotate the key', context: 'The key expires.', steps: [{ text: 'Rotate it.' }] },
      })
    ).created;

    const answer = await deliver('pull_request', mergedPullRequest(number, newCommit()));
    expect(answer.body.closed).toBeUndefined();
    expect(answer.body.kept).toEqual(
      expect.arrayContaining([
        { id: approving, why: `it waits on ${approval!.id}, still open` },
        { id: doing, why: `it waits on ${steps!.id}, still open` },
      ]),
    );
    for (const id of [approving, doing])
      expect(await taskOf(projectId, id)).toMatchObject({ status: 'in_progress', work: { pr } });
  });

  it('closes nothing when the pull request that merged is one no task names', async () => {
    await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await heldNaming(projectId, `https://github.com/${REPOSITORY}/pull/${number}`);
    const before = await taskOf(projectId, id);

    for (const event of [
      mergedPullRequest(number + 1, newCommit()),
      mergedPullRequest(number, newCommit(), { repo: 'example/other' }),
    ]) {
      expect((await deliver('pull_request', event)).body).toEqual({ moved: [] });
    }
    expect(await taskOf(projectId, id)).toMatchObject({ status: 'in_progress', version: before.version });
  });

  it('leaves in progress a task whose pull request merged when GitHub names no merge commit', async () => {
    await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const pr = `https://github.com/${REPOSITORY}/pull/${number}`;
    const id = await heldNaming(projectId, pr, {}, { commit: newCommit() });
    const event = mergedPullRequest(number, newCommit());

    const answer = await deliver('pull_request', {
      ...event,
      pull_request: { ...event.pull_request, merge_commit_sha: null },
    });
    expect(answer.body).toEqual({ moved: [], kept: [{ id, why: expect.stringMatching(/no merge commit/u) }] });
    expect(await taskOf(projectId, id)).toMatchObject({ status: 'in_progress', work: { pr } });
  });

  it('closes a task once when GitHub sends the same merge again', async () => {
    await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const id = await heldNaming(projectId, `https://github.com/${REPOSITORY}/pull/${number}`);
    const event = mergedPullRequest(number, newCommit());
    const delivery = crypto.randomUUID();

    expect((await deliver('pull_request', event, { id: delivery })).body).toEqual({
      moved: [{ id, stage: 'merged' }],
      closed: [{ id }],
    });
    const closed = await taskOf(projectId, id);
    expect((await deliver('pull_request', event, { id: delivery })).body).toEqual({ moved: [] });
    expect((await taskOf(projectId, id)).version).toBe(closed.version);
    const comments = await runInDurableObject(store(), (instance: TaskStore) =>
      instance.tasks.listComments(projectId, id),
    );
    expect(comments).toHaveLength(1);
  });

  it('never closes a task in progress on a merge a sender reports through POST /api/delivery', async () => {
    const owner = await ownerWithWebhook();
    const projectId = await deployingProject();
    const number = newNumber();
    const pr = `https://github.com/${REPOSITORY}/pull/${number}`;
    const id = await heldNaming(projectId, pr);

    const reported = await asOwner(owner, 'POST', '/api/delivery', {
      repository: REPOSITORY,
      stage: 'merged',
      pullRequests: [number],
      commits: [newCommit()],
    });
    expect(reported).toMatchObject({ status: 200, body: { moved: [] } });
    expect(await taskOf(projectId, id)).toMatchObject({ status: 'in_progress', work: { pr } });
  });
});

describe('the GitHub webhook in Settings', () => {
  const OTHER = Object.freeze({ id: '3e8b1f60-2a4c-4d7e-8f19-6c0a2b4d6e81', name: 'Webhook workspace' });

  /** The owner, signed in and an owner of OTHER too, where these tests save their settings. */
  async function owner(): Promise<Browser> {
    const browser = new Browser();
    await browser.signInAsOwner();
    await addMember(OTHER, (await userIdOf(OWNER_GITHUB_ID))!, 'owner');
    return browser;
  }

  it('shows an owner where GitHub sends and whether a secret is saved, never the secret itself', async () => {
    const browser = await owner();
    const github = (path: string, json?: Body) => asOwner(browser, json ? 'POST' : 'GET', path, json, OTHER.id);
    const url = `${ORIGIN}/api/github/${OTHER.id}`;

    expect(await github('/api/access/github')).toEqual({
      status: 200,
      body: {
        github: {
          url,
          secretSaved: false,
          deployChecks: [],
          updatedAt: null,
          app: null,
          installations: [],
          detected: [],
        },
      },
    });
    expect(await github('/api/access/github', { deployChecks: ['production'] })).toMatchObject({
      status: 400,
      body: { error: 'invalid_request', field: 'secret' },
    });

    const secret = randomSecret();
    const saved = await github('/api/access/github', { secret, deployChecks: [' Workers Builds: app ', 'production'] });
    expect(saved).toEqual({
      status: 200,
      body: {
        github: {
          url,
          secretSaved: true,
          deployChecks: ['Workers Builds: app', 'production'],
          updatedAt: expect.any(String),
          app: null,
          installations: [],
          detected: [],
        },
      },
    });
    expect(JSON.stringify(saved.body)).not.toContain(secret);
    const stored = await env.DB.prepare('SELECT secret FROM access_github_webhooks WHERE workspace_id = ?')
      .bind(OTHER.id)
      .first<{ secret: string }>();
    expect(stored?.secret).toBeTruthy();
    expect(stored?.secret).not.toContain(secret);

    // Deploy checks change alone, and the secret stays.
    expect((await github('/api/access/github', { deployChecks: ['production', 'production'] })).body).toMatchObject({
      github: { secretSaved: true, deployChecks: ['production'] },
    });
    const ping = await deliver('ping', { hook_id: 2 }, { secret, workspaceId: OTHER.id });
    expect(ping.status).toBe(200);

    expect(await github('/api/access/github/remove', {})).toEqual({ status: 200, body: { removed: true } });
    expect((await github('/api/access/github')).body).toMatchObject({ github: { secretSaved: false } });
    expect(await deliver('ping', { hook_id: 2 }, { secret, workspaceId: OTHER.id })).toMatchObject({
      status: 401,
      body: { error: 'bad_signature' },
    });
    expect(await github('/api/access/github/remove', {})).toMatchObject({ status: 404, body: { error: 'not_found' } });
  });

  it('refuses a malformed secret or list of deploy checks', async () => {
    const browser = await owner();
    for (const [body, field] of [
      [{ secret: 'too-short' }, 'secret'],
      [{ secret: `${randomSecret()} with spaces` }, 'secret'],
      [{ secret: 42 }, 'secret'],
      [{ secret: randomSecret(), deployChecks: 'production' }, 'deployChecks'],
      [{ secret: randomSecret(), deployChecks: [''] }, 'deployChecks'],
      [{ secret: randomSecret(), deployChecks: Array.from({ length: 21 }, (_, i) => `check ${i}`) }, 'deployChecks'],
      [{ secret: randomSecret(), events: ['push'] }, undefined],
      [{}, undefined],
    ] as const) {
      const answer = await asOwner(browser, 'POST', '/api/access/github', body, OTHER.id);
      expect(answer.status).toBe(400);
      expect(answer.body).toMatchObject({ error: 'invalid_request' });
      expect(answer.body.field).toBe(field);
    }
  });

  it('is for the workspace’s owners alone, in their own browser', async () => {
    const member = new Browser({ joinTestWorkspace: false });
    await member.signInWithGitHub(1003);
    await addMember(TEST_WORKSPACE, (await userIdOf(1003))!, 'member');
    for (const [method, path] of [
      ['GET', '/api/access/github'],
      ['POST', '/api/access/github'],
      ['POST', '/api/access/github/remove'],
    ] as const) {
      const json = method === 'POST' ? { secret: randomSecret() } : undefined;
      expect(await asOwner(member, method, path, json)).toMatchObject({ status: 403, body: { error: 'owner_only' } });
    }

    const browser = await owner();
    const { tokens } = await connectAgent(browser, [await createProject('Agent')]);
    const asAgent = await call('/api/access/github', {
      headers: { authorization: `Bearer ${tokens.access_token}`, [WORKSPACE_HEADER]: TEST_WORKSPACE.id },
    });
    expect(asAgent.status).toBe(403);
  });
});
