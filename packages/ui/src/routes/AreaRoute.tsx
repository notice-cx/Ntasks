import { ArrowRight, ChevronRight, Layers, List, Plus } from 'lucide-react';
import { useMemo, type ReactNode } from 'react';
import { Link, NavLink, useMatch, useOutlet, useParams } from 'react-router-dom';
import { AreaProjects } from './AreaProjects';
import { useTasksApi } from '../api/context';
import { AreaIcon } from '../components/AreaIcon';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { ProgressBar } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { EmptyState } from '../components/ui/empty-state';
import { Kbd } from '../components/ui/kbd';
import { BarSpacer, TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import { useBoard } from '../hooks/useBoard';
import { useNow } from '../hooks/useNow';
import { operationAvailable, useAnswerHides, useCapabilities } from '../hooks/useTasks';
import { isWork, NO_FILTERS, type BoardArea } from '../lib/board-read';
import { EPIC_STATE_LABELS, readEpics, type EpicSummary, type EpicsRead } from '../lib/epics';
import { ageMs, formatAge, formatInt } from '../lib/format';
import { COMPOSE_STATE } from '../lib/page-state';
import { usePageTitle } from '../lib/page-title';
import { usePaths } from '../lib/paths';
import { statusMarkFor, statusTint } from '../lib/symbols';
import { type BoardTask } from '../lib/task-model';
import { progressParts } from './tasks/epics-view';
import { AreaPlanning } from './AreaPlanning';

const TAB =
  'inline-flex min-h-10 items-center gap-2 border-b-2 border-transparent text-label text-ink-3 no-underline hover:text-ink focus-visible:outline-2 focus-visible:outline-accent aria-[current=page]:border-accent aria-[current=page]:text-ink';
const PANEL = 'overflow-hidden rounded-xl border border-border bg-background';
const LINK =
  'text-ink no-underline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent';
const TASK_PREVIEW_LIMIT = 3;

export default function AreaRoute() {
  const { area: key = '' } = useParams();
  const paths = usePaths();
  const queue = paths.areaTasks(key);
  const board = useBoard(NO_FILTERS);
  const area = board.available.find((item) => item.key === key);
  const outlet = useOutlet(area);
  const onTasks = useMatch({ path: queue, end: true }) !== null;
  const canCreate = operationAvailable(useCapabilities(key), 'create');

  // The task board shows its own failed reads, and keeps a row someone is typing in through them.
  const showingOutlet = outlet !== null && area !== undefined && (onTasks || board.readFailure === null);
  let content: ReactNode;
  if (showingOutlet) {
    content = outlet;
  } else if (board.readFailure !== null) {
    content = (
      <ReadFailed
        title="Couldn't load your Areas"
        error={board.readFailure}
        retrying={board.fetching}
        onRetry={() => void board.refetch()}
      />
    );
  } else if (board.catalog.isPending || (area && !area.ok && area.error === null)) {
    content = <PageSkeleton shape="page" />;
  } else if (!area) {
    content = (
      <EmptyState
        icon={<Layers />}
        title="Area not found"
        action={
          <Button asChild size="sm">
            <Link to={paths.allTasks}>Open all tasks</Link>
          </Button>
        }
      />
    );
  } else if (!area.ok) {
    content = (
      <ReadFailed
        title="Couldn't load this Area"
        error={area.error === null ? null : new Error(area.error)}
        retrying={board.fetching}
        onRetry={() => void board.refetch()}
      />
    );
  } else {
    content = <Overview area={area} statuses={board.statuses} held={board.held} />;
  }

  const views = area ? (
    <nav aria-label="Area views" className="area-views flex gap-5 px-4 sm:gap-6 sm:px-6">
      <NavLink end to={paths.area(area.key)} className={TAB}>
        <Layers aria-hidden size={15} className="area-tab-icon" /> Overview
      </NavLink>
      <NavLink end to={queue} className={TAB}>
        <List aria-hidden size={15} className="area-tab-icon" /> Tasks
      </NavLink>
    </nav>
  ) : null;

  return (
    <div data-project-page={key} className="flex min-h-full min-w-0 flex-col">
      {showingOutlet ? null : <AreaTitle name={area?.name ?? 'Area'} />}
      <div
        className={
          onTasks
            ? 'area-heading border-b border-border bg-surface'
            : 'area-heading border-b border-border bg-background'
        }
        data-area-queue={onTasks ? '' : undefined}
      >
        <TopBar
          className="h-auto min-h-13 border-b-0 sm:min-h-14 sm:px-6"
          title={
            <div className="flex min-w-0 items-center gap-2.5 sm:gap-3.5">
              {area ? <AreaIcon area={area} size={22} className="shrink-0" /> : null}
              <h1 className="m-0 min-w-0 text-base font-semibold text-ink [overflow-wrap:anywhere]">
                {area?.name ?? 'Area'}
              </h1>
            </div>
          }
        >
          {views}
          <BarSpacer />
          {!onTasks && area && canCreate ? (
            <Button
              asChild
              variant="primary"
              aria-label="New task"
              aria-keyshortcuts="C"
              className="shrink-0 max-sm:w-9 max-sm:px-0"
            >
              <Link to={queue} state={{ [COMPOSE_STATE]: true }}>
                <Plus aria-hidden />
                <span className="max-sm:hidden">New task</span>
                <Kbd className="max-sm:hidden">C</Kbd>
              </Link>
            </Button>
          ) : null}
        </TopBar>
      </div>
      {showingOutlet ? content : <div className="planning-frame">{content}</div>}
    </div>
  );
}

function AreaTitle({ name }: { name: string }) {
  usePageTitle(name);
  return null;
}

function Overview({
  area,
  statuses,
  held,
}: {
  area: BoardArea;
  statuses: ReadonlyMap<string, string>;
  held: ReadonlySet<string>;
}) {
  const paths = usePaths();
  const now = useNow();
  const hides = useAnswerHides();
  const read = useMemo(() => readEpics(area, statuses, held), [area, statuses, held]);
  const waiting = area.waiting.filter((task) => !hides(task.id, area.fetchedAt));
  const hasWaiting = waiting.length > 0;
  const loose = useMemo(
    () =>
      area.tasks.filter(
        (task) =>
          isWork(task) &&
          !area.waiting.some(({ id }) => id === task.id) &&
          (task.parent === null || !read.byId.has(task.parent)) &&
          ['open', 'in-progress'].includes(statusMarkFor(task, statuses, held)),
      ),
    [area.tasks, area.waiting, statuses, held, read],
  );
  const queue = paths.areaTasks(area.key);
  const showProjects = useCapabilities().boundedProjects === true;
  const api = useTasksApi();

  return (
    <div data-project-overview="">
      <AreaPlanning
        area={area}
        waiting={waiting}
        fallback={
          <div
            className={`grid min-w-0 items-start gap-8 ${hasWaiting ? 'lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]' : ''}`}
          >
            <div className="min-w-0 lg:col-start-1 lg:row-start-1">
              {showProjects && api.listProjects ? (
                <AreaProjects area={area.key} />
              ) : (
                <section aria-labelledby="project-epics">
                  <OverviewHeading id="project-epics" title="Open epics" count={read.epics.length} />
                  {read.epics.length > 0 ? (
                    <ul className="m-0 grid list-none gap-3 p-0">
                      {read.epics.map((epic) => (
                        <li key={epic.id} className="min-w-0">
                          <EpicCard epic={epic} />
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div className={PANEL}>
                      <EmptyState icon={<Layers />} title="No open epics" />
                    </div>
                  )}
                  {read.closed.length > 0 ? <RecentlyClosed read={read} /> : null}
                </section>
              )}
              {loose.length > 0 ? (
                <section aria-labelledby="project-unfiled" className="mt-6">
                  <OverviewHeading id="project-unfiled" title="Work outside epics" count={loose.length} />
                  <ul className={`${PANEL} m-0 list-none divide-y divide-border p-0`}>
                    {loose.slice(0, TASK_PREVIEW_LIMIT).map((task) => {
                      const mark = statusMarkFor(task, statuses, held);
                      return (
                        <li key={task.id}>
                          <Link
                            to={paths.task(task.id)}
                            data-status-tint={mark}
                            className={`${LINK} group flex min-h-11 items-center gap-2.5 bg-status-tint px-3.5 py-2.5 hover:bg-hover`}
                          >
                            <StatusMark status={mark} />
                            <span className="min-w-0 flex-1 text-label font-medium [overflow-wrap:anywhere]">
                              {task.title}
                            </span>
                            <span className="nums shrink-0 text-meta text-ink-3">
                              {formatAge(ageMs(now, task.updatedAt))}
                            </span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                  {loose.length > TASK_PREVIEW_LIMIT ? (
                    <Link
                      to={queue}
                      className="mt-2 inline-flex items-center gap-1.5 text-label text-accent-text hover:underline"
                    >
                      Open task queue <ArrowRight aria-hidden size={14} />
                    </Link>
                  ) : null}
                </section>
              ) : null}
            </div>
            {hasWaiting ? (
              <WaitingForYou tasks={waiting} epicNames={area.epicNames} more={`${queue}?view=waiting`} />
            ) : null}
          </div>
        }
      />
    </div>
  );
}

function OverviewHeading({ id, title, count }: { id: string; title: string; count: number }) {
  return (
    <div className="mb-3 flex items-baseline gap-2.5">
      <h2 id={id} className="m-0 text-heading font-semibold text-ink">
        {title}
      </h2>
      <span className="nums text-meta text-ink-3">{formatInt(count)}</span>
    </div>
  );
}

function EpicCard({ epic }: { epic: EpicSummary }) {
  const paths = usePaths();
  const { progress, open, doneThisWeek, state } = epic;
  return (
    <Link
      to={paths.task(epic.id)}
      data-project-epic={epic.id}
      className={`${LINK} group block min-w-0 rounded-xl border border-border bg-background p-4 shadow-raise transition-colors hover:border-border-strong hover:bg-surface sm:p-5`}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface text-ink-2 inset-ring inset-ring-border">
          <Layers aria-hidden size={17} />
        </span>
        <div className="min-w-0 flex-1">
          <h3 className="m-0 text-[16px]/5 font-semibold tracking-[-0.018em] [overflow-wrap:anywhere]">{epic.title}</h3>
          <span className="nums text-meta text-ink-3">{epic.id}</span>
        </div>
        <ChevronRight aria-hidden size={16} className="shrink-0 text-ink-3 group-hover:text-ink" />
      </div>
      <div className="mt-3.5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-meta">
        <span className="nums text-ink-2" data-project-epic-progress="">
          {progress === null ? (
            'Progress unavailable'
          ) : progress.total === 0 ? (
            'No tasks'
          ) : (
            <>
              <strong className="text-[20px]/6 font-semibold tracking-[-0.035em] text-ink">
                {formatInt(progress.done)}
              </strong>{' '}
              of {formatInt(progress.total)} done
            </>
          )}
        </span>
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ink-3">
          {open.waiting > 0 ? <Signal mark="waiting">{formatInt(open.waiting)} waiting for you</Signal> : null}
          {open.blocked > 0 ? <Signal mark="blocked">{formatInt(open.blocked)} blocked</Signal> : null}
          {doneThisWeek > 0 ? <span>+{formatInt(doneThisWeek)} this week</span> : null}
          {state === 'still' ? <span>No recent progress</span> : null}
          {state === 'moving' && doneThisWeek === 0 ? <span>{EPIC_STATE_LABELS[state]}</span> : null}
        </span>
      </div>
      {progress !== null && progress.total > 0 ? (
        <ProgressBar parts={progressParts(epic)} className="mt-2 h-1.75 w-full" />
      ) : null}
    </Link>
  );
}

function Signal({ mark, children }: { mark: 'waiting' | 'blocked'; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-1.5 ${mark === 'waiting' ? 'text-wait-text' : 'text-ink-2'}`}>
      <StatusMark status={mark} label={null} size={13} />
      {children}
    </span>
  );
}

function WaitingForYou({
  tasks,
  epicNames,
  more,
}: {
  tasks: readonly BoardTask[];
  epicNames: ReadonlyMap<string, string>;
  more: string;
}) {
  const paths = usePaths();
  return (
    <section aria-labelledby="area-waiting" className="row-start-1 lg:col-start-2">
      <OverviewHeading id="area-waiting" title="Waiting for you" count={tasks.length} />
      <div className={PANEL}>
        <ul className="m-0 list-none divide-y divide-border p-0">
          {tasks.slice(0, TASK_PREVIEW_LIMIT).map((task) => {
            const parent = task.parent === null ? undefined : epicNames.get(task.parent);
            return (
              <li key={task.id}>
                <Link
                  to={paths.task(task.id)}
                  data-status-tint="waiting"
                  className={`${LINK} group flex items-start gap-2.5 bg-status-tint px-4 py-3 hover:bg-hover`}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block text-label font-medium [overflow-wrap:anywhere]">{task.title}</span>
                    <span className="mt-0.5 block text-meta text-ink-3 [overflow-wrap:anywhere]">
                      {task.id}
                      {parent && ` · ${parent}`}
                    </span>
                  </span>
                  <ArrowRight aria-hidden size={14} className="mt-0.75 shrink-0 text-ink-3 group-hover:text-ink" />
                </Link>
              </li>
            );
          })}
        </ul>
        {tasks.length > TASK_PREVIEW_LIMIT ? (
          <Link
            to={more}
            className={`${LINK} block border-t border-border px-4 py-2.5 text-label text-accent-text hover:bg-surface`}
          >
            See all waiting tasks
          </Link>
        ) : null}
      </div>
    </section>
  );
}

function RecentlyClosed({ read }: { read: EpicsRead }) {
  const paths = usePaths();
  return (
    <details className={`${PANEL} mt-4`}>
      <summary className="cursor-pointer px-4 py-2.5 text-label font-medium text-ink-2 hover:bg-surface">
        Closed this week <span className="nums ms-1 text-ink-3">{formatInt(read.closed.length)}</span>
      </summary>
      <ul className="m-0 list-none divide-y divide-border border-t border-border p-0">
        {read.closed.map((epic) => {
          const tint = statusTint('done', epic.resolution);
          return (
            <li key={epic.id}>
              <Link
                to={paths.task(epic.id)}
                data-status-tint={tint}
                className={`${LINK} flex items-center gap-2 bg-status-tint px-4 py-2.5 hover:bg-hover`}
              >
                <StatusMark status="done" muted={tint === 'closed'} label={null} />
                <span className="min-w-0 flex-1 text-label [overflow-wrap:anywhere]">{epic.title}</span>
                <span className="nums shrink-0 text-meta text-ink-3 max-sm:hidden">{epic.id}</span>
              </Link>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
