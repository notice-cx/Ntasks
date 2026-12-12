import { RULE_CATALOG, type Rule, type RuleAction, type RuleEffect, type RuleEvent } from '@ntasks/domain';

export const EFFECT_LABELS: Record<RuleEffect, string> = {
  allow: 'Allow agents',
  ask: 'Ask me',
  deny: 'Never allow',
};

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
    return 'Ntasks enforces the catalog checks for the exact repository. Choose Ask me if agents need to verify additional conditions.';
  if (action === 'dismiss_stale_review') return 'Ntasks checks this permission before dismissing a review.';
  if (action === 'retire_duplicate') return 'Ntasks checks this permission when agents retire a duplicate.';
  return 'Agents follow this instruction in the selected Areas. External tools keep their own access controls.';
}
