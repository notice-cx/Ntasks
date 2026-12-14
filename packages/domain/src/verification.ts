import type { TaskWork, TestResult } from './task.ts';

/** Written by the selected service, never inferred from a comment or a test attached to a close. */
export type CheckResult = {
  number: number;
  result: TestResult;
  evidence: string;
  commit: string;
  by: string;
  at: string;
};

export type Verification = {
  id: string;
  serviceId: string;
  definition: string;
  required: readonly number[];
  commit: string | null;
  pr: string | null;
  results: readonly CheckResult[];
};

/** A compact projection of task-local history and the active instructions in this Area. */
export type WorkSignals = {
  history: readonly Pick<import('./task.ts').TaskEvent, 'kind' | 'at' | 'actor' | 'changes' | 'version'>[];
  rules: readonly {
    id: string;
    version: number;
    action: import('./rules.ts').RuleAction;
    effect: import('./rules.ts').RuleEffect;
    updatedAt: string;
    instruction: string;
    details: string;
    repository: string | null;
  }[];
};

export type TaskContinuation = {
  previous?: {
    holder: string;
    work: Pick<TaskWork, 'commit' | 'pr' | 'branch' | 'next'>;
    at: string;
    reported?: { command: string; result: TestResult; commit?: string; by: string };
  };
  rules?: readonly { id: string; version: number; instruction: string; changed: boolean }[];
  decisions?: readonly { id: string; title: string; answer: string; changed: boolean; relayed: boolean }[];
  verification?: Verification;
  nextCheck?: string;
  prevention?: { suggestion: string; examples: readonly string[] };
};

export function nextCheck(plan: Verification, criteria: readonly { text: string }[]): string | undefined {
  if (!plan.commit) return 'Record the full commit to check in the task’s work details.';
  const missing = plan.required.filter(
    (number) => !plan.results.some((r) => r.number === number && r.commit === plan.commit && r.result === 'passed'),
  );
  if (!missing.length) return;
  const number = missing[0]!;
  const latest = plan.results.find((r) => r.number === number);
  const reason = !latest ? 'No result' : latest.commit !== plan.commit ? 'Outdated result' : 'Failed';
  return `${plan.required.length - missing.length} of ${plan.required.length} independent checks passed. ${reason} for item ${number} “${criteria[number - 1]?.text.slice(0, 140) ?? ''}”. Have the selected service check it on ${plan.commit}.`;
}
