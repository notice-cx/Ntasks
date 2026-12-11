import type { GoalHistoryEntry, GoalObservation } from '@ntasks/domain';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowUpRight, Target } from 'lucide-react';
import { Link, useOutletContext, useParams } from 'react-router-dom';
import { ApiError, retryRead } from '../api/client';
import { planningRefresh } from '../hooks/useOperatorHome';
import { useTasksApi } from '../api/context';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import type { BoardArea } from '../lib/board-read';
import { useNow } from '../hooks/useNow';
import { calendarDay, dayIn, useTimeZone } from '../lib/dates';
import { httpUrl } from '../lib/custom-fields';
import { usePageTitle } from '../lib/page-title';
import { usePaths } from '../lib/paths';
import { actorLabel } from '../lib/task-model';
import { PlanningRoots } from './AreaPlanning';
import { PlanningRequest } from './PlanningRequest';
import { CriterionLine, GoalAssessment, measurement } from './GoalOutcome';

const BODY = 'mx-auto w-full max-w-[880px] min-w-0 px-4 pt-5 pb-10 sm:px-7 sm:pt-7';

export default function GoalRoute() {
  const { goal: id = '' } = useParams();
  const area = useOutletContext<BoardArea>();
  const api = useTasksApi();
  const paths = usePaths();
  const read = useInfiniteQuery({
    queryKey: ['tasks', area.key, 'goal', id],
    queryFn: ({ pageParam, signal }) => api.goalDetail!(area.key, id, pageParam, signal),
    initialPageParam: undefined as number | undefined,
    getNextPageParam: (page) => page.next ?? undefined,
    enabled: api.goalDetail !== undefined,
    retry: retryRead,
    refetchInterval: planningRefresh,
  });
  const goal = read.isRefetchError ? undefined : read.data?.pages[0]?.goal;
  usePageTitle(goal?.title ?? 'Goal', area.name);
  const back = (
    <Link
      to={paths.area(area.key)}
      className="inline-flex min-h-8 w-fit items-center gap-1.5 text-label text-ink-2 hover:text-ink"
    >
      <ArrowLeft aria-hidden size={14} /> {area.name} Overview
    </Link>
  );
  if (api.goalDetail === undefined || (read.error instanceof ApiError && read.error.status === 404)) {
    return (
      <div className={BODY}>
        {back}
        <EmptyState icon={<Target />} title="Goal not found" />
      </div>
    );
  }
  if (read.isPending)
    return (
      <div className={BODY}>
        <PageSkeleton shape="page" />
      </div>
    );
  if (goal === undefined) {
    return (
      <div className={BODY}>
        {back}
        <ReadFailed
          title="Couldn't load the Goal"
          error={read.error}
          retrying={read.isFetching}
          onRetry={() => void read.refetch()}
        />
      </div>
    );
  }

  const history = (read.data?.pages.flatMap((page) => page.history) ?? []).filter((entry) =>
    entry.kind === 'criterion'
      ? entry.criterionVersion !== goal.criterionVersion
      : entry.version !== goal.latestObservation?.version,
  );
  return (
    <article className={`${BODY} grid gap-6`} data-goal-detail="">
      <div className="grid min-w-0 gap-2">
        {back}
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 border-b border-border pb-4">
          <h2 className="m-0 min-w-0 text-[22px]/7 font-semibold tracking-[-0.025em] text-ink [overflow-wrap:anywhere] sm:text-[28px]/9">
            {goal.title}
          </h2>
          <GoalAssessment goal={goal} />
        </div>
      </div>
      <div className="grid min-w-0 gap-5 sm:grid-cols-2 sm:gap-8">
        <section aria-labelledby="goal-criterion" className="grid min-w-0 content-start gap-2">
          <h3 id="goal-criterion" className="m-0 text-label font-semibold text-ink">
            Success criterion
          </h3>
          <CriterionLine criterion={goal.criterion} />
        </section>
        {goal.latestObservation !== null ? (
          <section aria-labelledby="goal-evidence" className="grid min-w-0 content-start gap-2">
            <h3 id="goal-evidence" className="m-0 text-label font-semibold text-ink">
              Latest evidence
            </h3>
            <Evidence observation={goal.latestObservation} />
          </section>
        ) : null}
      </div>
      <PlanningRoots key={goal.id} area={area.key} group={goal.id} />
      <PlanningRequest key={area.key + goal.id} area={area.key} goal={goal} />
      {history.length > 0 || read.hasNextPage ? (
        <details className="min-w-0 border-t border-border pt-2">
          <summary className="min-h-10 cursor-pointer py-2 text-label font-semibold text-ink">
            Earlier criteria and evidence
          </summary>
          <ol className="m-0 list-none divide-y divide-border p-0">
            {history.map((entry) => (
              <HistoryRow key={entry.version} entry={entry} />
            ))}
          </ol>
          {read.isFetchNextPageError ? (
            <ReadFailed
              title="Couldn't load earlier evidence"
              error={read.error}
              retrying={read.isFetchingNextPage}
              onRetry={() => void read.fetchNextPage()}
            />
          ) : read.hasNextPage ? (
            <Button
              size="sm"
              className="mt-2"
              disabled={read.isFetchingNextPage}
              onClick={() => void read.fetchNextPage()}
            >
              Show earlier entries
            </Button>
          ) : null}
        </details>
      ) : null}
    </article>
  );
}

function Evidence({ observation }: { observation: GoalObservation }) {
  const url = httpUrl(observation.source);
  return (
    <div className="grid min-w-0 gap-1 [overflow-wrap:anywhere]">
      <strong className="nums text-[20px]/6 font-semibold text-ink">
        {measurement(observation.value, observation.unit)}
      </strong>
      <span className="text-meta text-ink-3">{observation.population}</span>
      <span className="text-meta text-ink-3">
        Observed <GoalDate at={observation.observedAt} /> · recorded by {actorLabel(observation.actor)}
      </span>
      {url === null ? (
        <p className="m-0 text-label text-ink-2">{observation.source}</p>
      ) : (
        <a
          href={url}
          className="inline-flex w-fit items-center gap-1 text-label text-accent-text underline-offset-3 hover:underline"
        >
          {new URL(url).hostname} <span className="sr-only">evidence source</span>{' '}
          <ArrowUpRight aria-hidden size={14} />
        </a>
      )}
    </div>
  );
}

function HistoryRow({ entry }: { entry: GoalHistoryEntry }) {
  return (
    <li className="grid min-w-0 gap-1 py-2.5">
      {entry.kind === 'criterion' ? (
        <>
          <span className="text-meta text-ink-3">
            Criterion {entry.criterionVersion} · <GoalDate at={entry.recordedAt} />
          </span>
          <CriterionLine criterion={entry.criterion} />
        </>
      ) : (
        <Evidence observation={entry.observation} />
      )}
    </li>
  );
}

function GoalDate({ at }: { at: string }) {
  const zone = useTimeZone();
  const now = useNow();
  return <time dateTime={at}>{calendarDay(dayIn(Date.parse(at), zone), now, zone)}</time>;
}
