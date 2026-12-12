import { ChevronRight, Target } from 'lucide-react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Button } from '../../components/ui/button';
import { Kbd } from '../../components/ui/kbd';
import { GroupHeader } from '../../components/ui/row';
import { StatusMark } from '../../components/ui/symbols';
import { actorLabel, askVerb, type BoardTask, type InboxAsk } from '../../lib/task-model';
import { WaitingRow, type RowContext } from './task-row';
import { usePaths } from '../../lib/paths';

const ASK_LABELS: Readonly<Record<InboxAsk, string>> = {
  approve: 'Approval',
  answer: 'Question',
  choose: 'Decision',
  do: 'Steps to complete',
  done: 'Task to complete',
};

export function requestQuestion(task: BoardTask): string {
  return (askVerb(task) === 'choose' && task.choices?.question.trim()) || task.title;
}

export function queueReturnIds(state: unknown): readonly string[] {
  const ids =
    typeof state === 'object' && state !== null ? (state as { queueReturnIds?: unknown }).queueReturnIds : null;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : [];
}

/**
 * The first group of the board: the tasks waiting for you, most urgent first,
 * each answered on its row. Its heading carries the way into Focus, where
 * they come one at a time.
 */
export function WaitingGroup({
  asks,
  count,
  contextOf,
  writable,
  more,
  reviewOnly = false,
  areaNameOf,
  areaScope,
}: {
  asks: readonly BoardTask[];
  /** How many wait, which can be more than the rows shown. */
  count: number;
  contextOf: (task: BoardTask) => RowContext;
  /** The project's read answered, so its rows can be answered. */
  writable: (task: BoardTask) => boolean;
  /** What ends the group when it has more rows than it shows. */
  more?: ReactNode;
  reviewOnly?: boolean;
  areaNameOf: (task: BoardTask) => string;
  areaScope: string | null;
}) {
  const location = useLocation();
  const paths = usePaths();
  const returnTo = `${location.pathname}${location.search}${location.hash}`;
  const query = new URLSearchParams(location.search);
  query.delete('view');
  query.delete('project');
  if (areaScope) query.set('area', areaScope);
  const focus = query.size > 0 ? `${paths.focus}?${query}` : paths.focus;
  return (
    <section aria-label="Waiting for you" data-group="waiting">
      <GroupHeader
        mark={<StatusMark status="waiting" label={null} />}
        label={reviewOnly ? 'Requests' : 'Waiting for you'}
        count={count}
        tone="wait"
        end={
          reviewOnly ? undefined : (
            <Button asChild variant="ghost" size="sm">
              <Link to={focus} state={{ returnTo }} aria-keyshortcuts="F" data-focus-link="">
                <Target aria-hidden />
                Focus <Kbd className="max-sm:hidden">F</Kbd>
              </Link>
            </Button>
          )
        }
      />
      {reviewOnly ? (
        <ul className="m-0 list-none p-0">
          {asks.map((task) => {
            const params = new URLSearchParams(query);
            params.set('task', task.id);
            const context = contextOf(task);
            const ask = askVerb(task);
            const recommendation = ask === 'choose' ? task.choices?.options.find((option) => option.recommended) : null;
            return (
              <li key={task.id} data-inbox-row={task.id} data-task-row={task.id}>
                <Link
                  to={ask === 'done' ? paths.task(task.id) : `${paths.focus}?${params}`}
                  state={{ returnTo }}
                  className="flex min-h-16 min-w-0 items-center gap-3 border-b border-border px-5.5 py-2 text-ink no-underline hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent max-sm:px-4"
                >
                  <StatusMark status="waiting" label={null} className="shrink-0" />
                  <div className="min-w-0 flex-1">
                    <span className="block text-sm font-medium [overflow-wrap:anywhere]">{requestQuestion(task)}</span>
                    <span className="block text-meta text-ink-3">
                      {task.id} · {ASK_LABELS[ask]} · {areaNameOf(task)}
                      {task.filedBy ? ` · Requested by ${actorLabel(task.filedBy, task.actors)}` : null}
                    </span>
                    {recommendation ? (
                      <span className="mt-1 block text-meta text-ink-2 [overflow-wrap:anywhere]">
                        Recommended · {recommendation.label}
                      </span>
                    ) : null}
                  </div>
                  <span className="nums hidden text-meta text-ink-3 sm:inline" title={context.ageTitle} data-row-age="">
                    {context.age}
                  </span>
                  <ChevronRight aria-hidden className="shrink-0 text-ink-3" />
                </Link>
              </li>
            );
          })}
        </ul>
      ) : (
        asks.map((task) => <WaitingRow key={task.id} task={task} context={contextOf(task)} writable={writable(task)} />)
      )}
      {more}
    </section>
  );
}

/** An age in days as a short word: `6h`, `3d`, `5w`. */
export function ageLabel(days: number): string {
  if (days < 1) return `${Math.max(1, Math.round(days * 24))}h`;
  if (days < 14) return `${Math.round(days)}d`;
  return `${Math.round(days / 7)}w`;
}
