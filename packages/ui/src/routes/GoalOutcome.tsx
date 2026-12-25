import type { Goal, GoalCriterion, GoalObservation } from '@ntasks/domain';
import { ArrowRight, ArrowUpRight, Target } from 'lucide-react';
import { Link } from 'react-router-dom';
import type { NamesActors } from '../api/types';
import { useNow } from '../hooks/useNow';
import { httpUrl } from '../lib/custom-fields';
import { calendarDay, dayIn, useTimeZone } from '../lib/dates';
import { actorLabel } from '../lib/task-model';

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

export function GoalReading({ goal, className }: { goal: Goal; className: string }) {
  const latest = goal.latestObservation;
  if (!latest) return null;
  return (
    <strong className={`nums ${className}`} data-goal-result={goal.attainment}>
      {measurement(latest.value, latest.unit)}
    </strong>
  );
}

export function GoalAssessment({ goal }: { goal: Goal }) {
  return <span className="text-meta font-medium text-ink-2">{OUTCOMES[goal.attainment]}</span>;
}

export function GoalHeading({ goal, href, actors }: { goal: Goal; href?: string } & NamesActors) {
  const { criterion, latestObservation } = goal;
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
        <p className="planning-goal-measure">{criterion.measure}</p>
        <div className="planning-goal-reading">
          <GoalReading goal={goal} className="planning-goal-current" />
          <span className="planning-goal-target nums">Target {goalTarget(criterion, true)}</span>
        </div>
        {latestObservation ? (
          <GoalEvidence observation={latestObservation} showActor={href === undefined} actors={actors} />
        ) : (
          <p className="m-0 text-meta text-ink-2">{criterion.population}</p>
        )}
        {latestObservation && latestObservation.population !== criterion.population ? (
          <p className="m-0 text-meta text-ink-2">Target group · {criterion.population}</p>
        ) : null}
        <GoalAssessment goal={goal} />
      </section>
    </header>
  );
}

export function GoalEvidence({
  observation,
  showActor,
  actors,
}: { observation: GoalObservation; showActor: boolean } & NamesActors) {
  const url = httpUrl(observation.source);
  return (
    <p className="planning-goal-evidence">
      <GoalDate at={observation.observedAt} /> · {observation.population}
      {showActor ? ' · Recorded by ' + actorLabel(observation.actor, actors) : null}
      {' · '}
      {url === null ? (
        observation.source
      ) : (
        <a
          href={url}
          aria-label={'Goal evidence source · ' + new URL(url).hostname}
          className="inline-flex items-center gap-1 text-accent-text hover:underline"
        >
          Source
          <ArrowUpRight aria-hidden size={13} />
        </a>
      )}
    </p>
  );
}

export function GoalDate({ at }: { at: string }) {
  const zone = useTimeZone();
  const now = useNow();
  return <time dateTime={at}>{calendarDay(dayIn(Date.parse(at), zone), now, zone)}</time>;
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
