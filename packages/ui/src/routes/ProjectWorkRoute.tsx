import type { ProjectActivity, ProjectChild, ProjectPage, ProjectProgress } from '@ntasks/domain';
import { useInfiniteQuery } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, ChevronDown, ChevronRight, Plus, Target } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { useTasksApi } from '../api/context';
import { AreaIcon } from '../components/AreaIcon';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { TaskComposer } from '../components/TaskComposer';
import { Avatar } from '../components/ui/avatar';
import { Count } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Kbd } from '../components/ui/kbd';
import { SegmentedProgress } from '../components/ui/segmented-progress';
import { BarSpacer, TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import { operationAvailable, useCapabilities, useCapabilitiesRead, useTaskAreas } from '../hooks/useTasks';
import { useChangeFeed } from '../hooks/useChangeFeed';
import { useMedia } from '../hooks/useMedia';
import { useNow } from '../hooks/useNow';
import { useShortcut } from '../hooks/useShortcut';
import { ageMs, formatAge } from '../lib/format';
import { usePageTitle } from '../lib/page-title';
import { usePaths } from '../lib/paths';
import { isAgentActor, statusMarkOfStored } from '../lib/symbols';
import { actorLabel, closedTaskOrder, RESOLUTION_LABELS } from '../lib/task-model';
import { cn } from '../lib/utils';
import { goalTarget } from './GoalOutcome';
import { MarkdownText, TaskPrefixesProvider } from './tasks/task-markdown';
import './project-work.css';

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
    <span className="project-work-count nums">
      <strong>{progress.done}</strong> of {progress.total} done
    </span>
  );
}

function TaskChildren({
  scope,
  result,
  decisions,
  depth = 0,
  autoOpen = true,
}: {
  scope: Scope;
  result: ReturnType<typeof useProjectPage>;
  decisions: ReadonlySet<string>;
  depth?: number;
  autoOpen?: boolean;
}) {
  const children = result.data?.pages.flatMap((page) => page.children) ?? [];
  const visible = children.filter((row) => row.hasChildren || !decisions.has(row.id));
  const rows = [
    ...visible.filter((row) => row.status !== 'closed'),
    ...visible.filter((row) => row.status === 'closed').sort(closedTaskOrder),
  ];
  const phases = rows.filter((row) => row.progress !== null && row.hasChildren);
  const hasPhaseHeadings = depth === 0 && (phases.length > 1 || phases.some((row) => row.status === 'closed'));
  // Open one branch at each of the first two levels and fetch other branches on demand.
  const current = autoOpen && depth < 2 ? rows.find((row) => row.hasChildren && row.status !== 'closed') : undefined;
  return (
    <>
      {rows.length > 0 && (
        <ul className="project-work-rows">
          {rows.map((row) => (
            <WorkRow
              key={row.id}
              row={row}
              scope={scope}
              decisions={decisions}
              depth={depth}
              phaseHeading={hasPhaseHeadings && row.hasChildren && row.progress !== null}
              initiallyOpen={row.id === current?.id}
            />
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
      ) : result.hasNextPage ? (
        <Button size="sm" className="mt-3" disabled={result.isFetching} onClick={() => void result.fetchNextPage()}>
          Show more tasks
        </Button>
      ) : (
        rows.length === 0 && <p className="mt-4 text-label text-ink-3">No tasks to show.</p>
      )}
    </>
  );
}

function NestedWork({
  scope,
  parent,
  depth,
  decisions,
  autoOpen,
  phaseHeading,
}: {
  scope: Scope;
  parent: string;
  depth: number;
  decisions: ReadonlySet<string>;
  autoOpen: boolean;
  phaseHeading: boolean;
}) {
  const read = useProjectPage(scope, parent);
  return (
    <div className={cn(depth <= 3 && 'project-work-indent', phaseHeading && 'project-work-branch')}>
      <TaskChildren scope={scope} result={read} depth={depth} decisions={decisions} autoOpen={autoOpen} />
    </div>
  );
}

function WorkRow({
  row,
  scope,
  decisions,
  depth,
  phaseHeading,
  initiallyOpen,
}: {
  row: ProjectChild;
  scope: Scope;
  decisions: ReadonlySet<string>;
  depth: number;
  phaseHeading: boolean;
  initiallyOpen: boolean;
}) {
  const paths = usePaths();
  const [expanded, setExpanded] = useState<boolean>();
  const open = expanded ?? initiallyOpen;
  const phase = row.progress;
  const closed = row.status === 'closed';
  const retired =
    closed && row.resolution !== 'done'
      ? row.resolution === null
        ? 'Closed'
        : RESOLUTION_LABELS[row.resolution]
      : null;
  let status = statusMarkOfStored(row.status);
  if (!closed) {
    if (row.awaitingHuman) status = 'waiting';
    else if (status !== 'parked' && (row.blocked || row.needsDecision)) status = 'blocked';
    else if (phase && status === 'open' && (phase.done > 0 || (phase.inProgress ?? 0) > 0)) status = 'in-progress';
  }
  const actor = closed ? (row.closedBy ?? row.assignee) : row.assignee;
  const name = actor && actorLabel(actor);
  const toggle = row.hasChildren && (
    <button
      type="button"
      aria-expanded={open}
      aria-label={`${open ? 'Collapse' : 'Expand'} ${row.title}`}
      onClick={() => setExpanded(!open)}
      className="project-work-expand"
    >
      {open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
    </button>
  );
  return (
    <li className={cn(phaseHeading && 'project-work-phase')}>
      <div
        className={cn(
          'project-work-row',
          phaseHeading && 'project-work-phase-heading',
          closed && 'project-work-row-closed',
        )}
      >
        {!phaseHeading && toggle}
        {!phaseHeading && depth > 0 && !row.hasChildren && <span aria-hidden className="project-work-connector" />}
        <StatusMark
          status={status}
          label={retired || (row.needsDecision && status === 'blocked') ? null : undefined}
          muted={retired !== null}
          size={phaseHeading ? 18 : 13}
        />
        <div className="project-work-task">
          <Link title={`${row.title} (${row.id})`} aria-description={row.id} to={paths.task(row.id)}>
            {row.title}
          </Link>
          {retired && <span className="project-work-retired">{retired}</span>}
        </div>
        {phaseHeading && phase ? (
          <ProgressCount progress={phase} />
        ) : row.needsDecision && status === 'blocked' ? (
          <span className="project-work-need">Needs decision</span>
        ) : actor && name ? (
          <span className="project-work-assignee" title={name}>
            <Avatar name={name} agent={isAgentActor(actor)} size={18} decorative />
            <span className="project-work-assignee-name">{name}</span>
          </span>
        ) : null}
        {phaseHeading && toggle}
      </div>
      {open && row.hasChildren && (
        <NestedWork
          scope={scope}
          parent={row.id}
          depth={depth + 1}
          decisions={decisions}
          autoOpen={initiallyOpen}
          phaseHeading={phaseHeading}
        />
      )}
    </li>
  );
}

function activityVerb(change: ProjectActivity) {
  if (change.choice) return `chose “${change.choice.label}” for`;
  if (change.claimed) return 'started';
  switch (change.action) {
    case 'closed':
      return change.resolution === 'done' ? 'completed' : 'closed';
    case 'commented':
      return 'commented on';
    default:
      return change.action;
  }
}

function ProjectChanges({ changes }: { changes: readonly ProjectActivity[] }) {
  const paths = usePaths();
  const now = useNow();
  const seen = new Set<string>();
  const recent = changes
    .filter(({ taskId }) => {
      if (seen.has(taskId)) return false;
      seen.add(taskId);
      return true;
    })
    .slice(0, 5);
  return (
    <section className="project-work-changes" aria-label="Recent changes">
      <h2>Recent changes</h2>
      <ul className="project-work-rows">
        {recent.map((change) => {
          const actor = change.choice?.by ?? change.actor;
          const name = actorLabel(actor);
          return (
            <li key={change.seq}>
              <Avatar name={name} agent={isAgentActor(actor)} size={18} decorative />
              <Link to={paths.task(change.taskId)} title={change.title}>
                <strong>{name}</strong> {activityVerb(change)} {change.title}
                {change.resolution === 'duplicate' && ' as a duplicate'}
              </Link>
              <time dateTime={change.at} className="nums">
                {formatAge(ageMs(now, change.at))}
              </time>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

export default function ProjectWorkRoute() {
  const { area = '', projectId = '' } = useParams();
  const api = useTasksApi();
  const capabilities = useCapabilities(area);
  const paths = usePaths();
  const location = useLocation();
  const wide = useMedia('(min-width: 64rem)');
  const areas = useTaskAreas();
  const prefixes = useMemo(() => new Set(areas.data?.map(({ prefix }) => prefix)), [areas.data]);
  const selectedArea = areas.data?.find((item) => item.key === area || item.areaId === area);
  const [composing, setComposing] = useState(false);
  const scope = { area, projectId };
  const access = useCapabilitiesRead();
  const result = useProjectPage(scope, undefined, capabilities.boundedProjects === true);
  const first = result.data?.pages[0];
  const project = first?.project;
  const description = project?.description;
  const acceptance = project?.acceptance;
  useChangeFeed([{ project: area, lastSeq: first?.lastSeq }], areas.data);
  usePageTitle(project?.title ?? 'Project');
  const canCreate = !!project && !!selectedArea && !selectedArea.disabled && operationAvailable(capabilities, 'create');
  const compose = () => setComposing(true);
  useShortcut('c', compose, canCreate && !composing);
  const decisions = first?.decisions ?? [];
  const changes = first?.changes ?? [];
  const decisionIds = new Set(decisions.map(({ id }) => id));
  const decisionCount = first?.decisionCount ?? decisions.length;
  const focus = (id: string) => `${paths.focus}?${new URLSearchParams({ area, task: id })}`;
  const currentArea = project && areas.data?.find((item) => item.areaId === project.areaId);
  if (project && currentArea && (project.id !== projectId || currentArea.key !== area)) {
    return <Navigate replace to={paths.boundedProject(currentArea.key, project.id)} state={location.state} />;
  }
  const waiting = decisions.length > 0 && (
    <section className="project-work-decisions" aria-label="Waiting for you">
      <h2>
        <StatusMark status="waiting" label={null} /> Waiting for you <Count value={decisionCount} tone="wait" />
      </h2>
      {decisions.map((decision) => {
        const question = decision.question ?? decision.title;
        return (
          <article className="project-work-decision" key={decision.id}>
            <h3>{question}</h3>
            {decision.blocks && <p>Blocks {decision.blocks}</p>}
            <Link to={focus(decision.id)} state={{ returnTo: location.pathname }}>
              {decision.kind === 'approval'
                ? 'Review approval'
                : decision.kind === 'request'
                  ? 'Review request'
                  : 'Review decision'}
              <span className="sr-only"> {question}</span>
              <ArrowRight aria-hidden size={15} />
            </Link>
          </article>
        );
      })}
      {decisionCount > decisions.length && (
        <Link to={`${paths.focus}?${new URLSearchParams({ area })}`} state={{ returnTo: location.pathname }}>
          Review Area requests <ArrowRight aria-hidden size={15} />
        </Link>
      )}
    </section>
  );
  return (
    <>
      <TopBar
        title={
          <nav aria-label="Breadcrumb" className="project-work-breadcrumb">
            <Link to={paths.area(area)}>
              {selectedArea && <AreaIcon area={selectedArea} size={20} />}
              <span>{selectedArea?.name ?? area}</span>
            </Link>
            <ChevronRight aria-hidden size={14} />
            Project
          </nav>
        }
      >
        {canCreate && (
          <>
            <BarSpacer />
            <Button
              variant="primary"
              onClick={compose}
              aria-label="New task"
              aria-keyshortcuts="C"
              className="max-sm:w-9 max-sm:px-0"
            >
              <Plus aria-hidden />
              <span className="max-sm:hidden">New task</span> <Kbd className="max-sm:hidden">C</Kbd>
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
      <div className="project-work">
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
            <header className="project-work-intro">
              <h1>{project.title}</h1>
              <TaskPrefixesProvider value={prefixes}>
                {description?.trim() && (
                  <MarkdownText source={description} className="project-work-description project-work-markdown" />
                )}
                {acceptance?.trim() && (
                  <section className="mt-4 max-w-[75ch]">
                    <h2 className="m-0 text-sm font-semibold text-ink">Done when</h2>
                    {project.progress.needsVerification && (
                      <p className="mt-1 mb-0 text-label text-ink-2">
                        Needs verification. All tasks are closed and these criteria still need evidence.
                      </p>
                    )}
                    <MarkdownText source={acceptance} className="mt-2 project-work-markdown" />
                  </section>
                )}
              </TaskPrefixesProvider>
            </header>
            <div className="project-work-layout">
              {!wide && waiting}
              <section aria-label="Task progress" className="project-work-progress">
                <div className="project-work-progress-heading">
                  <h2>Task progress</h2>
                  <ProgressCount progress={project.progress} />
                </div>
                <SegmentedProgress progress={project.progress} label="Delivery task progress" />
                {project.progress.retired > 0 && (
                  <p className="project-work-retired-count nums">{project.progress.retired} retired</p>
                )}
                <TaskChildren scope={scope} result={result} decisions={decisionIds} />
              </section>
              {((wide && waiting) || project.goal || changes.length > 0) && (
                <aside className="project-work-rail" aria-label="Project context">
                  {wide && waiting}
                  {project.goal && (
                    <section className="project-work-goal" aria-label="Goal">
                      <h2>
                        <Target aria-hidden size={15} /> Goal
                      </h2>
                      <Link to={paths.areaGoal(currentArea?.key ?? area, project.goal.id)}>
                        {project.goal.title} <ArrowUpRight aria-hidden size={14} />
                      </Link>
                      {project.goal.criterion && (
                        <p>
                          {project.goal.criterion.measure} {goalTarget(project.goal.criterion, true)}
                        </p>
                      )}
                    </section>
                  )}
                  {changes.length > 0 && <ProjectChanges changes={changes} />}
                </aside>
              )}
              <footer className="project-work-details">
                <Link to={paths.task(project.id)}>
                  Open Project task <ArrowUpRight aria-hidden size={14} />
                </Link>
              </footer>
            </div>
          </>
        )}
      </div>
    </>
  );
}
