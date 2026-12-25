import { useCallback, useEffect, useId, useMemo, useRef, useState, type Ref } from 'react';
import { Check, ChevronLeft, ChevronRight, Inbox, SendHorizontal } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { TaskChoiceKey } from '../api/types';
import { PageSkeleton, ReadBanner, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { choiceForKey } from '../components/ui/choice';
import { EmptyState } from '../components/ui/empty-state';
import { Textarea } from '../components/ui/field';
import { Kbd } from '../components/ui/kbd';
import { BarSpacer, TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import { useBoard } from '../hooks/useBoard';
import { useNow } from '../hooks/useNow';
import {
  operationAvailable,
  useAnswerHides,
  useCapabilities,
  useDecisionImpact,
  useInboxAnswer,
  useTask,
  useTaskAreas,
  verbReason,
} from '../hooks/useTasks';
import { boardFiltersOf } from '../lib/board-read';
import { ageMs, formatAge, formatInt } from '../lib/format';
import { takesOwnKeys } from '../lib/symbols';
import { sorted, sortOf } from '../lib/task-sort';
import { actorLabel, askVerb, isGate, type BoardTask, type InboxAsk } from '../lib/task-model';
import { areaFilter, setAreaFilter, usePaths } from '../lib/paths';
import { RequestImpactSummary, requestQuestion } from './tasks/ask-queue';
import { AutoMergeNote, PerformedButton, PerformedForm } from './tasks/ask-actions';
import { requestImpact, taskDependents } from './tasks/request-summary';
import { cardOptions, DecisionAnswer } from './tasks/decision-card';
import { DecisionImpact } from './tasks/decision-impact';
import { StepList } from './tasks/step-list';
import { MarkdownText } from './tasks/task-markdown';
import { ReviewLaterMenu } from './tasks/review-later';
import { useHomeName, usePageTitle } from '../lib/page-title';

const UNAVAILABLE = 'This sign-in cannot answer it.';

/** What a card asks of you, in the words its head shows. */
const ASK_WORDS: Readonly<Record<InboxAsk, string>> = {
  approve: 'Your approval',
  answer: 'Your answer',
  choose: 'Your choice',
  do: 'Your steps',
  done: 'Your task',
};

function returnPath(state: unknown, board: string): string {
  const path = typeof state === 'object' && state !== null ? (state as { returnTo?: unknown }).returnTo : undefined;
  return typeof path === 'string' && path.startsWith('/') && !path.startsWith('//') ? path : board;
}

/**
 * Focus, `<base>/focus`: the tasks waiting for you one at a time, in the inbox's
 * list's order. A pick, an approval or an answer goes through the same answer
 * as the board's, with the same Undo; Not now passes over a decision without
 * answering it, and Later sets it aside in your own list until a time you pick. `?area=` narrows to one Area and
 * `?task=` opens the request it names. Once a request is on screen, a read that fails leaves it there, with what is
 * typed in it.
 */
export function FocusRoute() {
  const now = useNow();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  // A set-aside resolves after its press, by when the person may have moved to another request or page: the
  // location shown now, or null once Focus is gone.
  const shownAt = useRef<string | null>(location.key);
  useEffect(() => {
    shownAt.current = location.key;
    return () => {
      shownAt.current = null;
    };
  }, [location.key]);
  const paths = usePaths();
  const homeName = useHomeName();
  const scope = areaFilter(params);
  const areas = useTaskAreas();
  const area = areas.data?.find((entry) => entry.key === scope || entry.areaId === scope)?.key ?? scope;
  const queueParams = new URLSearchParams(params);
  queueParams.delete('task');
  queueParams.set('view', 'waiting');
  setAreaFilter(queueParams, area);
  const origin = returnPath(location.state, '');
  const leave = origin || `${paths.board}?${queueParams}`;
  const backLabel =
    origin === paths.home
      ? `Back to ${homeName}`
      : origin === '' || origin === paths.waiting
        ? 'Back to queue'
        : origin.startsWith(`${paths.board}/`)
          ? 'Back to task'
          : 'Back';
  const start = params.get('task');
  const filters = boardFiltersOf(params, area);
  const board = useBoard(filters, { keepLast: true });
  const tasksById = useMemo(() => new Map(board.allTasks.map((task) => [task.id, task])), [board.allTasks]);
  const hides = useAnswerHides();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const requestHeading = useCallback(
    (heading: HTMLHeadingElement | null) => {
      if (start !== null) heading?.focus();
    },
    [start],
  );
  const [handled, setHandled] = useState<
    ReadonlyMap<
      string,
      { previous: string | null; next: string | null; confirmed: BoardTask | null; confirmedAt: number }
    >
  >(() => new Map());

  const fetchedAt = (task: BoardTask) => board.projects.find((row) => row.key === task.project)?.fetchedAt ?? null;
  // While reads fail, the page keeps an earlier one, which can still list a request answered since.
  const answeredSince = (task: BoardTask) => {
    const answer = handled.get(task.id);
    return answer?.confirmed != null && (fetchedAt(task) ?? 0) < answer.confirmedAt;
  };
  const queue = sorted(
    board.inbox.filter((task) => !hides(task.id, fetchedAt(task)) && !answeredSince(task)),
    sortOf(params),
  );
  const pending = queue.filter((task) => !skipped.has(task.id));
  const at = start === null ? 0 : pending.findIndex((task) => task.id === start);
  const current = pending[at] ?? null;
  const previous = at > 0 ? pending[at - 1] : undefined;
  const next = at >= 0 ? pending[at + 1] : undefined;
  function savedNeighbor(direction: 'previous' | 'next') {
    if (start === null) return;
    const visited = new Set([start]);
    let id = handled.get(start)?.[direction];
    // A saved neighbor can itself have an answer, with a neighbor farther along the queue.
    while (id && !visited.has(id)) {
      const task = pending.find((entry) => entry.id === id);
      if (task) return task;
      visited.add(id);
      id = handled.get(id)?.[direction];
    }
  }
  const previousRequest = at < 0 ? savedNeighbor('previous') : previous;
  const nextRequest = at < 0 ? savedNeighbor('next') : next;
  const direct = start !== null;
  const returnIds = direct ? [start, nextRequest?.id, previousRequest?.id].filter(Boolean) : [];
  const backState = { queueReturnIds: returnIds };
  // Passed with Not now and still waiting: the sitting is not over, only paused.
  const passed = queue.length - pending.length;
  usePageTitle(current ? requestQuestion(current) : 'Waiting for you', current ? 'Waiting for you' : undefined);
  const shownIds = new Set(queue.map((task) => task.id));
  // Answered here and gone from the list while its Undo runs: still one of this sitting's decisions.
  const gone = [...handled.keys()].filter((id) => !shownIds.has(id)).length;
  const total = queue.length + gone;
  const position = Math.min(total, passed + gone + 1);
  const areaRead = board.projects.find((row) => row.key === current?.project);
  const detail = useTask(current?.id ?? '', current?.project ?? null);
  const project = detail.data?.planning?.project;
  const parentTitle = current?.parent ? areaRead?.epicNames.get(current.parent) : undefined;
  const parent =
    detail.data?.parent ??
    (current?.parent && parentTitle ? { id: current.parent, title: parentTitle } : detail.data?.planning?.rootEpic);
  const context =
    current && project
      ? { name: project.title, href: paths.boundedProject(current.project, project.id) }
      : parent
        ? { name: parent.title, href: paths.task(parent.id) }
        : null;

  function reviewLink(task: BoardTask) {
    const search = new URLSearchParams(params);
    search.set('task', task.id);
    return { pathname: paths.focus, search: `?${search}` };
  }

  const handledDirectly = start !== null && handled.has(start);
  const confirmed = direct
    ? handled.get(start)?.confirmed
    : [...handled.values()].findLast((row) => row.confirmed)?.confirmed;

  const failure = board.readFailure ?? board.searchFailure ?? board.refreshFailure;
  const reading = board.loading || board.searching;
  // A first read that fails has nothing to keep. After that, the request on screen can hold a typed answer.
  const [opened, setOpened] = useState(false);
  if (!opened && !reading && failure === null && current !== null) setOpened(true);
  const stopped = opened && current !== null ? null : (board.readFailure ?? board.searchFailure);

  let body;
  if (stopped !== null) {
    body = (
      <ReadFailed
        title={board.readFailure !== null ? "Couldn't load your Areas" : "Couldn't search this queue"}
        error={stopped}
        retrying={board.fetching}
        onRetry={() => void board.refetch()}
      />
    );
  } else if (reading || (direct && current === null && board.pending.length > 0)) {
    body = <PageSkeleton shape="page" />;
  } else if (direct && current === null) {
    body = handledDirectly ? null : (
      <EmptyState
        icon={<Inbox />}
        title={
          board.complete && failure === null ? 'This request is no longer waiting' : 'This request could not be loaded'
        }
        action={
          <Button asChild>
            <Link to={paths.task(start)}>Open task</Link>
          </Button>
        }
      />
    );
  } else if (current === null) {
    body = (
      <div data-focus-done="">
        <EmptyState
          icon={<Inbox />}
          title={
            passed > 0
              ? `${formatInt(passed)} ${passed === 1 ? 'task' : 'tasks'} skipped`
              : board.complete && failure === null
                ? filters.q ||
                  filters.label ||
                  filters.assignee !== 'all' ||
                  filters.priority !== 'all' ||
                  filters.status !== 'all' ||
                  Object.keys(filters.fields).length
                  ? 'No more requests match these filters'
                  : 'Nothing is waiting for you'
                : 'Nothing waiting in the Areas that could be read'
          }
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              {passed > 0 ? (
                <Button type="button" onClick={() => setSkipped(new Set())} data-focus-again="">
                  Start over
                </Button>
              ) : null}
              <Button variant="primary" asChild>
                <Link to={leave} state={backState}>
                  {backLabel}
                </Link>
              </Button>
            </div>
          }
        />
      </div>
    );
  } else {
    const remember = (confirmed: BoardTask | null) => {
      setHandled((before) => {
        const history = new Map(before);
        // The queue shows the most recent confirmation, including after an undo and resend.
        if (confirmed) history.delete(current.id);
        return history.set(current.id, {
          previous: previous?.id ?? null,
          next: next?.id ?? null,
          confirmed,
          confirmedAt: Date.now(),
        });
      });
    };
    body = (
      <FocusDecision
        key={`${current.id}:${current.proposalVersion ?? ''}`}
        task={current}
        headingRef={requestHeading}
        areaName={areaRead?.name ?? current.project}
        context={context}
        linkedImpact={requestImpact(
          current,
          taskDependents(detail.data?.task ?? current, areaRead?.tasks ?? []),
          tasksById,
          board.statuses,
        )}
        writable={areaRead?.ok === true}
        nowMs={now}
        onSkip={() => {
          if (direct) void navigate(leave, { replace: true, state: backState });
          else setSkipped((ids) => new Set([...ids, current.id]));
        }}
        onLater={() => {
          // In the queue the next read moves it to Later, so it is not counted among the skipped.
          // Only from the request it was set aside on, still shown.
          if (direct && shownAt.current === location.key) void navigate(leave, { replace: true, state: backState });
        }}
        onSent={() => remember(null)}
        onConfirmed={() => remember(current)}
      />
    );
  }

  return (
    <>
      <TopBar title="Waiting for you">
        {!direct && total > 0 ? (
          <span className="nums text-label font-medium text-ink-3" data-focus-position={`${position}/${total}`}>
            {formatInt(position)} of {formatInt(total)}
          </span>
        ) : null}
        <BarSpacer />
        <Button variant="ghost" asChild>
          <Link to={leave} state={backState}>
            <ChevronLeft aria-hidden />
            {backLabel}
          </Link>
        </Button>
      </TopBar>
      {failure !== null && stopped === null ? (
        <div className="sticky top-0 z-20">
          <ReadBanner
            title="Couldn't refresh this page"
            error={failure}
            retrying={board.fetching}
            onRetry={() => void board.refetch()}
            data-focus-refresh-failed=""
          />
        </div>
      ) : null}
      <div className="mx-auto flex w-full max-w-[960px] gap-5 px-4 py-6 sm:px-6 lg:py-10" data-tasks-focus="">
        <div className="mx-auto flex w-full min-w-0 max-w-[640px] flex-col gap-4">
          {confirmed ? <ConfirmedImpact key={confirmed.id} task={confirmed} /> : null}
          {handledDirectly && current === null && !confirmed ? (
            <p className="m-0 rounded-lg border border-border bg-background px-4 py-3 text-sm text-ink-2" role="status">
              Answer pending
            </p>
          ) : null}
          {body}
          {(previousRequest || nextRequest) && (
            <nav aria-label="Review requests" className="grid grid-cols-2 gap-3">
              {[previousRequest, nextRequest].map((task, index) => {
                if (!task) return <span key={index} />;
                const label = index === 0 ? 'Previous request' : 'Next request';
                const Icon = index === 0 ? ChevronLeft : ChevronRight;
                return (
                  <Link
                    key={index}
                    to={reviewLink(task)}
                    state={location.state}
                    aria-label={`${label}: ${requestQuestion(task)}`}
                    className="flex min-h-11 min-w-0 items-start gap-1.5 rounded-lg border border-border px-2.5 py-2 text-label text-ink no-underline hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
                  >
                    <Icon size={15} aria-hidden className="mt-0.5 shrink-0 text-ink-3" />
                    <span className="min-w-0 [overflow-wrap:anywhere]">
                      <span className="block text-meta text-ink-3">{label}</span>
                      {requestQuestion(task)}
                    </span>
                  </Link>
                );
              })}
            </nav>
          )}
        </div>
      </div>
    </>
  );
}

/**
 * One decision on a card: whose turn it is and how long it has waited, the
 * title, the text, then its answer: options with their keys, the steps to
 * tick, Approve beside Did it myself under the pull request whose auto-merge
 * Approve turns on, or a box for words, beside Not now.
 * Letters pick an option, Enter sends a picked option, and → passes it over.
 */
function FocusDecision({
  task,
  headingRef,
  areaName,
  context,
  linkedImpact,
  writable,
  nowMs,
  onSkip,
  onLater,
  onSent,
  onConfirmed,
}: {
  task: BoardTask;
  headingRef: Ref<HTMLHeadingElement>;
  areaName: string;
  context: { name: string; href: string } | null;
  linkedImpact: ReturnType<typeof requestImpact>;
  writable: boolean;
  nowMs: number;
  onSkip: () => void;
  /** After the person set it aside for later. */
  onLater: () => void;
  onSent: () => void;
  onConfirmed: () => void;
}) {
  const capabilities = useCapabilities(task.project);
  const answer = useInboxAnswer();
  const paths = usePaths();
  const [option, setOption] = useState<TaskChoiceKey | null>(null);
  const [note, setNote] = useState('');
  const [text, setText] = useState('');
  const [performing, setPerforming] = useState(false);
  const ask = askVerb(task);
  const choices = ask === 'choose' ? (task.choices ?? null) : null;
  const steps = ask === 'do' ? (task.steps ?? null) : null;
  const gated = ask === 'approve' ? (task.pullRequest ?? null) : null;
  const mergeId = useId();
  const descriptionId = useId();
  const hasDescription = task.description.trim() !== '';
  const operation = choices
    ? 'choose'
    : steps
      ? 'step'
      : isGate(task)
        ? 'resolve'
        : ask === 'done'
          ? 'accept'
          : 'respond';
  const allowed = writable && operationAvailable(capabilities, operation);
  const canReadImpact =
    capabilities.decisionImpact === true && task.issueType === 'decision' && (ask === 'choose' || ask === 'answer');
  const impact = useDecisionImpact(task, canReadImpact);
  const reason =
    verbReason(capabilities, allowed, UNAVAILABLE) ?? (impact.isLoading ? 'Loading affected tasks.' : null);
  const performedReason = verbReason(
    capabilities,
    writable && operationAvailable(capabilities, 'performed'),
    UNAVAILABLE,
  );
  const waited = ageMs(nowMs, task.createdAt ?? task.updatedAt);
  const scope = {
    id: task.id,
    title: task.title,
    project: task.project,
    proposalVersion: task.proposalVersion ?? null,
  };

  function choose(key: TaskChoiceKey) {
    if (choices === null || reason !== null) return;
    const picked = choices.options.find((entry) => entry.key === key);
    if (!picked) return;
    const said = note.trim();
    answer(
      { kind: 'choose', ...scope, option: key, label: picked.label, ...(said === '' ? {} : { note: said }) },
      onConfirmed,
    );
    onSent();
  }
  function approve() {
    if (reason !== null) return;
    answer({ kind: 'approve', ...scope }, onConfirmed);
    onSent();
  }
  function send() {
    const words = text.trim();
    if (words === '' || reason !== null) return;
    answer({ kind: 'answer', ...scope, text: words }, onConfirmed);
    onSent();
  }

  // The latest handlers, for the one listener the page keeps.
  const keys = useRef({ choose, onSkip, ask, option, options: choices ? cardOptions(choices) : [] });
  keys.current = { choose, onSkip, ask, option, options: choices ? cardOptions(choices) : [] };
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || takesOwnKeys(event.target))
        return;
      const live = keys.current;
      if (event.key === 'ArrowRight') {
        event.preventDefault();
        live.onSkip();
        return;
      }
      // Approval always requires activating its own control.
      if (
        event.key === 'Enter' &&
        !(event.target instanceof HTMLButtonElement || event.target instanceof HTMLAnchorElement)
      ) {
        if (live.ask === 'choose' && live.option !== null) {
          event.preventDefault();
          live.choose(live.option);
        }
        return;
      }
      const key = choiceForKey(event.key, live.options);
      if (key !== null) {
        event.preventDefault();
        setOption(key);
      }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Later sets it aside in your own list until a time; Not now only passes over it in this sitting.
  const notNow = (
    <>
      <ReviewLaterMenu task={task} onSet={onLater} />
      <Button type="button" variant="ghost" onClick={onSkip} aria-keyshortcuts="ArrowRight" data-focus-skip="">
        Not now <Kbd>→</Kbd>
      </Button>
    </>
  );

  return (
    <>
      <section
        className="flex flex-col rounded-xl bg-background px-5.5 pt-5.5 pb-4.5 shadow-pop max-sm:px-4"
        data-focus-decision={task.id}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-label text-ink-3">
          <Link to={paths.area(task.project)} className="text-ink-2 no-underline hover:underline">
            {areaName}
          </Link>
          {context ? (
            <>
              <span aria-hidden>/</span>
              <Link to={context.href} className="text-ink-2 no-underline hover:underline">
                {context.name}
              </Link>
            </>
          ) : null}
        </div>
        <div className="nums mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-meta text-ink-3">
          <StatusMark status="waiting" label={null} />
          <b className="font-semibold text-wait-text">{ASK_WORDS[ask]}</b>
          <span>{task.id}</span>
          {waited !== null ? <span className="ms-auto">{formatAge(waited)}</span> : null}
        </div>
        <h1
          ref={headingRef}
          tabIndex={-1}
          className="m-0 mt-2.5 text-task-title text-ink [overflow-wrap:anywhere] focus:outline-none"
        >
          <Link to={paths.task(task.id)} className="text-ink no-underline underline-offset-3 hover:underline">
            {requestQuestion(task)}
          </Link>
        </h1>
        {hasDescription ? (
          <div id={descriptionId} className="mt-1.5 text-ink-2">
            <MarkdownText source={task.description} />
          </div>
        ) : null}
        {task.filedBy ? (
          <p className="m-0 mt-2 text-meta text-ink-3">Requested by {actorLabel(task.filedBy, task.actors)}</p>
        ) : null}
        {!canReadImpact && linkedImpact ? (
          <div className="mt-3 border-t border-border pt-3">
            <RequestImpactSummary impact={linkedImpact} link />
          </div>
        ) : null}
        {reason && !impact.isLoading ? <p className="m-0 mt-3 text-sm text-ink-3">{reason}</p> : null}
        <div className="mt-4">
          {choices ? (
            <div className="flex flex-col gap-3" data-focus-options="">
              <DecisionAnswer
                choices={choices}
                value={option}
                onChange={setOption}
                note={note}
                onNote={setNote}
                onAnswer={choose}
                disabledReason={reason}
                beforeActions={<DecisionImpact impact={impact} answered={false} />}
                footer={notNow}
              />
            </div>
          ) : steps ? (
            <div className="flex flex-col gap-4" data-focus-steps="">
              <StepList
                id={task.id}
                project={task.project}
                steps={steps}
                proposalVersion={task.proposalVersion ?? null}
                open
                disabledReason={reason}
                nowMs={nowMs}
              />
              <div className="flex items-center justify-end gap-2">{notNow}</div>
            </div>
          ) : ask === 'approve' ? (
            <div className="flex flex-col gap-3">
              {performing ? (
                <PerformedForm
                  id={task.id}
                  onSend={(note) => {
                    answer({ kind: 'performed', ...scope, ...(note === undefined ? {} : { note }) }, onConfirmed);
                    onSent();
                  }}
                  onCancel={() => setPerforming(false)}
                />
              ) : null}
              {gated ? <AutoMergeNote pullRequest={gated} id={mergeId} /> : null}
              <div className="flex flex-wrap items-center justify-end gap-2">
                {notNow}
                {writable && capabilities.operations?.includes('decline') === true ? (
                  <Button
                    type="button"
                    onClick={() => {
                      answer({ kind: 'decline', ...scope }, onConfirmed);
                      onSent();
                    }}
                  >
                    Decline
                  </Button>
                ) : null}
                <PerformedButton
                  open={performing}
                  onToggle={() => setPerforming((open) => !open)}
                  disabledReason={performedReason}
                />
                <Button
                  variant="primary"
                  type="button"
                  disabled={reason !== null}
                  title={reason ?? undefined}
                  aria-describedby={
                    [hasDescription ? descriptionId : '', gated ? mergeId : ''].filter(Boolean).join(' ') || undefined
                  }
                  onClick={approve}
                  data-focus-approve=""
                >
                  <Check aria-hidden strokeWidth={2} />
                  Approve
                </Button>
              </div>
            </div>
          ) : ask === 'done' ? (
            <div className="flex items-center justify-end gap-2">
              {notNow}
              <Button variant="primary" asChild>
                <Link to={paths.task(task.id)}>Review task</Link>
              </Button>
            </div>
          ) : (
            <form
              className="flex flex-col gap-3"
              data-focus-answer=""
              onSubmit={(event) => {
                event.preventDefault();
                send();
              }}
            >
              <DecisionImpact impact={impact} answered={false} />
              <Textarea
                rows={3}
                aria-label={`Your answer to ${task.id}`}
                value={text}
                disabled={reason !== null}
                onChange={(event) => setText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  send();
                }}
              />
              <div className="flex flex-wrap items-center justify-end gap-2">
                {notNow}
                <Button
                  variant="primary"
                  type="submit"
                  disabled={text.trim() === '' || reason !== null}
                  title={reason ?? undefined}
                >
                  <SendHorizontal aria-hidden />
                  Save answer <Kbd>↵</Kbd>
                </Button>
              </div>
            </form>
          )}
        </div>
      </section>
    </>
  );
}

/** Only a confirmed write reaches this read. The server reports the work's actual readiness. */
function ConfirmedImpact({ task }: { task: BoardTask }) {
  const capabilities = useCapabilities(task.project);
  const ask = askVerb(task);
  const impact = useDecisionImpact(
    task,
    capabilities.decisionImpact === true && task.issueType === 'decision' && (ask === 'choose' || ask === 'answer'),
    true,
  );
  return <DecisionImpact impact={impact} answered={true} task={task} />;
}

export default FocusRoute;
