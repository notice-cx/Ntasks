import { actorIdentity, type AreaRoot, type ProjectActivity, type ProjectSummary } from '@ntasks/domain';
import { ArrowRight } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { EpicBadge } from '../components/EpicBadge';
import { Avatar } from '../components/ui/avatar';
import { Button } from '../components/ui/button';
import { SegmentedProgress } from '../components/ui/segmented-progress';
import { StatusMark } from '../components/ui/symbols';
import { useNow } from '../hooks/useNow';
import type { BoardArea } from '../lib/board-read';
import { ageMs, formatAge, formatInt } from '../lib/format';
import { markdownFirstParagraph, markdownPlainText } from '../lib/markdown-preview';
import { usePaths } from '../lib/paths';
import { STATUS_MARK_LABELS, statusMarkOfStored, statusTint } from '../lib/symbols';
import { actorLabel, askVerb, type BoardTask } from '../lib/task-model';
import './planning-overview.css';

export function PlanningProjects({
  area,
  title = 'Projects',
  projects,
  count,
  preview = false,
}: {
  area: string;
  title?: string;
  projects: readonly ProjectSummary[];
  count: string;
  preview?: boolean;
}) {
  const heading = useId();
  const list = useId();
  const [showAll, setShowAll] = useState(false);
  if (projects.length === 0) return null;
  const canExpand = preview && projects.length > 4;
  return (
    <section className="min-w-0" aria-labelledby={heading}>
      <h3 id={heading} className="planning-section-title">
        {title}
        <span className="planning-section-count nums">{count}</span>
      </h3>
      <ul id={list} className="planning-projects">
        {(canExpand && !showAll ? projects.slice(0, 4) : projects).map((project) => (
          <ProjectPanel key={project.id} area={area} project={project} />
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

function ProjectPanel({ area, project }: { area: string; project: ProjectSummary }) {
  const paths = usePaths();
  const title = useId();
  const { progress } = project;
  const mark = statusMarkOfStored(project.status);
  const description = project.description
    ? markdownFirstParagraph(project.description) || markdownPlainText(project.description)
    : '';
  return (
    <li className="planning-project">
      <Link
        className="planning-project-link"
        to={paths.boundedProject(area, project.id)}
        aria-labelledby={title}
        title={project.title}
      >
        <div className="planning-project-heading">
          <h4 id={title} className="planning-project-title">
            {project.title}
          </h4>
          <ArrowRight aria-hidden size={16} className="shrink-0 text-ink-3" />
        </div>
        {description ? <p className="planning-project-description">{description}</p> : null}
        <div className="planning-project-progress">
          <SegmentedProgress progress={progress} className="min-w-0 flex-1" />
          <span className="nums shrink-0 text-meta text-ink-2">
            {progress.total === 0
              ? 'No delivery tasks'
              : formatInt(progress.done) + ' of ' + formatInt(progress.total) + ' done'}
          </span>
        </div>
        {project.phases?.length || project.status !== 'open' || progress.blocked || progress.inProgress ? (
          <ul className="planning-project-phases">
            {project.phases?.length ? (
              project.phases.map((phase) => {
                const phaseMark = statusMarkOfStored(phase.status);
                const delivered = 'resolution' in phase && phase.resolution === 'done';
                const muted = phaseMark === 'done' && !delivered;
                return (
                  <li key={phase.id}>
                    <StatusMark status={phaseMark} size={15} muted={muted} label={muted ? 'Closed' : undefined} />
                    <span>{phase.title}</span>
                  </li>
                );
              })
            ) : project.status === 'open' ? (
              <>
                {progress.blocked ? (
                  <li>
                    <StatusMark status="blocked" size={15} label={null} />
                    {formatInt(progress.blocked)} blocked
                  </li>
                ) : null}
                {progress.inProgress ? (
                  <li>
                    <StatusMark status="in-progress" size={15} label={null} />
                    {formatInt(progress.inProgress)} in progress
                  </li>
                ) : null}
              </>
            ) : (
              <li>
                <StatusMark status={mark} size={15} label={null} />
                <span>{STATUS_MARK_LABELS[mark]}</span>
              </li>
            )}
          </ul>
        ) : null}
      </Link>
    </li>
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
}: {
  title: string;
  tasks: readonly AreaRoot[];
  epicProgress?: BoardArea['epicProgress'];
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
          const mark = statusMarkOfStored(task.status);
          const epic = task.type === 'epic';
          const progress = epic ? epicProgress?.get(task.id) : undefined;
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

export function PlanningWaiting({
  tasks,
  epicNames,
  more,
}: {
  tasks: readonly BoardTask[];
  epicNames: ReadonlyMap<string, string>;
  more?: string;
}) {
  const paths = usePaths();
  const heading = useId();
  if (tasks.length === 0) return null;
  return (
    <section className="planning-waiting" aria-labelledby={heading}>
      <h3 id={heading} className="planning-waiting-heading">
        <StatusMark status="waiting" label={null} size={16} /> Waiting for you
        <span className="planning-waiting-count nums">{formatInt(tasks.length)}</span>
      </h3>
      <ul className="m-0 grid list-none gap-3 divide-y divide-border p-0">
        {tasks.slice(0, more ? 3 : tasks.length).map((task) => {
          const parent = task.parent === null ? undefined : epicNames.get(task.parent);
          const decision = task.issueType === 'decision' || askVerb(task) === 'choose';
          return (
            <li key={task.id} className="pb-3 last:pb-0">
              <Link to={paths.task(task.id)} className="planning-waiting-link">
                <span className="planning-waiting-title">{task.title}</span>
                <span className="text-meta text-ink-2 [overflow-wrap:anywhere]">
                  {task.id}
                  {parent ? ' · ' + parent : ''}
                </span>
                <span className="planning-waiting-action">
                  {decision ? 'Review decision' : 'Review task'} <ArrowRight size={14} aria-hidden />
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

export function PlanningChanges({ changes }: { changes: readonly ProjectActivity[] }) {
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
    <section aria-labelledby={heading}>
      <h3 id={heading} className="planning-section-title">
        Recent changes
      </h3>
      <ul className="planning-changes">
        {distinct.map((change) => {
          const actor = change.choice?.by ?? change.actor;
          const name = actorLabel(actor);
          return (
            <li key={change.seq}>
              <Link to={paths.task(change.taskId)} className="planning-change-link">
                <Avatar name={name} agent={actorIdentity(actor).kind === 'agent'} decorative />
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
    </section>
  );
}
