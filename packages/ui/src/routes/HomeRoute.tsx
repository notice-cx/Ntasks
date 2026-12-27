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
import { ProjectProgressLabels, SegmentedProgress } from '../components/ui/segmented-progress';
import { Button } from '../components/ui/button';
import { TopBar } from '../components/ui/shell';
import type { NamesActors } from '../api/types';
import { StatusMark } from '../components/ui/symbols';
import { useOperatorHome, useVisibleHomeAsks } from '../hooks/useOperatorHome';
import { useTaskAreas } from '../hooks/useTasks';
import { httpUrl } from '../lib/custom-fields';
import { useNow } from '../hooks/useNow';
import { calendarDay, dayIn, useTimeZone } from '../lib/dates';
import { formatInt, pullRequestName } from '../lib/format';
import { CONNECT_AGENT } from '../lib/guides';
import { markdownFirstParagraph, markdownPlainText } from '../lib/markdown-preview';
import { NEW_AREA_STATE } from '../lib/page-state';
import { useHomeName, usePageTitle } from '../lib/page-title';
import { usePaths } from '../lib/paths';
import { statusMarkOfStored, STATUS_MARK_LABELS } from '../lib/symbols';
import { actorLabel, modelLabel, RESOLUTION_LABELS, stageLabel } from '../lib/task-model';

import { GoalAssessment, GoalReading, goalTarget } from './GoalOutcome';

const CARD = 'min-w-0 rounded-xl bg-surface inset-ring inset-ring-border';
const LINK =
  'rounded-sm text-ink no-underline hover:underline hover:underline-offset-3 focus-visible:outline-2 focus-visible:outline-accent';
/** An Area row's only item, laid across the two columns beside the Area on a wide screen. */
const ITEM_WIDE = 'min-w-0 lg:col-span-2 lg:grid lg:grid-cols-subgrid lg:items-start';
/** Its result, progress or status, in the second of those columns, level with its heading. */
const FACTS_WIDE = 'min-w-0 lg:*:first:mt-0';
const PROOF =
  'inline-flex min-h-11 w-fit items-center gap-1 rounded-sm text-label font-medium text-accent-text no-underline hover:underline hover:underline-offset-3 focus-visible:outline-2 focus-visible:outline-accent';
const REQUEST_KIND = {
  approve: 'Approval',
  choose: 'Decision',
  answer: 'Question',
  do: 'Your steps',
  done: 'Your task',
} as const;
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
  const name = useHomeName();
  usePageTitle(name);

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
    <>
      <TopBar title={name} className="home-heading" />
      <div className="mx-auto w-full max-w-[1200px] min-w-0 px-4 pt-4 pb-10 sm:px-7 sm:pt-6 xl:px-12">
        {read.isError ? (
          <ReadFailed
            title={`Couldn't load ${name}`}
            error={read.error}
            retrying={read.isFetching}
            onRetry={() => void read.refetch()}
          />
        ) : page == null ? (
          <PageSkeleton shape="page" />
        ) : (
          <div className="grid min-w-0 gap-6 sm:gap-8">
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
                <RequestCard ask={asks[0]} actors={page.actors} />
              ) : page.moreAsks ? null : (
                <p className={`${CARD} m-0 flex min-h-11 items-center gap-2 px-4 py-2 text-label text-ink-2`}>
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
                <div className="divide-y divide-border border-y border-border">
                  {page.areas.map((area) => (
                    <AreaRow key={area.id} area={area} actors={page.actors} />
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
            {page.outcomes.length > 0 ? (
              <HomeSection
                title="Handled by agents"
                action={
                  <Link className={PROOF} to={paths.activityRecent}>
                    Recent activity <ChevronRight size={14} aria-hidden />
                  </Link>
                }
              >
                <ul className="m-0 list-none divide-y divide-border border-y border-border p-0">
                  {page.outcomes.map((outcome) => (
                    <OutcomeRow key={outcome.seq} outcome={outcome} actors={page.actors} />
                  ))}
                </ul>
              </HomeSection>
            ) : showAgentSetup || page.hasTasks === false ? (
              <div className="flex flex-wrap items-center justify-between gap-x-3 py-2">
                <p className="m-0 text-label text-ink-2">No recent agent outcomes.</p>
                {showAgentSetup && (
                  <a className={PROOF} href={CONNECT_AGENT} target="_blank" rel="noreferrer">
                    Connect an agent <ArrowRight size={14} aria-hidden />
                  </a>
                )}
              </div>
            ) : (
              <Link className={PROOF} to={paths.activityRecent}>
                Recent activity <ChevronRight size={14} aria-hidden />
              </Link>
            )}
          </div>
        )}
      </div>
    </>
  );
}

function HomeSection({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="min-w-0">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-x-3">
        <h2 id={id} className="m-0 text-heading tracking-[-0.02em] text-ink sm:text-page-title">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}

function RequestCard({ ask, actors }: { ask: HomeAsk } & NamesActors) {
  const { canDecide, recommendation, otherBlocker } = ask;
  const pull = ask.pullRequest && httpUrl(ask.pullRequest);
  const stillWaiting = ask.impact.filter((task) => !task.ready);
  const rationale = recommendation?.detail ? markdownFirstParagraph(recommendation.detail) : '';
  const preview = !pull && !recommendation && ask.context ? markdownFirstParagraph(ask.context) : '';
  const paths = usePaths();
  const ready = ask.impact.filter((task) => task.ready);
  const focus = `${paths.focus}?${new URLSearchParams({ area: ask.areaKey, task: ask.taskId })}`;
  const review = ask.kind === 'choose' || ask.kind === 'answer' ? 'Review decision' : 'Review request';
  return (
    <div
      className={`${CARD} flex flex-col items-start gap-4 p-4 lg:flex-row lg:items-center lg:justify-between lg:gap-8 lg:p-6`}
    >
      <div className="min-w-0">
        <nav
          aria-label="Decision context"
          className="mb-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-ink-2 [overflow-wrap:anywhere]"
        >
          <span className="inline-flex items-center gap-1.5 font-medium text-wait-text">
            <StatusMark status="waiting" label={null} size={15} />
            {REQUEST_KIND[ask.kind]}
          </span>
          <span aria-hidden>·</span>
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
          {ask.filedBy && (
            <>
              <span aria-hidden>·</span>
              <span>Filed by {actorLabel(ask.filedBy, actors)}</span>
            </>
          )}
        </nav>
        <h3 className="m-0 text-page-title tracking-[-0.025em] text-ink [overflow-wrap:anywhere] sm:text-[23px]/tight sm:font-semibold">
          {ask.question || ask.title}
        </h3>
        {pull && (
          <p className="mt-2 mb-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
            Approval turns on auto-merge for{' '}
            <a className="font-medium text-accent-text hover:underline" href={pull} target="_blank" rel="noreferrer">
              {pullRequestName(pull)}
            </a>
            .
          </p>
        )}
        {recommendation ? (
          <div className="mt-1.5 text-label text-ink-2 [overflow-wrap:anywhere]">
            <p className="m-0">
              <strong className="font-semibold">Recommended</strong> · {recommendation.label}
            </p>
            {rationale ? <p className="mt-0.5 mb-0 line-clamp-2">{rationale}</p> : null}
          </div>
        ) : preview ? (
          <p className="mt-2 mb-0 line-clamp-3 text-sm text-ink-2 [overflow-wrap:anywhere]">{preview}</p>
        ) : null}
        {otherBlocker && (
          <p className="mt-1 mb-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
            Still open ·{' '}
            <Link to={paths.task(otherBlocker.id)} className="text-accent-text hover:underline">
              {otherBlocker.title}
            </Link>
            {otherBlocker.assignee && <> · {actorLabel(otherBlocker.assignee, actors)}</>}
          </p>
        )}
        {stillWaiting.length > 0 && (
          <p className="mt-1 mb-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
            {formatInt(stillWaiting.length)} {stillWaiting.length === 1 ? 'task also waits' : 'tasks also wait'} on
            other work · {stillWaiting.map((task) => task.title).join(', ')}
          </p>
        )}
        {ready.length > 0 ? (
          <p className="mt-1 mb-0 text-label text-ink-2 [overflow-wrap:anywhere]">
            Ready after answering · {ready.map((task) => task.title).join(', ')}
          </p>
        ) : null}
      </div>
      <Button asChild variant="primary" className="min-h-11 shrink-0 px-4 text-sm max-sm:w-full">
        <Link to={canDecide ? focus : paths.task(ask.taskId)} state={canDecide ? { returnTo: paths.home } : undefined}>
          {canDecide ? review : 'View task'}
          <ArrowRight size={15} aria-hidden />
        </Link>
      </Button>
    </div>
  );
}

function AreaRow({ area, actors }: { area: HomeArea } & NamesActors) {
  const paths = usePaths();
  const zone = useTimeZone();
  const now = useNow();
  const { goal, standalone } = area;
  const latest = goal?.latestObservation;
  const project = area.project?.status === 'closed' ? null : area.project;
  const work = standalone && !project ? standalone : null;
  const mark = work && statusMarkOfStored(work.status);
  // A row with one item lays it across both columns beside the Area, its
  // heading in the first and its result, progress or status in the second,
  // so the row's right half is not left empty on a wide screen.
  const wide = [goal, project, work].filter(Boolean).length === 1;
  const item = wide ? ITEM_WIDE : 'min-w-0';
  const facts = wide ? FACTS_WIDE : 'min-w-0';
  return (
    <article className="grid min-w-0 items-start gap-3 py-4 [overflow-wrap:anywhere] sm:gap-5 sm:py-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.8fr)_minmax(0,1.7fr)]">
      <h3 className="m-0 min-w-0 text-base font-semibold">
        <Link to={paths.area(area.key)} className={`${LINK} flex items-center gap-2 max-lg:min-h-10`}>
          <AreaIcon area={area} size={20} />
          <span>{area.name}</span>
          <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-3" />
        </Link>
      </h3>
      {goal && (
        <div className={item}>
          <h4 className="m-0 flex items-baseline gap-1.5 text-[15px]/snug font-semibold">
            <Target aria-hidden size={14} className="shrink-0 self-start mt-1 text-ink-3" />
            <Link to={paths.areaGoal(area.key, goal.id)} className={LINK}>
              <span className="sr-only">Goal · </span>
              {goal.title}
            </Link>
          </h4>
          <div className={facts}>
            <p className="mt-2 mb-0 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm text-ink-2">
              {latest ? <GoalReading goal={goal} className="text-heading" /> : <GoalAssessment goal={goal} />}
              <span>Target {goalTarget(goal.criterion, true)}</span>
            </p>
            <p className="mt-1 mb-0 text-meta text-ink-2">
              {goal.criterion.measure} · {latest?.population ?? goal.criterion.population}
              {latest && (
                <>
                  {' '}
                  ·{' '}
                  <time dateTime={latest.observedAt}>
                    {calendarDay(dayIn(Date.parse(latest.observedAt), zone), now, zone)}
                  </time>
                </>
              )}
            </p>
          </div>
        </div>
      )}
      {project && <ProjectSummary areaKey={area.key} project={project} item={item} facts={facts} />}
      {work && mark ? (
        <div className={item}>
          <h4 className="m-0 text-[15px]/snug font-semibold">
            <Link to={paths.task(work.id)} className={LINK}>
              {work.title}
            </Link>
          </h4>
          <div className={facts}>
            <p className="mt-1.5 mb-0 flex items-center gap-1.5 text-label text-ink-2">
              <StatusMark status={mark} label={null} />
              {STATUS_MARK_LABELS[mark]}
              {work.assignee && <> · {actorLabel(work.assignee, actors)}</>}
            </p>
          </div>
        </div>
      ) : !goal && !project ? (
        <p className="m-0 text-sm text-ink-2">No current work to show.</p>
      ) : null}
    </article>
  );
}

function ProjectSummary({
  project,
  areaKey,
  item,
  facts,
}: {
  project: HomeProject;
  areaKey: string;
  item: string;
  facts: string;
}) {
  const paths = usePaths();
  const { total } = project.progress;
  return (
    <div className={item}>
      <h4 className="m-0 flex items-baseline gap-1.5 text-[15px]/snug font-semibold">
        <FolderKanban size={14} aria-hidden className="mt-1 shrink-0 self-start text-ink-3" />
        <Link to={paths.boundedProject(areaKey, project.id)} className={LINK}>
          <span className="sr-only">Project · </span>
          {project.title}
        </Link>
      </h4>
      <div className={facts}>
        {total > 0 ? (
          <>
            <SegmentedProgress progress={project.progress} className="my-2.5" />
            <ProjectProgressLabels progress={project.progress} />
          </>
        ) : (
          <p className="mt-1 mb-0 text-meta text-ink-2">No delivery tasks</p>
        )}
        {project.phases.length > 0 ? (
          <ul className="mt-2 mb-0 grid list-none gap-1 p-0">
            {project.phases.map((phase) => {
              // Progress leaves parked tasks out, so a phase with only parked work left is still open, not complete.
              const complete =
                phase.status === 'closed' && phase.progress.total > 0 && phase.progress.done === phase.progress.total;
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
    </div>
  );
}

function OutcomeRow({ outcome, actors }: { outcome: HomeOutcome } & NamesActors) {
  const paths = usePaths();
  const { icon, byline } = ACTION[outcome.kind];
  const retirement =
    outcome.kind === 'closed' && outcome.resolution !== undefined && outcome.resolution !== 'done'
      ? RESOLUTION_LABELS[outcome.resolution]
      : null;
  const Icon = retirement === null ? icon : CircleMinus;
  const artifact = outcome.proof ? httpUrl(outcome.proof.url) : null;
  const model = modelLabel(outcome.model);
  // Built says nothing the close does not; work that is not pushed is not finished.
  const shipment =
    outcome.deliveryStage === undefined || outcome.deliveryStage === 'built' ? null : stageLabel(outcome.deliveryStage);
  const result = outcome.summary ? markdownFirstParagraph(outcome.summary) || markdownPlainText(outcome.summary) : '';
  const summary = result === outcome.title ? '' : result;
  return (
    <li className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2.5 py-3 sm:grid-cols-[auto_minmax(0,1fr)_auto] sm:items-center">
      <Icon size={16} aria-hidden className="mt-0.5 shrink-0 text-ink-2" />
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
            {byline} {actorLabel(outcome.actor, actors)}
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
