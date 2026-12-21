import type { Area, CreateTaskInput, ProjectPage, ProjectSummary } from '@ntasks/domain';
import { describe, expect, it } from 'vitest';
import { newProject, OTHER, OWNER } from '../engine/helpers.ts';
import { api, get, granted, read, refusal, send, write, WRITER, type TestApi } from './helpers.ts';

const listing = (area: Area) => '/api/areas/' + area.id + '/projects';

async function task(target: TestApi, area: Area, input: CreateTaskInput) {
  return (await target.engine.createTask(area.id, input, OWNER)).task;
}

describe('bounded Projects', () => {
  it('adopts a root without copying work and shares the same progress with agents', async () => {
    const target = api({ principal: WRITER });
    const area = await newProject(target.engine);
    const launch = await task(target, area, {
      title: 'Launch saved meals',
      type: 'epic',
      description: 'Pilot repeat meals.',
    });
    const build = await task(target, area, { title: 'Build saved meals', type: 'epic', parentId: launch.id });
    const pilot = await task(target, area, { title: 'Run the pilot', type: 'epic', parentId: launch.id });
    const saved = await task(target, area, { title: 'Save a meal', parentId: build.id });
    const invite = await task(target, area, { title: 'Invite the testers', parentId: pilot.id });
    const ask = await task(target, area, {
      title: 'Choose when to start',
      type: 'decision',
      labels: ['human'],
      parentId: pilot.id,
      choices: {
        question: 'When should the pilot start?',
        options: [
          { key: 'a', label: 'Tuesday', recommended: true },
          { key: 'b', label: 'Thursday' },
        ],
      },
    });
    const unrelated = await task(target, area, { title: 'Separate work' });
    await target.engine.writeTask(
      area.id,
      saved.id,
      {
        expectedVersion: saved.version,
        close: { resolution: 'done', reason: 'Verified on a fixture.' },
      },
      OWNER,
    );
    expect((await get(target, listing(area))).body).toEqual({ projects: [], nextCursor: null });
    expect((await send(target, 'POST', listing(area), { epicId: build.id })).status).toBe(400);
    expect((await get(target, '/api/home')).body).toMatchObject({
      areas: [
        expect.objectContaining({
          id: area.id,
          project: null,
          standalone: expect.objectContaining({ id: launch.id, status: 'open' }),
        }),
      ],
    });

    const detail = await read<{ planning: { rootEpic: { id: string } } }>(target, 'get_task', { task: invite.id });
    expect(detail.planning.rootEpic).toEqual({ id: launch.id, title: launch.title });
    const promotion = await write<{ project: ProjectSummary; lint: { missing: string[] } }>(
      target,
      'create_bounded_project',
      {
        area: area.key,
        epic: detail.planning.rootEpic.id,
      },
    );
    expect(promotion.project).toMatchObject({ id: launch.id, progress: { done: 1, total: 2, retired: 0 } });
    expect(promotion.lint).toEqual({ missing: ['## Purpose', '## Scope', '## Execution'] });
    const epics = (await get(target, '/api/tasks?project=' + area.id)).body.epics as { id: string }[];
    expect(epics.find(({ id }) => id === launch.id)).toMatchObject({
      total: 2,
      closed: 1,
      projectProgress: promotion.project.progress,
    });
    expect(epics.find(({ id }) => id === pilot.id)).toBeDefined();
    expect(epics.find(({ id }) => id === pilot.id)).not.toHaveProperty('projectProgress');
    const projectPath = listing(area) + '/' + launch.id;
    const first = await get(target, projectPath + '?limit=1');
    expect(first.status).toBe(200);
    const page = first.body as unknown as ProjectPage;
    const readProject = { area: area.prefix, project: launch.id };
    expect(await read(target, 'get_bounded_project', { ...readProject, limit: 1 })).toEqual({
      ...first.body,
      lint: promotion.lint,
    });
    expect(page.project).toMatchObject({ ...promotion.project, description: 'Pilot repeat meals.' });
    expect(page.children).toMatchObject([
      { id: pilot.id, progress: { done: 0, total: 1, retired: 0 }, hasChildren: true },
    ]);
    expect(page.decisions).toEqual([{ id: ask.id, title: ask.title, question: 'When should the pilot start?' }]);
    expect(page.decisionCount).toBe(1);
    expect(page.changes).toContainEqual(
      expect.objectContaining({ taskId: saved.id, title: saved.title, actor: OWNER.name, action: 'closed' }),
    );
    expect(page.changes?.some(({ taskId }) => taskId === unrelated.id)).toBe(false);
    expect(page.nextCursor).toBe(pilot.id);
    const following = (await get(target, projectPath + '?cursor=' + page.nextCursor)).body;
    expect(following).toEqual({
      children: [
        expect.objectContaining({
          id: build.id,
          progress: { done: 1, total: 1, retired: 0 },
          resolution: 'done',
          closedAt: expect.any(String),
          hasChildren: true,
        }),
      ],
      nextCursor: null,
    });
    expect(await read(target, 'get_bounded_project', { ...readProject, cursor: page.nextCursor })).toEqual(following);
    const phase = (await get(target, projectPath + '?parent=' + pilot.id)).body;
    expect(phase).toEqual({
      children: [
        expect.objectContaining({ id: invite.id, ready: true, awaitingHuman: false }),
        expect.objectContaining({ id: ask.id, ready: true, awaitingHuman: true }),
      ],
      nextCursor: null,
    });
    expect(await read(target, 'get_bounded_project', { ...readProject, parent: pilot.id })).toEqual(phase);
    const currentWork = (await get(target, `${projectPath}?includeClosed=false`)).body as unknown as ProjectPage;
    expect(currentWork.project?.progress).toMatchObject({ done: 1, total: 2 });
    expect(currentWork.children).toMatchObject([
      { id: pilot.id },
      { id: build.id, status: 'closed', hasChildren: true },
    ]);
    expect(currentWork.nextCursor).toBeNull();
    const hidden = (await get(target, `${projectPath}?parent=${build.id}&includeClosed=false`)).body;
    expect(hidden).toEqual({ children: [], nextCursor: null });
    expect(
      await read(target, 'get_bounded_project', { ...readProject, parent: build.id, include_closed: false }),
    ).toEqual(hidden);
    expect((await get(target, `${projectPath}?parent=${build.id}`)).body.children).toMatchObject([
      { id: saved.id, closedBy: OWNER.name },
    ]);
    expect((await get(target, projectPath + '?parent=' + unrelated.id)).status).toBe(404);
    expect(await refusal(target, 'get_bounded_project', { ...readProject, parent: unrelated.id })).toContain(
      'This Project is unavailable.',
    );
    expect(await read(target, 'get_task', { task: launch.id, include_project: true })).toMatchObject({
      projectSummary: promotion.project,
    });
    const updated = await read<{ planning: unknown }>(target, 'get_task', { task: saved.id });
    expect(updated.planning).toEqual({ project: { id: launch.id, title: launch.title }, goal: null });
    expect(await read(target, 'list_bounded_projects', { area: area.prefix })).toEqual({
      projects: [promotion.project],
      nextCursor: null,
    });
    const readOnly = api({ engine: target.engine, principal: granted({ [area.id]: 'read' }) });
    expect((await send(readOnly, 'POST', listing(area), { title: 'Refused Project' })).status).toBe(403);

    expect(page.changes?.every(({ choice }) => choice === null)).toBe(true);
    await target.engine.writeTask(
      area.id,
      ask.id,
      {
        expectedVersion: ask.version,
        set: { choice: { option: 'a', label: 'Tuesday', by: OWNER.name, at: '2026-12-10T23:00:00.000Z' } },
        close: { resolution: 'done', reason: 'Chose Tuesday.' },
      },
      OWNER,
    );
    const answered = (await get(target, projectPath)).body as unknown as ProjectPage;
    expect(answered.decisions).toEqual([]);
    expect(answered.changes).toContainEqual(
      expect.objectContaining({
        taskId: ask.id,
        seq: expect.any(Number),
        action: 'closed',
        choice: { option: 'a', label: 'Tuesday', by: OWNER.name },
      }),
    );
    const { task: assigned } = await target.engine.writeTask(
      area.id,
      invite.id,
      { expectedVersion: invite.version, set: { assignee: OTHER.name } },
      OWNER,
    );
    const { task: started } = await target.engine.writeTask(
      area.id,
      invite.id,
      { expectedVersion: assigned.version, set: { status: 'in_progress' } },
      OTHER,
    );
    const active = (await get(target, projectPath)).body as unknown as ProjectPage;
    expect(active).toMatchObject({
      project: { progress: { done: 1, inProgress: 1, total: 2 } },
      changes: expect.arrayContaining([
        expect.objectContaining({ taskId: invite.id, actor: OTHER.name, claimed: true }),
      ]),
    });
    const assignment = active.changes!.find(
      ({ taskId, actor, action }) => taskId === invite.id && actor === OWNER.name && action === 'updated',
    );
    expect(assignment).toBeDefined();
    expect(assignment?.claimed).toBeUndefined();

    const {
      created: [request],
    } = await target.engine.writeTask(
      area.id,
      invite.id,
      {
        expectedVersion: started.version,
        requestAction: {
          title: 'Check the tester list',
          context: 'Confirm the recipients before sending.',
          steps: [{ text: 'Read the list.' }],
        },
      },
      OTHER,
    );
    const {
      created: [approval],
    } = await target.engine.createTask(
      area.id,
      { title: 'Send the reminder', parentId: pilot.id, requestApproval: { reason: 'Approve the reminder.' } },
      OWNER,
    );
    expect((await get(target, projectPath)).body).toMatchObject({
      decisions: expect.arrayContaining([
        expect.objectContaining({ id: request!.id, kind: 'request' }),
        expect.objectContaining({ id: approval!.id, kind: 'approval' }),
      ]),
    });

    const brief = '## Purpose\nFind repeat meals faster.\n\n## Scope\nSaved meals.';
    expect(await write(target, 'update_task', { task: launch.id, description: brief })).toMatchObject({
      lint: { missing: ['## Execution'] },
    });
    const completedBrief = brief + '\n\n## Execution\nRun the pilot.';
    await write(target, 'update_task', { task: launch.id, description: completedBrief });
    expect(await read(target, 'get_bounded_project', readProject)).toMatchObject({
      project: { description: completedBrief },
      lint: { missing: [] },
    });
  });

  it('keeps a Project through a cross-Area root move and removes the designation on nesting or type change', async () => {
    const target = api({ principal: WRITER });
    const from = await newProject(target.engine);
    const to = await newProject(target.engine);
    const created = await send(
      target,
      'POST',
      listing(from),
      { title: 'Plan the release', acceptance: '- [ ] Verify the release date.' },
      { 'Idempotency-Key': 'new-project-1' },
    );
    const initial = created.body.project as ProjectSummary;
    expect(created.status).toBe(201);
    expect((await target.engine.getTask(from.id, initial.id))?.acceptance).toBe('- [ ] Verify the release date.');
    expect((await send(target, 'POST', listing(from), { epicId: initial.id, acceptance: 'Overwrite' })).status).toBe(
      400,
    );
    expect(
      (
        await send(
          target,
          'POST',
          listing(from),
          { title: 'Plan the release', acceptance: '- [ ] Verify the release date.' },
          { 'Idempotency-Key': 'new-project-1' },
        )
      ).body,
    ).toEqual(created.body);
    const phase = await task(target, from, { title: 'Publish the release', type: 'epic', parentId: initial.id });
    const decision = await task(target, from, {
      title: 'Choose the release date',
      type: 'decision',
      labels: ['human'],
      parentId: phase.id,
    });
    const notes = await task(target, from, {
      title: 'Write release notes',
      parentId: phase.id,
      links: [{ taskId: decision.id, type: 'blocks', direction: 'depends-on' }],
    });

    const moved = await write<{ moved: Record<string, string> }>(target, 'move_tasks', {
      task: initial.id,
      project: to.key,
      with_children: true,
    });
    const current = moved.moved[initial.id]!;
    const oldPath = listing(from) + '/' + initial.id;
    const newPath = listing(to) + '/' + current;
    const toReader = api({ engine: target.engine, principal: granted({ [to.id]: 'read' }) });
    const fromReader = api({ engine: target.engine, principal: granted({ [from.id]: 'read' }) });
    expect((await get(toReader, oldPath)).body).toMatchObject({
      project: { id: current, areaId: to.id, progress: { blocked: 1, total: 1 } },
      decisions: [{ id: moved.moved[decision.id], title: decision.title, blocks: notes.title }],
    });
    expect((await get(fromReader, oldPath)).status).toBe(404);
    expect(await read(toReader, 'get_bounded_project', { area: from.id, project: initial.id })).toMatchObject({
      project: { id: current, areaId: to.id, progress: { total: 1 } },
    });
    expect(await refusal(fromReader, 'get_bounded_project', { area: from.id, project: initial.id })).toContain(
      'This Project is unavailable.',
    );
    const oldPhase = { area: from.id, project: initial.id, parent: phase.id };
    const phasePage = await get(toReader, `${oldPath}?parent=${phase.id}`);
    expect(phasePage).toMatchObject({
      status: 200,
      body: {
        children: expect.arrayContaining([
          expect.objectContaining({ id: moved.moved[notes.id], blocked: true, needsDecision: true }),
        ]),
      },
    });
    expect(await read(toReader, 'get_bounded_project', oldPhase)).toEqual({
      ...phasePage.body,
      formerIds: { [phase.id]: moved.moved[phase.id] },
    });
    const deniedPhase = await refusal(fromReader, 'get_bounded_project', oldPhase);
    expect(deniedPhase).toContain('This Project is unavailable.');
    expect(deniedPhase).not.toContain(moved.moved[phase.id]!);

    const impact = await get(toReader, `/api/tasks/${decision.id}/decision-impact?area=${from.id}`);
    expect(impact).toEqual({
      status: 200,
      body: { tasks: [{ id: moved.moved[notes.id], title: notes.title, ready: true }], next: null },
    });
    expect(await read(toReader, 'get_decision_impact', { task: decision.id })).toEqual({
      ...impact.body,
      formerIds: { [decision.id]: moved.moved[decision.id] },
    });
    expect(await read(toReader, 'get_decision_impact', { task: decision.id, area: from.id })).toEqual({
      ...impact.body,
      formerIds: { [decision.id]: moved.moved[decision.id] },
    });
    const deniedDecision = await refusal(fromReader, 'get_decision_impact', { task: decision.id });
    expect(deniedDecision).toContain('no decision');
    expect(deniedDecision).not.toContain(moved.moved[decision.id]!);

    expect((await get(target, newPath)).status).toBe(200);

    const parent = await task(target, to, { title: 'Release group', type: 'epic' });
    await send(target, 'POST', '/api/tasks/move', {
      tasks: [current],
      projectId: to.id,
      parent: parent.id,
      withChildren: true,
    });
    expect((await get(target, newPath)).status).toBe(404);
    expect((await target.engine.getTask(to.id, current))?.parentId).toBe(parent.id);
    await write(target, 'move_tasks', { task: current, project: to.key, with_children: true });
    expect((await get(target, newPath)).status).toBe(404);
    expect((await send(target, 'POST', listing(to), { epicId: current })).status).toBe(201);

    const epic = (await target.engine.getTask(to.id, current))!;
    await target.engine.writeTask(to.id, current, { expectedVersion: epic.version, set: { type: 'task' } }, OWNER);
    expect((await get(target, newPath)).status).toBe(404);
    expect(await target.engine.getTask(to.id, current)).toMatchObject({ type: 'task' });
    expect((await target.engine.listHistory(to.id, current, { limit: 1 }))[0]?.changes).toMatchObject({
      boundedProject: false,
    });
  });

  it('counts work waiting for a person and parked work apart from the rest of its progress', async () => {
    const target = api({ principal: WRITER });
    const area = await newProject(target.engine);
    const root = await task(target, area, { title: 'Close the old company', type: 'epic' });
    const elsewhere = await task(target, area, { title: 'Wait for the bank transfer' });
    const filing = await task(target, area, { title: 'File the certificate', labels: ['human'], parentId: root.id });
    const finished = await task(target, area, { title: 'Move the card charges', parentId: root.id });
    const sheet = await task(target, area, { title: 'Make the tax sheet', labels: ['human'], parentId: root.id });
    const held = await task(target, area, {
      title: 'Close the bank account',
      labels: ['human'],
      parentId: root.id,
      links: [{ taskId: elsewhere.id, type: 'blocks', direction: 'depends-on' }],
    });
    const phase = await task(target, area, {
      title: 'Retire the photos',
      type: 'epic',
      parentId: root.id,
      links: [{ taskId: elsewhere.id, type: 'blocks', direction: 'depends-on' }],
    });
    const decide = await task(target, area, { title: 'Decide when to retire', labels: ['human'], parentId: phase.id });
    const remove = await task(target, area, { title: 'Remove the old photos', parentId: phase.id });
    await target.engine.writeTask(
      area.id,
      finished.id,
      { expectedVersion: finished.version, close: { resolution: 'done', reason: 'Verified on a fixture.' } },
      OWNER,
    );
    await target.engine.writeTask(
      area.id,
      sheet.id,
      { expectedVersion: sheet.version, set: { status: 'deferred', deferUntil: '2027-02-01T08:00:00.000Z' } },
      OWNER,
    );
    expect((await send(target, 'POST', listing(area), { epicId: root.id })).status).toBe(201);
    const projectPath = listing(area) + '/' + root.id;

    const page = (await get(target, projectPath)).body as unknown as ProjectPage;
    // The task held by its own link is blocked; the one under a held phase still waits for the person.
    expect(page.project?.progress).toEqual({ done: 1, total: 5, retired: 0, waiting: 2, blocked: 2, parked: 1 });
    expect(page.children).toContainEqual(
      expect.objectContaining({ id: phase.id, progress: { done: 0, total: 2, retired: 0, waiting: 1, blocked: 1 } }),
    );
    expect(page.children).toContainEqual(expect.objectContaining({ id: sheet.id, status: 'deferred' }));
    expect(page.decisions?.map(({ id }) => id).sort()).toEqual([filing.id, decide.id].sort());
    expect(await read(target, 'get_bounded_project', { area: area.prefix, project: root.id })).toMatchObject({
      project: { progress: page.project?.progress },
    });
    expect(
      (await read<{ projects: ProjectSummary[] }>(target, 'list_bounded_projects', { area: area.prefix })).projects,
    ).toEqual([expect.objectContaining({ id: root.id, progress: page.project?.progress })]);

    for (const id of [elsewhere.id, filing.id, held.id, decide.id, remove.id]) {
      const current = (await target.engine.getTask(area.id, id))!;
      await target.engine.writeTask(
        area.id,
        id,
        { expectedVersion: current.version, close: { resolution: 'done', reason: 'Verified on a fixture.' } },
        OWNER,
      );
    }
    // Only the parked task is unfinished, so the progress reads as all done.
    expect(((await get(target, projectPath)).body as unknown as ProjectPage).project?.progress).toEqual({
      done: 5,
      total: 5,
      retired: 0,
      parked: 1,
    });
  });
});
