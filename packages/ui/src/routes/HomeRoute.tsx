import type { HomeArea, HomeAsk, HomeOutcome, HomeProject } from '@ntasks/domain';
import {
  ArrowRight,
  ChevronRight,
  CircleCheck,
  CircleMinus,
  MessageSquare,
  SquarePen,
  Target,
  FolderKanban,
} from 'lucide-react';
import { useId, type ReactNode } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { AreaIcon } from '../components/AreaIcon';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { progressShare } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import { useOperatorHome, useVisibleHomeAsks } from '../hooks/useOperatorHome';
import { useTaskAreas } from '../hooks/useTasks';
import { httpUrl } from '../lib/custom-fields';
import { formatInt } from '../lib/format';
import { markdownFirstParagraph, markdownPlainText } from '../lib/markdown-preview';
import { NEW_AREA_STATE } from '../lib/page-state';
import { usePageTitle } from '../lib/page-title';
import { usePaths } from '../lib/paths';
import { statusMarkOfStored, STATUS_MARK_LABELS } from '../lib/symbols';
import { actorLabel, modelLabel, RESOLUTION_LABELS } from '../lib/task-model';
import { cn } from '../lib/utils';
import { GoalAssessment, goalTarget, measurement } from './GoalOutcome';

const CARD = 'min-w-0 rounded-xl bg-surface inset-ring inset-ring-border';
const LINK =
  'rounded-sm text-ink no-underline hover:underline hover:underline-offset-3 focus-visible:outline-2 focus-visible:outline-accent';
const PROOF =
  'inline-flex min-h-11 w-fit items-center gap-1 rounded-sm text-label font-medium text-accent-text no-underline hover:underline hover:underline-offset-3 focus-visible:outline-2 focus-visible:outline-accent';
const CONNECT_AGENT = 'https://ntasks.notice.cx/docs/agents#set-up-with-one-command';
const ACTION = {
  closed: { byline: 'Closed by', icon: CircleCheck },
  updated: { byline: 'Updated by', icon: SquarePen },
  commented: { byline: 'Comment from', icon: MessageSquare },
} as const;

export default function HomeRoute() {
  const paths = usePaths();
  const read = useOperatorHome();
  const catalog = useTaskAreas().data;
  const asks = useVisibleHomeAsks(read.data, read.dataUpdatedAt || null);
  usePageTitle('Home');

  if (!read.supported) return <Navigate replace to={paths.allTasks} />;
  const page = read.data;
  const enabledAreas = catalog?.filter((area) => area.disabled !== true).length ?? 0;
  const showAgentSetup =
    page != null &&
    page.areas.length > 0 &&
    catalog !== undefined &&
    enabledAreas === page.areas.length &&
    page.hasTasks === false &&
    page.outcomes.length === 0 &&
    page.areas.every(({ goal }) => goal === null);
  return (
    <div className="mx-auto w-full max-w-[1184px] min-w-0 px-4 pt-4 pb-8 sm:px-7 sm:pt-8 xl:px-10">
      <TopBar
        className="mb-5 h-auto min-h-9 border-b-0 p-0 max-sm:h-auto max-sm:ps-0 max-sm:pe-0 sm:mb-7"
        title={
          <h1 className="m-0 text-[28px]/tight font-semibold tracking-[-0.035em] text-ink sm:text-[36px]/tight">
            Home
          </h1>
        }
      />
      {read.isError ? (
        <ReadFailed
          title="Couldn't load Home"
          error={read.error}
          retrying={read.isFetching}
          onRetry={() => void read.refetch()}
        />
      ) : page == null ? (
        <PageSkeleton shape="page" />
      ) : (
        <div className="grid min-w-0 gap-6 sm:gap-7">
          <HomeSection
            title="Waiting for you"
            action={
              asks.length > 1 || page.moreAsks ? (
                <Link className={PROOF} to={paths.waiting}>
                  Open Waiting for you <ChevronRight size={14} aria-hidden />
                </Link>
              ) : null
            }
          >
            {asks[0] ? (
              <RequestCard ask={asks[0]} />
            ) : page.moreAsks ? null : (
              <p className={`${CARD} m-0 flex min-h-13 items-center gap-2 px-3.5 py-2 text-label text-ink-2`}>
                <CircleCheck size={15} aria-hidden className="shrink-0 text-done" />
                Nothing needs your response.
              </p>
            )}
          </HomeSection>
          <HomeSection
            title="Across your areas"
            action={
              enabledAreas > page.areas.length ? (
                <Link className={PROOF} to={paths.areas}>
                  View all Areas <ChevronRight size={14} aria-hidden />
                </Link>
              ) : null
            }
          >
            {page.areas.length > 0 ? (
              <div
                className={cn(
                  'grid min-w-0 gap-3',
                  page.areas.length === 2 && 'xl:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]',
                  page.areas.length > 2 && 'xl:grid-cols-2',
                )}
              >
                {page.areas.map((area) => (
                  <AreaCard key={area.id} area={area} />
                ))}
              </div>
            ) : (
              <div className={`${CARD} flex flex-wrap items-center justify-between gap-3 px-3.5 py-3`}>
                <p className="m-0 text-label text-ink-2">No Areas to show.</p>
                {page.canManageAreas ? (
                  <Button variant="primary" asChild>
                    <Link to={paths.areas} state={{ [NEW_AREA_STATE]: true }}>
                      Create an Area
                    </Link>
                  </Button>
                ) : null}
              </div>
            )}
          </HomeSection>
          <HomeSection title="Handled by agents">
            {page.outcomes.length > 0 ? (
              <ul className={`${CARD} m-0 list-none divide-y divide-border p-0`}>
                {page.outcomes.map((outcome) => (
                  <OutcomeRow key={outcome.seq} outcome={outcome} />
                ))}
              </ul>
            ) : (
              <div className={`${CARD} flex flex-wrap items-center justify-between gap-x-3 px-3.5 py-2`}>
                <p className="m-0 py-1 text-label text-ink-2">No recent agent outcomes.</p>
                {showAgentSetup ? (
                  <a className={PROOF} href={CONNECT_AGENT} target="_blank" rel="noreferrer">
                    Connect an agent <ArrowRight size={14} aria-hidden />
                  </a>
                ) : null}
              </div>
            )}
          </HomeSection>
        </div>
      )}
    </div>
  );
}

function HomeSection({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3">
        <h2 id={id} className="m-0 text-base font-semibold tracking-[-0.015em] text-ink">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function RequestCard({ ask }: { ask: HomeAsk }) {
  const { canDecide, recommendation } = ask;
  const rationale = recommendation?.detail ? markdownFirstParagraph(recommendation.detail) : '';
  const preview = !recommendation && ask.context ? markdownFirstParagraph(ask.context) : '';
  const paths = usePaths();
  const ready = ask.impact.filter((task) => task.ready);
  const focus = `${paths.focus}?${new URLSearchParams({ area: ask.areaKey, task: ask.taskId })}`;
  const review = ask.kind === 'choose' || ask.kind === 'answer' ? 'Review decision' : 'Review request';
  return (
    <div
      className={`${CARD} flex flex-col items-start gap-3 px-3.5 py-3.5 sm:flex-row sm:items-center sm:justify-between sm:gap-5 sm:ps-4 sm:pe-4.5 sm:py-4`}
    >
      <div className="min-w-0">
        <nav
          aria-label="Decision context"
          className="mb-1.5 flex flex-wrap items-center gap-x-1.25 text-meta text-ink-3"
        >
          <Link
            to={paths.area(ask.areaKey)}
            className="text-inherit hover:underline focus-visible:outline-2 focus-visible:outline-accent"
          >
            {ask.areaName}
          </Link>
          {ask.project ? (
            <>
              <ChevronRight size={12} aria-hidden />
              <Link
                to={paths.boundedProject(ask.areaKey, ask.project.id)}
                className="text-inherit hover:underline focus-visible:outline-2 focus-visible:outline-accent"
              >
                {ask.project.title}
              </Link>
            </>
          ) : null}
        </nav>
        <h3 className="m-0 flex items-start gap-2 text-base font-semibold text-ink [overflow-wrap:anywhere]">
          <StatusMark status="waiting" label={null} size={16} className="mt-1" />
          <span className="min-w-0">{ask.question || ask.title}</span>
        </h3>
        {ask.filedBy ? (
          <p className="mt-0.5 mb-0 text-meta text-ink-3 [overflow-wrap:anywhere]">
            Filed by {actorLabel(ask.filedBy)}
          </p>
        ) : null}
        {recommendation ? (
          <div className="mt-1.5 text-label text-ink-2 [overflow-wrap:anywhere]">
            <p className="m-0">
              <strong className="font-semibold">Recommended</strong> · {recommendation.label}
            </p>
            {rationale ? <p className="mt-0.5 mb-0 line-clamp-2">{rationale}</p> : null}
          </div>
        ) : preview ? (
          <p className="mt-1.5 mb-0 line-clamp-2 text-label text-ink-2 [overflow-wrap:anywhere]">{preview}</p>
        ) : null}
        {ready.length > 0 ? (
          <p className="mt-1 mb-0 text-label text-ink-2 [overflow-wrap:anywhere]">
            Ready after answering · {ready.map((task) => task.title).join(', ')}
          </p>
        ) : null}
      </div>
      <Button asChild variant="primary" className="min-h-11 shrink-0">
        <Link to={canDecide ? focus : paths.task(ask.taskId)} state={canDecide ? { returnTo: paths.home } : undefined}>
          {canDecide ? review : 'View task'}
          <ArrowRight size={15} aria-hidden />
        </Link>
      </Button>
    </div>
  );
}

function AreaCard({ area }: { area: HomeArea }) {
  const paths = usePaths();
  const { goal, project, standalone } = area;
  const two = goal !== null && project !== null;
  const standaloneMark = standalone ? statusMarkOfStored(standalone.status) : null;
  return (
    <article className={CARD}>
      <header className="border-b border-border">
        <Link
          to={paths.area(area.key)}
          className={`${LINK} flex min-h-11 min-w-0 items-center gap-2 rounded-t-xl px-3.5 py-2 hover:bg-hover focus-visible:-outline-offset-2`}
        >
          <AreaIcon area={area} size={20} />
          <h3 className="m-0 min-w-0 flex-1 text-base font-semibold [overflow-wrap:anywhere]">{area.name}</h3>
          <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-3" />
        </Link>
      </header>
      {goal || project ? (
        <div className={cn(two && 'divide-y divide-border lg:grid lg:grid-cols-2 lg:divide-x lg:divide-y-0')}>
          {goal ? (
            <div className="min-w-0 p-3.5">
              <p className="m-0 flex items-center gap-1.5 text-meta font-medium text-ink-3">
                <Target size={14} aria-hidden /> Goal
              </p>
              <h4 className="mt-1 mb-0 text-label font-semibold [overflow-wrap:anywhere]">
                <Link to={paths.areaGoal(area.key, goal.id)} className={LINK}>
                  {goal.title}
                </Link>
              </h4>
              {goal.latestObservation ? (
                <p className="mt-2.5 mb-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-ink">
                  <strong className="nums text-[24px]/tight font-semibold tracking-[-0.035em]">
                    {measurement(goal.latestObservation.value, goal.latestObservation.unit)}
                  </strong>
                  <span className="text-meta text-ink-3">Latest reading</span>
                </p>
              ) : (
                <div className="mt-2.5">
                  <GoalAssessment goal={goal} />
                </div>
              )}
              <p className="mt-1 mb-0 text-label text-ink-2 [overflow-wrap:anywhere]">
                {goal.criterion.population} · Target{' '}
                {goalTarget(goal.criterion).replace(/^./u, (first) => first.toLowerCase())}
              </p>
            </div>
          ) : null}
          {project ? <ProjectSummary areaKey={area.key} project={project} /> : null}
        </div>
      ) : null}
      {standalone && standaloneMark ? (
        <div className={cn('min-w-0 p-3.5', (goal || project) && 'border-t border-border')}>
          <h4 className="m-0 text-label font-semibold [overflow-wrap:anywhere]">
            <Link to={paths.task(standalone.id)} className={LINK}>
              {standalone.title}
            </Link>
          </h4>
          <p className="mt-1.5 mb-0 flex items-center gap-1.5 text-label text-ink-2">
            <StatusMark status={standaloneMark} label={null} />
            {STATUS_MARK_LABELS[standaloneMark]}
            {standalone.assignee ? <> · {actorLabel(standalone.assignee)}</> : null}
          </p>
        </div>
      ) : !goal && !project ? (
        <p className="m-0 p-3.5 text-label text-ink-2">No current work to show.</p>
      ) : null}
    </article>
  );
}

function ProjectSummary({ project, areaKey }: { project: HomeProject; areaKey: string }) {
  const paths = usePaths();
  const { done, needsVerification, total } = project.progress;
  return (
    <div className="min-w-0 p-3.5">
      <p className="m-0 flex items-center gap-1.5 text-meta font-medium text-ink-3">
        <FolderKanban size={14} aria-hidden /> Project
      </p>
      <div className="mt-1 flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
        <h4 className="m-0 min-w-0 text-label font-semibold [overflow-wrap:anywhere]">
          <Link to={paths.boundedProject(areaKey, project.id)} className={LINK}>
            {project.title}
          </Link>
        </h4>
        <span className="text-meta text-ink-2">
          {needsVerification ? (
            'Needs verification'
          ) : total > 0 ? (
            <span className="nums whitespace-nowrap">
              {formatInt(done)} of {formatInt(total)} done
            </span>
          ) : (
            'No delivery tasks'
          )}
        </span>
      </div>
      {!needsVerification && total > 0 ? (
        <div aria-hidden className="mt-2 mb-2 h-1.25 overflow-hidden rounded-full bg-border-strong">
          <div className="h-full rounded-full bg-done" style={{ width: `${progressShare(done, total) * 100}%` }} />
        </div>
      ) : null}
      {!needsVerification && project.phases.length > 0 ? (
        <ul className="m-0 grid list-none gap-1 p-0">
          {project.phases.map((phase) => {
            const complete = phase.progress.total > 0 && phase.progress.done === phase.progress.total;
            return (
              <li key={phase.id} className="flex min-w-0 items-baseline justify-between gap-2 text-meta text-ink-2">
                <Link
                  to={paths.task(phase.id)}
                  className="flex min-w-0 items-center gap-1.5 text-inherit hover:underline focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="w-3 shrink-0">
                    {complete ? <StatusMark status="done" label="Phase complete" size={12} /> : null}
                  </span>
                  <span className="min-w-0 [overflow-wrap:anywhere]">{phase.title}</span>
                </Link>
                <span className="nums whitespace-nowrap">
                  {formatInt(phase.progress.done)} of {formatInt(phase.progress.total)} done
                </span>
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function OutcomeRow({ outcome }: { outcome: HomeOutcome }) {
  const paths = usePaths();
  const { icon, byline } = ACTION[outcome.kind];
  const retirement =
    outcome.kind === 'closed' && outcome.resolution !== undefined && outcome.resolution !== 'done'
      ? RESOLUTION_LABELS[outcome.resolution]
      : null;
  const Icon = retirement === null ? icon : CircleMinus;
  const artifact = outcome.proof ? httpUrl(outcome.proof.url) : null;
  const model = modelLabel(outcome.model);
  const shipment = outcome.deliveryStage === 'live' ? 'Live' : outcome.deliveryStage === 'merged' ? 'Merged' : null;
  const result = outcome.summary ? markdownFirstParagraph(outcome.summary) || markdownPlainText(outcome.summary) : '';
  const summary = result === outcome.title ? '' : result;
  return (
    <li className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 px-3.5 py-2.5 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
      <Icon size={16} aria-hidden className="mt-0.5 shrink-0 text-ink-3" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        {summary ? <p className="m-0 line-clamp-2 text-label font-semibold text-ink">{summary}</p> : null}
        <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
          <Link
            className={`${LINK} ${summary ? 'text-meta' : 'text-label font-semibold'}`}
            to={paths.task(outcome.taskId)}
          >
            {outcome.title}
          </Link>
          <p className="m-0 text-meta text-ink-3">
            {retirement ? `${retirement} · ` : ''}
            {byline} {actorLabel(outcome.actor)}
            {model ? ` · ${model}` : ''}
            {shipment ? ` · ${shipment}` : ''}
          </p>
        </div>
      </div>
      {artifact !== null && outcome.proof ? (
        <a className={`col-start-2 sm:col-start-3 ${PROOF}`} href={artifact} target="_blank" rel="noreferrer">
          {outcome.proof.label} <ChevronRight size={13} aria-hidden />
        </a>
      ) : null}
    </li>
  );
}
