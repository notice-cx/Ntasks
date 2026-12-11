import type { Goal, GoalCriterion } from '@ntasks/domain';

const COMPARISON = {
  lt: 'Under',
  lte: 'At most',
  gt: 'Over',
  gte: 'At least',
} as const;

const OUTCOMES = {
  unassessed: 'Awaiting measurement',
  missed: 'Target missed',
  met: 'Target met',
} as const;

const NUMBER = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 8 });

export function measurement(value: number, unit: string) {
  return `${NUMBER.format(value)} ${unit}`;
}

export function goalTarget(criterion: GoalCriterion) {
  return `${COMPARISON[criterion.comparison]} ${measurement(criterion.target, criterion.unit)}`;
}

export function GoalAssessment({ goal }: { goal: Goal }) {
  return <span className="text-meta font-medium text-ink-2">{OUTCOMES[goal.attainment]}</span>;
}

export function CriterionLine({ criterion }: { criterion: GoalCriterion }) {
  return (
    <div className="space-y-0.5 [overflow-wrap:anywhere]">
      <p className="m-0 text-label text-ink-2">
        {criterion.measure} · {goalTarget(criterion)}
      </p>
      <p className="m-0 text-meta text-ink-3">{criterion.population}</p>
    </div>
  );
}
