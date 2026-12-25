import type { AreaOverview, AreaOverviewQuery, AreaRoot, AreaRootsPage } from '@ntasks/domain';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowDown } from 'lucide-react';
import { useId, useMemo, useState, type ReactNode } from 'react';
import { ApiError, retryRead } from '../api/client';
import { useTasksApi } from '../api/context';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { StatusMark } from '../components/ui/symbols';
import { planningRefresh } from '../hooks/useOperatorHome';
import type { BoardArea } from '../lib/board-read';
import { actorsOf, type BoardTask } from '../lib/task-model';
import { formatInt } from '../lib/format';
import { usePaths } from '../lib/paths';
import {
  PlanningChanges,
  PlanningClosedWork,
  PlanningProjects,
  PlanningTasks,
  PlanningWaiting,
} from './AreaOverviewSections';
import { GoalHeading } from './GoalOutcome';
import { PlanningRequest } from './PlanningRequest';

const EMPTY_ROOTS: AreaRootsPage = { items: [], nextCursor: null };

export function AreaPlanning({
  area,
  fallback,
  waiting,
}: {
  area: BoardArea;
  fallback: ReactNode;
  waiting: readonly BoardTask[];
}) {
  const api = useTasksApi();
  const paths = usePaths();
  const waitingTarget = useId();
  const read = useInfiniteQuery({
    queryKey: ['tasks', area.key, 'overview'],
    queryFn: ({ pageParam, signal }) => api.areaOverview!(area.key, { cursor: pageParam }, signal),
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
  const featured = groups.length === 1 ? groups[0] : undefined;
  const hasWaiting = waiting.length > 0;
  // A request set aside for later is still a request, so it does not show among the work either.
  const excluded = new Set([...area.waiting, ...area.later].map(({ id }) => id));
  const jump = hasWaiting ? (
    <a className="planning-waiting-jump" href={'#' + waitingTarget}>
      <StatusMark status="waiting" label={null} /> Waiting for you
      <span className="nums">{formatInt(waiting.length)}</span>
      <ArrowDown aria-hidden size={14} />
    </a>
  ) : null;
  return (
    <div className="planning-page" data-area-planning="">
      <div
        className="planning-area-layout"
        data-waiting={hasWaiting ? '' : undefined}
        data-featured={featured ? '' : undefined}
      >
        {featured ? (
          <section aria-labelledby={'goal-' + featured.goal.id} className="planning-area-feature">
            <GoalHeading goal={featured.goal} href={paths.areaGoal(area.key, featured.goal.id)} />
            {jump}
            <PlanningRoots
              key={featured.goal.id + featured.roots.nextCursor}
              area={area}
              group={featured.goal.id}
              preview={featured.roots}
              excluded={excluded}
            />
          </section>
        ) : null}
        <div className="planning-area-main">
          {!featured ? jump : null}
          {!featured &&
            groups.map(({ goal, roots }) => (
              <section key={goal.id} aria-labelledby={'goal-' + goal.id} className="planning-goal">
                <GoalHeading goal={goal} href={paths.areaGoal(area.key, goal.id)} />
                <PlanningRoots key={roots.nextCursor} area={area} group={goal.id} preview={roots} excluded={excluded} />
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
          {groups.length === 0 && !loose.items.length && loose.nextCursor === null && !hasWaiting && (
            <p className="m-0 text-label text-ink-3">No work in this Area yet.</p>
          )}
          <PlanningRoots
            key={loose.nextCursor}
            area={area}
            group="loose"
            preview={loose}
            projectTitle={groups.length ? 'Projects without a Goal' : 'Projects'}
            excluded={excluded}
            changes={changes.length ? <PlanningChanges changes={changes} actors={actorsOf(read.data?.pages)} /> : null}
          />
          {!hasWaiting ? <PlanningRequest key={area.key} area={area.key} /> : null}
        </div>
        {hasWaiting ? (
          <aside className="planning-area-rail" id={waitingTarget} tabIndex={-1}>
            <PlanningWaiting tasks={waiting} more={paths.areaTasks(area.key) + '?view=waiting'} />
            <PlanningRequest key={area.key} area={area.key} />
          </aside>
        ) : null}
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
  excluded,
  hideWaiting,
}: {
  area: BoardArea;
  group: RootGroup;
  preview?: AreaRootsPage;
  projectTitle?: string;
  waiting?: (roots: readonly AreaRoot[]) => readonly BoardTask[];
  hideWaiting?: (id: string) => boolean;
  excluded?: ReadonlySet<string>;
  changes?: ReactNode;
}) {
  const api = useTasksApi();
  const [expanded, setExpanded] = useState(preview === undefined);
  const tasksById = useMemo(() => new Map(area.tasks.map((task) => [task.id, task])), [area.tasks]);
  const statuses = useMemo(() => new Map(area.tasks.map((task) => [task.id, task.status])), [area.tasks]);
  const board = { byId: tasksById, statuses, held: area.held };
  const pages = useInfiniteQuery({
    queryKey: ['tasks', area.key, 'overview', group, preview?.nextCursor],
    queryFn: async ({ pageParam, signal }) =>
      rootsOf(
        await api.areaOverview!(area.key, { goalId: group, ...(pageParam ? { cursor: pageParam } : {}) }, signal),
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
  const waitingTasks = waiting?.(roots) ?? [];
  const waitingIds = excluded ?? new Set(waitingTasks.map(({ id }) => id));
  const tasks = roots.filter((root) => root.project === null && root.status !== 'closed' && !waitingIds.has(root.id));
  const closed = roots.filter((root) => root.status === 'closed');
  const closedProjects = closed.flatMap((root) => (root.project === null ? [] : [root.project]));
  const last = loaded?.at(-1) ?? preview;
  const hasMore = last?.nextCursor != null;
  const moreProjects = last?.moreProjects === true;
  const side = waitingTasks.filter(({ id }) => !hideWaiting?.(id));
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
  if (roots.length === 0 && side.length === 0 && !changes && !pagination) return null;
  return (
    <div className="planning-work" data-waiting={side.length ? '' : undefined}>
      {projects.length > 0 ? (
        <div className="planning-work-projects">
          <PlanningProjects
            area={area.key}
            title={projectTitle}
            projects={projects}
            count={formatInt(projects.length) + (moreProjects ? '+' : '')}
            preview={group === 'loose'}
            board={board}
            excluded={waitingIds}
            showTaskPreview={!waiting && preview !== undefined}
          />
        </div>
      ) : null}

      {tasks.length > 0 || pagination || changes || closed.length > 0 ? (
        <div className="planning-work-secondary">
          <PlanningTasks
            title={group === 'loose' ? 'Other tasks in this Area' : 'Other tasks toward this Goal'}
            tasks={tasks}
            epicProgress={area.epicProgress}
            board={board}
          />
          {pagination}
          <PlanningClosedWork
            area={area.key}
            projects={closedProjects}
            tasks={closed.filter((root) => root.project === null)}
          />
          {changes}
        </div>
      ) : null}
      {side.length > 0 ? (
        <div className="planning-work-waiting">
          <PlanningWaiting tasks={side} />
        </div>
      ) : null}
    </div>
  );
}
