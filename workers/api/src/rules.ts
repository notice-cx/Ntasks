import {
  REPOSITORY_NAME,
  RULE_ACTIONS,
  RULE_AREA_LIMIT,
  RULE_ID,
  RULE_EFFECTS,
  TaskRefused,
  type ChangeRuleInput,
  type CheckRulesInput,
  type CreateRuleInput,
  type ReportRuleInput,
  type ReviewRuleInput,
  type Rule,
  type RuleAccess,
} from '@ntasks/domain';
import { areaIdArg, choiceArg, integerArg, only, refuse, stringsArg, textArg, type Args } from './args.ts';
import { actorOf, mayReachArea, reachable, SCOPES } from './auth.ts';
import type { Reader } from './lookup.ts';
import { Refused } from './refused.ts';

export const RULE_CHANGES = ['edit', 'pause', 'resume', 'remove'] as const;
export const RULE_INPUT_LIMITS = { instruction: 4096, summary: 4096, evidence: 2048, details: 2048 };

export function ruleArg(value: unknown): string {
  if (typeof value !== 'string' || !RULE_ID.test(value)) refuse('invalid arguments: rule (a rule ID such as rule-1)');
  return value;
}

function objectArg(value: unknown, name: string): Args {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    refuse(`invalid arguments: ${name} (an object)`);
  return value as Args;
}

function repositoryArg(args: Args): string | undefined {
  const value = textArg(args, 'repository', 140, false);
  if (value !== undefined && !REPOSITORY_NAME.test(value))
    refuse('invalid arguments: repository (GitHub owner/repository)');
  return value?.toLowerCase();
}

const positive = (args: Args, name: string): number => integerArg(args, name, 1, Number.MAX_SAFE_INTEGER, 0);

export function createRuleInput(args: Args): CreateRuleInput {
  only(args, ['instruction', 'areaIds', 'action', 'effect', 'repository']);
  const areas = stringsArg(args, 'areaIds') ?? [];
  if (areas.length === 0 || new Set(areas).size !== areas.length)
    refuse('invalid arguments: areaIds (one or more distinct Area IDs)');
  const repository = repositoryArg(args);
  return {
    instruction: textArg(args, 'instruction', RULE_INPUT_LIMITS.instruction, true)!,
    areaIds: areas.map(areaIdArg),
    action: choiceArg(args, 'action', RULE_ACTIONS) ?? refuse('invalid arguments: action (required)'),
    effect: choiceArg(args, 'effect', RULE_EFFECTS) ?? refuse('invalid arguments: effect (required)'),
    ...(repository === undefined ? {} : { repository }),
  };
}

export function changeRuleInput(args: Args): ChangeRuleInput {
  const operation = choiceArg(args, 'operation', RULE_CHANGES) ?? refuse('invalid arguments: operation (required)');
  const version = positive(args, 'version');
  if (operation === 'edit') {
    only(args, ['version', 'operation', 'draft']);
    return { operation, version, draft: createRuleInput(objectArg(args.draft, 'draft')) };
  }
  only(args, ['version', 'operation']);
  return { operation, version };
}

export function reviewRuleInput(args: Args): ReviewRuleInput {
  const list = args.adaptations;
  if (!Array.isArray(list) || list.length === 0 || list.length > RULE_AREA_LIMIT)
    refuse('invalid arguments: adaptations (one entry for each Area this rule covers)');
  const adaptations = (list as unknown[]).map((value) => {
    const fields = objectArg(value, 'adaptations entry');
    only(fields, ['areaId', 'details']);
    return {
      areaId: areaIdArg(fields.areaId),
      details: textArg(fields, 'details', RULE_INPUT_LIMITS.details, true)!,
    };
  });
  if (new Set(adaptations.map(({ areaId }) => areaId)).size !== adaptations.length)
    refuse('invalid arguments: adaptations (each Area can appear once)');
  return {
    version: positive(args, 'version'),
    summary: textArg(args, 'summary', RULE_INPUT_LIMITS.summary, true)!,
    evidence: textArg(args, 'evidence', RULE_INPUT_LIMITS.evidence, true)!,
    adaptations,
  };
}

export function checkRulesInput(args: Args): CheckRulesInput {
  const repository = repositoryArg(args);
  return {
    areaId: areaIdArg(args.areaId),
    action: choiceArg(args, 'action', RULE_ACTIONS) ?? refuse('invalid arguments: action (required)'),
    ...(repository === undefined ? {} : { repository }),
  };
}

export function reportRuleInput(args: Args): ReportRuleInput {
  only(args, ['version', 'areaId', 'outcome', 'detail']);
  return {
    areaId: areaIdArg(args.areaId),
    version: positive(args, 'version'),
    outcome: choiceArg(args, 'outcome', ['confirmed', 'blocked']) ?? refuse('invalid arguments: outcome (required)'),
    detail: textArg(args, 'detail', RULE_INPUT_LIMITS.details, true)!,
  };
}

/** Scope from authenticated grants only. Only the owner's browser has the manage scope. */
export async function ruleAccess({ engine, principal }: Reader): Promise<RuleAccess> {
  if (principal.kind === 'visitor') throw new Refused('forbidden', 'Sign in to read workspace Rules.');
  const areas = reachable(principal, await engine.listAreas());
  return {
    read: areas.map(({ id }) => id),
    write: principal.scopes.includes(SCOPES.write)
      ? areas.filter(({ id }) => mayReachArea(principal, id, 'write')).map(({ id }) => id)
      : [],
    manage: principal.kind === 'person' && principal.scopes.includes(SCOPES.manage),
    agent: principal.kind === 'agent',
    service: principal.kind === 'service',
  };
}

export async function ruleView(context: Reader, id: string) {
  const scope = await ruleAccess(context);
  const rule = await ruleOperation(() => context.engine.rule(scope, id));
  if (rule === null) throw new Refused('not_found', 'refused: no accessible Rule has that ID.');
  return { rule, canReview: canReviewRule(rule, scope) };
}

function canReviewRule(rule: Pick<Rule, 'status' | 'areaIds'>, scope: RuleAccess) {
  return rule.status === 'draft' && scope.agent && rule.areaIds.every((id) => scope.write.includes(id));
}

export async function checkRuleReviewAssignment(context: Reader, taskId: string, claim: boolean) {
  const review = await context.engine.ruleReviewTask(taskId);
  if (review === null) return;
  if (!claim)
    throw new Refused(
      'state',
      'An eligible agent must use claim_task to take a rule review. Release an existing claim before handing it on.',
    );
  if (!canReviewRule(review, await ruleAccess(context)))
    throw new Refused(
      'forbidden',
      'Only an agent with write access to every selected Area can claim this rule review.',
    );
}

export async function reviewRule(context: Reader, id: string, input: ReviewRuleInput, model?: string) {
  const access = await ruleAccess(context);
  if (!access.agent) throw new Refused('forbidden', 'Only an authenticated agent can review a workspace Rule.');
  return {
    rule: await ruleOperation(() => context.engine.reviewRule(access, id, input, actorOf(context.principal, model))),
  };
}

export async function ruleOperation<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (!(error instanceof TaskRefused)) throw error;
    switch (error.refusal) {
      case 'invalid':
        throw new Refused('invalid', `invalid arguments: ${error.message}`);
      case 'not_found':
        throw new Refused('not_found', `refused: ${error.message}`);
      case 'held':
      case 'version_conflict':
        throw new Refused('state', `conflict: ${error.message}`);
      case 'retry_conflict':
        throw new Refused('retry_conflict', `conflict: ${error.message}`);
      default:
        throw error;
    }
  }
}
