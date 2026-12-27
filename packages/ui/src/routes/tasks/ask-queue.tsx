import { ChevronRight, CircleHelp, ClipboardCheck, GitPullRequest, ListChecks, ListTree, Target } from 'lucide-react';
import { useId, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useMedia } from '../../hooks/useMedia';
import { Button } from '../../components/ui/button';
import { Kbd } from '../../components/ui/kbd';
import { GroupHeader } from '../../components/ui/row';
import { StatusMark } from '../../components/ui/symbols';
import { actorLabel, askVerb, stepsDone, type BoardTask, type InboxAsk } from '../../lib/task-model';
import { WaitingRow, type RowContext } from './task-row';
import { useReviewFirst } from '../../lib/decisions';
import { usePaths } from '../../lib/paths';
import { pullRequestName } from '../../lib/format';
import { indexDependents, requestAction, requestImpact } from './request-summary';

const ASK_ICONS = {
  approve: GitPullRequest,
  answer: CircleHelp,
  choose: ListTree,
  do: ListChecks,
  done: ClipboardCheck,
} satisfies Readonly<Record<InboxAsk, typeof GitPullRequest>>;

const NO_TASKS: ReadonlyMap<string, BoardTask> = new Map();

function requestConsequence(task: BoardTask, ask: InboxAsk) {
  if (ask === 'approve' && task.pullRequest)
    return `Approve turns on auto-merge for ${pullRequestName(task.pullRequest)}.`;
  if (ask === 'do' && task.steps) return `${stepsDone(task.steps)} of ${task.steps.length} steps complete`;
  if (ask === 'choose') {
    const recommendation = task.choices?.options.find((option) => option.recommended);
    return recommendation ? `Recommended · ${recommendation.label}` : null;
  }
  return null;
}

function moreLabel(count: number) {
  return count > 0 ? ` and ${count} more` : '';
}

export function RequestImpactSummary({
  impact,
  link = false,
}: {
  impact: ReturnType<typeof requestImpact>;
  link?: boolean;
}) {
  const paths = usePaths();
  if (!impact) return null;
  const renderTask = ({ id, title }: { id: string; title: string }) =>
    link ? (
      <Link to={paths.task(id)} className="text-accent-text underline-offset-3 hover:underline">
        {title}
      </Link>
    ) : (
      title
    );
  return (
    <span className="block text-meta text-ink-2 [overflow-wrap:anywhere]">
      Waiting on this request · {renderTask(impact.task)}
      {moreLabel(impact.more)}
      {impact.remaining ? (
        <span className="block">
          {impact.more > 0 ? <>Still open for {renderTask(impact.task)} · </> : 'Still open · '}
          {renderTask(impact.remaining)}
          {moreLabel(impact.remaining.more)}
        </span>
      ) : null}
    </span>
  );
}

export function requestQuestion(task: BoardTask): string {
  return (askVerb(task) === 'choose' && task.choices?.question.trim()) || task.title;
}

/**
 * The first group of the board: the tasks waiting for you, most urgent first,
 * with inline answers on wide task boards. Its heading carries the way into Focus, where
 * they come one at a time. The first approval this sign-in can answer has the
 * board's one filled button; while a box is open under a row, the box's own
 * button is the filled one. A host that asks for a review-first board gets the
 * rows a phone shows at every width, each opening its request before any
 * answer, and the way into Focus reads Review decisions.
 */
export function WaitingGroup({
  asks,
  count,
  contextOf,
  writable,
  boxOpen,
  onApprovalLeads,
  more,
  reviewOnly = false,
  areaNameOf,
  areaScope,
  tasksById = NO_TASKS,
  deploysOf,
}: {
  asks: readonly BoardTask[];
  /** How many wait, which can be more than the rows shown; undefined shows no number. */
  count: number | undefined;
  contextOf: (task: BoardTask) => RowContext;
  /** The project's read answered, so its rows can be answered. */
  writable: (task: BoardTask) => boolean;
  /** A box is open under a row of the board. */
  boxOpen: boolean;
  /** Told whether a row's Approve leads the board, before the frame that shows it. */
  onApprovalLeads: (leads: boolean) => void;
  /** What ends the group when it has more rows than it shows. */
  more?: ReactNode;
  reviewOnly?: boolean;
  areaNameOf: (task: BoardTask) => string;
  areaScope: string | null;
  tasksById?: ReadonlyMap<string, BoardTask>;
  deploysOf?: (task: BoardTask) => boolean;
}) {
  const location = useLocation();
  const paths = usePaths();
  const queueId = useId();
  const phone = useMedia('(width < 40rem)');
  const reviewFirst = useReviewFirst();
  const reviewRows = reviewOnly || phone || reviewFirst;
  const needsLegacyLinks = reviewRows && asks.some((task) => task.dependents === undefined);
  const fallback = useMemo(
    () => (needsLegacyLinks ? indexDependents(tasksById.values()) : null),
    [needsLegacyLinks, tasksById],
  );
  const lead = reviewRows ? undefined : asks.find((task) => askVerb(task) === 'approve' && writable(task));
  const leads = lead !== undefined;
  useLayoutEffect(() => {
    onApprovalLeads(leads);
    return () => onApprovalLeads(false);
  }, [leads, onApprovalLeads]);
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
            <Button asChild variant="ghost" size="sm" className="max-sm:min-h-11">
              <Link to={focus} state={{ returnTo }} aria-keyshortcuts="F" data-focus-link="">
                <Target aria-hidden />
                {reviewFirst ? 'Review decisions' : 'Focus'} <Kbd className="max-sm:hidden">F</Kbd>
              </Link>
            </Button>
          )
        }
      />
      {reviewRows ? (
        <ul className="m-0 list-none p-0">
          {asks.map((task) => {
            const params = new URLSearchParams(query);
            params.set('task', task.id);
            const context = contextOf(task);
            const ask = askVerb(task);
            const requestId = `${queueId}-${task.id}`;
            const Icon = ASK_ICONS[ask];
            const consequence = requestConsequence(task, ask);
            const impact = requestImpact(
              task,
              task.dependents ?? fallback?.get(task.id) ?? [],
              tasksById,
              context.statuses,
            );
            return (
              <li key={task.id} data-inbox-row={task.id} data-task-row={task.id}>
                <Link
                  to={ask === 'done' ? paths.task(task.id) : `${paths.focus}?${params}`}
                  state={{ returnTo }}
                  aria-labelledby={`${requestId}-action ${requestId}-title`}
                  aria-describedby={`${requestId}-area ${requestId}-context`}
                  className="flex min-h-16 min-w-0 items-center gap-3 border-b border-border px-5.5 py-2 text-ink no-underline hover:bg-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent max-sm:px-4"
                >
                  <Icon size={16} aria-hidden className="shrink-0 self-start text-wait-text" />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span id={`${requestId}-action`} className="text-label font-semibold text-wait-text">
                        {requestAction(task, ask, deploysOf?.(task) === true)}
                      </span>
                      <span id={`${requestId}-area`} className="min-w-0 truncate text-meta text-ink-3">
                        <span className="max-sm:hidden">{(task.partOfTask ?? task).id} · </span>
                        {areaNameOf(task)}
                        {task.filedBy ? (
                          <span className="max-sm:hidden"> · Requested by {actorLabel(task.filedBy, task.actors)}</span>
                        ) : null}
                        {context.ageTitle ? (
                          <span className="nums sm:hidden" title={context.ageTitle}>
                            {' '}
                            · {context.age}
                          </span>
                        ) : null}
                      </span>
                    </div>
                    <span id={`${requestId}-title`} className="block text-sm font-medium [overflow-wrap:anywhere]">
                      {requestQuestion(task)}
                    </span>
                    <div id={`${requestId}-context`}>
                      {consequence ? (
                        <span className="mt-1 block text-meta text-ink-2 [overflow-wrap:anywhere]">{consequence}</span>
                      ) : null}
                      {impact ? (
                        <div className="mt-1.5">
                          {phone && impact.remaining && !impact.more ? (
                            <span className="block text-meta text-ink-2">
                              Still open · {impact.remaining.title}
                              {moreLabel(impact.remaining.more)}
                            </span>
                          ) : (
                            <RequestImpactSummary impact={impact} />
                          )}
                        </div>
                      ) : null}
                    </div>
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
        asks.map((task) => (
          <WaitingRow
            key={task.id}
            task={task}
            context={contextOf(task)}
            writable={writable(task)}
            lead={task === lead && !boxOpen}
          />
        ))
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
