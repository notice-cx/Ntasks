import { ArrowRight, ChevronRight, Clock3 } from 'lucide-react';
import { useCallback, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import type { LiveTask, TaskActor } from '../../api/types';
import { Button } from '../../components/ui/button';
import { StatusMark } from '../../components/ui/symbols';
import { usePaths } from '../../lib/paths';
import { isBlockingLink, inboxAsk, actorLabel, waitingOn } from '../../lib/task-model';
import { AutoMergeNote } from './ask-actions';
import { queueReturnIds, taskDependents } from './request-summary';

export function TaskBlockers({
  task,
  siblings,
  statuses,
  actors,
  linksId,
  onShowLinks,
}: {
  task: LiveTask;
  siblings: readonly LiveTask[];
  statuses: ReadonlyMap<string, string>;
  actors: readonly TaskActor[] | undefined;
  linksId: string;
  onShowLinks: () => void;
}) {
  const paths = usePaths();
  const location = useLocation();
  const returnTo = `${location.pathname}${location.search}${location.hash}`;
  const [reviewedId] = queueReturnIds(location.state);
  const resumeReview = useCallback((element: HTMLAnchorElement | null) => {
    element?.focus();
  }, []);
  const board = new Map(siblings.map((row) => [row.id, row]));
  const waits = new Set(waitingOn(task, statuses));
  // A request that is part of the task shows above as TaskRequests, so it is not listed again here.
  const parts = new Set((task.requests ?? []).map((request) => request.id));
  const blockers = task.dependencies
    .filter((edge) => waits.has(edge.id) && !parts.has(edge.id))
    .map((edge) => {
      const related = board.get(edge.id);
      return { edge, related, ask: related && inboxAsk(related) };
    })
    .sort((left, right) => Number(right.ask === 'approve') - Number(left.ask === 'approve'));
  const held = taskDependents(task, siblings).filter((edge) => {
    const status = statuses.get(edge.id) ?? edge.status;
    return isBlockingLink(edge.type) && status !== null && status !== 'closed';
  });
  if (blockers.length === 0) return null;

  return (
    <div className="flex flex-col gap-5">
      <section aria-label="What holds this up" className="rounded-xl border border-border bg-surface px-4">
        <ul className="m-0 list-none divide-y divide-border p-0">
          {blockers.slice(0, 2).map(({ edge, related, ask }) => {
            const title = related?.title ?? edge.title ?? edge.id;
            const holder = related?.assignee && actorLabel(related.assignee, actors);
            const approval = ask === 'approve';
            const next = related?.work?.next?.trim();
            return (
              <li key={edge.id} className="flex min-w-0 flex-col gap-1 py-3.5" data-task-blocker={edge.id}>
                <div className="flex items-center gap-2 text-label text-ink-2">
                  {approval ? (
                    <>
                      <StatusMark status="waiting" label={null} />
                      <span className="font-medium text-wait-text">Your approval</span>
                    </>
                  ) : (
                    <>
                      <Clock3 size={15} aria-hidden className="shrink-0" />
                      <span>{holder ? `Waiting on ${holder}` : 'Dependency'}</span>
                    </>
                  )}
                </div>
                <p className="m-0 text-sm font-semibold text-ink [overflow-wrap:anywhere]">{title}</p>
                {approval ? (
                  <>
                    {related?.pullRequest ? <AutoMergeNote pullRequest={related.pullRequest} /> : null}
                    <Button asChild variant="primary" className="mt-1.5 min-h-11 w-full sm:min-h-9 sm:w-fit">
                      <Link
                        to={`${paths.focus}?${new URLSearchParams({ task: edge.id })}`}
                        state={{ returnTo }}
                        ref={reviewedId === edge.id ? resumeReview : undefined}
                      >
                        Review request <ArrowRight aria-hidden />
                      </Link>
                    </Button>
                  </>
                ) : (
                  <>
                    {next ? (
                      <p className="m-0 line-clamp-2 text-label text-ink-2 [overflow-wrap:anywhere]">{next}</p>
                    ) : null}
                    <Link
                      to={paths.task(edge.id)}
                      className="inline-flex min-h-11 sm:min-h-8 items-center gap-1.5 self-start text-label text-accent-text underline-offset-3 hover:underline"
                    >
                      Open task <ChevronRight size={14} aria-hidden />
                    </Link>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        {blockers.length > 2 ? (
          <AllLinks id={linksId} onShow={onShowLinks}>
            See all {blockers.length} dependencies
          </AllLinks>
        ) : null}
      </section>
      {held.length > 0 ? (
        <section aria-labelledby={`${linksId}-held`}>
          <h2 id={`${linksId}-held`} className="m-0 text-sm font-semibold text-ink">
            What this holds up
          </h2>
          <ul className="m-0 list-none p-0">
            {held.slice(0, 2).map((edge) => (
              <li key={edge.id}>
                <Link
                  to={paths.task(edge.id)}
                  className="flex min-h-11 items-center gap-2 text-label text-ink-2 underline-offset-3 hover:underline"
                >
                  <StatusMark status="blocked" label={null} />
                  <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {board.get(edge.id)?.title ?? edge.title ?? edge.id}
                  </span>
                  <ChevronRight size={14} aria-hidden className="shrink-0 text-ink-3" />
                </Link>
              </li>
            ))}
          </ul>
          {held.length > 2 ? (
            <AllLinks id={linksId} onShow={onShowLinks}>
              See all {held.length} affected tasks
            </AllLinks>
          ) : null}
        </section>
      ) : null}
    </div>
  );
}

function AllLinks({ id, onShow, children }: { id: string; onShow: () => void; children: ReactNode }) {
  return (
    <a
      href={`#${id}`}
      onClick={onShow}
      className="flex min-h-11 items-center text-label text-accent-text underline-offset-3 hover:underline"
    >
      {children}
    </a>
  );
}
