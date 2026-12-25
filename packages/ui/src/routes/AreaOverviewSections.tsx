import type { AreaRoot, ProjectActivity, ProjectSummary } from '@ntasks/domain';
import { ArrowRight, ArrowUpRight, ChevronDown, ChevronRight } from 'lucide-react';
import { useId, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { NamesActors } from '../api/types';
import { EpicBadge } from '../components/EpicBadge';
import { Avatar } from '../components/ui/avatar';
import { Button } from '../components/ui/button';
import { ProjectProgressLabels, SegmentedProgress } from '../components/ui/segmented-progress';
import { StatusMark } from '../components/ui/symbols';
import { useNow } from '../hooks/useNow';
import { isWork, type BoardArea } from '../lib/board-read';
import { ageMs, formatAge, formatInt, pullRequestName } from '../lib/format';
import { markdownFirstParagraph, markdownPlainText } from '../lib/markdown-preview';
import { usePaths } from '../lib/paths';
import { isAgentActor, STATUS_MARK_LABELS, statusMarkFor, statusMarkOfStored, statusTint } from '../lib/symbols';
import { actorLabel, askVerb, waitingOn, type BoardTask, type InboxAsk } from '../lib/task-model';
import { requestQuestion } from './tasks/ask-queue';
import './planning-overview.css';

type PlanningBoard = {
  byId: ReadonlyMap<string, BoardTask>;
  statuses: ReadonlyMap<string, string>;
  held: ReadonlySet<string>;
};

const TASK_PREVIEW = 3;

function remainingWork(projectId: string, board: PlanningBoard, excluded: ReadonlySet<string>) {
  const inProject = new Map([[projectId, true]]);
  function includes(parent: string | null): boolean {
    if (parent === null) return false;
    const known = inProject.get(parent);
    if (known !== undefined) return known;
    inProject.set(parent, false);
    const found = includes(board.byId.get(parent)?.parent ?? null);
    inProject.set(parent, found);
    return found;
  }
  const order = ['in-progress', 'blocked', 'waiting', 'open', 'parked'];
  return [...board.byId.values()]
    .filter(
      (task) =>
        // Parked tasks are outside a Project's progress, so its preview of remaining work leaves them out too.
        task.status !== 'closed' &&
        task.status !== 'deferred' &&
        task.issueType !== 'decision' &&
        isWork(task) &&
        !excluded.has(task.id) &&
        includes(task.parent),
    )
    .map((task) => ({ task, mark: statusMarkFor(task, board.statuses, board.held) }))
    .sort((a, b) => order.indexOf(a.mark) - order.indexOf(b.mark))
    .slice(0, TASK_PREVIEW);
}

export function PlanningProjects({
  area,
  title = 'Projects',
  projects,
  count,
  preview = false,
  board,
  excluded,
  showTaskPreview,
}: {
  area: string;
  title?: string;
  projects: readonly ProjectSummary[];
  count: string;
  preview?: boolean;
  board: PlanningBoard;
  excluded: ReadonlySet<string>;
  showTaskPreview: boolean;
}) {
  const heading = useId();
  const list = useId();
  const [showAll, setShowAll] = useState(false);
  const [expanded, setExpanded] = useState<string>();
  if (projects.length === 0) return null;
  const canExpand = preview && projects.length > 4;
  return (
    <section className="min-w-0" aria-labelledby={heading}>
      <h3 id={heading} className="planning-section-title">
        {title}
        {count !== '1' ? <span className="planning-section-count nums">{count}</span> : null}
      </h3>
      <ul id={list} className="planning-projects">
        {(canExpand && !showAll ? projects.slice(0, 4) : projects).map((project) => (
          <ProjectPanel
            key={project.id}
            area={area}
            project={project}
            board={board}
            excluded={excluded}
            showTasks={
              showTaskPreview &&
              project.progress.total > project.progress.done &&
              (projects.length === 1 || expanded === project.id)
            }
            onToggle={
              showTaskPreview && projects.length > 1 && project.progress.total > project.progress.done
                ? () => setExpanded(expanded === project.id ? undefined : project.id)
                : undefined
            }
          />
        ))}
      </ul>
      {canExpand ? (
        <Button
          size="sm"
          className="mt-3"
          aria-controls={list}
          aria-expanded={showAll}
          onClick={() => setShowAll(!showAll)}
        >
          {showAll ? 'Show fewer Projects' : 'Show ' + formatInt(projects.length) + ' Projects'}
        </Button>
      ) : null}
    </section>
  );
}

function ProjectPanel({
  area,
  project,
  board,
  excluded,
  showTasks,
  onToggle,
}: {
  area: string;
  project: ProjectSummary;
  board: PlanningBoard;
  excluded: ReadonlySet<string>;
  showTasks: boolean;
  onToggle?: () => void;
}) {
  const paths = usePaths();
  const title = useId();
  const preview = useId();
  const href = paths.boundedProject(area, project.id);
  const { progress } = project;
  const mark = statusMarkOfStored(project.status);
  const description = project.description
    ? markdownFirstParagraph(project.description) || markdownPlainText(project.description)
    : '';
  const work = showTasks ? remainingWork(project.id, board, excluded) : [];
  const more = progress.total - progress.done - work.length;
  return (
    <li className="planning-project" data-preview={showTasks ? '' : undefined}>
      <Link className="planning-project-link" to={href} aria-labelledby={title} title={project.title}>
        <div className="planning-project-heading">
          <h4 id={title} className="planning-project-title">
            {project.title}
          </h4>
          <span className="planning-project-open nums">
            {progress.total > 0 ? formatInt(progress.total) + (progress.total === 1 ? ' task' : ' tasks') : null}
            <ArrowUpRight aria-hidden size={15} />
          </span>
        </div>
        {description && !showTasks ? <p className="planning-project-description">{description}</p> : null}
        {progress.total > 0 ? (
          <>
            <div className="planning-project-progress">
              <SegmentedProgress progress={progress} />
            </div>
            <ProjectProgressLabels progress={progress} className="mt-1" />
          </>
        ) : (
          <span className="text-meta text-ink-2">No delivery tasks</span>
        )}
        {project.status !== 'open' ? (
          <span className="flex items-center gap-1.5 text-meta text-ink-2">
            <StatusMark status={mark} size={14} label={null} /> {STATUS_MARK_LABELS[mark]}
          </span>
        ) : null}
      </Link>
      {onToggle ? (
        <button
          type="button"
          className="planning-project-toggle"
          aria-expanded={showTasks}
          aria-controls={preview}
          aria-label={(showTasks ? 'Hide' : 'Show') + ' open tasks for ' + project.title}
          onClick={onToggle}
        >
          {showTasks ? 'Hide open tasks' : 'Show open tasks'} <ChevronDown aria-hidden size={14} />
        </button>
      ) : null}
      <div id={preview} hidden={!showTasks || (work.length === 0 && more <= 0)}>
        {work.length > 0 ? (
          <ul className="planning-task-list planning-project-tasks" aria-label={'Open tasks in ' + project.title}>
            {work.map(({ task, mark }) => (
              <li key={task.id}>
                <PlanningTaskLink
                  id={task.id}
                  title={task.title}
                  mark={mark}
                  detail={workRowDetail(task, mark, board) ?? task.id}
                  blocked={mark === 'blocked'}
                />
              </li>
            ))}
          </ul>
        ) : null}
        {more > 0 ? (
          <Link to={href} className="planning-project-toggle">
            {work.length ? 'View all open tasks' : 'Open Project tasks'} <ArrowRight aria-hidden size={14} />
          </Link>
        ) : null}
      </div>
    </li>
  );
}

function workRowDetail(task: BoardTask, mark: ReturnType<typeof statusMarkFor>, board: PlanningBoard) {
  if (mark === 'blocked') {
    const waiting = waitingOn(task, board.statuses);
    if (waiting.length === 0) return 'Blocked';
    return formatInt(waiting.length) + (waiting.length === 1 ? ' blocker' : ' blockers');
  }
  return task.assignee ? actorLabel(task.assignee, task.actors) : null;
}

function PlanningTaskLink({
  id,
  title,
  mark,
  detail,
  blocked,
}: {
  id: string;
  title: string;
  mark: ReturnType<typeof statusMarkFor>;
  detail: string;
  blocked?: boolean;
}) {
  const paths = usePaths();
  return (
    <Link to={paths.task(id)} className="planning-task-link">
      <StatusMark status={mark} />
      <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{title}</span>
      <span className="planning-task-detail nums" title={detail}>
        {detail}
      </span>
      {blocked ? <ChevronRight aria-hidden size={14} className="shrink-0 text-ink-3" /> : null}
    </Link>
  );
}

export function PlanningClosedWork({
  area,
  projects,
  tasks = [],
}: {
  area: string;
  projects: readonly ProjectSummary[];
  tasks?: readonly AreaRoot[];
}) {
  const paths = usePaths();
  const heading = useId();
  const count = projects.length + tasks.length;
  if (count === 0) return null;
  return (
    <details className="planning-history">
      <summary>
        Closed work <span className="nums text-ink-3">{formatInt(count)}</span>
      </summary>
      {projects.length > 0 && (
        <section aria-labelledby={heading}>
          <h3 id={heading} className="planning-section-title">
            Closed Projects
          </h3>
          <ul className="planning-task-list">
            {projects.map((project) => (
              <li key={project.id}>
                <Link to={paths.boundedProject(area, project.id)} className="planning-task-link">
                  <StatusMark status="done" muted label={null} />
                  <span className="min-w-0 flex-1 font-medium text-ink-2 [overflow-wrap:anywhere]">
                    {project.title}
                  </span>
                  <span className="nums max-w-[35%] shrink-0 text-end text-meta text-ink-3 [overflow-wrap:anywhere]">
                    {project.id}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      <PlanningTasks title="Closed tasks" tasks={tasks} />
    </details>
  );
}

export function PlanningTasks({
  title,
  tasks,
  epicProgress,
  board,
}: {
  title: string;
  tasks: readonly AreaRoot[];
  epicProgress?: BoardArea['epicProgress'];
  board?: PlanningBoard;
}) {
  const paths = usePaths();
  const heading = useId();
  if (tasks.length === 0) return null;
  return (
    <section aria-labelledby={heading}>
      <h3 id={heading} className="planning-section-title">
        {title}
      </h3>
      <ul className="planning-task-list">
        {tasks.map((task) => {
          const row = board?.byId.get(task.id);
          const mark = row && board ? statusMarkFor(row, board.statuses, board.held) : statusMarkOfStored(task.status);
          const epic = task.type === 'epic';
          const progress = epic ? epicProgress?.get(task.id) : undefined;
          if (!epic && task.status !== 'closed') {
            return (
              <li key={task.id}>
                <PlanningTaskLink
                  id={task.id}
                  title={task.title}
                  mark={mark}
                  detail={(row && board ? workRowDetail(row, mark, board) : null) ?? task.id}
                  blocked={mark === 'blocked'}
                />
              </li>
            );
          }
          return (
            <li key={task.id}>
              <Link to={paths.task(task.id)} className="planning-task-link">
                <StatusMark status={mark} muted={statusTint(mark, task.resolution ?? undefined) === 'closed'} />
                {epic ? (
                  <span className="grid min-w-0 flex-1 gap-1 py-1.5 [overflow-wrap:anywhere]">
                    <span className="nums flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-2">
                      <EpicBadge />
                      {progress &&
                        (progress.total === 0
                          ? 'No tasks'
                          : formatInt(progress.closed) + ' of ' + formatInt(progress.total) + ' closed')}
                    </span>
                    <span className="text-base font-semibold">{task.title}</span>
                  </span>
                ) : (
                  <span className="min-w-0 flex-1 font-medium [overflow-wrap:anywhere]">{task.title}</span>
                )}
                <span className="nums max-w-[35%] shrink-0 text-end text-meta text-ink-3 [overflow-wrap:anywhere]">
                  {task.id}
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const ASK_LABEL: Record<InboxAsk, string> = {
  approve: 'Approval',
  choose: 'Decision',
  answer: 'Question',
  do: 'Request',
  done: 'Task',
};

export function PlanningWaiting({ tasks, more }: { tasks: readonly BoardTask[]; more?: string }) {
  const paths = usePaths();
  const location = useLocation();
  const heading = useId();
  if (tasks.length === 0) return null;
  return (
    <section className="planning-waiting" aria-labelledby={heading}>
      <h3 id={heading} className="planning-section-title planning-waiting-heading">
        Waiting for you <span className="planning-waiting-count nums">{formatInt(tasks.length)}</span>
      </h3>
      <ul className="planning-waiting-list">
        {tasks.slice(0, more ? 3 : tasks.length).map((task, index) => {
          const ask = askVerb(task);
          const recommendation = ask === 'choose' && task.choices?.options.find((option) => option.recommended);
          const options = ask === 'choose' ? task.choices?.options.length : undefined;
          const primary = index === 0 && ask === 'approve';
          const href =
            ask === 'done'
              ? paths.task(task.id)
              : paths.focus + '?' + new URLSearchParams({ area: task.project, task: task.id });
          const action =
            ask === 'choose' && options
              ? 'Compare ' + formatInt(options) + ' options'
              : ask === 'answer'
                ? 'Answer question'
                : ask === 'approve'
                  ? 'Review approval'
                  : 'Review request';
          return (
            <li key={task.id}>
              <Link to={href} state={{ returnTo: location.pathname }} className="planning-waiting-link">
                <span className="planning-waiting-kind">
                  {primary ? <StatusMark status="waiting" label={null} /> : null}
                  {ASK_LABEL[ask]}
                </span>
                <span className="planning-waiting-title">{requestQuestion(task)}</span>
                {ask === 'approve' && task.pullRequest ? (
                  <span className="text-label text-ink-2 [overflow-wrap:anywhere]">
                    Approval turns on auto-merge for{' '}
                    <span className="text-accent-text">{pullRequestName(task.pullRequest)}</span>.
                  </span>
                ) : null}
                {recommendation ? (
                  <span className="text-label text-ink-2 [overflow-wrap:anywhere]">
                    Recommended · {recommendation.label}
                  </span>
                ) : null}
                <span
                  className={primary ? 'planning-waiting-action planning-waiting-primary' : 'planning-waiting-action'}
                >
                  {action} <ArrowRight size={14} aria-hidden />
                </span>
              </Link>
            </li>
          );
        })}
      </ul>
      {more && tasks.length > 3 ? (
        <Link to={more} className="planning-waiting-action mt-3">
          See all waiting tasks <ArrowRight size={14} aria-hidden />
        </Link>
      ) : null}
    </section>
  );
}

export function PlanningChanges({ changes, actors }: { changes: readonly ProjectActivity[] } & NamesActors) {
  const paths = usePaths();
  const now = useNow();
  const heading = useId();
  if (changes.length === 0) return null;
  const distinct = changes.filter((change, index) => {
    const previous = changes[index - 1];
    return (
      previous?.taskId !== change.taskId ||
      previous.title !== change.title ||
      previous.actor !== change.actor ||
      previous.action !== change.action ||
      previous.choice?.label !== change.choice?.label ||
      previous.choice?.by !== change.choice?.by
    );
  });
  return (
    <details className="planning-history">
      <summary id={heading}>Recent changes</summary>
      <ul className="planning-changes" aria-labelledby={heading}>
        {distinct.map((change) => {
          const actor = change.choice?.by ?? change.actor;
          const name = actorLabel(actor, actors);
          return (
            <li key={change.seq}>
              <Link to={paths.task(change.taskId)} className="planning-change-link">
                <Avatar name={name} agent={isAgentActor(actor, actors)} decorative />
                <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                  <strong className="font-semibold text-ink">{name}</strong>{' '}
                  {change.choice ? (
                    <>
                      chose “{change.choice.label}” on {change.title}
                    </>
                  ) : (
                    <>
                      {change.action === 'commented' ? 'commented on' : change.action} {change.title}
                    </>
                  )}
                </span>
                <time dateTime={change.at} className="nums shrink-0 text-meta text-ink-3">
                  {formatAge(ageMs(now, change.at))}
                </time>
              </Link>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
