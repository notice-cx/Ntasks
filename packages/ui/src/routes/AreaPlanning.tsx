import type { AreaOverview, AreaOverviewQuery, AreaRoot, AreaRootsPage } from '@ntasks/domain';
import { useInfiniteQuery } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { ApiError, retryRead } from '../api/client';
import { useTasksApi } from '../api/context';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { planningRefresh } from '../hooks/useOperatorHome';
import { formatInt } from '../lib/format';
import { usePaths } from '../lib/paths';
import { PlanningChanges, PlanningProjects, PlanningTasks } from './AreaOverviewSections';
import { GoalHeading } from './GoalOutcome';
import { PlanningRequest } from './PlanningRequest';

const EMPTY_ROOTS: AreaRootsPage = { items: [], nextCursor: null };

export function AreaPlanning({ area, fallback, waiting }: { area: string; fallback: ReactNode; waiting: ReactNode }) {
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
  const loose = read.data?.pages[0]?.loose ?? EMPTY_ROOTS;
  const changes = read.data?.pages[0]?.changes ?? [];
  return (
    <div className="planning-page" data-area-planning="">
      {groups.map(({ goal, roots }) => (
        <section key={goal.id} aria-labelledby={'goal-' + goal.id} className="planning-goal">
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
      {groups.length === 0 && !loose.items.length && loose.nextCursor === null && (
        <p className="m-0 text-label text-ink-3">No work in this Area yet.</p>
      )}
      <PlanningRoots
        key={loose.nextCursor}
        area={area}
        group="loose"
        preview={loose}
        projectTitle={groups.length ? 'Projects without a Goal' : 'Projects'}
        waiting={waiting}
        changes={changes.length ? <PlanningChanges changes={changes} /> : null}
        overviewWithoutGoals={groups.length === 0}
      />
      <div className="planning-request">
        <PlanningRequest key={area} area={area} />
      </div>
    </div>
  );
}

type RootGroup = NonNullable<AreaOverviewQuery['goalId']>;

function rootsOf(page: AreaOverview, group: RootGroup): AreaRootsPage | null {
  return group === 'loose' ? page.loose : (page.goals.find(({ goal }) => goal.id === group)?.roots ?? null);
}

/** An Area supplies the preview. A Goal page reads the group from the start. */
export function PlanningRoots({
  area,
  group,
  preview,
  projectTitle,
  waiting,
  changes,
  overviewWithoutGoals = false,
}: {
  area: string;
  group: RootGroup;
  preview?: AreaRootsPage;
  projectTitle?: string;
  waiting?: ReactNode | ((roots: readonly AreaRoot[]) => ReactNode);
  changes?: ReactNode;
  overviewWithoutGoals?: boolean;
}) {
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
  if (!api.areaOverview) return null;
  if (!preview && pages.isPending) return <PageSkeleton shape="list" />;

  const loaded = pages.data?.pages;
  const roots = [...(preview?.items ?? []), ...(loaded?.flatMap((page) => page?.items ?? []) ?? [])];
  const projects = roots.flatMap((root) => (root.project === null || root.status === 'closed' ? [] : [root.project]));
  const tasks = roots.filter((root) => root.project === null && root.status !== 'closed');
  const closed = roots.filter((root) => root.status === 'closed');
  const closedProjects = closed.flatMap((root) => (root.project === null ? [] : [root.project]));
  const last = loaded?.at(-1) ?? preview;
  const hasMore = last?.nextCursor != null;
  const moreProjects = last?.moreProjects ?? hasMore;
  const side = typeof waiting === 'function' ? waiting(roots) : waiting;
  const pagination = pages.isError ? (
    <ReadFailed
      title="Couldn't load more work"
      error={pages.error}
      retrying={pages.isFetching}
      onRetry={() => void (pages.isFetchNextPageError ? pages.fetchNextPage() : pages.refetch())}
    />
  ) : hasMore ? (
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
  ) : null;
  if (roots.length === 0 && !side && !changes && !pagination) return null;
  return (
    <div
      className="planning-work"
      data-waiting={side ? '' : undefined}
      data-projects-first={overviewWithoutGoals ? '' : undefined}
    >
      {projects.length > 0 ? (
        <div className="planning-work-projects">
          <PlanningProjects
            area={area}
            title={projectTitle}
            projects={projects}
            count={formatInt(projects.length) + (moreProjects ? '+' : '')}
            preview={group === 'loose'}
          />
        </div>
      ) : null}
      {side ? <div className="planning-work-waiting">{side}</div> : null}
      {tasks.length > 0 || pagination || changes || closed.length > 0 ? (
        <div className="planning-work-secondary">
          <PlanningTasks
            title={group === 'loose' ? 'Other tasks in this Area' : 'Other tasks toward this Goal'}
            tasks={tasks}
          />
          {pagination}
          {changes}
          {closed.length > 0 ? (
            <details className="planning-history">
              <summary>
                Closed work <span className="nums text-ink-3">{formatInt(closed.length)}</span>
              </summary>
              <PlanningProjects
                area={area}
                title="Closed Projects"
                projects={closedProjects}
                count={formatInt(closedProjects.length)}
              />
              <PlanningTasks title="Closed tasks" tasks={closed.filter((root) => root.project === null)} />
            </details>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
