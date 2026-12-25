import type { AreaRoot, GoalHistoryEntry } from '@ntasks/domain';
import { useInfiniteQuery, useQueries } from '@tanstack/react-query';
import { ArrowLeft, Target } from 'lucide-react';
import { Link, useOutletContext, useParams } from 'react-router-dom';
import { ApiError, retryRead } from '../api/client';
import { planningRefresh } from '../hooks/useOperatorHome';
import { useTasksApi } from '../api/context';
import type { NamesActors } from '../api/types';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import type { BoardArea } from '../lib/board-read';
import { useAnswerHides } from '../hooks/useTasks';
import { usePageTitle } from '../lib/page-title';
import { usePaths } from '../lib/paths';
import { actorsOf } from '../lib/task-model';
import { PlanningRoots } from './AreaPlanning';
import { PlanningRequest } from './PlanningRequest';
import { CriterionLine, GoalDate, GoalEvidence, GoalHeading, measurement } from './GoalOutcome';

const BODY = 'planning-frame';

export default function GoalRoute() {
  const { goal: id = '' } = useParams();
  const area = useOutletContext<BoardArea>();
  const api = useTasksApi();
  const paths = usePaths();
  const hides = useAnswerHides();
  const waiting = useGoalWaiting(area, id);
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

  const actors = actorsOf(read.data?.pages);
  const history = (read.data?.pages.flatMap((page) => page.history) ?? []).filter((entry) =>
    entry.kind === 'criterion'
      ? entry.criterionVersion !== goal.criterionVersion
      : entry.version !== goal.latestObservation?.version,
  );
  return (
    <div className={BODY}>
      <article className="planning-page" data-goal-detail="" aria-labelledby={`goal-${goal.id}`}>
        <div className="planning-goal">
          {back}
          <GoalHeading goal={goal} actors={actors} />
        </div>
        <PlanningRoots
          key={goal.id}
          area={area}
          group={goal.id}
          waiting={waiting}
          hideWaiting={(id) => hides(id, area.fetchedAt)}
        />
        <div className="planning-request">
          <PlanningRequest key={area.key + goal.id} area={area.key} goal={goal} />
        </div>
        {history.length > 0 || read.hasNextPage ? (
          <details className="min-w-0 border-t border-border pt-2">
            <summary className="min-h-10 cursor-pointer py-2 text-label font-semibold text-ink">
              Earlier criteria and evidence
            </summary>
            <ol className="m-0 list-none divide-y divide-border p-0">
              {history.map((entry) => (
                <HistoryRow key={entry.version} entry={entry} actors={actors} />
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
    </div>
  );
}

function useGoalWaiting(area: BoardArea, goalId: string) {
  const api = useTasksApi();
  const parents = new Map(area.tasks.map((task) => [task.id, task.parent]));
  const missing = new Set<string>();
  const requests = area.waiting.map((task) => {
    let root = task.id;
    const visited = new Set<string>();
    while (!visited.has(root)) {
      visited.add(root);
      const parent = parents.get(root);
      if (!parent) break;
      root = parent;
    }
    if (!parents.has(root)) missing.add(root);
    return { task, root };
  });

  // The board omits older closed ancestors. One task read per missing branch
  // resolves the Goal from its full ancestry, even if several requests share it.
  const gaps = [...missing];
  const details = useQueries({
    queries: gaps.map((id) => ({
      queryKey: ['task', area.key, id],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.task(id, area.key, signal),
      staleTime: 15_000,
      refetchInterval: planningRefresh,
      retry: retryRead,
    })),
  });
  return (roots: readonly AreaRoot[]) => {
    const included = new Set(roots.map((root) => root.id));
    gaps.forEach((id, index) => {
      if (details[index]?.data?.planning?.goal?.id === goalId) included.add(id);
    });
    return requests.flatMap(({ task, root }) => (included.has(root) ? [task] : []));
  };
}

function HistoryRow({ entry, actors }: { entry: GoalHistoryEntry } & NamesActors) {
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
        <>
          <strong className="nums text-sm font-semibold text-ink">
            {measurement(entry.observation.value, entry.observation.unit)}
          </strong>
          <GoalEvidence observation={entry.observation} showActor actors={actors} />
        </>
      )}
    </li>
  );
}
