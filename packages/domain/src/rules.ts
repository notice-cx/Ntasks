import type { Actor } from './engine.ts';
import type { AreaId } from './task.ts';

export const RULE_AREA_LIMIT = 200;
export const RULE_ID = /^rule-[1-9][0-9]{0,14}$/u;

export const RULE_ACTIONS = [
  'dismiss_stale_review',
  'retire_duplicate',
  'database_migration',
  'production_access',
  'release',
  'guidance',
] as const;
export type RuleAction = (typeof RULE_ACTIONS)[number];
export function ruleEnforcement(action: RuleAction) {
  if (action === 'retire_duplicate') return 'ntasks';
  if (action === 'guidance') return 'guidance';
  return 'external';
}
export const RULE_EFFECTS = ['allow', 'ask', 'deny'] as const;
export type RuleEffect = (typeof RULE_EFFECTS)[number];
export interface RuleAccess {
  readonly read: readonly AreaId[];
  readonly write: readonly AreaId[];
  readonly manage: boolean;
  readonly agent: boolean;
  readonly service?: boolean;
}
export interface CreateRuleInput {
  readonly instruction: string;
  readonly areaIds: readonly AreaId[];
  readonly action: RuleAction;
  readonly effect: RuleEffect;
  readonly repository?: string;
}
export type ChangeRuleInput = { readonly version: number } & (
  | { readonly operation: 'edit'; readonly draft: CreateRuleInput }
  | { readonly operation: 'pause' | 'resume' | 'remove' }
);
export interface ReviewRuleInput {
  readonly version: number;
  readonly summary: string;
  readonly evidence: string;
  readonly adaptations: readonly { areaId: AreaId; details: string }[];
}
export interface RuleEvent {
  readonly version: number;
  readonly at: string;
  readonly actor: string;
  readonly kind: 'draft' | 'activated' | 'paused' | 'removed' | 'confirmed' | 'blocked';
  readonly areaId?: AreaId;
  readonly definition?: CreateRuleInput & { readonly summary: string };
  readonly detail: string;
}
export interface Rule extends CreateRuleInput {
  readonly id: string;
  readonly version: number;
  readonly status: 'draft' | 'active' | 'paused' | 'removed';
  readonly taskId: string;
  readonly author: string;
  readonly updatedAt: string;
  readonly summary: string | null;
  readonly evidence: string | null;
  readonly adaptations: ReviewRuleInput['adaptations'];
  readonly reviewer: string | null;
  readonly history: readonly RuleEvent[];
  readonly previous?: {
    version: number;
    instruction: string;
    summary: string;
    areaIds: readonly AreaId[];
    applies: boolean;
  };
}
export interface CheckRulesInput {
  readonly areaId: AreaId;
  readonly action: RuleAction;
  readonly repository?: string;
}
export interface ReportRuleInput {
  readonly areaId: AreaId;
  readonly version: number;
  readonly outcome: 'confirmed' | 'blocked';
  readonly detail: string;
}
export interface RuleCheck {
  readonly enforcement: ReturnType<typeof ruleEnforcement>;
  readonly outcome: 'allow' | 'ask' | 'deny' | 'none' | 'guidance';
  readonly detail: string;
  readonly matches: readonly { id: string; version: number; effect: RuleEffect; summary: string; details: string }[];
}
export interface RuleEngine {
  ruleActivity(scope: RuleAccess, limit: number): Promise<{ ruleId: string; event: RuleEvent }[]>;
  listRules(scope: RuleAccess): Promise<readonly Rule[]>;
  rule(scope: RuleAccess, id: string): Promise<Rule | null>;
  ruleReviewTask(taskId: string): Promise<Pick<Rule, 'status' | 'areaIds'> | null>;
  createRule(scope: RuleAccess, input: CreateRuleInput, actor: Actor): Promise<Rule>;
  changeRule(scope: RuleAccess, id: string, input: ChangeRuleInput, actor: Actor): Promise<Rule>;
  reviewRule(scope: RuleAccess, id: string, input: ReviewRuleInput, actor: Actor): Promise<Rule>;
  checkRules(scope: RuleAccess, input: CheckRulesInput): Promise<RuleCheck>;
  reportRule(scope: RuleAccess, id: string, input: ReportRuleInput, actor: Actor): Promise<void>;
}
export const RULE_CATALOG: readonly { action: RuleAction; title: string; instruction: string; effect: RuleEffect }[] = [
  {
    action: 'database_migration',
    title: 'Database migrations',
    instruction:
      'Ask me before running a database migration, including one that runs on merge. Show what could change, how to check it and how to undo it.',
    effect: 'ask',
  },
  {
    action: 'production_access',
    title: 'Production access',
    instruction:
      'Ask me before reading or changing a live system. Tell me what you need to do, what it affects and how you’ll check the result.',
    effect: 'ask',
  },
  {
    action: 'release',
    title: 'Publishing releases',
    instruction:
      'Leave merging and publishing releases to me. Agents can prepare release notes and test builds locally.',
    effect: 'deny',
  },
  {
    action: 'dismiss_stale_review',
    title: 'Outdated CodeRabbit reviews',
    instruction:
      'Agents can dismiss an outdated CodeRabbit review after all discussions are resolved, checks pass and Claude or a reviewer with write access approves the latest commit. This does not allow merging.',
    effect: 'allow',
  },
  {
    action: 'retire_duplicate',
    title: 'Duplicate tasks',
    instruction:
      'Ask me before closing a task as a duplicate. Show me the original, why they match and which tasks depend on it.',
    effect: 'ask',
  },
  { action: 'guidance', title: 'Custom instruction', instruction: '', effect: 'ask' },
];
