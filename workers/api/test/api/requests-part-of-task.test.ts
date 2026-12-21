// An approval or a request to do steps that one task waits on is part of
// that task: list_tasks, get_area_overview, the burn-down and the web app's
// board show the one task, with the request on it, while the gate keeps its
// own record, answers and proposal version. A gate that holds no task, or
// holds several, stays its own item.
import type { Area, TaskEngine } from '@ntasks/domain';
import { beforeAll, describe, expect, it } from 'vitest';
import { SCOPES, type Principal } from '../../src/auth.ts';
import { clock, newProject, OWNER } from '../engine/helpers.ts';
import { api, get, read, send, type TestApi } from './helpers.ts';

/** An agent that may read and write every Area. */
const AGENT: Principal = Object.freeze({
  id: 'principal-claude',
  name: 'agent:claude',
  scopes: [SCOPES.read, SCOPES.write],
  areas: 'all',
  person: 'Owner',
});
/** The owner, signed in to the web app. */
const PERSON: Principal = Object.freeze({
  id: 'person:owner',
  name: 'Owner',
  scopes: [SCOPES.read, SCOPES.write, SCOPES.decide],
  areas: 'all',
  person: 'Owner',
});

const time = clock('2026-12-21T12:00:00.000Z');
let agent: TestApi;
let person: TestApi;
let engine: TaskEngine;

beforeAll(() => {
  agent = api({ principal: AGENT, now: time.now });
  engine = agent.engine;
  person = api({ principal: PERSON, now: time.now, engine });
});

interface Summary {
  readonly id: string;
  readonly type: string;
  readonly status: string;
  readonly partOf?: string;
  readonly requests?: readonly { id: string; kind: string; title: string; status: string }[];
}

/** What request_human_approval answers: the approval the task now waits on. */
type Approval = { approval: { id: string }; created: boolean };

const TITLE = 'Publish the demo on the test server';
const ASK = {
  title: TITLE,
  description:
    'You: press Approve on this task to let the agent publish the demo.\n\n## Why this needs you\n\nIt changes a shared server.',
};

/** A task and the approval an agent asked for on it with the same title, as agents file them. */
async function twin(area: Area, title = TITLE) {
  const { task } = await engine.createTask(area.id, { title, priority: 1 }, OWNER);
  const asked = await read<Approval>(agent, 'request_human_approval', { task: task.id, ...ASK, title });
  time.advance(1_000);
  return { task: task.id, gate: asked.approval.id };
}

async function listed(area: Area, args: Record<string, unknown> = {}) {
  return read<{ total: number; tasks: Summary[] }>(agent, 'list_tasks', { area: area.id, ...args });
}

describe('a request that one task waits on', () => {
  it('lists as part of that task, which carries it, and keeps its own id for answers', async () => {
    const area = await newProject(engine);
    const { task, gate } = await twin(area);

    const { tasks, total } = await listed(area);
    expect(tasks.map((row) => row.id)).toEqual([task]);
    expect(total).toBe(1);
    expect(tasks[0]).toMatchObject({ requests: [{ id: gate, kind: 'approval', title: TITLE, status: 'open' }] });
    expect(tasks[0]).not.toHaveProperty('partOf');

    // Every Area's list shows the same one item.
    const everywhere = await read<{ tasks: Summary[] }>(agent, 'list_tasks', {});
    expect(everywhere.tasks.filter((row) => row.id === task || row.id === gate).map((row) => row.id)).toEqual([task]);

    // Asked for by type, the gate lists, naming its task.
    const gates = await listed(area, { type: ['gate'] });
    expect(gates.tasks).toEqual([expect.objectContaining({ id: gate, type: 'gate', partOf: task })]);

    type Full = { task: { requests?: Summary['requests']; partOf?: string; dependencies: { id: string }[] } };
    const full = (await read<Full>(agent, 'get_task', { task })).task;
    expect(full.requests).toEqual([{ id: gate, kind: 'approval', title: TITLE, status: 'open' }]);
    expect(full.dependencies.map((link) => link.id)).toEqual([gate]);
    expect((await read<Full>(agent, 'get_task', { task: gate })).task).toMatchObject({ id: gate, partOf: task });
  });

  it('shows a request to do steps on a person’s task the same way', async () => {
    const area = await newProject(engine);
    const { task } = await engine.createTask(
      area.id,
      { title: 'List the server in four directories', labels: ['human', 'you-do'] },
      OWNER,
    );
    const asked = await read<{ request: { id: string } }>(agent, 'request_human_action', {
      task: task.id,
      title: 'List the server in four directories',
      context: '## What it changes\n\nFour listings.\n\n## How we’ll confirm\n\nThe agent checks each listing.',
      steps: [{ text: 'Submit the listing to each directory.' }],
    });

    const { tasks } = await listed(area);
    expect(tasks.map((row) => row.id)).toEqual([task.id]);
    expect(tasks[0]?.requests).toEqual([
      { id: asked.request.id, kind: 'steps', title: 'List the server in four directories', status: 'open' },
    ]);
  });

  it('leaves the list once answered, and the answer still opens the task to agents', async () => {
    const area = await newProject(engine);
    const { task, gate } = await twin(area);
    const resolved = await send(person, 'POST', `/api/gates/${gate}/resolve`, { areaId: area.id });
    expect(resolved.status).toBe(200);

    const { tasks } = await listed(area);
    expect(tasks.map((row) => row.id)).toEqual([task]);
    expect(tasks[0]).not.toHaveProperty('requests');
    expect(tasks[0]).toMatchObject({ status: 'open', ready: true });
    // The closed gate is part of its task in the closed list too.
    expect((await listed(area, { status: ['closed'] })).tasks).toEqual([]);
  });

  it('counts once in the Area overview and the burn-down', async () => {
    const area = await newProject(engine);
    const { task, gate } = await twin(area);

    const overview = await read<{ loose: { items: { id: string }[] } }>(agent, 'get_area_overview', { area: area.id });
    expect(overview.loose.items.map((item) => item.id)).toEqual([task]);

    const burndown = await engine.listBurndown([area.id], '2026-12-01T00:00:00.000Z');
    expect(burndown.items).toHaveLength(1);

    // The web app's board still holds the gate, naming its task, so a person answers it there.
    const board = await get(person, `/api/tasks?project=${area.id}`);
    const rows = board.body.tasks as { id: string; partOf: string | null; requests: { id: string }[] }[];
    expect(rows.find((row) => row.id === gate)).toMatchObject({ partOf: task, requests: [] });
    expect(rows.find((row) => row.id === task)).toMatchObject({ partOf: null, requests: [{ id: gate }] });
  });

  it("counts the task as waiting for a person in its Project's progress", async () => {
    const area = await newProject(engine);
    const epic = (await engine.createTask(area.id, { title: 'Ship the demo', type: 'epic' }, OWNER)).task.id;
    const { task } = await engine.createTask(area.id, { title: TITLE, parentId: epic }, OWNER);
    await read(agent, 'request_human_approval', { task: task.id, ...ASK });
    expect(await engine.projectProgress(area.id, epic)).toMatchObject({ total: 1, waiting: 1 });
  });

  it('stays part of its task when a later request also waits on it', async () => {
    const area = await newProject(engine);
    const { task, gate } = await twin(area, 'Add your contact details to the press pack');
    const later = await twin(area, 'Send the first press pitches');
    // The later request waits on the first, as a person's steps that need their earlier ones done.
    const { version } = (await engine.getTask(area.id, later.gate))!;
    await engine.writeTask(
      area.id,
      later.gate,
      { expectedVersion: version, addLinks: [{ taskId: gate, type: 'blocks' }] },
      OWNER,
    );

    const { tasks } = await listed(area);
    expect(tasks.map((row) => row.id).sort()).toEqual([task, later.task].sort());
    expect(tasks.find((row) => row.id === task)?.requests?.map((request) => request.id)).toEqual([gate]);
    expect(tasks.find((row) => row.id === later.task)?.requests?.map((request) => request.id)).toEqual([later.gate]);
  });
});

describe('a gate that stays its own item', () => {
  it('lists an approval two tasks share on its own, and neither task carries it', async () => {
    const area = await newProject(engine);
    const first = (await engine.createTask(area.id, { title: 'Ship the first fix' }, OWNER)).task.id;
    const second = (await engine.createTask(area.id, { title: 'Ship the second fix' }, OWNER)).task.id;
    // Tasks share an open approval of one pull request when they ask with the same title and description.
    const shared = {
      title: 'Approve merging both fixes',
      description: ASK.description,
      pr: 'https://github.com/example/site/pull/12',
    };
    const gate = (await read<Approval>(agent, 'request_human_approval', { task: first, ...shared })).approval.id;
    const again = await read<Approval>(agent, 'request_human_approval', { task: second, ...shared });
    expect(again).toMatchObject({ approval: { id: gate }, created: false });

    const { tasks } = await listed(area);
    expect(tasks.map((row) => row.id).sort()).toEqual([first, second, gate].sort());
    expect(tasks.find((row) => row.id === gate)).not.toHaveProperty('partOf');
    expect(tasks.filter((row) => row.requests !== undefined)).toEqual([]);
    const overview = await read<{ loose: { items: { id: string }[] } }>(agent, 'get_area_overview', { area: area.id });
    expect(overview.loose.items.map((item) => item.id)).toContain(gate);
  });

  it('lists a gate whose only task stopped waiting on it on its own', async () => {
    const area = await newProject(engine);
    const { task, gate } = await twin(area);
    const { version } = (await engine.getTask(area.id, task))!;
    await engine.writeTask(area.id, task, { expectedVersion: version, removeLinks: [gate] }, OWNER);

    const { tasks } = await listed(area);
    expect(tasks.map((row) => row.id).sort()).toEqual([task, gate].sort());
    expect(tasks.find((row) => row.id === task)).not.toHaveProperty('requests');
  });
});
