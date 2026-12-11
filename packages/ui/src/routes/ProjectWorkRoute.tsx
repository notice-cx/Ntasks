import { MarkdownText } from './tasks/task-markdown';
import type { ProjectChild, ProjectPage, ProjectProgress } from '@ntasks/domain';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRight, ChevronDown, ChevronRight, Plus } from 'lucide-react';
import { useState } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { useTasksApi } from '../api/context';
import { Kbd } from '../components/ui/kbd';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { TaskComposer } from '../components/TaskComposer';
import { Count } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { BarSpacer, TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import { operationAvailable, useCapabilities, useCapabilitiesRead, useTaskAreas } from '../hooks/useTasks';
import { useChangeFeed } from '../hooks/useChangeFeed';
import { useNow } from '../hooks/useNow';
import { useShortcut } from '../hooks/useShortcut';
import { ageMs, formatAge } from '../lib/format';
import { usePageTitle } from '../lib/page-title';
import { usePaths } from '../lib/paths';
import { statusMarkOfStored } from '../lib/symbols';
import { actorLabel } from '../lib/task-model';
import { cn } from '../lib/utils';

type Scope = { area: string; projectId: string };

function useProjectPage(scope: Scope, parent?: string, enabled = true) {
  const api = useTasksApi();
  return useInfiniteQuery({
    queryKey: ['tasks', scope.area, 'project', scope.projectId, parent ?? null],
    queryFn: async ({ pageParam, signal }): Promise<ProjectPage> => {
      const page = await api.getProject!(scope.area, scope.projectId, { parent, cursor: pageParam }, signal);
      return parent === undefined && pageParam === undefined
        ? page
        : { children: page.children, nextCursor: page.nextCursor };
    },
    enabled: !!api.getProject && enabled,
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page) => page.nextCursor,
  });
}

function ProgressCount({ progress }: { progress: ProjectProgress }) {
  return (
    <span className="nums whitespace-nowrap text-meta text-ink-3">
      {progress.done} of {progress.total} done
    </span>
  );
}

function TaskChildren({
  scope,
  result,
  depth = 0,
}: {
  scope: Scope;
  result: ReturnType<typeof useProjectPage>;
  depth?: number;
}) {
  const rows = result.data?.pages.flatMap((page) => page.children) ?? [];
  const currentPhase =
    depth === 0
      ? rows.find(
          (row) => row.hasChildren && row.status !== 'closed' && row.progress && row.progress.done < row.progress.total,
        )
      : undefined;
  return (
    <>
      {rows.length > 0 && (
        <ul className="m-0 list-none p-0">
          {rows.map((row) => (
            <WorkRow key={row.id} row={row} scope={scope} depth={depth} initiallyOpen={row.id === currentPhase?.id} />
          ))}
        </ul>
      )}
      {result.isError ? (
        <ReadFailed
          title="Couldn’t load these tasks"
          error={result.error}
          retrying={result.isFetching}
          onRetry={() => void (result.isFetchNextPageError ? result.fetchNextPage() : result.refetch())}
        />
      ) : result.isPending ? (
        <PageSkeleton shape="list" />
      ) : (
        result.hasNextPage && (
          <Button size="sm" disabled={result.isFetchingNextPage} onClick={() => void result.fetchNextPage()}>
            Show more tasks
          </Button>
        )
      )}
    </>
  );
}

function NestedWork({ scope, parent, depth }: { scope: Scope; parent: string; depth: number }) {
  const read = useProjectPage(scope, parent);
  return (
    <div className={cn('border-s border-border', depth <= 3 && 'ms-2 ps-2 sm:ms-4 sm:ps-3')}>
      <TaskChildren scope={scope} result={read} depth={depth} />
    </div>
  );
}

function WorkRow({
  row,
  scope,
  depth,
  initiallyOpen,
}: {
  row: ProjectChild;
  scope: Scope;
  depth: number;
  initiallyOpen: boolean;
}) {
  const paths = usePaths();
  const [open, setOpen] = useState(initiallyOpen);
  const phase = row.progress;
  const complete = phase !== null && phase.total > 0 && phase.done === phase.total;
  const status = row.awaitingHuman
    ? 'waiting'
    : row.status === 'open' && !row.ready && !phase
      ? 'blocked'
      : statusMarkOfStored(row.status);
  const ready = !phase && !row.awaitingHuman && row.ready && row.status === 'open';
  const muted = phase ? !complete : row.resolution !== 'done';
  const toggle = row.hasChildren && (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`${open ? 'Collapse' : 'Expand'} ${row.title}`}
      onClick={() => setOpen(!open)}
      className="grid size-9 shrink-0 place-items-center rounded-md text-ink-3 hover:bg-hover hover:text-ink"
    >
      {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
    </button>
  );
  return (
    <li className={phase ? 'mt-4' : ''}>
      <div
        className={cn(
          'flex min-w-0 items-center gap-2 border-b border-border',
          phase ? 'min-h-12 py-1 border-s-2 border-s-transparent bg-surface px-2 sm:px-3' : 'h-9 px-1',
          complete && 'border-s-done bg-done/5',
        )}
      >
        <StatusMark status={complete ? 'done' : status} muted={muted} size={phase ? 18 : 14} />
        <Link
          className={cn(
            'min-w-0 flex-1 text-ink hover:underline',
            phase ? 'text-base font-semibold [overflow-wrap:anywhere]' : 'truncate text-label',
          )}
          title={row.title}
          to={paths.task(row.id)}
        >
          {row.title}
        </Link>
        <span className="max-w-[30%] truncate text-meta text-ink-3">{row.id}</span>
        {ready && <span className="text-meta font-medium text-ink-2">Ready</span>}
        {phase ? (
          <ProgressCount progress={phase} />
        ) : (
          row.assignee && <span className="max-w-24 truncate text-meta text-ink-3">{actorLabel(row.assignee)}</span>
        )}
        {toggle}
      </div>
      {open && <NestedWork scope={scope} parent={row.id} depth={depth + 1} />}
    </li>
  );
}

export default function ProjectWorkRoute() {
  const { area = '', projectId = '' } = useParams();
  const api = useTasksApi();
  const capabilities = useCapabilities(area);
  const paths = usePaths();
  const location = useLocation();
  const now = useNow();
  const areas = useTaskAreas();
  const selectedArea = areas.data?.find((item) => item.key === area || item.areaId === area);
  const [composing, setComposing] = useState(false);
  const scope = { area, projectId };
  const access = useCapabilitiesRead();
  const result = useProjectPage(scope, undefined, capabilities.boundedProjects === true);
  const first = result.data?.pages[0];
  const project = first?.project;
  useChangeFeed([{ project: area, lastSeq: first?.lastSeq }], areas.data);
  usePageTitle(project?.title ?? 'Project');
  const canCreate = !!project && !!selectedArea && !selectedArea.disabled && operationAvailable(capabilities, 'create');
  const compose = () => setComposing(true);
  useShortcut('c', compose, canCreate && !composing);
  const decisions = first?.decisions ?? [];
  const changes = first?.changes ?? [];
  const back = paths.area(area);
  const focus = (id: string) => `${paths.focus}?${new URLSearchParams({ area, task: id })}`;
  const currentArea = project && areas.data?.find((item) => item.areaId === project.areaId);
  if (project && currentArea && (project.id !== projectId || currentArea.key !== area)) {
    return <Navigate replace to={paths.boundedProject(currentArea.key, project.id)} state={location.state} />;
  }
  return (
    <>
      <TopBar
        title={
          <nav aria-label="Breadcrumb" className="flex min-w-0 items-center gap-2 text-label text-ink-3">
            <Link to={back} className="truncate font-medium text-ink hover:underline">
              {selectedArea?.name ?? area}
            </Link>
            <ChevronRight aria-hidden size={14} />
            Project
          </nav>
        }
      >
        {canCreate && (
          <>
            <BarSpacer />
            <Button size="sm" onClick={compose} aria-keyshortcuts="C">
              <Plus aria-hidden />
              New task <Kbd className="max-sm:hidden">C</Kbd>
            </Button>
          </>
        )}
      </TopBar>
      {composing && selectedArea && project && (
        <TaskComposer
          open
          onClose={() => setComposing(false)}
          projects={[selectedArea]}
          prefill={{ project: selectedArea.key, parent: project.id }}
        />
      )}
      <div className="mx-auto w-full max-w-[1184px] px-4 py-6 sm:px-7 sm:py-9 xl:px-10">
        {access.isError && !access.data ? (
          <ReadFailed
            title="Couldn’t check Project access"
            error={access.error}
            retrying={access.isFetching}
            onRetry={() => void access.refetch()}
          />
        ) : !api.getProject || (access.data && !capabilities.boundedProjects) ? (
          <Link className="text-accent-text hover:underline" to={paths.task(projectId)}>
            Open the backing task
          </Link>
        ) : !project ? (
          result.isError ? (
            <ReadFailed
              title="Couldn’t load this Project"
              error={result.error}
              retrying={result.isFetching}
              onRetry={() => void result.refetch()}
            />
          ) : (
            <PageSkeleton shape="page" />
          )
        ) : (
          <>
            <header className="border-b border-border pb-5 sm:pb-7">
              <h1 className="m-0 text-[28px]/tight font-semibold tracking-[-0.035em] text-ink sm:text-[36px]/tight [overflow-wrap:anywhere]">
                {project.title}
              </h1>
              <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-label font-medium">
                {project.goal && (
                  <Link
                    to={paths.areaGoal(currentArea?.key ?? area, project.goal.id)}
                    className="min-w-0 text-accent-text hover:underline [overflow-wrap:anywhere]"
                  >
                    {project.goal.title}
                  </Link>
                )}
                <Link to={paths.task(project.id)} className="text-ink-2 hover:text-ink hover:underline">
                  Open Project task
                </Link>
              </div>
              {project.description && (
                <p className="mt-2 mb-0 max-w-prose whitespace-pre-line text-sm text-ink-2 [overflow-wrap:anywhere]">
                  {project.description}
                </p>
              )}
              {project.acceptance?.trim() && (
                <section aria-label="Done when" className="mt-4 max-w-prose">
                  <h2 className="mb-1 text-label font-semibold text-ink">Done when</h2>
                  <MarkdownText source={project.acceptance} className="text-sm text-ink-2" />
                </section>
              )}
            </header>
            <div className="mt-6 grid min-w-0 items-start gap-y-6 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)] lg:gap-x-8">
              {decisions.length > 0 && (
                <aside className="border-s-2 border-wait ps-4 lg:col-start-2 lg:row-start-1">
                  <h2 className="m-0 flex items-center gap-2 text-label font-medium text-wait-text">
                    <StatusMark status="waiting" label={null} />
                    Waiting for you <Count value={first?.decisionCount ?? decisions.length} tone="wait" />
                  </h2>
                  {decisions.map((decision) => (
                    <Link
                      key={decision.id}
                      to={focus(decision.id)}
                      state={{ returnTo: location.pathname }}
                      className="mt-2 flex min-h-9 items-center justify-between gap-2 text-base font-medium text-ink hover:underline [overflow-wrap:anywhere]"
                    >
                      {decision.title}
                      <ArrowRight aria-hidden size={16} className="shrink-0 text-accent-text" />
                    </Link>
                  ))}
                  {(first?.decisionCount ?? 0) > decisions.length && (
                    <Link
                      className="text-label text-accent-text hover:underline"
                      to={`${paths.focus}?${new URLSearchParams({ area })}`}
                      state={{ returnTo: location.pathname }}
                    >
                      Review Area requests
                    </Link>
                  )}
                </aside>
              )}
              <section className="min-w-0 lg:col-start-1 lg:row-start-1 lg:row-span-2" aria-label="Task progress">
                <div className="flex items-baseline justify-between gap-3">
                  <h2 className="m-0 text-base font-semibold text-ink">Task progress</h2>
                  <ProgressCount progress={project.progress} />
                </div>
                <progress
                  aria-label="Completed delivery tasks"
                  className="mt-2 block h-1.5 w-full overflow-hidden rounded-full border-0 bg-border [&::-webkit-progress-bar]:bg-border [&::-webkit-progress-value]:bg-done [&::-moz-progress-bar]:bg-done"
                  value={project.progress.done}
                  max={Math.max(1, project.progress.total)}
                />
                {project.progress.retired > 0 && (
                  <p className="mt-2 text-meta text-ink-3">{project.progress.retired} retired</p>
                )}
                <TaskChildren scope={scope} result={result} />
                {first?.children.length === 0 && <p className="text-label text-ink-3">No tasks in this Project.</p>}
              </section>
              {changes.length > 0 && (
                <section className="border-t border-border pt-4 lg:col-start-2" aria-label="Recent changes">
                  <h2 className="mb-2 mt-0 text-base font-semibold text-ink">Recent changes</h2>
                  <ul className="m-0 list-none p-0">
                    {changes.slice(0, 5).map((change) => (
                      <li className="mb-2 flex items-baseline gap-3" key={change.seq}>
                        <Link
                          to={paths.task(change.taskId)}
                          className="min-w-0 flex-1 text-label text-ink-2 hover:underline [overflow-wrap:anywhere]"
                        >
                          <strong className="block font-medium text-ink">{change.title}</strong>
                          <span className="text-meta text-ink-3">
                            {actorLabel(change.choice?.by ?? change.actor)}{' '}
                            {change.choice ? <>chose “{change.choice.label}”</> : change.action}
                          </span>
                        </Link>
                        <time dateTime={change.at} className="nums shrink-0 text-meta text-ink-3">
                          {formatAge(ageMs(now, change.at))}
                        </time>
                      </li>
                    ))}
                  </ul>
                </section>
              )}
            </div>
          </>
        )}
      </div>
    </>
  );
}
