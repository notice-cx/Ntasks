import { Bot, Database, Copy, GitPullRequest, Hand, LockKeyhole, Pencil, Rocket, Server } from 'lucide-react';
import { RULE_CATALOG, type Rule, type RuleAction, type RuleEffect, type RuleEvent } from '@ntasks/domain';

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

export const RULE_STATUS: Record<Rule['status'], string> = {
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
  confirmed: 'Action confirmed',
  blocked: 'Action blocked',
  unconfirmed: 'Action awaiting verification',
};

export function ruleTitle(action: RuleAction): string {
  return RULE_CATALOG.find((entry) => entry.action === action)?.title ?? 'Custom instruction';
}

export function enforcementNote(action: RuleAction, effect: RuleEffect): string {
  if (action === 'dismiss_stale_review' && effect === 'allow')
    return 'Ntasks checks the review and the latest commit before dismissing it. Choose “Ask me first” to add your own conditions.';
  if (action === 'dismiss_stale_review') return 'Only you can dismiss the review on GitHub.';
  if (action === 'retire_duplicate') return 'Ntasks checks this rule before an agent can close a duplicate.';
  return 'Agents follow this rule. It doesn’t change access to other tools.';
}
