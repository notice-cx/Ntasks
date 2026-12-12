import type { Goal, GoalCriterion } from '@ntasks/domain';
import { ArrowRight, ArrowUpRight, Target, Timer } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { httpUrl } from '../lib/custom-fields';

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

export function goalTarget(criterion: Pick<GoalCriterion, 'comparison' | 'target' | 'unit'>, lowercase = false) {
  const comparison = COMPARISON[criterion.comparison];
  return `${lowercase ? comparison.toLowerCase() : comparison} ${measurement(criterion.target, criterion.unit)}`;
}

export function GoalAssessment({ goal }: { goal: Goal }) {
  return <span className="text-meta font-medium text-ink-2">{OUTCOMES[goal.attainment]}</span>;
}

export function GoalHeading({ goal, href, evidence }: { goal: Goal; href?: string; evidence?: ReactNode }) {
  const { criterion, latestObservation } = goal;
  const source = latestObservation && httpUrl(latestObservation.source);
  return (
    <header className="planning-goal-heading">
      <div className="min-w-0">
        <div className="planning-goal-kind">
          <Target aria-hidden size={16} /> Goal
        </div>
        <h2 id={`goal-${goal.id}`} className="planning-goal-title">
          {href ? (
            <Link to={href} className="planning-goal-link">
              {goal.title} <ArrowRight aria-hidden size={21} />
            </Link>
          ) : (
            goal.title
          )}
        </h2>
      </div>
      <section className="planning-goal-metric" aria-label="Success criterion">
        {href ? null : <h3 className="sr-only">Success criterion</h3>}
        <p className="planning-goal-measure">
          <Timer aria-hidden size={15} /> {criterion.measure}
        </p>
        <p className="planning-goal-target nums">{goalTarget(criterion)}</p>
        <GoalAssessment goal={goal} />
        {evidence ??
          (latestObservation &&
            (source ? (
              <a href={source} className="planning-goal-observation nums">
                {measurement(latestObservation.value, latestObservation.unit)}
                <span className="sr-only"> · Evidence from {new URL(source).hostname}</span>
                <ArrowUpRight aria-hidden size={13} />
              </a>
            ) : (
              <p className="planning-goal-observation nums">
                {measurement(latestObservation.value, latestObservation.unit)}
              </p>
            )))}
        <p className="m-0 text-meta text-ink-3">{criterion.population}</p>
      </section>
    </header>
  );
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
