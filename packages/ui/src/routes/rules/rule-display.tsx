import { Bot, Database, Copy, GitPullRequest, Hand, LockKeyhole, Pencil, Rocket, Server } from 'lucide-react';
import {
  RULE_CATALOG,
  ruleEnforcement,
  type Rule,
  type RuleAction,
  type RuleEffect,
  type RuleEvent,
} from '@ntasks/domain';

export const EFFECT_LABELS: Record<RuleEffect, string> = {
  allow: 'Agents can act',
  ask: 'Ask me first',
  deny: 'I’ll handle it',
};

const ACTION_ICONS = {
  database_migration: Database,
  production_access: Server,
  release: Rocket,
  dismiss_stale_review: GitPullRequest,
  retire_duplicate: Copy,
  guidance: Pencil,
};
const PERMISSION_ICONS = { allow: Bot, ask: Hand, deny: LockKeyhole };

export function RuleIcon({ action }: { action: RuleAction }) {
  const Icon = ACTION_ICONS[action];
  return <Icon size={15} aria-hidden className="shrink-0 text-ink-3" />;
}

export function PermissionIcon({ effect }: { effect: RuleEffect }) {
  const Icon = PERMISSION_ICONS[effect];
  return <Icon size={14} aria-hidden className="shrink-0 text-ink-3" />;
}

const RULE_STATUS: Record<Rule['status'], string> = {
  draft: 'Draft',
  active: 'Active',
  paused: 'Paused',
  removed: 'Removed',
};

export const EVENT_LABELS: Record<RuleEvent['kind'], string> = {
  draft: 'Draft saved',
  activated: 'Activated',
  paused: 'Paused',
  removed: 'Removed',
  confirmed: 'Tool confirmed the action',
  blocked: 'Tool blocked the action',
};

export function ruleTitle(action: RuleAction): string {
  return RULE_CATALOG.find((entry) => entry.action === action)?.title ?? 'Custom instruction';
}

export function ruleStatus(rule: Rule): string {
  if (rule.status !== 'active') return RULE_STATUS[rule.status];
  return ruleEnforcement(rule.action) === 'ntasks' ? 'Active' : 'Reviewed';
}

export function enforcementLabel(action: RuleAction) {
  return { ntasks: 'Ntasks checks', external: 'Tool must check', guidance: 'Agent instruction' }[
    ruleEnforcement(action)
  ];
}

export function enforcementNote(action: RuleAction): string {
  switch (action) {
    case 'retire_duplicate':
      return 'Ntasks checks this rule before an agent can close a duplicate.';
    case 'guidance':
      return 'This instruction guides agents and leaves tool access unchanged.';
    case 'dismiss_stale_review':
      return 'Your GitHub integration must check this rule before dismissing a review.';
    case 'database_migration':
      return 'Your migration tool must check this rule before changing the database.';
    case 'production_access':
      return 'The tool that accesses production must check this rule.';
    case 'release':
      return 'Your publishing tool must check this rule before a release.';
  }
}

export type RuleReport = RuleEvent & { kind: 'confirmed' | 'blocked'; areaId: NonNullable<RuleEvent['areaId']> };

export function isRuleReport(event: RuleEvent): event is RuleReport {
  return (event.kind === 'confirmed' || event.kind === 'blocked') && event.areaId !== undefined;
}
