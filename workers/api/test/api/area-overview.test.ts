import type { Area, AreaOverview, Goal, ProjectSummary } from '@ntasks/domain';
import { describe, expect, it } from 'vitest';
import { cachedReads } from '../../src/store/cache.ts';
import { clock, newProject, OWNER } from '../engine/helpers.ts';
import { api, get, granted, read, send, write, WRITER, type TestApi } from './helpers.ts';

const path = (area: Area) => '/api/areas/' + area.id + '/overview';

const criterion = {
  measure: 'Median logging time',
  population: 'Pilot participants',
  unit: 'seconds',
  comparison: 'lt',
  target: 30,
};

async function task(target: TestApi, area: Area, title: string, parentId?: string) {
  return (await target.engine.createTask(area.id, { title, parentId }, OWNER)).task;
}

async function goal(target: TestApi, area: Area, title: string): Promise<Goal> {
  const created = await send(target, 'POST', '/api/areas/' + area.id + '/goals', { title, criterion });
  expect(created.status).toBe(201);
  return created.body.goal as Goal;
}

async function view(target: TestApi, area: Area, query = ''): Promise<AreaOverview> {
  const got = await get(target, path(area) + query);
  expect(got.status).toBe(200);
  return got.body as unknown as AreaOverview;
}

describe('the Area overview', () => {
  it('shows active roots before history and pages through both without reordering either group', async () => {
    const target = api({ principal: WRITER });
    const area = await newProject(target.engine);
    const roots = await Promise.all(
      Array.from({ length: 6 }, (_, index) => task(target, area, `Root task ${index + 1}`)),
    );
    const ordered = roots.sort((a, b) => a.id.localeCompare(b.id));
    const ids = ordered.map(({ id }) => id);
    for (const { id, version } of ordered.slice(0, 4)) {
      await target.engine.writeTask(
        area.id,
        id,
        { expectedVersion: version, close: { resolution: 'done', reason: 'Verified.' } },
        OWNER,
      );
    }
    const preview = (await view(target, area)).loose!;
    expect(preview.items.map(({ id }) => id)).toEqual([...ids.slice(4), ...ids.slice(0, 2)]);
    const rest = (await view(target, area, '?goalId=loose&cursor=' + encodeURIComponent(preview.nextCursor!))).loose!;
    expect(rest.items.map(({ id }) => id)).toEqual(ids.slice(2, 4));
    expect(rest.nextCursor).toBeNull();

    const one = (await view(target, area, '?goalId=loose&limit=1')).loose!;
    const next = (await view(target, area, '?goalId=loose&cursor=' + encodeURIComponent(one.nextCursor!))).loose!;
    expect([...one.items, ...next.items].map(({ id }) => id)).toEqual([...ids.slice(4), ...ids.slice(0, 4)]);

    const legacy = (await view(target, area, '?goalId=loose&cursor=' + ids[0])).loose!;
    expect(legacy.items.map(({ id }) => id)).toEqual(ids.slice(1));
  });

  it('groups roots, pages independently, and refreshes evidence and placement after writes and moves', async () => {
    const time = clock();
    const target = api({ principal: WRITER, now: time.now, wrap: (engine) => cachedReads(engine, time.now) });
    const area = await newProject(target.engine);
    const other = await newProject(target.engine);
    const project = await send(target, 'POST', '/api/areas/' + area.id + '/projects', { title: 'Ship saved meals' });
    const launch = project.body.project as ProjectSummary;
    const feature = await task(target, area, 'Save meals', launch.id);
    const root = await task(target, area, 'Measure the timing');
    const separate = await task(target, area, 'Keep loose work');
    const foreign = await goal(target, other, 'Another Area outcome');
    expect((await view(target, area)).goals).toEqual([]);
    const targetGoal = await goal(target, area, 'Log repeat meals faster');
    await goal(target, area, 'A second outcome');

    const place = (taskId: string, goalId: string | null) => send(target, 'PATCH', path(area), { taskId, goalId });
    expect((await place(launch.id, targetGoal.id)).body).toMatchObject({ taskId: launch.id, goalId: targetGoal.id });
    expect(
      await write(target, 'set_goal_placement', { area: area.key, task: root.id, goal: targetGoal.id }),
    ).toMatchObject({ taskId: root.id, goalId: targetGoal.id });
    expect((await place(feature.id, targetGoal.id)).status).toBe(400);
    expect((await place(separate.id, foreign.id)).status).toBe(404);

    const initial = await view(target, area, '?limit=1');
    expect(initial.nextCursor).not.toBeNull();
    expect(initial.loose).toMatchObject({ items: [{ id: separate.id, project: null }], nextCursor: null });
    const more = await view(target, area, '?cursor=' + initial.nextCursor);
    expect(more.goals[0]?.goal.id).not.toBe(initial.goals[0]?.goal.id);
    expect(more.loose).toBeNull();

    const groupPath = '?goalId=' + targetGoal.id + '&limit=1';
    const group = (await view(target, area, groupPath)).goals[0]!;
    expect(group.roots.nextCursor).not.toBeNull();
    const rest = (await view(target, area, groupPath + '&cursor=' + group.roots.nextCursor)).goals[0]!;
    expect(rest.roots.nextCursor).toBeNull();
    expect([group.roots.items[0]?.id, rest.roots.items[0]?.id].sort()).toEqual([launch.id, root.id].sort());
    expect([...group.roots.items, ...rest.roots.items].find(({ id }) => id === launch.id)?.project).toMatchObject({
      progress: { done: 0, total: 1, retired: 0 },
    });
    expect(await read(target, 'get_area_overview', { area: area.id, goal: targetGoal.id, limit: 1 })).toMatchObject({
      goals: [group],
    });
    time.advance(1);
    const observed = await send(target, 'POST', '/api/areas/' + area.id + '/goals/' + targetGoal.id + '/observations', {
      version: targetGoal.version,
      criterionVersion: targetGoal.criterionVersion,
      value: 26,
      population: criterion.population,
      unit: criterion.unit,
      source: 'https://example.com/pilot',
      observedAt: time.now(),
    });
    expect(observed.status).toBe(201);
    const assessed = await view(target, area, groupPath);
    expect(assessed.goals[0]?.goal.attainment).toBe('met');
    expect(assessed.updatedAt).toBe(time.now());

    await write(target, 'move_tasks', { task: root.id, parent: launch.id });
    expect((await view(target, area, groupPath)).goals[0]?.roots).toMatchObject({
      items: [{ id: launch.id }],
      nextCursor: null,
    });
    expect(await target.engine.goalPlacement(area.id, root.id)).toBeNull();
    const moved = await write<{ moved: Record<string, string> }>(target, 'move_tasks', {
      task: launch.id,
      project: other.key,
      with_children: true,
    });
    expect((await view(target, area, groupPath)).goals[0]?.roots).toEqual({ items: [], nextCursor: null });
    expect((await view(target, other, '?goalId=loose')).loose).toMatchObject({
      items: [{ id: moved.moved[launch.id], project: { id: moved.moved[launch.id] } }],
      nextCursor: null,
    });

    const reader = api({ engine: target.engine, principal: granted({ [area.id]: 'read' }) });
    expect((await get(reader, path(other))).status).toBe(404);
    expect((await get(reader, path(area) + '?goalId=' + foreign.id)).status).toBe(404);
    expect((await send(reader, 'PATCH', path(area), { taskId: separate.id, goalId: null })).status).toBe(403);
  });
});
