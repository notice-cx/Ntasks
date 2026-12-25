import { ArrowRight } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { ReadFailed } from '../../components/surface';
import type { useDecisionImpact } from '../../hooks/useTasks';
import { usePaths } from '../../lib/paths';
import { actorLabel, type BoardTask } from '../../lib/task-model';
import { cn } from '../../lib/utils';

/** Directly affected work, as reported by the server before or after an answer is saved. */
export function DecisionImpact({
  impact,
  answered = false,
  task,
}: {
  impact: ReturnType<typeof useDecisionImpact>;
  answered?: boolean;
  task?: BoardTask;
}) {
  const paths = usePaths();
  const review = answered ? impact.data?.pages[0]?.review : undefined;
  const rows = impact.data?.pages.flatMap((page) => page.tasks) ?? [];
  if (!answered && rows.length === 0 && !impact.isLoading && !impact.isError) return null;

  const groups = [
    { title: answered ? 'Ready now' : 'Ready after answering', ready: true },
    { title: 'Still waiting', ready: false },
  ] as const;
  return (
    <section
      aria-label={answered ? 'Decision result' : 'Work directly waiting on this decision'}
      aria-live={answered ? 'polite' : undefined}
      aria-busy={impact.isLoading || undefined}
      className={cn(
        'flex flex-col gap-2 rounded-lg px-3 py-2.5 text-label ring-1 ring-inset ring-border',
        answered && 'bg-background',
      )}
    >
      {task ? (
        <p className="m-0 text-ink-3">
          Answered{' '}
          <Link to={paths.task(task.id)} className="text-ink underline-offset-3 hover:underline">
            {task.title}
          </Link>
        </p>
      ) : null}
      {impact.isLoading ? (
        <p className="m-0 text-ink-3" role="status">
          Loading affected tasks…
        </p>
      ) : null}
      {groups.map((group) => {
        const tasks = rows.filter((row) => row.ready === group.ready);
        return tasks.length === 0 ? null : (
          <div key={group.title}>
            <h2 className="m-0 font-semibold text-ink">{group.title}</h2>
            <ul className="m-0 list-none p-0">
              {tasks.map((row) => (
                <li key={row.id} className="flex h-9 min-w-0 items-center gap-2">
                  {group.ready && <ArrowRight size={14} aria-hidden className="shrink-0 text-ink-3" />}
                  <span className="max-w-[35%] truncate text-meta text-ink-3">{row.id}</span>
                  <Link
                    to={paths.task(row.id)}
                    title={row.title}
                    className="min-w-0 truncate text-ink-2 no-underline underline-offset-3 hover:underline"
                  >
                    {row.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        );
      })}
      {review === null ? (
        <p className="m-0 text-ink-2">Waiting for an agent to review your answer.</p>
      ) : review ? (
        <div className="min-w-0 [overflow-wrap:anywhere]">
          <h2 className="m-0 font-semibold text-ink">
            {review.outcome === 'follow_up' ? 'Follow-up filed by' : 'Reviewed by'}{' '}
            {actorLabel(review.by, impact.data?.pages[0]?.actors)}
          </h2>
          <p className="m-0 text-ink-2">{review.reason}</p>
          {review.taskId ? (
            <Link to={paths.task(review.taskId)} className="text-accent-text hover:underline">
              View follow-up
            </Link>
          ) : null}
        </div>
      ) : null}
      {impact.isError ? (
        <ReadFailed
          title="Couldn’t load affected tasks"
          error={impact.error}
          retrying={impact.isFetching}
          onRetry={() => void (impact.isFetchNextPageError ? impact.fetchNextPage() : impact.refetch())}
          keepsPage
        />
      ) : null}
      {impact.hasNextPage && !impact.isError ? (
        <Button
          type="button"
          variant="ghost"
          className="self-start"
          disabled={impact.isFetching}
          onClick={() => void impact.fetchNextPage()}
        >
          Show more affected tasks
        </Button>
      ) : null}
    </section>
  );
}
