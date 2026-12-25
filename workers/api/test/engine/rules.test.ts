import { RULE_CATALOG, type RuleAccess } from '@ntasks/domain';
import { expect, it } from 'vitest';
import { createEngine } from '../../src/engine/index.ts';
import { storeDatabase } from '../store.ts';
import { approvalWrite, declineWrite } from '../../src/owner-answers.ts';
import { AGENT, engine, expectRefusal, newProject, OWNER } from './helpers.ts';

it('limits a connected tool’s permission to the reviewed repository and stops it on pause', async () => {
  const repository = 'example/widgets';
  const tasks = engine();
  const area = await newProject(tasks);
  const access = { read: [area.id], write: [area.id] };
  const owner: RuleAccess = { ...access, manage: true, agent: false };
  const agent: RuleAccess = { ...access, manage: false, agent: true };
  const instruction = RULE_CATALOG.find((entry) => entry.action === 'dismiss_stale_review')!.instruction;
  await expectRefusal(
    tasks.createRule(
      owner,
      {
        action: 'dismiss_stale_review',
        effect: 'allow',
        areaIds: [area.id],
        repository,
        instruction: instruction + ' Only for typo fixes.',
      },
      OWNER,
    ),
    'invalid',
  );
  const draft = await tasks.createRule(
    owner,
    { action: 'dismiss_stale_review', effect: 'allow', areaIds: [area.id], repository, instruction },
    OWNER,
  );
  const { task: parent } = await tasks.createTask(area.id, { title: 'Review repository policies' }, OWNER);
  const placement = { taskId: draft.taskId, parentId: null, expectedVersion: 1 };
  await expectRefusal(tasks.moveTasks((await newProject(tasks)).id, [placement], OWNER), 'invalid');
  await tasks.moveTasks(area.id, [{ ...placement, parentId: parent.id }], OWNER);
  const review = (await tasks.getTask(area.id, draft.taskId))!;
  expect(review.parentId).toBe(parent.id);
  await tasks.writeTask(
    area.id,
    review.id,
    { expectedVersion: review.version, set: { assignee: AGENT.name, status: 'in_progress' } },
    AGENT,
  );
  const rule = await tasks.reviewRule(
    agent,
    draft.id,
    {
      version: draft.version,
      summary: [
        '## Why\nResolved reviews can still block reviewed changes.',
        '## Purpose\nDismiss an earlier CodeRabbit review while retaining repository merge requirements.',
        '## Scope\nThis Area and example/widgets only.',
        '## Execution\nCheck independent approval, resolved threads and completed CI on the latest commit before dismissal.',
      ].join('\n\n'),
      evidence: 'The review tool checks independent approvals on the latest commit.',
      adaptations: [{ areaId: area.id, details: 'The rule uses the connected example/widgets repository.' }],
    },
    AGENT,
  );
  expect(rule.status).toBe('active');
  const tool = { ...access, service: true, manage: false, agent: false };
  const actor = { name: 'service:Review' };
  const action = { areaId: area.id, action: rule.action, repository };
  expect(await tasks.checkRules(tool, { ...action, repository: 'example/other' })).toMatchObject({ outcome: 'none' });
  expect(await tasks.checkRules(tool, action)).toMatchObject({
    enforcement: 'external',
    outcome: 'allow',
    matches: [{ summary: instruction, version: rule.version }],
  });
  const report = {
    areaId: area.id,
    version: rule.version,
    outcome: 'blocked',
    detail: 'A discussion remains open on pull request 17.',
  } as const;
  await expectRefusal(tasks.reportRule(agent, rule.id, report, AGENT), 'not_found');
  await expectRefusal(
    tasks.reportRule(tool, rule.id, { ...report, version: rule.version + 1 }, actor),
    'version_conflict',
  );
  await tasks.reportRule(tool, rule.id, report, actor);
  await tasks.changeRule(owner, rule.id, { operation: 'pause', version: rule.version }, OWNER);
  expect((await tasks.checkRules(tool, action)).outcome).toBe('none');
  await expectRefusal(tasks.reportRule(tool, rule.id, report, actor), 'not_found');
  expect((await tasks.rule(owner, rule.id))?.history[1]).toMatchObject({
    kind: 'blocked',
    areaId: area.id,
    actor: actor.name,
  });
});

it('keeps review and direct approval separate and binds duplicate retirement to the original task', async () => {
  const tasks = engine({ origin: async () => 'https://tasks.example.com' });
  const { id: area } = await newProject(tasks);
  const owner = { manage: true, agent: false, read: [area], write: [area] };
  const agent = { ...owner, manage: false, agent: true };
  const actor = { name: 'agent:Reviewer' };
  const input = {
    areaIds: [area],
    action: 'retire_duplicate',
    effect: 'ask',
    instruction: 'Ask before retiring a duplicate.',
  } as const;
  const draft = await tasks.createRule(owner, input, OWNER);
  const held = await tasks.writeTask(
    area,
    draft.taskId,
    { expectedVersion: 1, set: { status: 'in_progress', assignee: actor.name } },
    actor,
  );
  await expectRefusal(
    tasks.writeTask(
      area,
      draft.taskId,
      { expectedVersion: held.task.version, close: { resolution: 'done', reason: 'Complete' } },
      actor,
    ),
    'invalid',
  );
  const summary =
    '## Why\nPreserve distinct requests.\n## Purpose\nPrevent accidental retirement.\n## Scope\nDuplicate closures.\n## Execution\nCompare the tasks and ask for approval.';
  const review = {
    version: 1,
    summary,
    evidence: 'The Area accepts duplicate links.',
    adaptations: [{ areaId: area, details: 'Check open dependents first.' }],
  };
  const rule = await tasks.reviewRule(agent, draft.id, review, actor);
  expect((await tasks.getTask(area, draft.taskId))?.close?.link).toBe(
    'https://tasks.example.com/tasks/rules/' + rule.id,
  );
  const create = async (title: string) => (await tasks.createTask(area, { title }, actor)).task;
  const original = await create('Replace broken links');
  const other = await create('Update help pages');
  const copy = await create('Fix broken links');
  const retire = async (duplicateOf: string) =>
    tasks.writeTask(
      area,
      copy.id,
      {
        expectedVersion: (await tasks.getTask(area, copy.id))!.version,
        close: { resolution: 'duplicate', reason: 'Both reports name the same links.', duplicateOf },
      },
      actor,
    );
  const reason = 'Retire ' + copy.id + ' as a duplicate of ' + original.id + ' under ' + rule.id + ' v1.';
  await tasks.updateArea(area, { disabled: true });
  expect((await tasks.checkRules(agent, { areaId: area, action: input.action })).outcome).toBe('ask');
  expect((await expectRefusal(retire(original.id), 'invalid')).message).toContain(reason);
  await tasks.updateArea(area, { disabled: false });
  const request = await tasks.writeTask(
    area,
    copy.id,
    { expectedVersion: copy.version, requestApproval: { reason } },
    actor,
  );
  const gate = request.created[0]!;
  const response = approvalWrite(
    gate,
    undefined,
    { comments: [], blockers: [], dependents: [request.task], children: [] },
    { at: gate.createdAt, actor: OWNER.name, proposalVersion: '1', workspaceOwner: true },
  );
  await tasks.writeTask(area, gate.id, response!, OWNER);
  await expectRefusal(retire(other.id), 'invalid');
  expect((await retire(original.id)).task.close?.duplicateOf).toBe(original.id);
  const revision = await tasks.changeRule(
    owner,
    rule.id,
    { operation: 'edit', version: 1, draft: { ...input, effect: 'deny' } },
    OWNER,
  );
  expect((await tasks.rule(owner, rule.id))?.previous).toMatchObject({
    version: 1,
    summary,
    areaIds: [area],
    applies: true,
  });
  expect(await tasks.checkRules(agent, { areaId: area, action: input.action })).toMatchObject({
    outcome: 'ask',
    matches: [{ id: rule.id, version: 1 }],
  });
  const another = await create('Repair the same links');
  const refused = await expectRefusal(
    tasks.writeTask(
      area,
      another.id,
      {
        expectedVersion: another.version,
        close: { resolution: 'duplicate', reason: 'The issue covers these links.', duplicateOf: original.id },
      },
      actor,
    ),
    'invalid',
  );
  expect(refused.message).toContain(rule.id + ' v1');
  await expectRefusal(tasks.reviewRule(agent, revision.id, review, actor), 'version_conflict');

  const claim = async () =>
    tasks.writeTask(
      area,
      revision.taskId,
      {
        expectedVersion: (await tasks.getTask(area, revision.taskId))!.version,
        set: { status: 'in_progress', assignee: actor.name },
      },
      actor,
    );
  const assigned = await claim();
  const question = await tasks.writeTask(
    area,
    revision.taskId,
    {
      expectedVersion: assigned.task.version,
      requestApproval: { reason: 'Should only the owner close duplicates?' },
    },
    actor,
  );
  const decision = question.created[0]!;
  const answer = approvalWrite(
    decision,
    undefined,
    { comments: [], blockers: [], dependents: [question.task], children: [] },
    { at: decision.createdAt, actor: OWNER.name, proposalVersion: '1', workspaceOwner: true },
  );
  const approved = await tasks.writeTask(area, decision.id, answer!, OWNER);
  const db = storeDatabase();
  const concurrent = createEngine({
    prepare: db.prepare.bind(db),
    keep: db.keep.bind(db),
    async batch<T>(statements: Parameters<typeof db.batch>[0]) {
      await tasks.writeTask(area, decision.id, { expectedVersion: approved.task.version, reopen: true }, OWNER);
      return db.batch<T>(statements);
    },
  });
  const revisionReview = { ...review, version: revision.version };
  await expectRefusal(concurrent.reviewRule(agent, revision.id, revisionReview, actor), 'version_conflict');
  expect((await tasks.getTask(area, revision.taskId))?.status).toBe('in_progress');
  expect((await tasks.rule(owner, revision.id))?.status).toBe('draft');
  const reopened = (await tasks.getTask(area, decision.id))!;
  const decline = declineWrite(
    reopened,
    { comments: [], blockers: [], dependents: [question.task], children: [] },
    { at: decision.createdAt, actor: OWNER.name, proposalVersion: '1', workspaceOwner: true },
  );
  await tasks.writeTask(area, decision.id, decline!, OWNER);
  await expectRefusal(tasks.reviewRule(agent, revision.id, revisionReview, actor), 'invalid');

  const corrected = await tasks.changeRule(
    owner,
    revision.id,
    {
      operation: 'edit',
      version: revision.version,
      draft: { ...input, instruction: 'Show the original and ask before closing a duplicate.' },
    },
    OWNER,
  );
  const next = await claim();
  expect(next.task.dependencies).toContainEqual(expect.objectContaining({ type: 'related', taskId: decision.id }));
  await tasks.reviewRule(agent, corrected.id, { ...review, version: corrected.version }, actor);
  const history = (await tasks.rule(owner, rule.id))!.history;
  expect(history.find((e) => e.kind === 'activated' && e.version === 1)?.definition).toMatchObject({
    ...input,
    summary,
  });
});
