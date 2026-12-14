import type { TaskContinuation } from '@ntasks/domain';
import { expect, it } from 'vitest';
import { SCOPES } from '../../src/auth.ts';
import { newProject } from '../engine/helpers.ts';
import { api, get, read, refusal, send, WRITER, granted } from './helpers.ts';

const commit = 'a'.repeat(40);
const criteria = ['Help opens the guide.', 'Pricing opens the plans.', 'Account opens the profile.'];
const acceptance = criteria.map((text) => '- [ ] ' + text).join('\n');
const checks = criteria.map((criterion) => ({ criterion, evidence: 'Reported by the agent.' }));

async function setup() {
  const owner = api({
    principal: { ...WRITER, kind: 'person', name: 'Owner', scopes: [...WRITER.scopes, SCOPES.manage, SCOPES.decide] },
  });
  const engine = owner.engine;
  const area = await newProject(engine);
  const agent = api({ engine, principal: { ...WRITER, kind: 'agent' } });
  const serviceId = crypto.randomUUID();
  const service = api({
    engine,
    principal: { ...WRITER, kind: 'service', id: 'service:' + serviceId, name: 'service:Links' },
  });
  const { id: task } = await read<{ id: string }>(agent, 'create_task', {
    area: area.id,
    claim: true,
    title: 'Check all three footer links',
    acceptance,
  });
  const path = '/api/tasks/' + task;
  const version = async () => (await engine.getTask(area.id, task))!.version;
  const report = async (number: number, result = 'passed') => {
    const { body } = await get(service, path + '?project=' + area.id);
    const plan = (body.continuation as TaskContinuation).verification!;
    return {
      version: body.verificationVersion,
      plan: plan.id,
      commit: plan.commit,
      number,
      result,
      evidence: 'Checked the destination in the local build.',
    };
  };
  const check = async (number: number, result = 'passed', from = service) =>
    send(from, 'POST', path + '/results', await report(number, result));
  const configure = async (required = [1, 2, 3]) =>
    send(owner, 'POST', path + '/verification', { serviceId, required, version: await version() });
  return { agent, owner, engine, serviceId, area, task, path, version, check, configure, service, report };
}

it('keeps two links through a handoff and closes only the checked revision', async () => {
  const { agent, owner, engine, area, task, path, check, configure, service, version, serviceId, report } =
    await setup();
  expect(
    (await send(agent, 'POST', path + '/verification', { version: await version(), serviceId, required: [1] })).status,
  ).toBe(403);
  expect(await configure()).toMatchObject({ status: 200 });
  const progress = { task, text: 'Updated footer links.', commit, next: 'Check Account.' };
  await read(agent, 'comment_on_task', progress);
  const close = { task, checks, commit, reason: 'All links work.' };
  expect(await refusal(agent, 'close_task', close)).toContain('0 of 3');
  expect((await check(1, 'passed', agent)).status).toBe(403);
  const limited = api({
    engine,
    principal: {
      ...granted({ [area.id]: 'read', [(await newProject(engine)).id]: 'write' }),
      id: 'service:' + serviceId,
      kind: 'service',
    },
  });
  expect((await check(1, 'passed', limited)).status).toBe(403);
  const other = api({
    engine,
    principal: { ...WRITER, id: 'service:' + crypto.randomUUID(), kind: 'service', name: 'service:Links' },
  });
  expect((await check(1, 'passed', other)).status).toBe(403);
  expect(await check(1)).toMatchObject({ status: 200 });
  expect(await check(2)).toMatchObject({ status: 200 });
  await read(agent, 'update_task', { task, assignee: '' });
  await read(agent, 'comment_on_task', { task, text: 'The previous session stopped.' });
  const next = api({ engine, principal: { ...WRITER, kind: 'agent', name: 'agent:Second', id: 'another' } });
  const claim = await read(next, 'claim_task', { task });
  const summary = {
    previous: { holder: WRITER.name, work: { commit, next: progress.next } },
    nextCheck: expect.stringContaining('2 of 3'),
    verification: { results: [{ number: 1, by: 'service:Links' }, { number: 2 }] },
  };
  expect(claim.continuation).toMatchObject(summary);
  expect((await get(owner, path + '?project=' + area.id)).body.continuation).toMatchObject(summary);
  expect(await refusal(next, 'update_task', { task, acceptance: '', checks })).toContain('protected item');
  expect(await refusal(next, 'close_task', close)).toContain('Account');
  const stale = await report(3);
  expect(await check(3, 'failed')).toMatchObject({ status: 200 });
  expect(await refusal(next, 'close_task', close)).toContain('Failed');
  expect((await send(service, 'POST', path + '/results', stale)).status).toBe(409);
  expect(await check(3)).toMatchObject({ status: 200 });
  const later = 'b'.repeat(40);
  expect(await refusal(next, 'close_task', { ...close, commit: later })).toContain('exact commit');
  const changed = await read(next, 'comment_on_task', { ...progress, commit: later });
  expect(changed.continuation).toMatchObject({ nextCheck: expect.stringContaining('Outdated') });
  expect((await send(service, 'POST', path + '/results', { ...stale, version: await version() })).status).toBe(409);
  for (const number of [1, 2, 3]) expect((await check(number)).status).toBe(200);
  expect(await read(next, 'close_task', { task, reason: 'All destinations confirmed.' })).toMatchObject({
    status: 'closed',
    delivery: { commit: later },
  });
  const reopened = await read(next, 'update_task', { task, status: 'open' });
  expect(reopened.continuation).toMatchObject({
    verification: { results: [] },
    nextCheck: expect.stringContaining('0 of 3'),
  });
  expect((await engine.getTask(area.id, task))?.acceptance).toBe(acceptance);
  expect(await refusal(next, 'close_task', close)).toContain('0 of 3');
  expect(await send(owner, 'POST', path + '/verification', { version: await version(), required: [] })).toMatchObject({
    status: 200,
  });
  expect((await get(owner, path + '?area=' + area.id)).body.continuation).not.toHaveProperty('verification');
});

it('separates ordinary reports, mixed requirements and a direct human waiver', async () => {
  const { agent, owner, task, area, path, configure, check } = await setup();
  await read(agent, 'comment_on_task', { task, text: 'Updated links.', commit });
  await configure([1]);
  expect((await check(1)).status).toBe(200);
  expect(await read(agent, 'close_task', { task, reason: 'Done.', checks: checks.slice(1) })).toMatchObject({
    status: 'closed',
  });
  expect(JSON.stringify((await get(owner, path + '?project=' + area.id)).body.comments)).toContain(
    'Reported acceptance evidence',
  );
  const another = await setup();
  await another.configure();
  const proposalVersion = (await get(another.owner, another.path + '?project=' + another.area.id)).body.proposalVersion;
  expect(
    await send(another.owner, 'POST', another.path + '/accept', { areaId: another.area.id, proposalVersion, met: [] }),
  ).toMatchObject({ status: 200 });
  expect(
    (await another.engine.getTask(another.area.id, another.task))?.close?.acceptance?.criteria.every(
      (item) => !item.met,
    ),
  ).toBe(true);
  const ordinary = await read<{ id: string }>(agent, 'create_task', {
    area: area.id,
    title: 'Review footer wording',
    acceptance,
  });
  expect(
    await refusal(agent, 'close_task', {
      task: ordinary.id,
      reason: 'Reviewed wording.',
      checks,
      test: { command: 'links', result: 'failed', failed: 1 },
    }),
  ).toContain('failed test');
  await read(agent, 'close_task', { task: ordinary.id, reason: 'Reviewed wording.', checks });
  expect(
    JSON.stringify((await get(owner, '/api/tasks/' + ordinary.id + '?project=' + area.id)).body.comments),
  ).toContain('Reported acceptance evidence');
});

it('ties recurring independent failures to the same item and requirement', async () => {
  const { agent, owner, task, path, area, configure, check } = await setup();
  const record = async (commit: string) => read(agent, 'comment_on_task', { task, text: 'Updated links.', commit });
  await record(commit);
  await configure([1, 2]);
  await check(1, 'failed');
  await check(1, 'failed');
  await record('b'.repeat(40));
  await check(2, 'failed');
  const readPage = async () => (await get(owner, path + '?area=' + area.id)).body.continuation as TaskContinuation;
  expect((await readPage()).prevention).toBeUndefined();
  await check(1, 'failed');
  expect((await readPage()).prevention).toMatchObject({
    suggestion: expect.stringContaining('independent check 1'),
    examples: ['b'.repeat(40), commit],
  });
  await configure([1]);
  expect((await readPage()).prevention).toBeUndefined();
});

it('shows a linked answer without importing unrelated decisions', async () => {
  const { owner, area, task, agent, engine } = await setup();
  const { task: d } = await engine.createTask(
    area.id,
    {
      title: 'Where should Help lead?',
      type: 'decision',
      labels: ['human'],
      choices: {
        question: 'Where should Help lead?',
        options: [
          { key: 'a', label: 'The guide', recommended: true },
          { key: 'b', label: 'The forum' },
        ],
      },
    },
    { name: 'Owner' },
  );
  await read(agent, 'link_tasks', { task, to: d.id, type: 'related' });
  expect(
    (await send(owner, 'POST', '/api/tasks/' + d.id + '/choose', { projectId: area.id, option: 'a' })).status,
  ).toBe(200);
  expect((await read(agent, 'get_task', { task })).continuation).toMatchObject({
    decisions: [{ id: d.id, answer: 'The guide' }],
  });
});

it('recommends prevention after the same test fails on separate revisions', async () => {
  const { agent, task } = await setup();
  const failed = (command: string, sha: string) =>
    read(agent, 'comment_on_task', { task, text: 'Check failed.', test: { command, result: 'failed', commit: sha } });
  await failed('links', commit);
  await failed('links', commit.slice(0, 8));
  expect((await failed('layout', 'b'.repeat(40))).continuation).toBeUndefined();
  expect((await failed('links', 'c'.repeat(40))).continuation).toMatchObject({
    prevention: { suggestion: expect.stringContaining('links'), examples: ['c'.repeat(40), commit] },
  });
});
