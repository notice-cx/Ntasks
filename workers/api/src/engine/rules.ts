import {
  RULE_ACTIONS,
  RULE_AREA_LIMIT,
  RULE_ID,
  RULE_CATALOG,
  RULE_EFFECTS,
  REPOSITORY_NAME,
  TaskRefused,
  guardRefusalOf,
  missingBriefSections,
  type Actor,
  type AreaId,
  type CreateRuleInput,
  type ReviewRuleInput,
  type Rule,
  type RuleAccess,
  type RuleEvent,
  type ChangeRuleInput,
  type CheckRulesInput,
  ruleEnforcement,
  type ReportRuleInput,
  type RuleCheck,
  type Task,
} from '@ntasks/domain';
import { GATE_REASON_MAX } from '../noticeos-fields.ts';
import { shortHash } from '../short-hash.ts';
import type { Database, Statement } from './database.ts';
import type { Reads } from './reads.ts';
import type { Writes } from './writes.ts';
import { invalid, text } from './validate.ts';

type Definition = Pick<
  Rule,
  'instruction' | 'effect' | 'repository' | 'summary' | 'evidence' | 'reviewer' | 'author' | 'updatedAt' | 'adaptations'
>;
interface Stored {
  id: number;
  version: number;
  status: Rule['status'];
  action: Rule['action'];
  area_ids: string;
  task_id: string;
  definition: string;
}

function unpack(row: Stored, history: RuleEvent[] = []): Rule {
  const content = JSON.parse(row.definition) as Definition;
  return {
    ...content,
    id: 'rule-' + row.id,
    version: row.version,
    status: row.status,
    action: row.action,
    areaIds: JSON.parse(row.area_ids) as AreaId[],
    taskId: row.task_id,
    history,
  };
}
function visible(row: Stored, scope: RuleAccess) {
  return (JSON.parse(row.area_ids) as AreaId[]).every((id) => scope.read.includes(id));
}
function missing(): never {
  throw new TaskRefused('not_found', 'No accessible rule or task matches that request.');
}
function changed(): never {
  throw new TaskRefused('version_conflict', 'This rule changed. Read it again before continuing.');
}
function catalog(action: Rule['action']) {
  return RULE_CATALOG.find((entry) => entry.action === action)!;
}
function catalogPermission(rule: CreateRuleInput) {
  return (
    rule.action === 'dismiss_stale_review' &&
    rule.instruction === catalog(rule.action).instruction &&
    !!rule.repository &&
    REPOSITORY_NAME.test(rule.repository)
  );
}

const REVIEW_REQUESTS = `SELECT t.id, (t.status='closed' AND t.resolution IS 'done' AND (t.steps IS NOT NULL OR (
  json_extract(t.metadata,'$.noticeos_maintenance.verification') IS 'person' AND
  (t.type <> 'gate' OR json_extract(t.metadata,'$.noticeos_maintenance.permission') IS 'approved-scope-only')
))) AS accepted
FROM task_edges e JOIN tasks t ON t.id=e.depends_on_id
WHERE e.task_id=? AND e.type='blocks' AND t.type IN ('gate','decision')`;

function blocked(task: Task) {
  return (
    task.dependencies.some((link) => link.type === 'blocks' && link.status !== 'closed') ||
    task.labels.includes('human')
  );
}

function reviewWork(id: string, version: number, action: Rule['action']) {
  return {
    title: 'Review ' + id + ' · ' + catalog(action).title,
    description: [
      'Check the owner’s instruction and the proposed action before this rule takes effect.',
      '## Why',
      'The rule will guide future agent actions across the selected Areas.',
      '## Fix',
      'Before claiming, read ' +
        id +
        ' with get_rule and confirm canReview. Claim this task and check existing rules. Inspect each Area’s actual tooling, permissions and safeguards. Use a linked decision or approval for missing judgment or access. Keep the draft inactive if it cannot be enforced as written.',
      '## Where',
      'Rules → ' +
        id +
        ' · version ' +
        version +
        '. Submit the reviewed brief, evidence and per-Area instructions with review_rule. This closes the task and activates the rule together.',
    ].join('\n\n'),
  };
}

/** Only a direct answer for this task and original can satisfy an approval rule.
 * Bind the request to the active versions and ignore approvals used before a reopen. */
export async function checkDuplicateRetirement(db: Database, area: AreaId, id: string, original: string) {
  const { results } = await db
    .prepare(
      `SELECT id,version,json_extract(definition,'$.effect') AS effect FROM effective_rules
  WHERE action='retire_duplicate'
    AND EXISTS (SELECT 1 FROM json_each(area_ids) WHERE value=?) ORDER BY id`,
    )
    .bind(area)
    .all<{ id: number; version: number; effect: string }>();
  if (!results.length) return;
  const denied = results.find((rule) => rule.effect !== 'ask');
  if (denied) invalid('Rule rule-' + denied.id + ' prohibits agents from retiring this duplicate.');
  const rules = results.map((r) => 'rule-' + r.id + ' v' + r.version).join(', ');
  const full = 'Retire ' + id + ' as a duplicate of ' + original + ' under ' + rules + '.';
  // Keep the usual request readable. For large sets, bind the complete pair
  // and every version to the request even when the visible IDs need shortening.
  const display = (value: string) => (value.length > 140 ? value.slice(0, 110) + '…' + value.slice(-28) : value);
  const reason =
    full.length <= GATE_REASON_MAX
      ? full
      : 'Retire ' +
        display(id) +
        ' as a duplicate of ' +
        display(original) +
        ' (approval reference ' +
        (await shortHash(full, 32)) +
        ').';
  const approved = await db
    .prepare(
      `SELECT 1 FROM task_edges e JOIN tasks gate ON gate.id=e.depends_on_id
    JOIN task_events a ON a.task_id=gate.id AND a.kind='closed' AND a.version=gate.version
    WHERE e.task_id=?1 AND e.type='blocks' AND gate.type='gate' AND gate.steps IS NULL
      AND gate.status='closed' AND gate.resolution='done' AND gate.description=?2
      AND json_extract(a.changes,'$.metadata.noticeos_maintenance.scope')=?2
      AND json_extract(a.changes,'$.metadata.noticeos_maintenance.verification')='person'
      AND json_extract(a.changes,'$.metadata.noticeos_maintenance.workspaceOwner')=1
      AND json_extract(a.changes,'$.metadata.noticeos_maintenance.permission')='approved-scope-only'
      AND NOT EXISTS(SELECT 1 FROM task_events WHERE task_id=?1 AND kind='reopened' AND seq>a.seq)
    LIMIT 1`,
    )
    .bind(id, reason)
    .first();
  if (!approved)
    invalid(
      'Show the matching work and dependencies on the task. Request direct approval on ' +
        id +
        ' with this exact reason: ' +
        reason,
    );
}

export class Rules {
  constructor(
    private readonly db: Database,
    private readonly reads: Reads,
    private readonly writes: Writes,
    private readonly now: () => string,
    private readonly origin?: () => Promise<string | null>,
  ) {}
  async list(scope: RuleAccess) {
    const { results } = await this.db
      .prepare("SELECT * FROM rules WHERE status <> 'removed' ORDER BY id DESC")
      .all<Stored>();
    return results.filter((row) => visible(row, scope)).map((row) => unpack(row));
  }
  async reviewTask(taskId: string): Promise<Pick<Rule, 'status' | 'areaIds'> | null> {
    const row = await this.db
      .prepare('SELECT status,area_ids FROM rules WHERE task_id=?1')
      .bind(taskId)
      .first<Pick<Stored, 'status' | 'area_ids'>>();
    return row ? { status: row.status, areaIds: JSON.parse(row.area_ids) as AreaId[] } : null;
  }
  private async row(scope: RuleAccess, id: string) {
    if (!RULE_ID.test(id)) return null;
    const row = await this.db
      .prepare('SELECT * FROM rules WHERE id=?1')
      .bind(Number(id.slice(5)))
      .first<Stored>();
    return row && visible(row, scope) ? row : null;
  }
  async activity(scope: RuleAccess, limit: number, ruleId?: number) {
    // An edit can add an Area. Only disclose events visible under both scopes.
    const { results } = await this.db
      .prepare(
        `SELECT 'rule-' || r.id AS ruleId,e.version,e.kind,e.actor,e.at,e.detail,
       CASE WHEN e.kind IN ('confirmed','blocked') THEN json_extract(e.snapshot,'$.areaIds[0]') END AS areaId,
       CASE WHEN ?1 IS NOT NULL AND e.kind='activated' AND e.version < r.version AND json_type(e.snapshot,'$.areaIds')='array'
        THEN json_patch('{}',json_object('areaIds',json_extract(e.snapshot,'$.areaIds'),'action',json_extract(e.snapshot,'$.action'),
          'effect',json_extract(e.snapshot,'$.effect'),'instruction',json_extract(e.snapshot,'$.instruction'),
          'repository',json_extract(e.snapshot,'$.repository'),'summary',json_extract(e.snapshot,'$.summary'))) END AS brief
     FROM rule_events e JOIN rules r ON r.id=e.rule_id
     WHERE (?1 IS NULL OR e.rule_id=?1)
       AND NOT EXISTS(SELECT 1 FROM json_each(r.area_ids) WHERE value NOT IN (SELECT value FROM json_each(?2)))
       AND NOT EXISTS(SELECT 1 FROM json_each(e.snapshot,'$.areaIds') WHERE value NOT IN (SELECT value FROM json_each(?2)))
     ORDER BY e.seq DESC LIMIT ?3`,
      )
      .bind(ruleId ?? null, JSON.stringify(scope.read), limit)
      .all<RuleEvent & { ruleId: string; brief: string | null }>();
    return results.map(({ ruleId, areaId, brief, ...event }) => ({
      ruleId,
      event: {
        ...event,
        ...(areaId ? { areaId } : {}),
        ...(brief ? { definition: JSON.parse(brief) as RuleEvent['definition'] } : {}),
      },
    }));
  }
  async get(scope: RuleAccess, id: string) {
    const row = await this.row(scope, id);
    if (!row) return null;
    const events = await this.activity(scope, 50, row.id);
    const rule = unpack(
      row,
      events.map((item) => item.event),
    );
    if (row.status !== 'draft' && row.status !== 'paused') return rule;
    const previous = await this.db
      .prepare(
        `SELECT version,json_extract(snapshot,'$.instruction') AS instruction,
        json_extract(snapshot,'$.summary') AS summary, json_extract(snapshot,'$.areaIds') AS areas,
        EXISTS(SELECT 1 FROM effective_rules WHERE id=e.rule_id AND version=e.version) AS applies
        FROM rule_events e WHERE seq=(SELECT max(seq) FROM rule_events WHERE rule_id=? AND kind='activated')
        AND json_type(snapshot,'$.areaIds')='array'
        AND NOT EXISTS(SELECT 1 FROM json_each(snapshot,'$.areaIds') WHERE value NOT IN (SELECT value FROM json_each(?)))`,
      )
      .bind(row.id, JSON.stringify(scope.read))
      .first<{ version: number; instruction: string; summary: string; areas: string; applies: number }>();
    if (!previous || (row.status === 'paused' && previous.applies !== 1)) return rule;
    const { areas, applies, ...brief } = previous;
    return { ...rule, previous: { ...brief, areaIds: JSON.parse(areas) as AreaId[], applies: applies === 1 } };
  }
  private async current(scope: RuleAccess, id: string, version: number) {
    const row = (await this.row(scope, id)) ?? missing();
    if (row.version !== version || row.status === 'removed') changed();
    const rule = unpack(row);
    if (!rule.areaIds.every((area) => scope.write.includes(area))) missing();
    return rule;
  }
  private async validate(scope: RuleAccess, input: CreateRuleInput) {
    if (!scope.manage) missing();
    if (!RULE_ACTIONS.includes(input.action) || !RULE_EFFECTS.includes(input.effect))
      invalid('Choose an action and permission.');
    if (input.effect === 'allow' && !catalogPermission(input))
      invalid('Automatic dismissal requires the exact catalog instruction. Choose approval for custom conditions.');
    if (input.action === 'release' && input.effect !== 'deny') invalid('Releases are reserved for the owner.');
    if (input.action === 'dismiss_stale_review') {
      if (!input.repository || !REPOSITORY_NAME.test(input.repository))
        invalid('Specify the GitHub repository as owner/repository.');
    } else if (input.repository !== undefined) invalid('Only review dismissals use a repository.');
    const areas = await this.reads.listAreas();
    if (
      !input.areaIds.length ||
      input.areaIds.length > RULE_AREA_LIMIT ||
      new Set(input.areaIds).size !== input.areaIds.length
    )
      invalid('Choose distinct Areas for this rule.');
    for (const id of input.areaIds)
      if (!scope.write.includes(id) || !areas.some((area) => area.id === id && area.disabledAt === null)) missing();
    text(input.instruction, 'instruction', 4096, true);
    if (areas.some((area) => area.prefix === 'rule'))
      invalid('An existing Area uses the reserved rule prefix. Preserve its task references before enabling Rules.');
  }
  private event(id: number, event: RuleEvent, snapshot: string | null = null) {
    return this.db
      .prepare('INSERT INTO rule_events(rule_id,version,kind,actor,at,detail,snapshot) VALUES(?,?,?,?,?,?,?)')
      .bind(id, event.version, event.kind, event.actor, event.at, event.detail, snapshot);
  }
  private statements(rule: Rule, actor: Actor, kind: RuleEvent['kind'], detail: string, prior?: Rule) {
    const id = Number(rule.id.slice(5));
    const definition: Definition = {
      instruction: rule.instruction,
      effect: rule.effect,
      repository: rule.repository,
      author: rule.author,
      updatedAt: rule.updatedAt,
      reviewer: rule.reviewer,
      summary: rule.summary,
      evidence: rule.evidence,
      adaptations: rule.adaptations,
    };
    const body = JSON.stringify(definition);
    const values = [
      rule.version,
      rule.status,
      rule.action,
      rule.taskId,
      JSON.stringify(rule.areaIds),
      body,
      id,
    ] as const;
    const write = prior
      ? this.db
          .prepare(
            'UPDATE rules SET version=?,status=?,action=?,task_id=?,area_ids=?,definition=? WHERE id=? AND version=? AND status=?',
          )
          .bind(...values, prior.version, prior.status)
      : this.db
          .prepare(
            'INSERT OR IGNORE INTO rules(version,status,action,task_id,area_ids,definition,id) VALUES(?,?,?,?,?,?,?)',
          )
          .bind(...values);
    return [
      write,
      this.db.prepare("INSERT INTO write_guard(ok,refusal) VALUES(changes()=1,'version_conflict')"),
      this.event(
        id,
        { version: rule.version, at: rule.updatedAt, actor: actor.name, kind, detail },
        JSON.stringify({ ...definition, areaIds: rule.areaIds, taskId: rule.taskId, action: rule.action }),
      ),
    ];
  }
  private async batch(statements: Statement[]) {
    try {
      await this.db.batch(statements);
    } catch (error) {
      if (error instanceof Error && guardRefusalOf(error.message)) changed();
      throw error;
    }
  }
  async create(scope: RuleAccess, input: CreateRuleInput, actor: Actor) {
    await this.validate(scope, input);
    const prior = await this.db
      .prepare(
        "SELECT * FROM rules WHERE status <> 'removed' AND action=? AND area_ids=? AND json_extract(definition,'$.instruction')=? AND json_extract(definition,'$.effect')=? AND json_extract(definition,'$.repository') IS ? LIMIT 1",
      )
      .bind(input.action, JSON.stringify(input.areaIds), input.instruction, input.effect, input.repository ?? null)
      .first<Stored>();
    if (prior) return unpack(prior);
    const next = await this.db.prepare('SELECT coalesce(max(id),0)+1 AS n FROM rules').first<{ n: number }>();
    const id = 'rule-' + next!.n;
    return this.draft(id, input, actor);
  }
  private async draft(id: string, input: CreateRuleInput, actor: Actor, prior?: Rule) {
    const version = (prior?.version ?? 0) + 1;
    const data = {
      ...input,
      id,
      version,
      status: 'draft' as const,
      author: actor.name,
      updatedAt: this.now(),
      summary: null,
      reviewer: null,
      evidence: null,
      adaptations: [],
      history: [],
    };
    const extra = (taskId: string) =>
      this.statements(
        { ...data, taskId },
        actor,
        'draft',
        'Review requested for ' + catalog(input.action).title + '.',
        prior,
      );
    const work = reviewWork(id, version, input.action);
    const pending =
      prior && (prior.status === 'draft' || prior.status === 'paused')
        ? await this.reads.getTask(prior.areaIds[0]!, prior.taskId)
        : null;
    if (prior && pending && pending.status !== 'closed') {
      if (prior.areaIds[0] !== input.areaIds[0])
        invalid('Keep the Area that holds the open review first. Remove this draft to start in another Area.');
      const task = pending;
      if (blocked(task)) invalid('Resolve the outstanding decision or approval before revising its request.');
      await this.writes.writeTask(
        task.areaId,
        task.id,
        {
          expectedVersion: task.version,
          set: { ...work, status: 'open', assignee: null },
          // A resolved request belongs to the prior wording. Keep the answer discoverable.
          addLinks: (await this.reviewRequests(task)).map(({ id }) => ({ taskId: id, type: 'related' })),
        },
        actor,
        undefined,
        extra(task.id),
      );
      return { ...data, taskId: task.id };
    }
    const { task } = await this.writes.createTask(
      input.areaIds[0]!,
      { ...work, labels: ['rule-review'], metadata: { ruleId: id } },
      actor,
      undefined,
      false,
      undefined,
      extra,
    );
    return { ...data, taskId: task.id };
  }
  async change(scope: RuleAccess, id: string, input: ChangeRuleInput, actor: Actor) {
    if (!scope.manage) missing();
    const prior = await this.current(scope, id, input.version);
    if (input.operation === 'edit' || input.operation === 'resume') {
      if (input.operation === 'resume' && prior.status !== 'paused') invalid('Only paused rules can resume.');
      const source = input.operation === 'edit' ? input.draft : prior;
      await this.validate(scope, source);
      const { instruction, areaIds, action, effect, repository } = source;
      return this.draft(id, { instruction, areaIds, action, effect, repository }, actor, prior);
    }
    if (input.operation === 'pause' && prior.status !== 'active') invalid('Only active rules can be paused.');
    const status = input.operation === 'pause' ? 'paused' : 'removed';
    const rule = { ...prior, status, version: prior.version + 1, updatedAt: this.now() } satisfies Rule;
    const statements = this.statements(rule, actor, status, 'Rule ' + status + '.', prior);
    const task =
      prior.status === 'draft' || prior.status === 'paused'
        ? await this.reads.getTask(prior.areaIds[0]!, prior.taskId)
        : null;
    if (task && task.status !== 'closed') {
      if (blocked(task)) invalid('Resolve the open review request before removing this draft.');
      await this.writes.writeTask(
        task.areaId,
        task.id,
        {
          expectedVersion: task.version,
          close: { resolution: 'no-longer-needed', reason: 'The owner removed ' + id + '.' },
        },
        actor,
        undefined,
        statements,
      );
    } else await this.batch(statements);
    return rule;
  }
  private async reviewRequests(task: Task) {
    if (!task.dependencies.some((link) => link.type === 'blocks')) return [];
    const { results } = await this.db.prepare(REVIEW_REQUESTS).bind(task.id).all<{ id: string; accepted: number }>();
    return results;
  }
  private async eligibleTask(areaId: AreaId, taskId: string, actor: Actor): Promise<Task> {
    const task = (await this.reads.getTask(areaId, taskId)) ?? missing();
    if (task.status !== 'in_progress' || task.assignee !== actor.name || task.type === 'gate')
      throw new TaskRefused('held', 'Claim the task before acting on it.');
    if (blocked(task) || (await this.reviewRequests(task)).some((request) => !request.accepted))
      invalid(
        'Resolve the open decision or approval directly in Ntasks before continuing. A declined or relayed approval cannot authorize this action.',
      );
    return task;
  }
  async review(scope: RuleAccess, id: string, input: ReviewRuleInput, actor: Actor) {
    if (!scope.agent) invalid('An authenticated agent must review this draft.');
    const prior = await this.current(scope, id, input.version);
    if (prior.status !== 'draft') changed();
    const summary = text(input.summary, 'summary', 4096, true);
    const headings = missingBriefSections(summary, ['## Why', '## Purpose', '## Scope', '## Execution']);
    if (headings.length)
      invalid('Supply a rule brief with nonempty sections in order. Missing ' + headings.join(', ') + '.');
    const evidence = text(input.evidence, 'evidence', 2048, true);
    if (
      input.adaptations.length !== prior.areaIds.length ||
      !prior.areaIds.every((area) => input.adaptations.some((item) => item.areaId === area))
    )
      invalid('Include the actual tools, safeguards and verification for each selected Area.');
    const adaptations = input.adaptations.map(({ areaId, details }) => ({
      areaId,
      details: text(details, 'details', 2048, true),
    }));
    const origin = await this.origin?.();
    const task = await this.eligibleTask(prior.areaIds[0]!, prior.taskId, actor);
    const areas = await this.reads.listAreas();
    if (!prior.areaIds.every((areaId) => areas.some((a) => a.id === areaId && a.disabledAt === null)))
      invalid('A selected Area is no longer active.');
    const rule: Rule = {
      ...prior,
      status: 'active',
      updatedAt: this.now(),
      reviewer: actor.name,
      summary,
      evidence,
      adaptations,
    };
    const extra = this.statements(
      rule,
      actor,
      'activated',
      'Reviewed ' + prior.areaIds.length + (prior.areaIds.length === 1 ? ' Area.' : ' Areas.'),
      prior,
    );
    // A gate can reopen without changing the review task's version.
    extra.unshift(
      this.db
        .prepare(
          `INSERT INTO write_guard(ok,refusal)
       SELECT NOT EXISTS (SELECT 1 FROM (${REVIEW_REQUESTS}) WHERE NOT accepted), 'version_conflict'`,
        )
        .bind(task.id),
    );
    await this.writes.writeTask(
      task.areaId,
      task.id,
      {
        expectedVersion: task.version,
        close: {
          resolution: 'done',
          ...(origin ? { link: origin + '/tasks/rules/' + id } : {}),
          reason:
            'Approved ' + id + ' version ' + rule.version + '. The rule records the brief and verification evidence.',
        },
      },
      actor,
      undefined,
      extra,
    );
    return rule;
  }
  async check(scope: RuleAccess, input: CheckRulesInput): Promise<RuleCheck> {
    if (!scope.read.includes(input.areaId)) missing();
    if (input.action === 'dismiss_stale_review' && !input.repository)
      invalid('Name the repository to check this review.');
    const { results } = await this.db
      .prepare(
        `SELECT * FROM effective_rules WHERE action=?1
      AND EXISTS(SELECT 1 FROM json_each(area_ids) WHERE value=?2)
      AND (action='retire_duplicate' OR EXISTS(SELECT 1 FROM areas WHERE id=?2 AND disabled_at IS NULL))
      AND (json_extract(definition,'$.repository') IS NULL OR lower(json_extract(definition,'$.repository'))=lower(?3)) ORDER BY id`,
      )
      .bind(input.action, input.areaId, input.repository ?? null)
      .all<Stored>();
    const matches = results.map((row) => {
      const r = unpack(row);
      const effect: Rule['effect'] =
        r.effect === 'ask' || (r.status === 'active' && r.effect === 'allow' && catalogPermission(r))
          ? r.effect
          : 'deny';
      return {
        id: r.id,
        version: r.version,
        effect,
        summary: effect === 'allow' || visible(row, scope) ? r.instruction : catalog(r.action).title,
        details: r.adaptations.find((a) => a.areaId === input.areaId)?.details ?? '',
      };
    });
    // Free-text instructions can address unrelated actions in the same Area.
    if (input.action === 'guidance' && matches.length)
      return {
        enforcement: 'guidance',
        outcome: 'guidance',
        detail:
          'Apply each instruction only to the actions it covers. Follow the strictest matching restriction. Guidance cannot grant permission.',
        matches,
      };
    const outcome = matches.some((m) => m.effect === 'deny')
      ? 'deny'
      : matches.some((m) => m.effect === 'ask')
        ? 'ask'
        : matches.length
          ? 'allow'
          : 'none';
    const detail = {
      none: 'No matching active rule. Existing permissions and approval requirements still apply.',
      deny: 'The agent must not perform this action.',
      ask:
        input.action === 'dismiss_stale_review'
          ? 'Ask the owner to dismiss the review in GitHub. Do not request pull request merge approval.'
          : 'Request approval for this exact action and wait for the owner.',
      allow:
        'The connected tool must verify the repository, current review conditions and its own permissions before acting.',
    }[outcome];
    return { enforcement: ruleEnforcement(input.action), outcome, detail, matches };
  }
  async report(scope: RuleAccess, id: string, input: ReportRuleInput, actor: Actor) {
    if (!scope.service || !scope.write.includes(input.areaId) || !RULE_ID.test(id)) missing();
    if (input.outcome !== 'blocked' && input.outcome !== 'confirmed') invalid('Report a confirmed or blocked action.');
    const detail = text(input.detail, 'detail', 2048, true);
    const ruleId = Number(id.slice(5));
    const row = await this.db
      .prepare(
        `SELECT action,version FROM effective_rules WHERE id=?1
       AND EXISTS (SELECT 1 FROM json_each(area_ids) WHERE value=?2)
       AND EXISTS (SELECT 1 FROM areas WHERE id=?2 AND disabled_at IS NULL)`,
      )
      .bind(ruleId, input.areaId)
      .first<Pick<Stored, 'action' | 'version'>>();
    if (!row || ruleEnforcement(row.action) !== 'external') missing();
    if (row.version !== input.version) changed();
    await this.event(
      ruleId,
      { version: input.version, kind: input.outcome, actor: actor.name, at: this.now(), detail },
      JSON.stringify({ areaIds: [input.areaId] }),
    ).run();
  }
}
