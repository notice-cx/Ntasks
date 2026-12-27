// The HTTP API only adds (docs/api.md#versions): a route keeps every field of
// its answer, with its type, at every later version, and every answer under
// /api names the version. Each file in api-versions/ records the fields one
// version added. This file sends every recorded route through the Worker as
// deployed, as the owner of the test workspace signed in to the web app, and
// compares the answers with the record.
import { BACKUP_FORMAT, RULE_CATALOG, type HomePage, type Rule } from '@ntasks/domain';
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { hex } from '../../src/access/crypto.ts';
import API_VERSIONS from '../../src/api-versions.generated.json';
import { API_VERSION, API_VERSION_HEADER, OLDEST_API_VERSION } from '../../src/version.ts';
import { WORKSPACE_HEADER } from '../../src/workspaces.ts';
import { Browser, call, connectAgent, connectApp, meWithToken } from '../access/client.ts';
import { convertedWebhookSecret, manifestCodeFor, standInForGitHub } from '../access/github.ts';
import { TEST_WORKSPACE } from '../store.ts';
import { compare, expand, merge, observe, observed, withoutValue, type ContractVersion } from './contract.ts';

standInForGitHub();

/** Each version's file, oldest first, as the Worker counts them. */
const RECORD: readonly { readonly name: string; readonly version: ContractVersion }[] = await Promise.all(
  API_VERSIONS.map(async (name) => ({
    name,
    version: ((await import(`../../api-versions/${name}.json`)) as { default: ContractVersion }).default,
  })),
);
const CONTRACT = merge(RECORD.map(({ version }) => version));

/** One answer a route gave. */
interface Sample {
  readonly route: string;
  readonly path: string;
  readonly status: number;
  readonly version: string | null;
  readonly body: unknown;
}

type Body = Record<string, unknown>;

/** Keeps `route`'s answer to `path`, which must be a success. */
async function keep(samples: Sample[], route: string, path: string, response: Response): Promise<Body> {
  const body = response.status === 204 ? {} : await response.json<Body>();
  if (response.status === 204) expect(await response.text()).toBe('');
  samples.push({ route, path, status: response.status, version: response.headers.get(API_VERSION_HEADER), body });
  if (response.status >= 300)
    throw new Error(`${route} (${path}) answered ${response.status}: ${JSON.stringify(body)}`);
  return body;
}

/** Sends `path` as `route` names it, from `browser` in the test workspace, and keeps the answer. */
async function send(samples: Sample[], browser: Browser, route: string, path: string, json?: Body): Promise<Body> {
  const response = await browser.fetch(path, {
    method: route.slice(0, route.indexOf(' ')),
    ...(json === undefined ? {} : { json }),
    headers: { [WORKSPACE_HEADER]: TEST_WORKSPACE.id },
  });
  return keep(samples, route, path, response);
}

/** Calls one MCP tool from `browser`, to set up what the HTTP routes then answer. */
async function tool(browser: Browser, name: string, args: Body): Promise<Body> {
  const response = await browser.fetch('/api/mcp', {
    method: 'POST',
    json: {
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { workspace: TEST_WORKSPACE.id, ...args } },
    },
  });
  const reply = await response.json<{ result?: { isError?: boolean; content: { text: string }[] } }>();
  if (!reply.result || reply.result.isError) throw new Error(`${name}: ${JSON.stringify(reply)}`);
  return JSON.parse(reply.result.content[0]!.text) as Body;
}

const idOf = (body: Body, key: string) => (body[key] as { id: string }).id;

/** X-Hub-Signature-256 of `body` under `secret`, as GitHub signs a delivery. */
async function signed(secret: string, body: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, [
    'sign',
  ]);
  return `sha256=${hex(new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(body))))}`;
}

/** Runs `work` while https://contract.example.com answers with a page and its light and dark icons, in place of the network. */
async function withWebsite<T>(work: () => Promise<T>): Promise<T> {
  const before = globalThis.fetch;
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
  globalThis.fetch = async (input, init) => {
    const url = new Request(input, init).url;
    if (url === 'https://contract.example.com/')
      return new Response(
        '<link rel="icon" href="/icon.png" sizes="64x64"><link rel="icon" href="/dark.png" media="(prefers-color-scheme: dark)">',
        {
          headers: { 'content-type': 'text/html' },
        },
      );
    if (url === 'https://contract.example.com/icon.png' || url === 'https://contract.example.com/dark.png')
      return new Response(png, { headers: { 'content-type': 'image/png' } });
    return before(input, init);
  };
  try {
    return await work();
  } finally {
    globalThis.fetch = before;
  }
}

/** Sends every route the contract records, in states that give each field a value. */
async function drive(): Promise<readonly Sample[]> {
  const samples: Sample[] = [];
  const owner = new Browser();
  await owner.signInAsOwner();
  const as = (route: string, path: string, json?: Body) => send(samples, owner, route, path, json);

  await as('GET /api/version', '/api/version');
  expect(await as('GET /api/home', '/api/home')).toEqual({
    asks: [],
    moreAsks: false,
    hasTasks: false,
    areas: [],
    outcomes: [],
    canDecide: false,
    canManageAreas: true,
  });
  await as('GET /api/access/me', '/api/access/me');
  await as('PATCH /api/access/me', '/api/access/me', { timeZone: 'America/Los_Angeles' });
  await as('GET /api/access/me', '/api/access/me');
  await as('PATCH /api/access/me', '/api/access/me', { timeZone: null });

  const { area } = (await as('POST /api/areas', '/api/areas', { name: 'Archive', prefix: 'docs' })) as {
    area: { areaId: string };
  };
  expect(await as('GET /api/home', '/api/home')).toMatchObject({ hasTasks: false, areas: [{ id: area.areaId }] });
  await as('PATCH /api/areas', '/api/areas', { areaId: area.areaId, name: 'Archive notes' });
  await as('GET /api/areas', '/api/areas');
  const { project } = (await as('POST /api/tasks/projects', '/api/tasks/projects', {
    name: 'Contract',
    prefix: 'ct',
    key: 'contract.example.com',
  })) as { project: { projectId: string } };
  const projectId = project.projectId;
  const inProject = (body: Body = {}) => ({ projectId, ...body });
  await as('PATCH /api/tasks/projects', '/api/tasks/projects', inProject({ deploys: true }));
  await as(
    'PATCH /api/tasks/projects',
    '/api/tasks/projects',
    inProject({ displayName: 'Contract', disabled: false, websiteUrl: null }),
  );
  await withWebsite(() =>
    as('PATCH /api/tasks/projects', '/api/tasks/projects', inProject({ websiteUrl: 'https://contract.example.com' })),
  );
  await as('GET /api/areas', '/api/areas');
  await as('PATCH /api/areas', '/api/areas', { areaId: projectId, name: 'Contract' });
  const field = (body: Body) => as('POST /api/fields', '/api/fields', inProject(body));
  await field({ key: 'severity', name: 'Severity', type: 'single-choice', options: ['low', 'high'] });
  await field({ key: 'points', name: 'Points', type: 'number' });
  await field({ key: 'gone', name: 'Gone', type: 'text' });
  await as('POST /api/fields/:key/retire', '/api/fields/gone/retire', inProject());

  const create = async (body: Body) => (await as('POST /api/tasks', '/api/tasks', inProject(body))).id as string;
  const epic = await create({ title: 'Launch', type: 'epic', priority: 1 });
  const post = await create({
    title: 'Write the launch post',
    description: 'The post that announces the launch.',
    type: 'task',
    priority: 1,
    labels: ['copy'],
    parent: epic,
    acceptance: 'The post is published.',
    notes: 'A first draft exists.',
    design: 'Three short paragraphs.',
    estimateMinutes: 30,
    externalLinks: [{ url: 'https://example.com/pull/1', title: 'The draft', kind: 'pull-request' }],
    fields: { severity: 'high', points: 3 },
    card: {
      valuePerMonth: 120,
      likelihood: 0.4,
      reviewMinutes: 10,
      buildMinutes: 60,
      daysToSignal: 14,
      measurability: 'cohort',
      durability: 1,
      note: 'More visitors read the launch.',
      revenueFamily: 'ads',
      kill: { state: 'Nobody reads it.', date: '2026-12-31' },
    },
    changeClass: 'copy',
  });
  const date = await create({ title: 'Pick the date', parent: epic, labels: ['copy'], dueAt: '2026-11-20' });
  const advert = await create({
    title: 'Buy an advert',
    parent: epic,
    card: { valuePerMonth: 40, likelihood: 0.2, reviewMinutes: 5, daysToSignal: 7, measurability: 'unmeasured' },
  });
  const again = await create({ title: 'Write the launch post again', parent: epic });
  const later = await create({ title: 'Plan the follow-up' });
  const linked = await create({ title: 'Write the notes', parent: epic });
  const unproved = await create({ title: 'Tidy the folder', parent: epic, acceptance: 'The folder has an index.' });
  const decision = await create({ title: 'Ship on Monday?', type: 'decision', labels: ['human'] });
  const declined = await create({ title: 'Translate the post', labels: ['human'] });
  // It waits on the translation, so it relies on a dropped task once the translation is dismissed below.
  const translation = (
    await tool(owner, 'create_task', { project: projectId, title: 'Publish the translation', depends_on: [declined] })
  ).id as string;

  const task = (id: string, part = '') => `/api/tasks/${id}${part}`;
  await as('PATCH /api/tasks/:id', task(post), inProject({ priority: 0 }));
  await as(
    'PATCH /api/tasks/:id',
    task(post),
    inProject({
      claim: true,
      for: 'helper-1',
      work: {
        session: 'session-1',
        worktree: 'worktrees/launch-post',
        branch: 'launch-post',
        pr: 'https://example.com/pull/1',
        commit: 'f00dfeed',
        next: 'Send the draft.',
        touches: ['posts/launch.md'],
      },
    }),
  );
  await as('POST /api/tasks/:id/comments', task(post, '/comments'), inProject({ text: 'Draft ready.' }));
  // Pinned on the epic, a fact shows on each of its tasks; the second corrects the first, which it unpins.
  const { comment: wrong } = (await as(
    'POST /api/tasks/:id/comments',
    task(epic, '/comments'),
    inProject({ text: 'Launch is on 19 November.', pin: true }),
  )) as { comment: { id: string } };
  await as(
    'POST /api/tasks/:id/comments',
    task(epic, '/comments'),
    inProject({ text: 'Launch is on 20 November.', pin: true, unpin: [wrong.id] }),
  );
  await as('POST /api/tasks/:id/close', task(date, '/close'), inProject({ reason: 'Chosen.', commit: 'a1b2c3d4e5f6' }));
  for (const stage of ['merged', 'live'])
    await as('POST /api/delivery', '/api/delivery', { repository: 'example/launch', stage, commits: ['a1b2c3d4e5f6'] });
  await as(
    'POST /api/tasks/:id/close',
    task(advert, '/close'),
    inProject({ reason: 'Bought.', pullRequest: 'https://github.com/example/launch/pull/7' }),
  );
  await as(
    'POST /api/tasks/:id/close',
    task(again, '/close'),
    inProject({ reason: 'Filed twice.', resolution: 'duplicate', duplicateOf: post }),
  );
  await as('PATCH /api/tasks/:id', task(later), inProject({ defer: '2026-12-01' }));
  await tool(owner, 'link_tasks', { task: date, to: post, type: 'merges-after' });
  const checked = (
    await tool(owner, 'create_task', {
      project: projectId,
      title: 'Check the links',
      parent: epic,
      model: 'claude-sonnet-5-5',
    })
  ).id as string;
  // Through a helper agent and a session, with a test run on the comment and on the close.
  await tool(owner, 'claim_task', {
    task: checked,
    model: 'claude-sonnet-5-5',
    for: 'link-check-1',
    session: 'session-1',
  });
  const linksPass = { command: 'pnpm test', result: 'passed', passed: 12, failed: 0, commit: 'c0ffee12' };
  await tool(owner, 'comment_on_task', { task: checked, text: 'Every link answers.', test: linksPass });
  await tool(owner, 'close_task', {
    task: checked,
    reason: 'Checked.',
    commit: 'c0ffee12',
    model: 'claude-sonnet-5-5',
    test: linksPass,
  });
  const held = (await tool(owner, 'create_task', { project: projectId, title: 'Fix the links' })).id as string;
  await tool(owner, 'claim_task', { task: held, model: 'claude-sonnet-5-5' });
  await as(
    'POST /api/tasks/:id/close',
    task(linked, '/close'),
    inProject({ reason: 'Written.', link: 'https://example.com/notes' }),
  );
  await as(
    'POST /api/tasks/:id/close',
    task(unproved, '/close'),
    inProject({
      reason: 'Tidied.',
      checks: [{ criterion: 'The folder has an index.', evidence: 'Opened the index.' }],
    }),
  );
  for (const title of ['Schedule the launch', 'Tell the team']) {
    await tool(owner, 'create_task', { project: projectId, title, parent: epic, depends_on: [decision] });
  }
  const impact = `/decision-impact?project=${projectId}&limit=1`;
  const firstImpact = await as('GET /api/tasks/:id/decision-impact', task(decision, impact));
  await as('GET /api/tasks/:id/decision-impact', task(decision, `${impact}&after=${String(firstImpact.next)}`));
  await as('POST /api/tasks/:id/dismiss', task(declined, '/dismiss'), inProject({ reason: 'Not this time.' }));

  const offer = async (title: string, question: string, parent?: string) =>
    (
      await tool(owner, 'create_task', {
        project: projectId,
        title,
        ...(parent === undefined ? {} : { parent }),
        labels: ['human'],
        choices: {
          question,
          options: [
            { key: 'a', label: 'Launch day', recommended: true },
            { key: 'b', label: 'It is here' },
          ],
        },
      })
    ).id as string;
  const plan = '/api/areas/:areaId/projects';
  const plans = `/api/areas/${projectId}/projects`;
  const projectRoute = `GET ${plan}/:projectId`;
  const projectPath = `${plans}/${epic}`;
  await as('GET /api/tasks/:id', `${task(post)}?area=${projectId}`);
  await as(`POST ${plan}`, plans, { epicId: epic });
  const nextLaunch = idOf(
    await as(`POST ${plan}`, plans, { title: 'Prepare the next launch', acceptance: 'The launch is ready.' }),
    'project',
  );
  await as(`GET ${plan}`, `${plans}?limit=1`);
  const phase = await create({ title: 'Publish the release', type: 'epic', parent: epic });
  await as(
    'POST /api/tasks/:id/close',
    task(phase, '/close'),
    inProject({ reason: 'The post is enough.', resolution: 'no-longer-needed' }),
  );
  const choice = await offer('Pick the headline', 'Which headline?', epic);
  // A parked task answers `parked` in the Project's progress.
  const parkedPost = await create({ title: 'Translate the launch post', parent: epic });
  await tool(owner, 'update_task', { task: parkedPost, status: 'deferred' });
  await as(projectRoute, projectPath);
  await as(projectRoute, `${projectPath}?limit=1`);
  const currentWork = await as(projectRoute, `${projectPath}?includeClosed=false`);
  expect((currentWork.children as { id: string }[]).map(({ id }) => id)).not.toContain(date);
  await as('POST /api/tasks/:id/respond', task(decision, '/respond'), inProject({ response: 'Yes, Monday.' }));
  await as('POST /api/tasks/:id/choose', task(choice, '/choose'), inProject({ option: 'a', note: 'Shorter.' }));
  await as(projectRoute, projectPath);
  // A pick without a note answers no `choice.note`.
  const unexplained = await offer('Pick the subtitle', 'Which subtitle?');
  await as('POST /api/tasks/:id/choose', task(unexplained, '/choose'), inProject({ option: 'b' }));

  const deploy = (await tool(owner, 'create_task', { project: projectId, title: 'Deploy the post' })).id as string;
  const approval = idOf(
    await tool(owner, 'request_human_approval', { task: deploy, reason: 'Publish the post.' }),
    'approval',
  );
  await as('POST /api/gates/:id/resolve', `/api/gates/${approval}/resolve`, inProject());
  const declinedApproval = idOf(
    await tool(owner, 'request_human_approval', { task: deploy, reason: 'Publish another post.' }),
    'approval',
  );
  await as('POST /api/gates/:id/decline', `/api/gates/${declinedApproval}/decline`, inProject());

  const update = (await tool(owner, 'create_task', { project: projectId, title: 'Update the server' })).id as string;
  const performed = idOf(
    await tool(owner, 'request_human_approval', {
      task: update,
      reason: 'Update the server to main.',
      // An approval that gates a pull request names it as the task's pullRequest.
      pr: 'https://github.com/example/site/pull/7',
    }),
    'approval',
  );
  const check = await create({ title: 'Verify the server update' });
  await tool(owner, 'link_tasks', { task: update, to: check, type: 'blocks' });
  await tool(owner, 'claim_task', { task: check });
  const releasePreview = (await as('GET /api/home', '/api/home')) as unknown as HomePage;
  expect(releasePreview.asks.find((ask) => ask.taskId === performed)).toMatchObject({
    pullRequest: 'https://github.com/example/site/pull/7',
    otherBlocker: { id: check, title: 'Verify the server update' },
  });
  await as('POST /api/gates/:id/performed', `/api/gates/${performed}/performed`, inProject({ note: 'Done here.' }));

  const mailing = (await tool(owner, 'create_task', { project: projectId, title: 'Email the list' })).id as string;
  const relayed = idOf(
    await tool(owner, 'request_human_approval', { task: mailing, reason: 'Email the list.' }),
    'approval',
  );
  const { proposalVersion } = await tool(owner, 'get_task', { task: relayed });
  await tool(owner, 'reconcile_task', {
    task: relayed,
    action: 'approved',
    proposal_version: proposalVersion,
    quote: 'Send it.',
    source: 'comment:example',
  });
  await as('POST /api/tasks/:id/dispute', task(relayed, '/dispute'), inProject());

  const ask = async (title: string) => {
    const waiting = (await tool(owner, 'create_task', { project: projectId, title })).id as string;
    const asked = await tool(owner, 'request_human_action', {
      task: waiting,
      title,
      context: 'The demo still runs the old release.',
      steps: [
        { text: 'On the demo host, update to the release.', command: './update.sh --commit a1b2c3d4' },
        { text: 'Open the demo and sign in.' },
      ],
    });
    return idOf(asked, 'request');
  };
  const step = (gate: string, body: Body) =>
    as('POST /api/gates/:id/steps', `/api/gates/${gate}/steps`, inProject(body));
  const stuck = await ask('Update the demo');
  await step(stuck, { step: 2, done: true, note: 'Signed in as a visitor.' });
  await step(stuck, { step: 1, stuck: 'The host asks for a password.' });
  const done = await ask('Update the staging copy');
  await step(done, { step: 2, done: true });
  await step(done, { step: 1, done: true });

  // Tasks accepted as done on a person's own call: in the web app, relayed by an agent, and through a connected app.
  const criteria = '- Contributions are live.\n- An accountant confirms the tax treatment.';
  const acceptable = async (title: string) =>
    (await tool(owner, 'create_task', { project: projectId, title, acceptance: criteria })).id as string;
  const shownOn = async (id: string) => (await tool(owner, 'get_task', { task: id })).proposalVersion as string;
  const contributions = await acceptable('Take contributions');
  await as(
    'POST /api/tasks/:id/accept',
    task(contributions, '/accept'),
    inProject({ met: [1], reason: 'I accept the tax risk.', proposalVersion: await shownOn(contributions) }),
  );
  const donations = await acceptable('Take donations');
  await tool(owner, 'reconcile_task', {
    task: donations,
    action: 'accepted',
    met: [1, 2],
    proposal_version: await shownOn(donations),
    quote: 'Close it, both are done.',
    source: 'comment:example',
  });

  const overview = `/api/areas/${projectId}/overview`;
  await as('GET /api/areas/:areaId/overview', overview);
  const goals = `/api/areas/${projectId}/goals`;
  const criterion = {
    measure: 'Median logging time',
    population: 'Pilot participants',
    unit: 'seconds',
    comparison: 'lt',
    target: 30,
  };
  const sampleGoal = idOf(
    await as('POST /api/areas/:areaId/goals', goals, { title: 'Log meals faster', criterion }),
    'goal',
  );
  const goal = `${goals}/${sampleGoal}`;
  await as('GET /api/areas/:areaId/goals/:goalId', goal);
  await as('PATCH /api/areas/:areaId/goals/:goalId', goal, { version: 1, title: 'Log repeat meals faster' });
  await as('POST /api/areas/:areaId/goals/:goalId/observations', `${goal}/observations`, {
    version: 2,
    criterionVersion: 1,
    value: 26,
    population: criterion.population,
    unit: criterion.unit,
    source: 'https://example.com/pilot',
    observedAt: '2026-11-06T13:20:00.000Z',
  });
  const request = { area: projectId, title: 'Reduce retry time', criterion };
  const createdGoal = await tool(owner, 'create_goal', request);
  expect(await tool(owner, 'create_goal', request)).toMatchObject({ goal: createdGoal.goal, replayed: true });
  await as('GET /api/areas/:areaId/goals', `${goals}?limit=1`);
  await as('GET /api/areas/:areaId/goals/:goalId', `${goal}?history=1`);
  await as('GET /api/areas/:areaId/goals/:goalId', `${goal}?history=1&limit=1`);

  const madeProject = await tool(owner, 'create_bounded_project', { area: projectId, title: 'Meal improvements' });
  expect(madeProject.lint).toEqual({ missing: ['## Purpose', '## Scope', '## Execution'] });
  const planned = idOf(madeProject, 'project');
  await as('PATCH /api/areas/:areaId/overview', overview, { taskId: planned, goalId: sampleGoal });
  const linkedProject = await as(
    'GET /api/areas/:areaId/projects/:projectId',
    `/api/areas/${projectId}/projects/${planned}`,
  );
  const childPage = await as(
    'GET /api/areas/:areaId/projects/:projectId',
    `/api/areas/${projectId}/projects/${planned}?parent=${planned}`,
  );
  expect(childPage).not.toHaveProperty('project');
  expect(linkedProject.project).toMatchObject({
    goal: { id: sampleGoal, title: 'Log repeat meals faster', criterion },
  });
  const planPhase = await create({ title: 'Try with pilot participants', type: 'epic', parent: planned });
  const planLeaf = await create({ title: 'Time the first repeat log', parent: planPhase });
  const planning = {
    project: { id: planned, title: 'Meal improvements' },
    goal: { id: sampleGoal, title: 'Log repeat meals faster' },
  };
  for (const id of [planned, planLeaf]) {
    const detail = await as('GET /api/tasks/:id', `${task(id)}?area=${projectId}`);
    expect(detail.planning).toEqual(planning);
  }
  await as('PATCH /api/areas/:areaId/overview', overview, { taskId: donations, goalId: sampleGoal });
  expect((await as('GET /api/tasks/:id', `${task(donations)}?area=${projectId}`)).planning).toEqual({
    project: null,
    goal: planning.goal,
  });
  await as('GET /api/areas/:areaId/overview', `${overview}?limit=1`);
  const group = await as('GET /api/areas/:areaId/overview', `${overview}?goalId=${sampleGoal}&limit=1`);
  const firstRoots = (group.goals as { roots: { nextCursor: string } }[])[0]!.roots;
  await as('GET /api/areas/:areaId/overview', `${overview}?goalId=${sampleGoal}&cursor=${firstRoots.nextCursor}`);
  await as('GET /api/areas/:areaId/overview', `${overview}?goalId=loose&limit=1`);
  await as('PATCH /api/areas/:areaId/overview', overview, { taskId: donations, goalId: null });
  expect((await as('GET /api/tasks/:id', `${task(donations)}?area=${projectId}`)).planning).toBeNull();

  await as('GET /api/tasks/projects', '/api/tasks/projects');
  await as('GET /api/tasks/capabilities', '/api/tasks/capabilities');
  await as('GET /api/task-templates', '/api/task-templates');
  await as('GET /api/tasks', `/api/tasks?project=${projectId}`);
  await as('GET /api/tasks', `/api/tasks?project=${projectId}&status=closed&closedDays=56`);
  await as('GET /api/tasks', `/api/tasks?project=${projectId}&field.severity=high`);
  await as('GET /api/tasks', `/api/tasks?project=${projectId}&stage=committed,built,merged,live`);
  await as('GET /api/tasks', `/api/tasks?project=${projectId}&activity=active,quiet,stalled`);
  await as('GET /api/tasks', `/api/tasks?project=${projectId}&externalLinks=none`);
  const page = await as('GET /api/tasks?label', `/api/tasks?area=${projectId}&label=copy&limit=1`);
  await as('GET /api/tasks?label', `/api/tasks?project=${projectId}&label=copy&after=${String(page.next)}`);
  await as('GET /api/tasks/search', '/api/tasks/search?q=launch');
  for (const id of [
    post,
    date,
    advert,
    linked,
    unproved,
    choice,
    approval,
    relayed,
    stuck,
    done,
    donations,
    translation,
    checked,
  ])
    await as('GET /api/tasks/:id', `${task(id)}?project=${projectId}`);
  for (const id of [post, checked])
    await as('GET /api/tasks/:id/history', `${task(id, '/history')}?project=${projectId}`);
  await as('GET /api/changes', `/api/changes?after=0&project=${projectId}`);
  await as('GET /api/fields', `/api/fields?project=${projectId}`);
  // Nothing has merged yet, so agent statistics count no change shipped.
  await as('GET /api/tasks/agent-stats', `/api/tasks/agent-stats?project=${projectId}`);
  // An epic finished, so the wins feed answers every kind of win: a change shipped, an answer and an epic.
  const wrapUp = await create({ title: 'Wrap up the launch', type: 'epic' });
  const recap = await create({ title: 'Write the recap', parent: wrapUp });
  for (const id of [recap, wrapUp])
    await as('POST /api/tasks/:id/close', task(id, '/close'), inProject({ reason: 'Done.' }));
  const review = await create({ title: 'Review the launch plan', parent: nextLaunch });
  await as('POST /api/tasks/:id/close', task(review, '/close'), inProject({ reason: 'Plan reviewed.' }));
  expect(await as(projectRoute, `${plans}/${nextLaunch}`)).toMatchObject({
    project: { status: 'closed', progress: { done: 1, total: 1, needsVerification: false } },
  });
  await as(
    'POST /api/tasks/:id/close',
    task(nextLaunch, '/close'),
    inProject({
      reason: 'Launch plan verified.',
      checks: [{ criterion: 'The launch is ready.', evidence: 'Checked the plan.' }],
    }),
  );
  // The pull request and the agent's commit closed above merge.
  await as('POST /api/delivery', '/api/delivery', {
    repository: 'example/launch',
    stage: 'merged',
    pullRequests: ['https://github.com/example/launch/pull/7'],
    commits: ['c0ffee12'],
  });
  await as('GET /api/tasks/agent-stats', `/api/tasks/agent-stats?project=${projectId}`);
  await as('GET /api/tasks/wins', '/api/tasks/wins');
  await as('GET /api/tasks/wins', `/api/tasks/wins?project=${projectId}&timeZone=America/Los_Angeles`);
  // Back to the oldest days the feed reaches, where it offers no earlier ones.
  let earlier = (await as('GET /api/tasks/wins', `/api/tasks/wins?project=${projectId}`)).earlier;
  while (typeof earlier === 'string')
    earlier = (await as('GET /api/tasks/wins', `/api/tasks/wins?project=${projectId}&before=${earlier}`)).earlier;
  // The project was made today, so its earlier days are not recorded and today's are.
  await as('GET /api/tasks/burndown', '/api/tasks/burndown');
  await as('GET /api/tasks/burndown', `/api/tasks/burndown?project=${projectId}&timeZone=America/Los_Angeles`);
  let next: unknown = null;
  do {
    const backup = `/api/backup?format=${BACKUP_FORMAT}`;
    next = (await as('GET /api/backup', next === null ? backup : `${backup}&page=${String(next)}`)).next;
  } while (next !== null);

  const { workspace } = (await as('POST /api/workspaces', '/api/workspaces', { name: 'Second' })) as {
    workspace: { workspaceId: string };
  };
  await as('PATCH /api/workspaces', '/api/workspaces', { workspaceId: workspace.workspaceId, name: 'Second, renamed' });
  await as('GET /api/workspaces', '/api/workspaces');
  // A workspace with no project records no day at all.
  const unrecorded = await owner.fetch('/api/tasks/burndown', {
    headers: { [WORKSPACE_HEADER]: workspace.workspaceId },
  });
  await keep(samples, 'GET /api/tasks/burndown', '/api/tasks/burndown', unrecorded);
  await as('POST /api/access/invitations', '/api/access/invitations', { githubLogin: 'person-2201' });
  const revoked = (await as('POST /api/access/invitations', '/api/access/invitations', { githubLogin: 'person-2202' }))
    .invitation as { invitationId: string };
  const member = new Browser({ joinTestWorkspace: false });
  await member.signInWithGitHub(2201);
  const { members } = (await as('GET /api/access/members', '/api/access/members')) as {
    members: { userId: string; githubLogin: string }[];
  };
  await as('POST /api/access/invitations/:id/revoke', `/api/access/invitations/${revoked.invitationId}/revoke`, {});
  const joined = members.find((entry) => entry.githubLogin === 'person-2201')!;
  await as('POST /api/access/members/:id/remove', `/api/access/members/${joined.userId}/remove`, {});

  const { client, tokens } = await connectAgent(owner, { areas: [projectId], all: [workspace.workspaceId] });
  // The page an agent names when it registers, which the stand-in client leaves out.
  await env.DB.prepare('UPDATE auth_oauth_client SET uri = ? WHERE client_id = ?')
    .bind('https://agent.example.com', client.clientId)
    .run();
  await keep(samples, 'GET /api/access/me', '/api/access/me', await meWithToken(tokens.access_token));
  // Home joins a pending choice to the work it releases and preserves actual grant and actor boundaries.
  await as('PATCH /api/areas/:areaId/overview', overview, { taskId: epic, goalId: sampleGoal });
  const pending = (
    await tool(owner, 'create_task', {
      area: projectId,
      title: 'Choose how to reuse a meal',
      type: 'decision',
      parent: epic,
      priority: 0,
      labels: ['human'],
      description: 'Repeat meals are common in the pilot.',
      choices: {
        question: 'How should people reuse a meal?',
        options: [
          { key: 'a', label: 'Save repeat meals', detail: 'Avoid entering every ingredient again.', recommended: true },
          { key: 'b', label: 'Keep manual entry' },
        ],
      },
    })
  ).id as string;
  const released = await create({ title: 'Build saved meals', parent: epic });
  await tool(owner, 'link_tasks', { task: released, to: pending, type: 'blocks' });
  const independent = await create({ title: 'Improve the meal input label', parent: epic });
  const standalone = await tool(owner, 'create_task', { area: area.areaId, title: 'Check the archive' });
  await tool(owner, 'claim_task', { task: standalone.id });
  const hidden = await tool(owner, 'create_task', {
    area: area.areaId,
    title: 'Review archive retention',
    priority: 0,
    labels: ['human'],
  });
  const proof = 'https://example.com/pilot/report';
  const agentHeaders = {
    authorization: `Bearer ${tokens.access_token}`,
    'content-type': 'application/json',
    [WORKSPACE_HEADER]: TEST_WORKSPACE.id,
  };
  const outcomeTask = await create({ title: 'Summarize the pilot evidence', parent: epic });
  const closeAsAgent = async (fields: Body) => {
    const reported = await call('/api/mcp', {
      method: 'POST',
      headers: agentHeaders,
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name: 'close_task',
          arguments: { ...fields, workspace: TEST_WORKSPACE.id, model: 'claude-sonnet-5-5' },
        },
      }),
    });
    const reply = await reported.json<{ result?: { isError?: boolean; content?: unknown[] } }>();
    expect(reply).toMatchObject({ result: { content: expect.any(Array) } });
    expect(reply.result?.isError).not.toBe(true);
  };
  await closeAsAgent({ task: outcomeTask, reason: 'Recorded the pilot results.', link: proof, test: linksPass });
  const publish = await create({ title: 'Publish the pilot onboarding page', parent: epic });
  const publishCommit = 'feed0123';
  const publishPr = 'https://github.com/example/launch/pull/32';
  await closeAsAgent({ task: publish, reason: 'Added the pilot sign-up page.', commit: publishCommit, pr: publishPr });
  const retired = await create({ title: 'Schedule a separate pilot review', parent: epic });
  const retireReason = 'The weekly review already covers the pilot.';
  await closeAsAgent({
    task: retired,
    reason: retireReason,
    resolution: 'already-handled',
  });
  const home = (await as('GET /api/home', '/api/home')) as unknown as HomePage;
  const pendingTask = await as('GET /api/tasks/:id', `${task(pending)}?project=${projectId}`);
  expect(home.hasTasks).toBe(true);
  expect(home.asks[0]).toMatchObject({
    taskId: pending,
    canDecide: true,
    project: { id: epic },
    question: 'How should people reuse a meal?',
    filedBy: (pendingTask.task as { filedBy: string }).filedBy,
    recommendation: { key: 'a', detail: 'Avoid entering every ingredient again.' },
    impact: [{ id: released, ready: true }],
  });
  expect(home.asks[0]!.impact.map(({ id }) => id)).not.toContain(independent);
  expect(home.asks.map(({ taskId }) => taskId)).toContain(hidden.id);
  expect(home.areas.find(({ id }) => id === projectId)).toMatchObject({
    goal: { id: sampleGoal, latestObservation: { value: 26 } },
    project: { id: epic },
  });
  expect(home.areas.find(({ id }) => id === area.areaId)?.standalone).toMatchObject({ id: standalone.id });
  expect(home.outcomes.find(({ taskId }) => taskId === outcomeTask)).toMatchObject({
    taskId: outcomeTask,
    kind: 'closed',
    actor: expect.stringMatching(/^agent:/u),
    proof: { url: proof },
  });
  expect(home.outcomes.find(({ taskId }) => taskId === retired)).toMatchObject({
    kind: 'closed',
    actor: expect.stringMatching(/^agent:/u),
    resolution: 'already-handled',
    summary: retireReason,
    proof: null,
  });
  const pilotActivity = await as('GET /api/tasks/wins', `/api/tasks/wins?project=${projectId}`);
  expect(pilotActivity.results).toContainEqual(
    expect.objectContaining({ id: outcomeTask, link: proof, check: 'pnpm test' }),
  );
  expect(home.outcomes.find(({ taskId }) => taskId === outcomeTask)?.deliveryStage).toBeUndefined();
  expect(home.outcomes.find(({ taskId }) => taskId === publish)).toMatchObject({
    kind: 'closed',
    deliveryStage: 'built',
    proof: { url: publishPr },
  });
  for (const stage of ['merged', 'live']) {
    await as('POST /api/delivery', '/api/delivery', {
      repository: 'example/launch',
      stage,
      commits: [publishCommit],
      pullRequests: [publishPr],
    });
  }
  const shippedHome = (await as('GET /api/home', '/api/home')) as unknown as HomePage;
  expect(shippedHome.outcomes.find(({ taskId }) => taskId === publish)).toMatchObject({
    kind: 'closed',
    deliveryStage: 'live',
    proof: { url: publishPr },
  });
  const scoped = await keep(
    samples,
    'GET /api/tasks/capabilities',
    '/api/tasks/capabilities',
    await call('/api/tasks/capabilities', { headers: agentHeaders }),
  );
  expect(scoped.writableAreas).toEqual(['contract.example.com']);
  const agentHome = (await keep(
    samples,
    'GET /api/home',
    '/api/home',
    await call('/api/home', { headers: agentHeaders }),
  )) as unknown as HomePage;
  expect(agentHome.areas.map(({ id }) => id)).toEqual([projectId]);
  expect(agentHome.asks[0]).toMatchObject({ taskId: pending, canDecide: false });
  expect(agentHome.asks.map(({ taskId }) => taskId)).not.toContain(hidden.id);
  expect(agentHome).toMatchObject({ canDecide: false, canManageAreas: false });

  await as('POST /api/tasks/:id/choose', task(pending, '/choose'), inProject({ option: 'a' }));
  await as(
    'PATCH /api/tasks/:id',
    task(retired),
    inProject({
      next: {
        queued: true,
        reopen: true,
        note: 'Recheck the regular review agenda.',
        until: '2099-01-01',
        source: 'Weekly review 2026-W46',
      },
    }),
  );
  await as('PATCH /api/areas/:areaId/overview', overview, { taskId: epic, goalId: null });
  const answeredHome = (await as('GET /api/home', '/api/home')) as unknown as HomePage;
  expect(answeredHome.areas.find(({ id }) => id === projectId)).toMatchObject({ goal: null, project: { id: epic } });
  expect(answeredHome.asks.map(({ taskId }) => taskId)).not.toContain(pending);
  expect(answeredHome.outcomes.map(({ taskId }) => taskId)).not.toContain(retired);
  await as(
    'PATCH /api/tasks/:id',
    task(outcomeTask),
    inProject({ next: { queued: true, reopen: true, note: 'Check the results again.' } }),
  );
  const reopenedHome = (await as('GET /api/home', '/api/home')) as unknown as HomePage;
  expect(reopenedHome.outcomes.map(({ taskId }) => taskId)).not.toContain(outcomeTask);
  const replacementPr = 'https://github.com/example/launch/pull/33';
  await as(
    'PATCH /api/tasks/:id',
    task(publish),
    inProject({ next: { queued: true, reopen: true, note: 'Replace the pilot page.' } }),
  );
  await as(
    'POST /api/tasks/:id/close',
    task(publish, '/close'),
    inProject({ reason: 'Replaced the pilot page.', pullRequest: replacementPr }),
  );
  await as('POST /api/delivery', '/api/delivery', {
    repository: 'example/launch',
    stage: 'merged',
    pullRequests: [replacementPr],
  });
  const replacedHome = (await as('GET /api/home', '/api/home')) as unknown as HomePage;
  const originalOutcome = replacedHome.outcomes.find(({ taskId }) => taskId === publish);
  expect(originalOutcome).toMatchObject({ proof: { url: publishPr } });
  expect(originalOutcome?.deliveryStage).toBeUndefined();
  const { tasks: afterAnswer } = await as(
    'GET /api/tasks/:id/decision-impact',
    task(pending, `/decision-impact?project=${projectId}&answered=true`),
  );
  expect(afterAnswer).toEqual([{ id: released, title: 'Build saved meals', ready: true }]);
  const { reviews } = await tool(owner, 'list_maintenance_reviews', { area: projectId });
  for (const [taskId, outcome] of [
    [decision, 'routine'],
    [pending, 'follow_up'],
  ] as const) {
    const source = (reviews as Body[]).find((item) => item.taskId === taskId)!;
    const recorded = await tool(owner, 'resolve_maintenance_review', {
      area: projectId,
      review: source.id,
      outcome,
      reason:
        outcome === 'routine' ? 'The release plan already covers Monday.' : 'Adjust the pilot brief for saved meals.',
    });
    const result = await as(
      'GET /api/tasks/:id/decision-impact',
      task(taskId, `/decision-impact?project=${projectId}&answered=true`),
    );
    expect(result.review).toEqual(recorded);
    expect(await tool(owner, 'get_decision_impact', { task: taskId, answered: true })).toEqual(result);
  }

  await as('GET /api/access/agents', '/api/access/agents');
  const { action, effect, instruction } = RULE_CATALOG.find(({ action }) => action === 'dismiss_stale_review')!;
  const { rule } = (await as('POST /api/rules', '/api/rules', {
    instruction,
    areaIds: [projectId],
    action,
    effect,
    repository: 'example/launch',
  })) as { rule: Rule };
  const rulePath = `/api/rules/${rule.id}`;
  const claim = await call('/api/mcp', {
    method: 'POST',
    headers: agentHeaders,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'claim_task', arguments: { workspace: TEST_WORKSPACE.id, task: rule.taskId } },
    }),
  });
  const claimed = await claim.json<{ result?: { isError?: boolean; content?: { text: string }[] } }>();
  expect(claimed).toMatchObject({ result: { content: expect.any(Array) } });
  expect(claimed.result?.isError, claimed.result?.content?.[0]?.text).not.toBe(true);
  const reviewPath = `${rulePath}/review`;
  const ruleReview = await call(reviewPath, {
    method: 'POST',
    headers: agentHeaders,
    body: JSON.stringify({
      version: rule.version,
      summary:
        '## Why\nOutdated reviews block completed work.\n## Purpose\nClear outdated reviews when all conditions pass.\n## Scope\nOnly example/launch.\n## Execution\nThe connected tool verifies the current commit, checks, discussions and independent review before dismissal.',
      evidence: 'The owner’s catalog instruction names the checks and the rule specifies one repository.',
      adaptations: [
        { areaId: projectId, details: 'The launch tool verifies the exact review and head commit before dismissal.' },
      ],
    }),
  });
  const active = (await keep(samples, 'POST /api/rules/:id/review', reviewPath, ruleReview)).rule as Rule;
  expect(active.status).toBe('active');
  await as('GET /api/rules', '/api/rules');
  await as('GET /api/rules/:id', rulePath);
  const target = { areaId: projectId, repository: 'example/launch' };
  expect(
    await as('POST /api/rules/check', '/api/rules/check', { ...target, action: 'dismiss_stale_review' }),
  ).toMatchObject({ outcome: 'allow', enforcement: 'external', matches: [{ id: rule.id }] });
  const service = (body: Body) => as('POST /api/access/services', '/api/access/services', body);
  const reporter = (await service({ name: 'Review checks', grants: [{ projectId, access: 'write' }] })).service as {
    id: string;
    token: string;
  };
  const links = await create({ title: 'Test the footer', acceptance: 'Help opens the guide.' });
  const revision = 'a'.repeat(40);
  const checkPath = task(links);
  const detail = () => as('GET /api/tasks/:id', checkPath + '?area=' + projectId);
  const destination = await offer('Pick the Help destination', 'Where should Help lead?');
  await tool(owner, 'link_tasks', { task: links, to: destination, type: 'related' });
  await as('POST /api/tasks/:id/choose', task(destination, '/choose'), inProject({ option: 'a' }));
  await tool(owner, 'claim_task', {
    task: links,
    branch: 'footer',
    pr: 'https://github.com/example/launch/pull/13',
    commit: revision,
    next: 'Check Help.',
  });
  for (const commit of ['b'.repeat(40), revision]) {
    await tool(owner, 'comment_on_task', {
      task: links,
      text: 'Check failed.',
      test: { command: 'links', result: 'failed', commit },
    });
  }
  await as('POST /api/tasks/:id/verification', checkPath + '/verification', {
    serviceId: reporter.id,
    required: [1],
    version: (await detail()).verificationVersion,
  });
  await tool(owner, 'update_task', { task: links, assignee: '' });
  const beforeResult = await detail();
  expect(beforeResult.continuation).toMatchObject({ decisions: [{ id: destination, answer: 'Launch day' }] });
  const resultPath = checkPath + '/results';
  await keep(
    samples,
    'POST /api/tasks/:id/results',
    resultPath,
    await call(resultPath, {
      method: 'POST',
      headers: { ...agentHeaders, authorization: 'Bearer ' + reporter.token },
      body: JSON.stringify({
        version: beforeResult.verificationVersion,
        plan: (beforeResult.continuation as { verification: { id: string } }).verification.id,
        number: 1,
        commit: revision,
        result: 'passed',
        evidence: 'Help opened the guide.',
      }),
    }),
  );
  await detail();
  const reportPath = `${rulePath}/report`;
  const reportInput = {
    version: active.version,
    areaId: projectId,
    outcome: 'confirmed',
    detail: 'The connected tool confirmed dismissal of the outdated review.',
  };
  const reportAs = (token: string, input = reportInput) =>
    call(reportPath, {
      method: 'POST',
      headers: { ...agentHeaders, authorization: `Bearer ${token}`, 'x-ntasks-on-behalf-of': 'BuildBot' },
      body: JSON.stringify(input),
    });
  expect((await reportAs(tokens.access_token)).status).toBe(403);
  expect((await reportAs(reporter.token, { ...reportInput, areaId: area.areaId })).status).toBe(404);
  expect((await reportAs(reporter.token, { ...reportInput, version: active.version + 1 })).status).toBe(409);
  const report = await reportAs(reporter.token);
  expect(report.status).toBe(204);
  await keep(samples, 'POST /api/rules/:id/report', reportPath, report);
  expect(await as('GET /api/rules/activity', '/api/rules/activity?limit=1')).toMatchObject({
    events: [{ ruleId: rule.id, event: { actor: 'service:Review checks', kind: 'confirmed', areaId: projectId } }],
  });
  const paused = (await as('PATCH /api/rules/:id', rulePath, { version: active.version, operation: 'pause' }))
    .rule as Rule;
  expect(await as('GET /api/rules/activity', '/api/rules/activity?limit=1')).toMatchObject({
    events: [{ ruleId: rule.id, event: { kind: 'paused' } }],
  });
  const resumed = (await as('PATCH /api/rules/:id', rulePath, { version: paused.version, operation: 'resume' }))
    .rule as Rule;
  expect(await as('GET /api/rules/:id', rulePath)).toMatchObject({
    rule: {
      status: 'draft',
      previous: { version: active.version, instruction: active.instruction, summary: active.summary, applies: false },
    },
  });
  await as('POST /api/access/agents/:id/revoke', `/api/access/agents/${client.clientId}/revoke`, {});
  await service({ name: 'Deploys', grants: [{ projectId, access: 'write' }] });
  const backups = (await service({ name: 'Backups', backup: true })).service as { id: string };
  await as('POST /api/access/services/:id/revoke', `/api/access/services/${backups.id}/revoke`, {});
  await as('GET /api/access/services', '/api/access/services');

  // GitHub's deliveries, signed with the secret the owner saves: one moves a task, and a ping moves none.
  // The owner sets GitHub up in a browser of its own, so these sign-in routes count against another address's limit.
  const hub = new Browser();
  await hub.signInAsOwner();
  const inHub = (route: string, path: string, json?: Body) => send(samples, hub, route, path, json);
  const secret = 'contract-webhook-secret-0123456789abcdef';
  await inHub('GET /api/access/github', '/api/access/github');
  await inHub('POST /api/access/github', '/api/access/github', { secret, deployChecks: ['Deploy'] });
  const deployed = await create({ title: 'Deploy the launch page' });
  await as(
    'POST /api/tasks/:id/close',
    task(deployed, '/close'),
    inProject({ reason: 'Live.', commit: 'c3d4e5f6a7b8' }),
  );
  const checkRun = {
    action: 'completed',
    check_run: {
      name: 'Deploy',
      conclusion: 'success',
      head_sha: 'c3d4e5f6a7b8',
      check_suite: { head_branch: 'main' },
    },
    repository: { full_name: 'example/launch', default_branch: 'main' },
  };
  // A merge closes the task in progress whose work names its pull request, and keeps one labelled keep-open.
  const merging = await create({ title: 'Write the launch email' });
  const optedOut = await create({ title: 'Write the launch emails', labels: ['keep-open'] });
  for (const id of [merging, optedOut])
    await tool(owner, 'claim_task', { task: id, pr: 'https://github.com/example/launch/pull/41' });
  const merged = {
    action: 'closed',
    pull_request: {
      html_url: 'https://github.com/example/launch/pull/41',
      merged: true,
      merge_commit_sha: 'd4e5f6a7b8c9',
      base: { ref: 'main' },
    },
    repository: { full_name: 'example/launch', default_branch: 'main' },
  };
  for (const [event, payload] of [
    ['pull_request', merged],
    ['check_run', checkRun],
    ['ping', { hook_id: 1 }],
  ] as const) {
    const body = JSON.stringify(payload);
    const path = `/api/github/${TEST_WORKSPACE.id}`;
    const delivery = await call(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-hub-signature-256': await signed(secret, body),
      },
      body,
    });
    await keep(samples, 'POST /api/github/:workspaceId', path, delivery);
  }
  await inHub('POST /api/access/github/remove', '/api/access/github/remove', {});

  // Connect GitHub: the workspace's app, an installation the owner made, and a deploy check it detected.
  const started = await inHub('POST /api/access/github/app', '/api/access/github/app', {});
  const state = new URL(started.action as string).searchParams.get('state') ?? '';
  const created = await hub.fetch(
    `/api/access/github/app/created?code=${manifestCodeFor(1001)}&state=${encodeURIComponent(state)}`,
  );
  if (created.status !== 302) throw new Error(`GitHub's return answered ${created.status}`);
  const appDelivery = async (event: string, payload: Body) => {
    const body = JSON.stringify(payload);
    const path = `/api/github/${TEST_WORKSPACE.id}`;
    const delivery = await call(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-github-event': event,
        'x-hub-signature-256': await signed(convertedWebhookSecret(1001), body),
      },
      body,
    });
    await keep(samples, 'POST /api/github/:workspaceId', path, delivery);
  };
  await appDelivery('installation', {
    action: 'created',
    installation: { id: 77, account: { login: 'example', type: 'Organization' } },
    sender: { id: 1001, login: 'person-1001' },
  });
  await appDelivery('check_run', {
    ...checkRun,
    installation: { id: 77 },
    check_run: { ...checkRun.check_run, name: 'Workers Builds: launch' },
  });
  await inHub('GET /api/access/github', '/api/access/github');
  await inHub('POST /api/access/github/checks', '/api/access/github/checks', {
    name: 'Workers Builds: launch',
    on: false,
  });
  await inHub('POST /api/access/github/app/remove', '/api/access/github/app/remove', {});

  // A connected app: the owner registers it, signs in through it and picks an option with its token.
  const registered = (
    await as('POST /api/access/apps', '/api/access/apps', {
      name: 'Example Tower',
      redirectUris: ['https://tower.example.com/tasks/signed-in'],
    })
  ).app as { clientId: string };
  const app = { clientId: registered.clientId, redirect: 'https://tower.example.com/tasks/signed-in' };
  const { access_token: appToken } = await connectApp(owner, app);
  await keep(samples, 'GET /api/access/me', '/api/access/me', await meWithToken(appToken));
  const appHome = await call('/api/home', {
    headers: { authorization: `Bearer ${appToken}`, [WORKSPACE_HEADER]: TEST_WORKSPACE.id },
  });
  expect(await keep(samples, 'GET /api/home', '/api/home', appHome)).toMatchObject({
    canDecide: true,
    canManageAreas: false,
  });
  const appRuleChange = await call(rulePath, {
    method: 'PATCH',
    headers: {
      authorization: `Bearer ${appToken}`,
      'content-type': 'application/json',
      [WORKSPACE_HEADER]: TEST_WORKSPACE.id,
    },
    body: JSON.stringify({ version: resumed.version, operation: 'remove' }),
  });
  expect(appRuleChange.status).toBe(403);
  const picked = (
    await tool(owner, 'create_task', {
      project: projectId,
      title: 'Pick the image',
      labels: ['human'],
      choices: {
        question: 'Which image?',
        options: [
          { key: 'a', label: 'The photo', recommended: true },
          { key: 'b', label: 'The drawing' },
        ],
      },
    })
  ).id as string;
  const fromApp = await call(task(picked, '/choose'), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${appToken}`,
      'content-type': 'application/json',
      [WORKSPACE_HEADER]: TEST_WORKSPACE.id,
    },
    body: JSON.stringify(inProject({ option: 'b', note: 'Clearer.' })),
  });
  await keep(samples, 'POST /api/tasks/:id/choose', task(picked, '/choose'), fromApp);
  await as('GET /api/tasks/:id', `${task(picked)}?project=${projectId}`);
  const ticked = await ask('Update the copy at the office');
  for (const body of [
    { step: 1, done: true, note: 'Took two minutes.' },
    { step: 2, stuck: 'The office is closed today.' },
  ]) {
    const fromTower = await call(`/api/gates/${ticked}/steps`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${appToken}`,
        'content-type': 'application/json',
        [WORKSPACE_HEADER]: TEST_WORKSPACE.id,
      },
      body: JSON.stringify(inProject(body)),
    });
    await keep(samples, 'POST /api/gates/:id/steps', `/api/gates/${ticked}/steps`, fromTower);
  }
  const grants = await acceptable('Take grants');
  const acceptedInApp = await call(task(grants, '/accept'), {
    method: 'POST',
    headers: {
      authorization: `Bearer ${appToken}`,
      'content-type': 'application/json',
      [WORKSPACE_HEADER]: TEST_WORKSPACE.id,
    },
    body: JSON.stringify(inProject({ met: [], proposalVersion: await shownOn(grants) })),
  });
  await keep(samples, 'POST /api/tasks/:id/accept', task(grants, '/accept'), acceptedInApp);
  for (const id of [released, independent]) {
    await as(
      'POST /api/tasks/:id/close',
      task(id, '/close'),
      inProject({ reason: 'Checked on the pilot.', link: proof }),
    );
  }
  const childRoute = 'GET /api/tasks/:id/closed-children';
  const childPath = task(epic, `/closed-children?area=${projectId}`);
  const history = await as(childRoute, childPath);
  expect((await as('GET /api/tasks/:id', `${task(epic)}?area=${projectId}`)).closedChildren).toEqual(history);
  const tail = await as(childRoute, `${childPath}&after=${String(history.nextCursor)}`);
  expect(tail.nextCursor).toBeNull();
  const completed = [
    ...(history.items as { id: string; closedAt: string }[]),
    ...(tail.items as { id: string; closedAt: string }[]),
  ];
  expect(new Set(completed.map(({ id }) => id)).size).toBe(completed.length);
  expect(completed.map(({ closedAt }) => closedAt)).toEqual(
    completed
      .map(({ closedAt }) => closedAt)
      .sort()
      .reverse(),
  );
  // A task the owner held and frees on their own call.
  const freed = (await tool(owner, 'create_task', { project: projectId, title: 'Rebuild the home page' })).id as string;
  await tool(owner, 'claim_task', { task: freed, next: 'Write the hero copy', session: 'session-1' });
  // The person asks the holder to pause, the holder replies, and the person withdraws the request.
  const asked = (await as('POST /api/tasks/:id/pause', task(freed, '/pause'), inProject())) as {
    task: { assignment: number; pause: { code: string } };
  };
  await as(
    'POST /api/tasks/:id/comments',
    task(freed, '/comments'),
    inProject({ text: `Paused ${asked.task.pause.code} after the hero copy.` }),
  );
  expect(await as('GET /api/tasks/:id', `${task(freed)}?area=${projectId}`)).toMatchObject({
    task: { pause: { state: 'paused', reply: { note: 'after the hero copy.' } } },
  });
  await as('POST /api/tasks/:id/pause', task(freed, '/pause'), inProject({ withdraw: true }));
  await as('POST /api/tasks/:id/release', task(freed, '/release'), inProject({ assignment: asked.task.assignment }));
  // The owner sets a request aside until tomorrow, finds its time in each of their reads, then brings it back.
  const reviewed = (
    await tool(owner, 'create_task', {
      project: projectId,
      title: 'Approve the autumn budget',
      labels: ['human'],
      priority: 0,
    })
  ).id as string;
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString();
  const reviewLater = task(reviewed, '/review-later');
  expect(await as('POST /api/tasks/:id/review-later', reviewLater, inProject({ at: tomorrow }))).toMatchObject({
    reviewLater: tomorrow,
  });
  expect((await as('GET /api/tasks', `/api/tasks?project=${projectId}`)).reviewLater).toEqual({
    [reviewed]: tomorrow,
  });
  expect((await as('GET /api/tasks/:id', `${task(reviewed)}?area=${projectId}`)).reviewLater).toBe(tomorrow);
  const laterHome = (await as('GET /api/home', '/api/home')) as unknown as HomePage;
  expect(laterHome.asks.some(({ taskId }) => taskId === reviewed)).toBe(false);
  await as('POST /api/tasks/:id/review-later', reviewLater, inProject({ at: null }));
  // The last open task of an epic moves to a project that does not define its field, so the epic closes.
  const archive = (
    (await as('POST /api/tasks/projects', '/api/tasks/projects', {
      name: 'Contract archive',
      prefix: 'ctarchive',
      key: 'archive.example.com',
    })) as { project: { projectId: string } }
  ).project.projectId;
  const season = (await tool(owner, 'create_task', { project: projectId, title: 'Autumn', type: 'epic' })).id as string;
  const shipped = (await tool(owner, 'create_task', { project: projectId, title: 'Book the hall', parent: season }))
    .id as string;
  await tool(owner, 'close_task', { task: shipped, reason: 'Booked.', link: 'https://contract.example.com/hall' });
  const leaving = (
    await tool(owner, 'create_task', {
      project: projectId,
      title: 'Print the flyers',
      parent: season,
      fields: { points: 2 },
    })
  ).id as string;
  await as('POST /api/tasks/move', '/api/tasks/move', { tasks: [leaving], projectId: archive });
  const archivePlan = idOf(
    await tool(owner, 'create_bounded_project', { area: archive, title: 'Retain the pilot records' }),
    'project',
  );
  await as('POST /api/tasks/move', '/api/tasks/move', {
    tasks: [planPhase],
    projectId: archive,
    parent: archivePlan,
    withChildren: true,
  });
  const followed = await as('GET /api/tasks/:id', `${task(planLeaf)}?project=${projectId}`);
  expect(followed.task).toMatchObject({ title: 'Time the first repeat log' });
  expect(followed.planning).toEqual({ project: { id: archivePlan, title: 'Retain the pilot records' }, goal: null });
  const withoutArea = await as('GET /api/tasks/:id', task(planLeaf));
  expect(withoutArea.task).toMatchObject({ id: (followed.task as { id: string }).id });
  expect(withoutArea.planning).toEqual(followed.planning);
  await as('GET /api/access/apps', '/api/access/apps');
  await as('POST /api/access/apps/:id/revoke', `/api/access/apps/${app.clientId}/revoke`, {});
  await as('POST /api/access/apps/:id/remove', `/api/access/apps/${app.clientId}/remove`, {});
  // A service registers its own app: once, then the same app again.
  const host = (
    (await service({ name: 'contract-host', grants: [{ projectId, access: 'read' }] })) as {
      service: { token: string };
    }
  ).service;
  for (let sent = 0; sent < 2; sent += 1) {
    const registered = await call('/api/auth/oauth2/register', {
      method: 'POST',
      headers: { authorization: `Bearer ${host.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Contract Tower',
        // A home-network address, so the answer holds one in held_redirect_uris.
        redirect_uris: ['https://contract.example.com/signed-in', 'http://contract.local:5173/signed-in'],
      }),
    });
    await keep(samples, 'POST /api/auth/oauth2/register', '/api/auth/oauth2/register', registered);
  }
  // The merges above showed their repository; turning its merges live moves its tasks still at merged.
  const repository = { repository: 'example/launch', mergesLive: true };
  await as('PATCH /api/tasks/repositories', '/api/tasks/repositories', repository);
  await as('GET /api/tasks/repositories', '/api/tasks/repositories');
  await as('GET /api/areas/:areaId/repositories', `/api/areas/${projectId}/repositories`);
  return samples;
}

let driven: Promise<readonly Sample[]> | undefined;
/** The answers of every route, sent once for the whole file. */
const answers = () => (driven ??= drive());

/** The options of each test that reads the answers. Whichever runs first
 * sends every route, over a hundred requests through workerd, which a busy
 * CI runner took 15 seconds to answer. */
const DRIVES = { timeout: 60_000 };

/** Each route's answers, compared with its recorded contract. */
async function differences() {
  const byRoute = new Map<string, Sample[]>();
  for (const sample of await answers()) byRoute.set(sample.route, [...(byRoute.get(sample.route) ?? []), sample]);
  return [...new Set([...Object.keys(CONTRACT.routes), ...byRoute.keys()])].map((route) => {
    const contract = expand(CONTRACT.routes[route] ?? {}, CONTRACT.shapes);
    const held = observed();
    for (const sample of byRoute.get(route) ?? []) observe(sample.body, contract, held);
    return {
      route,
      sent: byRoute.has(route),
      recorded: route in CONTRACT.routes,
      ...compare(route, contract, held, CONTRACT.emptied[route]),
    };
  });
}

describe('the version', () => {
  it('answers GET /api/version before sign-in, with the version every answer under /api names', async () => {
    const response = await call('/api/version');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ version: API_VERSION, oldest: OLDEST_API_VERSION });
    for (const [path, status] of [
      ['/api/version', 200],
      ['/api/tasks/projects', 401],
      ['/api/elsewhere', 404],
      ['/api/access/me', 401],
    ] as const) {
      const answer = await call(path);
      expect(answer.status, path).toBe(status);
      expect(answer.headers.get(API_VERSION_HEADER), path).toBe(String(API_VERSION));
    }
    expect((await call('/api/version', { method: 'POST' })).status).toBe(405);
  });

  it('is the number of versions recorded, each saying what it added and recording nothing else', () => {
    expect(API_VERSION).toBe(RECORD.length);
    expect(CONTRACT.version).toBe(API_VERSION);
    for (const { name, version } of RECORD) {
      expect(typeof version.added === 'string' && version.added.trim() !== '', name).toBe(true);
      expect(
        Object.keys(version).filter((key) => !['added', 'shapes', 'routes', 'emptied'].includes(key)),
        name,
      ).toEqual([]);
    }
  });

  it('names the version on every answer the contract records', DRIVES, async () => {
    const unnamed = (await answers()).filter((sample) => sample.version !== String(API_VERSION));
    expect(unnamed.map((sample) => `${sample.route} ${sample.path}`)).toEqual([]);
  });
});

describe('the contract', () => {
  it('keeps every recorded route and field, with its recorded type', DRIVES, async () => {
    const found = await differences();
    expect(found.filter((route) => route.recorded && !route.sent).map((route) => route.route)).toEqual([]);
    expect(found.flatMap((route) => route.removed)).toEqual([]);
    expect(found.flatMap((route) => route.retyped)).toEqual([]);
    expect(found.flatMap((route) => route.filled)).toEqual([]);
    // A field these answers never give a value has a type nothing checks: the drive above sets one up.
    expect(withoutValue(found)).toEqual([]);
  });

  // An addition passes the test above. Recording it, under a new version, is
  // what holds it to the contract and tells a client which version has it.
  it('records every field the routes answer', DRIVES, async () => {
    expect((await differences()).flatMap((route) => route.unrecorded)).toEqual([]);
  });

  it('finds a removed or retyped field, and lets an added one through as unrecorded', () => {
    const contract = expand(
      { tasks: 'array', 'tasks[]': '@task' },
      { task: { id: 'string', assignee: 'null|string' } },
    );
    const against = (...answers: unknown[]) => {
      const seen = observed();
      for (const answer of answers) observe(answer, contract, seen);
      return compare('GET /x', contract, seen);
    };
    const kept = against({
      tasks: [
        { id: 'a', assignee: 'agent-a' },
        { id: 'b', assignee: null },
      ],
    });
    expect(kept).toMatchObject({ removed: [], retyped: [], unrecorded: [] });
    expect(withoutValue([kept])).toEqual([]);
    expect(against({ tasks: [{ id: 'a', assignee: 'agent-a', dueAt: '2026-12-01' }] })).toMatchObject({
      removed: [],
      retyped: [],
      unrecorded: ['shapes.task: "dueAt": "string"'],
    });
    expect(against({ tasks: [{ assignee: 'agent-a' }] }).removed).toEqual(['GET /x tasks[].id (shape task)']);
    expect(against({ tasks: [{ id: 7, assignee: 'agent-a' }] }).retyped).toEqual([
      'GET /x tasks[].id (shape task): answered as number, recorded as string',
    ]);
    expect(against({ tasks: [{ id: 'a', assignee: 'agent-a' }, { id: 'b' }] }).retyped).toEqual([
      'GET /x tasks[].assignee (shape task): answered as absent|string, recorded as null|string',
    ]);
    // One answer leaving a field out is found though another answer of the route holds it.
    expect(against({ tasks: [{ id: 'a', assignee: 'agent-a' }] }, { tasks: [{ assignee: null }] }).retyped).toEqual([
      'GET /x tasks[].id (shape task): answered as absent|string, recorded as string',
    ]);
    const unassigned = against({ tasks: [{ id: 'a', assignee: null }] });
    expect(withoutValue([unassigned])).toEqual(['shape task assignee']);
    expect(withoutValue([unassigned, kept])).toEqual([]);
  });

  it('keeps an emptied array with its recorded entries, checks that it answers empty, and asks no value of its fields', () => {
    const contract = expand(
      { awards: 'array', 'awards[]': 'object', 'awards[].holder': 'string', total: 'number' },
      {},
    );
    const against = (answer: unknown) => {
      const seen = observed();
      observe(answer, contract, seen);
      return compare('GET /x', contract, seen, ['awards']);
    };
    const empty = against({ awards: [], total: 3 });
    expect(empty).toMatchObject({ removed: [], retyped: [], unrecorded: [], filled: [] });
    expect(withoutValue([empty])).toEqual([]);
    // Without the version that emptied it, its fields would go unchecked.
    const seen = observed();
    observe({ awards: [], total: 3 }, contract, seen);
    expect(withoutValue([compare('GET /x', contract, seen)])).toEqual(['GET /x awards[]', 'GET /x awards[].holder']);
    expect(against({ awards: [{ holder: 'a' }], total: 3 }).filled).toEqual(['GET /x awards']);
    expect(against({ total: 3 }).removed).toEqual(['GET /x awards']);
    expect(() => compare('GET /x', contract, observed(), ['total'])).toThrow(
      'GET /x total is emptied but records no array',
    );
    expect(() =>
      merge([
        { added: 'a', emptied: { 'GET /x': ['awards'] } },
        { added: 'b', emptied: { 'GET /x': ['awards'] } },
      ]),
    ).toThrow('GET /x awards is emptied twice');
  });

  it('refuses a field recorded twice, so a later version cannot change its type', () => {
    expect(() =>
      merge([
        { added: '`GET /x`', routes: { 'GET /x': { id: 'string' } } },
        { added: '`id` as a number', routes: { 'GET /x': { id: 'number' } } },
      ]),
    ).toThrow('GET /x id is recorded twice');
  });
});
