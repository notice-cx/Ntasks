import { useEffect, useId, useRef, useState } from 'react';
import { Check, ChevronLeft, Inbox, SendHorizontal } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import type { TaskChoiceKey } from '../api/types';
import { PageSkeleton, ReadFailed } from '../components/surface';
import { Button } from '../components/ui/button';
import { choiceForKey } from '../components/ui/choice';
import { EmptyState } from '../components/ui/empty-state';
import { Textarea } from '../components/ui/field';
import { Kbd } from '../components/ui/kbd';
import { BarSpacer, TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import { useBoard } from '../hooks/useBoard';
import { useOperatorHome } from '../hooks/useOperatorHome';
import { useNow } from '../hooks/useNow';
import {
  operationAvailable,
  useAnswerHides,
  useCapabilities,
  useDecisionImpact,
  useInboxAnswer,
  useTaskAreas,
  verbReason,
} from '../hooks/useTasks';
import { boardFiltersOf } from '../lib/board-read';
import { ageMs, formatAge, formatInt } from '../lib/format';
import { takesOwnKeys } from '../lib/symbols';
import { actorLabel, askVerb, isGate, type BoardTask, type InboxAsk } from '../lib/task-model';
import { areaFilter, usePaths } from '../lib/paths';
import { AutoMergeNote, PerformedButton, PerformedForm } from './tasks/ask-actions';
import { cardOptions, DecisionAnswer } from './tasks/decision-card';
import { DecisionImpact } from './tasks/decision-impact';
import { StepList } from './tasks/step-list';
import { MarkdownText } from './tasks/task-markdown';
import { usePageTitle } from '../lib/page-title';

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
 * answering it. `?area=` narrows to one Area and `?task=` opens the request it names.
 */
export function FocusRoute() {
  const now = useNow();
  const [params] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const paths = usePaths();
  const leave = returnPath(location.state, paths.waiting);
  const backLabel = leave === paths.home ? 'Back to Home' : leave === paths.waiting ? 'Back to queue' : 'Back';
  const scope = areaFilter(params);
  const areas = useTaskAreas();
  const area = areas.data?.find((entry) => entry.key === scope || entry.areaId === scope)?.key ?? scope;
  const start = params.get('task');
  const filters = boardFiltersOf(params, area);
  const board = useBoard(filters);
  const hides = useAnswerHides();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const [handled, setHandled] = useState<ReadonlySet<string>>(() => new Set());
  const [confirmed, setConfirmed] = useState<BoardTask | null>(null);

  const fetchedAt = (task: BoardTask) => board.projects.find((row) => row.key === task.project)?.fetchedAt ?? null;
  const queue = board.inbox.filter((task) => !hides(task.id, fetchedAt(task)));
  const at = start === null ? -1 : queue.findIndex((task) => task.id === start);
  const ordered = at <= 0 ? queue : [...queue.slice(at), ...queue.slice(0, at)];
  const pending = ordered.filter((task) => !skipped.has(task.id));
  // Passed with Not now and still waiting: the sitting is not over, only paused.
  const passed = ordered.length - pending.length;
  const current = start === null ? (pending[0] ?? null) : (pending.find((task) => task.id === start) ?? null);
  const after = start === null ? (pending[1] ?? null) : null;
  usePageTitle(current?.title ?? 'Waiting for you', current ? 'Waiting for you' : undefined);
  const shownIds = new Set(queue.map((task) => task.id));
  // Answered here and gone from the list while its Undo runs: still one of this sitting's decisions.
  const gone = [...handled].filter((id) => !shownIds.has(id)).length;
  const total = queue.length + gone;
  const position = Math.min(total, ordered.length - pending.length + gone + 1);
  const areaRead = board.projects.find((row) => row.key === current?.project);
  const home = useOperatorHome({ enabled: false });
  const project = home.data?.asks.find((ask) => ask.taskId === current?.id && ask.areaKey === current.project)?.project;
  const parent = current?.parent ? areaRead?.epicNames.get(current.parent) : undefined;
  const context =
    current && project
      ? { name: project.title, href: paths.boundedProject(current.project, project.id) }
      : current?.parent && parent
        ? { name: parent, href: paths.task(current.parent) }
        : null;
  const reviewRows =
    current && start !== null ? [current, ...queue.filter((task) => task.id !== current.id)].slice(0, 5) : [];
  const direct = start !== null;
  const handledDirectly = start !== null && handled.has(start);

  let body;
  if (board.readFailure !== null) {
    body = (
      <ReadFailed
        title="Couldn't load your Areas"
        error={board.readFailure}
        retrying={board.fetching}
        onRetry={() => void board.refetch()}
      />
    );
  } else if (board.searchFailure) {
    body = (
      <ReadFailed
        title="Couldn't search this queue"
        error={board.searchFailure}
        retrying={board.fetching}
        onRetry={() => void board.refetch()}
      />
    );
  } else if (board.loading || board.searching || (direct && current === null && board.pending.length > 0)) {
    body = <PageSkeleton shape="page" />;
  } else if (direct && current === null) {
    body = handledDirectly ? null : (
      <EmptyState
        icon={<Inbox />}
        title={board.complete ? 'This request is no longer waiting' : 'This request could not be loaded'}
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
              : board.complete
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
                <Link to={leave}>{backLabel}</Link>
              </Button>
            </div>
          }
        />
      </div>
    );
  } else {
    body = (
      <FocusDecision
        key={`${current.id}:${current.proposalVersion ?? ''}`}
        task={current}
        areaName={areaRead?.name ?? current.project}
        context={context}
        after={after}
        writable={areaRead?.ok === true}
        nowMs={now}
        onSkip={() => {
          if (direct) void navigate(leave, { replace: true });
          else setSkipped((ids) => new Set([...ids, current.id]));
        }}
        onSent={() => setHandled((ids) => new Set([...ids, current.id]))}
        onConfirmed={() => setConfirmed(current)}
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
          <Link to={leave}>
            <ChevronLeft aria-hidden />
            {backLabel}
          </Link>
        </Button>
      </TopBar>
      <div className="mx-auto flex w-full max-w-[960px] gap-5 px-4 py-6 sm:px-6 lg:py-10" data-tasks-focus="">
        {reviewRows.length > 1 ? (
          <nav aria-label="Other requests" className="hidden w-52 shrink-0 self-start lg:block">
            <ul className="m-0 list-none p-0">
              {reviewRows.map((task) => {
                const nextParams = new URLSearchParams(params);
                nextParams.set('task', task.id);
                return (
                  <li key={task.id}>
                    <Link
                      to={{ pathname: paths.focus, search: `?${nextParams}` }}
                      state={location.state}
                      aria-current={task.id === start ? 'page' : undefined}
                      className="block rounded-md px-2.5 py-2 text-sm text-ink-2 no-underline hover:bg-hover aria-[current=page]:bg-hover aria-[current=page]:font-medium aria-[current=page]:text-ink [overflow-wrap:anywhere]"
                    >
                      {task.title}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </nav>
        ) : null}
        <div className="mx-auto flex w-full min-w-0 max-w-[640px] flex-col gap-4">
          {confirmed && (!direct || confirmed.id === start) ? (
            <ConfirmedImpact key={confirmed.id} task={confirmed} />
          ) : null}
          {handledDirectly && current === null && confirmed?.id !== start ? (
            <p className="m-0 rounded-lg border border-border bg-background px-4 py-3 text-sm text-ink-2" role="status">
              Answer pending
            </p>
          ) : null}
          {body}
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
  areaName,
  context,
  after,
  writable,
  nowMs,
  onSkip,
  onSent,
  onConfirmed,
}: {
  task: BoardTask;
  areaName: string;
  context: { name: string; href: string } | null;
  after: BoardTask | null;
  writable: boolean;
  nowMs: number;
  onSkip: () => void;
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

  const notNow = (
    <Button type="button" variant="ghost" onClick={onSkip} aria-keyshortcuts="ArrowRight" data-focus-skip="">
      Not now <Kbd>→</Kbd>
    </Button>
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
        <h1 className="m-0 mt-2.5 text-heading text-ink [overflow-wrap:anywhere]">
          <Link to={paths.task(task.id)} className="text-ink no-underline underline-offset-3 hover:underline">
            {task.title}
          </Link>
        </h1>
        {task.description.trim() ? (
          <MarkdownText source={task.description} className="mt-1.5 text-sm text-ink-2" />
        ) : null}
        {task.filedBy ? (
          <p className="m-0 mt-2 text-meta text-ink-3">Requested by {actorLabel(task.filedBy, task.actors)}</p>
        ) : null}
        {reason && !impact.isLoading ? <p className="m-0 mt-3 text-sm text-ink-3">{reason}</p> : null}
        <div className="mt-4">
          {choices ? (
            <div className="flex flex-col gap-3" data-focus-options="">
              {choices.question !== task.title ? (
                <p className="m-0 text-sm font-medium text-ink [overflow-wrap:anywhere]">{choices.question}</p>
              ) : null}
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
                  aria-describedby={gated ? mergeId : undefined}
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
              <div className="flex items-center justify-end gap-2">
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
      {after ? (
        <p className="m-0 flex min-w-0 items-center gap-2 px-1 text-label text-ink-3" data-focus-after="">
          <span className="shrink-0 font-medium">Next</span>
          <Link to={paths.task(after.id)} className="min-w-0 truncate text-ink-2 no-underline hover:text-ink">
            {after.title}
          </Link>
        </p>
      ) : null}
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
