import type { AreaOverview, AreaOverviewQuery, AreaRoot, AreaRootsPage, Goal, ProjectProgress } from '@ntasks/domain';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowUpRight, ChevronRight, FolderKanban } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, retryRead } from '../api/client';
import { planningRefresh } from '../hooks/useOperatorHome';
import { useTasksApi } from '../api/context';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { StatusMark } from '../components/ui/symbols';
import { httpUrl } from '../lib/custom-fields';
import { formatInt } from '../lib/format';
import { usePaths } from '../lib/paths';
import { statusMarkOfStored, statusTint } from '../lib/symbols';
import { PlanningRequest } from './PlanningRequest';
import { CriterionLine, GoalAssessment, measurement } from './GoalOutcome';

const LINK =
  'text-ink no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';

export function AreaPlanning({ area, fallback }: { area: string; fallback: ReactNode }) {
  const api = useTasksApi();
  const paths = usePaths();
  const read = useInfiniteQuery({
    queryKey: ['tasks', area, 'overview'],
    queryFn: ({ pageParam, signal }) => api.areaOverview!(area, { cursor: pageParam }, signal),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor ?? undefined,
    enabled: api.areaOverview !== undefined,
    retry: retryRead,
    refetchInterval: planningRefresh,
  });
  if (api.areaOverview === undefined || (read.error instanceof ApiError && read.error.status === 404)) return fallback;
  if (read.isPending) return <PageSkeleton shape="page" />;
  if (read.isError && !read.isFetchNextPageError)
    return (
      <ReadFailed
        title="Couldn't load the Area overview"
        error={read.error}
        retrying={read.isFetching}
        onRetry={() => void read.refetch()}
      />
    );

  const groups = read.data?.pages.flatMap((page) => page.goals) ?? [];
  const loose = read.data?.pages[0]?.loose ?? null;
  return (
    <div className="mx-auto grid w-full max-w-[880px] min-w-0 gap-7" data-area-planning="">
      <PlanningRequest key={area} area={area} />
      {!groups.length && !loose?.items.length && <p className="m-0 text-label text-ink-3">No work in this Area yet.</p>}
      {groups.length > 0 ? (
        <div className="grid gap-6">
          {groups.map(({ goal, roots }) => (
            <section key={goal.id} aria-labelledby={`goal-${goal.id}`} className="grid min-w-0 gap-3">
              <GoalHeading goal={goal} href={paths.areaGoal(area, goal.id)} />
              <PlanningRoots key={roots.nextCursor} area={area} group={goal.id} preview={roots} />
            </section>
          ))}
          {read.isFetchNextPageError ? (
            <ReadFailed
              title="Couldn't load more Goals"
              error={read.error}
              retrying={read.isFetchingNextPage}
              onRetry={() => void read.fetchNextPage()}
            />
          ) : read.hasNextPage ? (
            <div>
              <Button size="sm" disabled={read.isFetchingNextPage} onClick={() => void read.fetchNextPage()}>
                Show more Goals
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
      {loose !== null && loose.items.length > 0 ? (
        <section aria-labelledby="unassigned-work" className="grid min-w-0 gap-3">
          <h2 id="unassigned-work" className="m-0 text-heading font-semibold text-ink">
            {groups.length > 0 ? 'Work without a Goal' : 'Work in this Area'}
          </h2>
          <PlanningRoots key={loose.nextCursor} area={area} group="loose" preview={loose} />
        </section>
      ) : null}
    </div>
  );
}

function GoalHeading({ goal, href }: { goal: Goal; href: string }) {
  const observation = goal.latestObservation;
  const source = observation && httpUrl(observation.source);
  return (
    <div className="grid min-w-0 gap-2 border-b border-border pb-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:gap-4">
      <div className="grid min-w-0 gap-1.5">
        <h2 id={`goal-${goal.id}`} className="m-0 text-heading font-semibold [overflow-wrap:anywhere]">
          <Link to={href} className={`${LINK} inline-flex max-w-full items-baseline gap-1.5 hover:text-accent-text`}>
            {goal.title}
            <ArrowUpRight aria-hidden size={14} className="shrink-0 text-ink-3" />
          </Link>
        </h2>
        <CriterionLine criterion={goal.criterion} />
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:items-end sm:justify-end sm:self-start">
        <GoalAssessment goal={goal} />
        {observation &&
          (source ? (
            <a
              href={source}
              className={`${LINK} nums inline-flex items-center gap-1 text-label font-semibold hover:underline`}
            >
              {measurement(observation.value, observation.unit)}
              <span className="sr-only"> · Evidence from {new URL(source).hostname}</span>
              <ArrowUpRight size={13} aria-hidden />
            </a>
          ) : (
            <span className="nums text-label font-semibold text-ink">
              {measurement(observation.value, observation.unit)}
            </span>
          ))}
      </div>
    </div>
  );
}

type RootGroup = NonNullable<AreaOverviewQuery['goalId']>;

function rootsOf(page: AreaOverview, group: RootGroup): AreaRootsPage | null {
  return group === 'loose' ? page.loose : (page.goals.find(({ goal }) => goal.id === group)?.roots ?? null);
}

/** An Area supplies the preview. A Goal page reads the group from the start. */
export function PlanningRoots({ area, group, preview }: { area: string; group: RootGroup; preview?: AreaRootsPage }) {
  const api = useTasksApi();
  const [expanded, setExpanded] = useState(preview === undefined);
  const pages = useInfiniteQuery({
    queryKey: ['tasks', area, 'overview', group, preview?.nextCursor],
    queryFn: async ({ pageParam, signal }) =>
      rootsOf(
        await api.areaOverview!(area, { goalId: group, ...(pageParam ? { cursor: pageParam } : {}) }, signal),
        group,
      ),
    initialPageParam: preview?.nextCursor ?? undefined,
    getNextPageParam: (page) => page?.nextCursor ?? undefined,
    enabled: api.areaOverview !== undefined && expanded && preview?.nextCursor !== null,
    retry: retryRead,
    refetchInterval: planningRefresh,
  });
  const roots = [...(preview?.items ?? []), ...(pages.data?.pages.flatMap((page) => page?.items ?? []) ?? [])];
  const more = !expanded ? preview?.nextCursor !== null : pages.hasNextPage;
  if (!api.areaOverview) return null;
  if (!preview && pages.isPending) return <PageSkeleton shape="list" />;
  if (!pages.isError && roots.length === 0 && !more) return null;
  return (
    <div className="grid min-w-0 gap-2">
      {!preview && <h3 className="m-0 text-label font-semibold text-ink">Work toward this Goal</h3>}
      <ul className="m-0 list-none divide-y divide-border p-0">
        {roots.map((root) => (
          <RootRow key={root.id} area={area} root={root} />
        ))}
      </ul>
      {pages.isError ? (
        <ReadFailed
          title="Couldn't load more work"
          error={pages.error}
          retrying={pages.isFetching}
          onRetry={() => void (pages.isFetchNextPageError ? pages.fetchNextPage() : pages.refetch())}
        />
      ) : more || (expanded && pages.isPending) ? (
        <div>
          <Button
            size="sm"
            disabled={pages.isFetching}
            onClick={() => {
              if (expanded) void pages.fetchNextPage();
              else setExpanded(true);
            }}
          >
            Show more work
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function RootRow({ area, root }: { area: string; root: AreaRoot }) {
  const paths = usePaths();
  const project = root.project;
  if (project !== null) {
    return (
      <li className="py-1.5">
        <Link
          to={paths.boundedProject(area, project.id)}
          className={`${LINK} flex min-h-14 items-center gap-2.5 rounded-lg border border-border bg-surface px-2.5 py-2 hover:border-border-strong hover:bg-hover sm:px-3`}
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-md bg-hover text-ink-2">
            <FolderKanban size={18} aria-hidden />
          </span>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className="text-label font-semibold [overflow-wrap:anywhere]">
              <span className="sr-only">Project </span>
              {root.title}
            </span>
            <span className="nums text-meta text-ink-2">
              <span className="text-ink-3">{root.id} · </span>
              {project.progress.total === 0 ? 'No tasks' : workProgress(project.progress)}
            </span>
          </span>
          <ChevronRight size={15} aria-hidden className="shrink-0 text-ink-3" />
        </Link>
      </li>
    );
  }
  const mark = statusMarkOfStored(root.status);
  return (
    <li>
      <Link to={paths.task(root.id)} className={`${LINK} flex h-9 items-center gap-2.5 px-1 hover:bg-hover sm:px-2`}>
        <StatusMark status={mark} muted={statusTint(mark, root.resolution ?? undefined) === 'closed'} />
        <span className="min-w-0 flex-1 truncate text-label font-medium" title={root.title}>
          {root.title}
        </span>
        <span className="max-w-[40%] truncate text-meta text-ink-3">{root.id}</span>
      </Link>
    </li>
  );
}

function workProgress(progress: ProjectProgress) {
  return `${formatInt(progress.done)} of ${formatInt(progress.total)} done`;
}
