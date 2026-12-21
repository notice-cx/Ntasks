import { ArrowRight, ChevronRight } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import type { LiveTask, TaskRequestSummary } from '../../api/types';
import { Button } from '../../components/ui/button';
import { StatusMark } from '../../components/ui/symbols';
import { useAnswerHides } from '../../hooks/useTasks';
import { usePaths } from '../../lib/paths';
import { useAskActions } from './ask-actions';
import { MarkdownText } from './task-markdown';

/** Why each answer cannot run on this page, or null, as the task page works them out. */
export interface RequestReasons {
  approve: string | null;
  step: string | null;
  performed: string | null;
  canDecline: boolean;
}

/**
 * The requests that are part of a task (`requests`): each approval or request
 * to do steps that only this task waits on, shown and answered on the task's
 * page. The request keeps its own record, which its id opens. A request whose
 * own read the page lacks opens Focus instead, so an answer always names the
 * proposal it answers.
 */
export function TaskRequests({
  task,
  siblings,
  project,
  fetchedAt,
  reasons,
  nowMs,
}: {
  task: Pick<LiveTask, 'title' | 'requests'>;
  siblings: readonly LiveTask[];
  project: string;
  /** When this browser received the task's read, so an answered request leaves at once. */
  fetchedAt: number | null;
  reasons: RequestReasons;
  nowMs: number;
}) {
  const hides = useAnswerHides();
  const open = (task.requests ?? []).filter((request) => request.status !== 'closed' && !hides(request.id, fetchedAt));
  if (open.length === 0) return null;
  const board = new Map(siblings.map((row) => [row.id, row]));
  return (
    <>
      {open.map((request) => (
        <TaskRequest
          key={request.id}
          request={request}
          full={board.get(request.id) ?? null}
          taskTitle={task.title}
          project={project}
          reasons={reasons}
          nowMs={nowMs}
        />
      ))}
    </>
  );
}

function TaskRequest({
  request,
  full,
  taskTitle,
  project,
  reasons,
  nowMs,
}: {
  request: TaskRequestSummary;
  full: LiveTask | null;
  taskTitle: string;
  project: string;
  reasons: RequestReasons;
  nowMs: number;
}) {
  const paths = usePaths();
  const location = useLocation();
  const steps = request.kind === 'steps' ? (full?.steps ?? null) : null;
  const answerable = full !== null && (request.kind === 'approval' || steps !== null);
  const { buttons, box } = useAskActions({
    ask: answerable ? (request.kind === 'steps' ? 'do' : 'approve') : null,
    id: request.id,
    title: request.title,
    project,
    proposalVersion: full?.proposalVersion ?? null,
    steps,
    pullRequest: full?.pullRequest ?? null,
    nowMs,
    disabledReason: request.kind === 'steps' ? reasons.step : reasons.approve,
    performedDisabledReason: reasons.performed,
    canDecline: reasons.canDecline,
  });
  const label = request.kind === 'steps' ? 'Waiting for you to do steps' : 'Waiting for your approval';
  const description = full?.description.trim() ?? '';
  return (
    <section
      aria-label={label}
      className="flex flex-col gap-2 rounded-xl border border-border bg-surface px-4 py-3.5"
      data-task-request={request.id}
    >
      <div className="flex items-center gap-2 text-label">
        <StatusMark status="waiting" label={null} />
        <span className="font-medium text-wait-text">{label}</span>
      </div>
      {request.title.trim() === taskTitle.trim() ? null : (
        <p className="m-0 text-sm font-semibold text-ink [overflow-wrap:anywhere]">{request.title}</p>
      )}
      {description === '' ? null : <MarkdownText source={description} className="text-label text-ink-2" />}
      {answerable ? (
        <div className="mt-1 flex flex-wrap items-center gap-2" data-task-request-actions="">
          {buttons}
        </div>
      ) : (
        <Button asChild variant="primary" className="mt-1 min-h-11 w-full sm:min-h-9 sm:w-fit">
          <Link
            to={`${paths.focus}?${new URLSearchParams({ task: request.id })}`}
            state={{ returnTo: `${location.pathname}${location.search}${location.hash}` }}
          >
            Review request <ArrowRight aria-hidden />
          </Link>
        </Button>
      )}
      {box}
      <Link
        to={paths.task(request.id)}
        className="inline-flex min-h-11 items-center gap-1 self-start text-meta text-ink-3 underline-offset-3 hover:underline sm:min-h-8"
      >
        Request {request.id} <ChevronRight size={13} aria-hidden />
      </Link>
    </section>
  );
}
