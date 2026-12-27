import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  Activity as ActivityIcon,
  Check,
  ChevronDown,
  CirclePause,
  ClipboardCheck,
  Copy,
  Ellipsis,
  FileText,
  FolderInput,
  FolderKanban,
  GitPullRequest,
  Hand,
  Link as LinkIcon,
  List,
  Pencil,
  Plus,
  Reply,
  Rocket,
  SearchX,
  Undo2,
  X,
} from 'lucide-react';
import { Link, Navigate, useLocation, useParams } from 'react-router-dom';
import { toast } from 'sonner';
import {
  changedOutstandingCriteria,
  type AcceptanceCheck,
  ACCEPTED_REASON,
  criteriaOf,
  isTaskId,
  RULE_ID,
  type TaskPlanningContext,
  type TaskResolution,
} from '@ntasks/domain';
import { CheckAction, SetChecks, WorkSummary } from './tasks/work-summary';
import { ApiError, type ShownHold } from '../api/client';
import type {
  ClosedChildrenPage,
  LiveEpic,
  LiveTaskDetail,
  LiveTask,
  ParentContext,
  TaskActor,
  TaskChoiceKey,
  TaskComment,
  TaskArea,
  Workspace,
} from '../api/types';
import { AcceptanceFields, AcceptForm, CloseDoneForm, CloseMenu } from '../components/CloseResolution';
import { TaskComposer } from '../components/TaskComposer';
import { EpicBadge } from '../components/EpicBadge';
import { DecisionImpact } from './tasks/decision-impact';
import { TaskTimeline, type TimelineEntry } from '../components/TaskTimeline';
import { TestRun } from '../components/TestRun';
import { PageSkeleton, ReadBanner, ReadFailed } from '../components/surface';
import { Badge } from '../components/ui/badge';
import { LinkedText } from '../components/ui/linked-text';
import { Button, IconButton } from '../components/ui/button';
import { OptionList } from '../components/ui/choice';
import { EmptyState } from '../components/ui/empty-state';
import { Field, FieldError, Input, Select, Textarea } from '../components/ui/field';
import { Kbd } from '../components/ui/kbd';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../components/ui/menu';
import { TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import { useNow } from '../hooks/useNow';
import { useMedia } from '../hooks/useMedia';
import { useShortcut } from '../hooks/useShortcut';
import { useAccount, useOtherTaskWorkspaces, useWorkspace } from '../hooks/useWorkspace';
import {
  fieldAvailable,
  operationAvailable,
  useAcceptTask,
  useAnswerHides,
  useBoards,
  useCapabilities,
  useClaimTask,
  useDecisionImpact,
  useDisputeTask,
  useCommentOnTask,
  useInboxAnswer,
  useMarkLive,
  usePauseTask,
  useRetryKey,
  useTask,
  useTaskAreas,
  verbReason,
} from '../hooks/useTasks';
import { copyText } from '../lib/clipboard';
import { httpUrl } from '../lib/custom-fields';
import {
  isAgentActor,
  priorityLabel,
  statusMarkFor,
  statusMarkOfStored,
  statusTint,
  STATUS_MARK_LABELS,
  type StatusTint,
} from '../lib/symbols';
import {
  actorLabel,
  choiceName,
  claimedModel,
  closeAttribution,
  closeNote,
  filedAttribution,
  inboxAsk,
  isGate,
  isBlockingLink,
  RESOLUTION_LABELS,
  type NotDone,
} from '../lib/task-model';
import { ageMs, formatAge } from '../lib/format';
import { usePaths } from '../lib/paths';
import { activityOf } from '../lib/live';
import { linkedWorkspace, linkInWorkspace, taskPrefix } from '../lib/task-path';
import { changedLines, overtaken, sameText, type ChangedLine, type TextField } from '../lib/text-edit';
import { cn } from '../lib/utils';
import { AnswerForm, AutoMergeNote, PerformedButton, PerformedForm } from './tasks/ask-actions';
import { closeOperation, declinedOnClose, useCloseAs } from './tasks/close-actions';
import { cardOptions, DecisionAnswer } from './tasks/decision-card';
import { MoveForm } from './tasks/move-form';
import { canAddToNext, canUseNext, isInNext, NextTaskAction } from './tasks/next';
import { StepList } from './tasks/step-list';
import { TaskFacts, useFieldSave } from './tasks/task-facts';
import { TaskBlockers } from './tasks/task-blockers';
import { TaskRequests } from './tasks/task-requests';
import { AnswerSummary, ChoiceSummary, ClosedSummary, DeliveryLine, TaskPath, type Actor } from './tasks/task-head';
import { ReliesOnDropped } from './tasks/relies-on-dropped';
import { PauseRequest } from './tasks/pause-request';
import { WhereItStopped } from './tasks/where-it-stopped';
import { CommentText } from './tasks/comment-text';
import {
  MarkdownText,
  projectBrief,
  TaskPrefixesProvider,
  taskListItems,
  toggleTaskListLine,
} from './tasks/task-markdown';
import { usePageTitle } from '../lib/page-title';
import { markdownPlainText } from '../lib/markdown-preview';
import { EpicTasks } from './tasks/epic-tasks';
import { taskDependents } from './tasks/request-summary';

const UNAVAILABLE = 'This sign-in cannot do this.';

/** A link to a task that ends in this opens the page at the options or the steps waiting for the person. */
const REQUEST_HASH = '#request';

/** The reading column: 720 px of text, with room either side. */
const COLUMN = 'mx-auto w-full max-w-[832px] px-14 max-lg:max-w-[760px] max-md:px-4';

const STATUS_TINT: Readonly<Record<StatusTint, string>> = {
  open: 'bg-background',
  'in-progress': 'bg-accent/14',
  waiting: 'bg-wait/16',
  blocked: 'bg-block/14',
  parked: 'bg-hover',
  done: 'bg-done/18',
  closed: 'bg-surface',
};

/**
 * A task's page, `<base>/<id>`: one task, whole. A link that names another
 * workspace than the open one says so and opens nothing by itself, even when
 * the open one has a task with the same id: it is another task.
 */
export function TaskRoute() {
  const { id = '' } = useParams<{ id: string }>();
  const { search } = useLocation();
  const { workspace, workspaces } = useWorkspace();
  const linked = linkedWorkspace(search);
  if (linked === null || linked === workspace.workspaceId) return <TaskInWorkspace id={id} named={linked !== null} />;
  return <LinkedElsewhere id={id} workspace={workspaces.find((row) => row.workspaceId === linked) ?? null} />;
}

/** A link to a task in a workspace that is not open; null is one this sign-in does not reach. */
function LinkedElsewhere({ id, workspace }: { id: string; workspace: Workspace | null }) {
  const paths = usePaths();
  usePageTitle(id);
  return (
    <>
      <TopBar title={<TaskPath id={id} area={null} ancestor={null} />} />
      <div className={cn(COLUMN, 'py-9')} data-task-page="">
        {workspace !== null ? (
          <OpenElsewhere holders={[workspace]} />
        ) : (
          <div className="py-10" data-task-workspaces="">
            <EmptyState
              icon={<List />}
              title="This task is in a workspace you can’t open"
              action={
                <Button asChild>
                  <Link to={paths.board}>Back to Tasks</Link>
                </Button>
              }
            />
          </div>
        )}
      </div>
    </>
  );
}

/** The workspaces that have the task a link names, each opened by its button. */
function OpenElsewhere({ holders }: { holders: readonly Workspace[] }) {
  const { switchTo } = useWorkspace();
  return (
    <div className="py-10" data-task-workspaces="">
      <EmptyState
        icon={<List />}
        title={holders.length === 1 ? 'This task is in another workspace' : 'More than one workspace has this task'}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {holders.map((row) => (
              <Button key={row.workspaceId} onClick={() => switchTo(row.workspaceId)}>
                Open in {row.name}
              </Button>
            ))}
          </div>
        }
      />
    </div>
  );
}

/** Copies the address of the task page shown, which names the open workspace. */
function useCopyLink(): () => void {
  const { workspaceId } = useWorkspace().workspace;
  return () => void copyText(linkInWorkspace(window.location.href, workspaceId), 'the link');
}

/**
 * A task as the open workspace has it. Its project is the one whose prefix
 * starts the id. When the workspace lacks the task, the person's others are
 * asked for it, unless the link `named` this one.
 */
function TaskInWorkspace({ id, named }: { id: string; named: boolean }) {
  const { search, hash } = useLocation();
  const paths = usePaths();
  const now = useNow();
  const catalog = useTaskAreas();
  const project = catalog.data?.find((row) => row.prefix === taskPrefix(id)) ?? null;
  const detail = useTask(id, project?.key ?? null, catalog.data !== undefined && project === null && isTaskId(id));
  const [board] = useBoards(project ? [project.key] : []);
  const task = detail.data?.task ?? null;
  const planning = detail.data?.planning ?? null;
  const prefixes = useMemo(() => new Set((catalog.data ?? []).map((row) => row.prefix)), [catalog.data]);
  const siblings = board?.data?.tasks ?? [];
  const epics = board?.data?.epics ?? [];
  const missing =
    (catalog.data !== undefined && project === null && !detail.supported) ||
    (detail.error instanceof ApiError && detail.error.status === 404);
  const elsewhere = useOtherTaskWorkspaces(id, missing && !named && isTaskId(id));
  const notFound = missing && !elsewhere.looking && !elsewhere.isError && elsewhere.holders.length === 0;
  // The id leads: people find a tab, a bookmark or a page in their history by it.
  usePageTitle(id, notFound ? 'Not found' : task?.title);
  // The id was a moved task's old id, which the server answers with the task as it is now.
  if (task !== null && task.id !== id && !detail.isError)
    return <Navigate to={`${paths.task(task.id)}${search}${hash}`} replace />;
  const path = (parent: { id: string; title: string | null } | null, title?: string) => (
    <TaskPath
      id={id}
      title={title}
      area={
        project
          ? {
              name: project.name,
              prefix: project.prefix,
              iconUrl: project.iconUrl ?? null,
              darkIconUrl: project.darkIconUrl ?? null,
              to: project.disabled === true ? paths.areas : paths.area(project.key),
            }
          : null
      }
      ancestor={
        planning?.project && project
          ? planning.project.id === id
            ? null
            : { label: planning.project.title, to: paths.boundedProject(project.key, planning.project.id) }
          : parent
            ? { label: parent.id, title: parent.title, to: paths.task(parent.id) }
            : null
      }
    />
  );

  // A reload that fails keeps the page as it was last read, and with it what the person is typing.
  if (task !== null && task.id === id && project !== null && detail.data !== undefined && !missing) {
    const parent = task.parent ? (epics.find((epic) => epic.id === task.parent) ?? null) : null;
    const parentTitle =
      detail.data.parent?.title ?? parent?.title ?? siblings.find((row) => row.id === task.parent)?.title ?? null;
    return (
      <TaskPrefixesProvider value={prefixes}>
        {/* Keyed by the task, so a draft, an open form or a pick never carries over to the next task. */}
        <TaskPage
          key={task.id}
          task={task}
          project={project}
          path={path(
            task.parent ? { id: task.parent, title: parentTitle } : null,
            task.status !== 'closed' && task.choices && task.choices.question.trim() !== task.title.trim()
              ? task.title
              : undefined,
          )}
          notice={
            detail.isError ? (
              <ReadBanner
                title="Couldn't refresh this task"
                error={detail.error}
                retrying={detail.isFetching}
                onRetry={() => void detail.refetch()}
                data-task-refresh-failed=""
              />
            ) : null
          }
          fetchedAt={detail.dataUpdatedAt || null}
          details={detail.data}
          comments={detail.data.comments}
          parentContext={detail.data.parent ?? null}
          planning={planning}
          actors={detail.data.actors}
          shown={detail.data.proposalVersion ?? task.proposalVersion ?? null}
          parent={parent}
          parentTitle={parentTitle}
          epic={epics.find((epic) => epic.id === task.id) ?? null}
          closedChildren={detail.data.closedChildren}
          siblings={siblings}
          epics={epics}
          nowMs={now}
        />
      </TaskPrefixesProvider>
    );
  }

  let body: ReactNode;
  if (catalog.isError) {
    body = (
      <ReadFailed
        title="Couldn't load your Areas"
        error={catalog.error}
        collapseDetails
        retrying={catalog.isFetching}
        onRetry={() => void catalog.refetch()}
      />
    );
  } else if (notFound) {
    body = (
      <div className="py-10" data-task-not-found="">
        <EmptyState
          icon={<SearchX />}
          title="No task with this id"
          action={
            <Button asChild>
              <Link to={paths.board}>Back to Tasks</Link>
            </Button>
          }
        />
      </div>
    );
  } else if (missing && elsewhere.holders.length > 0) {
    body = <OpenElsewhere holders={elsewhere.holders} />;
  } else if (missing && elsewhere.isError) {
    body = (
      <ReadFailed
        title="Couldn't look in your other workspaces"
        error={elsewhere.error}
        collapseDetails
        retrying={elsewhere.isFetching}
        onRetry={() => void elsewhere.refetch()}
      />
    );
  } else if (detail.isError && !missing) {
    body = (
      <ReadFailed
        title="Couldn't load this task"
        error={detail.error}
        collapseDetails
        retrying={detail.isFetching}
        onRetry={() => void detail.refetch()}
      />
    );
  } else {
    body = <PageSkeleton shape="page" />;
  }
  return (
    <>
      <TopBar title={path(null)} />
      <div className={cn(COLUMN, 'py-9')} data-task-page="">
        {body}
      </div>
    </>
  );
}

/** The panel under the title where an action that needs words is finished. */
type Panel =
  | { kind: 'close-done' }
  | { kind: 'accept' }
  | { kind: 'answer' }
  | { kind: 'performed' }
  | { kind: 'move' }
  | { kind: 'checks' }
  | null;

function TaskPage({
  task,
  project,
  path,
  notice,
  fetchedAt,
  details,
  comments,
  parentContext,
  planning,
  actors,
  shown,
  parent,
  parentTitle,
  epic,
  closedChildren,
  siblings,
  epics,
  nowMs,
}: {
  task: LiveTask;
  project: TaskArea;
  path: ReactNode;
  /** A line under the top bar that stays in view, such as that the task could not be read again. */
  notice: ReactNode;
  /** When this browser received the task's read, by its own clock. */
  fetchedAt: number | null;
  details: LiveTaskDetail;
  comments: TaskComment[];
  /** What the task's parent holds for it, from the task's read; null when it has no parent. */
  parentContext: ParentContext | null;
  planning: TaskPlanningContext | null;
  actors: readonly TaskActor[] | undefined;
  /** The proposal version the task's read returned, which an acceptance names. */
  shown: string | null;
  parent: LiveEpic | null;
  parentTitle: string | null;
  /** This task's own progress, when it is an epic. */
  epic: LiveEpic | null;
  closedChildren: ClosedChildrenPage | undefined;
  siblings: readonly LiveTask[];
  epics: readonly LiveEpic[];
  nowMs: number;
}) {
  const key = project.key;
  const paths = usePaths();
  const copyLink = useCopyLink();
  const projectRoot = planning?.project?.id === task.id || epic?.projectProgress !== undefined;
  const phone = useMedia('(width < 40rem)');
  const capabilities = useCapabilities(key);
  const reviewRuleId = task.metadata?.ruleId;
  const hides = useAnswerHides();
  const answer = useInboxAnswer();
  const accept = useAcceptTask();
  const [panel, setPanel] = useState<Panel>(null);
  const [editing, setEditing] = useState<TextField | null>(null);
  const [ticking, setTicking] = useState(false);
  const [addingLink, setAddingLink] = useState(false);
  const [addingSubtask, setAddingSubtask] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [showLinks, setShowLinks] = useState(false);
  const detailsId = useId();
  const linksId = useId();
  const [answerText, setAnswerText] = useState('');
  const [option, setOption] = useState<TaskChoiceKey | null>(null);
  const [note, setNote] = useState('');
  const [picked, setPicked] = useState<TaskChoiceKey | null>(null);
  const closeAs = useCloseAs({
    id: task.id,
    title: task.title,
    project: key,
    proposalVersion: task.proposalVersion ?? null,
    ...(declinedOnClose(task) ? { via: 'dismiss' as const } : {}),
    onOpen: () => setPanel(null),
  });

  const closed = task.status === 'closed';
  const answered = hides(task.id, fetchedAt);
  const ask = answered || projectRoot ? null : inboxAsk(task);
  const choices = ask === 'choose' ? (task.choices ?? null) : null;
  const hasAnswer = task.answer != null ? task.answer.disputedBy == null : task.choice != null;
  const showImpact =
    capabilities.decisionImpact === true &&
    task.issueType === 'decision' &&
    (ask === 'choose' || ask === 'answer' || hasAnswer);
  const impact = useDecisionImpact({ id: task.id, project: key }, showImpact, hasAnswer);
  const decisionImpact = showImpact ? <DecisionImpact impact={impact} answered={hasAnswer} /> : null;
  const shownImpactIds = showImpact
    ? new Set(impact.data?.pages.flatMap((page) => page.tasks.map((row) => row.id)))
    : undefined;
  const gated = ask === 'approve' ? (task.pullRequest ?? null) : null;
  const mergeId = useId();
  const scope = { id: task.id, title: task.title, project: key, proposalVersion: task.proposalVersion ?? null };
  const reasonFor = (available: boolean) => verbReason(capabilities, available, UNAVAILABLE);
  const askReason = reasonFor(
    operationAvailable(capabilities, ask === 'approve' ? 'resolve' : ask === 'do' ? 'step' : 'respond'),
  );
  const markDoneReason = reasonFor(operationAvailable(capabilities, 'accept'));
  const requestReasons = {
    approve: reasonFor(operationAvailable(capabilities, 'resolve')),
    step: reasonFor(operationAvailable(capabilities, 'step')),
    performed: reasonFor(operationAvailable(capabilities, 'performed')),
    canDecline: capabilities.operations?.includes('decline') === true && operationAvailable(capabilities, 'decline'),
  };
  const steps = task.steps ?? null;
  const { hash } = useLocation();
  // Approve and Answer are in the bar at the top of the page; only options and steps sit further down.
  const requestBelow = hash === REQUEST_HASH && (ask === 'choose' || ask === 'do');
  useEffect(() => {
    if (requestBelow)
      document.querySelector('[data-task-decision], [data-task-steps]')?.scrollIntoView({ block: 'nearest' });
  }, [requestBelow]);
  const chooseReason = reasonFor(operationAvailable(capabilities, 'choose'));
  const performedReason = reasonFor(operationAvailable(capabilities, 'performed'));
  const closeReason = reasonFor(operationAvailable(capabilities, closeOperation(task)));
  const claimReason = reasonFor(fieldAvailable(capabilities, 'claim'));
  // An approval, or a report that the steps are done, an agent relayed closed this gate, and nobody has disputed it yet.
  const disputable =
    isGate(task) &&
    closed &&
    task.answer?.relayed === true &&
    (task.answer.option === 'approve' || task.answer.option === 'done') &&
    task.answer.disputedBy === null;
  const disputeReason = reasonFor(operationAvailable(capabilities, 'dispute'));
  // Record delivery by hand when no merge or deploy signal reaches Ntasks. In an Area
  // without a deploy, a change still at Built can be marked as merged.
  const delivery = closed ? (task.delivery ?? null) : null;
  const stage = delivery?.stage;
  // An older server, which lists no `deliver`, refuses a signal that names only tasks.
  const markableLive =
    (stage === 'built' || (stage === 'merged' && project.deploys === true)) &&
    capabilities.operations?.includes('deliver') === true;
  const markLiveReason = reasonFor(operationAvailable(capabilities, 'deliver'));
  const claimable = task.status === 'open' && task.assignee === null && (!isInNext(task) || task.ready);
  const canManageNext = canAddToNext(task) && canUseNext(capabilities);
  const doneOffered = !projectRoot && !declinedOnClose(task) && operationAvailable(capabilities, 'close');
  const acceptOffered = !projectRoot && !isGate(task) && operationAvailable(capabilities, 'accept');
  // A person's acceptance that an agent recorded for them, which they can withdraw.
  const acceptanceDisputable = !projectRoot && closed && task.closeAcceptance?.relayed !== undefined;

  function pickClose(resolution: TaskResolution) {
    if (resolution === 'done') {
      closeAs.cancel();
      setPanel({ kind: 'close-done' });
    } else closeAs.pick(resolution as NotDone);
  }

  function sendAnswer() {
    const words = answerText.trim();
    if (words === '') return;
    answer({ kind: 'answer', ...scope, text: words });
    setAnswerText('');
    setPanel(null);
  }

  async function markDone() {
    closeAs.cancel();
    const criteria = criteriaOf(task.acceptance);
    if (criteria.some((criterion) => !criterion.ticked)) {
      setPanel({ kind: 'accept' });
      return;
    }

    setPanel(null);
    try {
      await accept.mutateAsync({
        id: task.id,
        project: key,
        met: criteria.map((_, index) => index + 1),
        proposalVersion: shown,
      });
    } catch (error) {
      toast.error(error instanceof Error && error.message ? error.message : `Could not close ${task.id}`);
    }
  }

  function choose(key: TaskChoiceKey) {
    const label = choices?.options.find((entry) => entry.key === key)?.label;
    const said = note.trim();
    answer({
      kind: 'choose',
      ...scope,
      option: key,
      ...(label === undefined ? {} : { label }),
      ...(said === '' ? {} : { note: said }),
    });
    setPicked(key);
  }

  const closeMenu = (label: string, done: boolean, variant: 'primary' | 'secondary') => (
    <CloseMenu
      label={label}
      subject={task.id}
      done={done}
      variant={variant}
      iconOnPhone={variant === 'secondary'}
      disabledReason={closeReason}
      onPick={pickClose}
      {...(acceptOffered && ask !== 'done'
        ? {
            onAccept: () => {
              closeAs.cancel();
              setPanel({ kind: 'accept' });
            },
          }
        : {})}
    />
  );

  const statuses = useMemo(() => new Map(siblings.map((row) => [row.id, row.status])), [siblings]);
  const mark = statusMarkFor(task, statuses);
  const blocked = mark === 'blocked';
  let actions: ReactNode = null;
  if (ask === 'do') {
    actions = (
      <PerformedButton
        open={panel?.kind === 'performed'}
        onToggle={() => setPanel(panel?.kind === 'performed' ? null : { kind: 'performed' })}
        disabledReason={performedReason}
      />
    );
  } else if (ask === 'approve') {
    actions = (
      <>
        {capabilities.operations?.includes('decline') && operationAvailable(capabilities, 'decline') ? (
          <Button type="button" className="max-sm:px-2" onClick={() => answer({ kind: 'decline', ...scope })}>
            <X aria-hidden className="sm:hidden" />
            <span className="max-sm:sr-only">Decline</span>
          </Button>
        ) : null}
        <PerformedButton
          open={panel?.kind === 'performed'}
          onToggle={() => setPanel(panel?.kind === 'performed' ? null : { kind: 'performed' })}
          disabledReason={performedReason}
          iconOnPhone
        />
        <Button
          variant="primary"
          disabled={askReason !== null}
          title={askReason ?? undefined}
          aria-describedby={gated ? mergeId : undefined}
          onClick={() => answer({ kind: 'approve', ...scope })}
          data-task-action="approve"
        >
          <Check aria-hidden strokeWidth={2} />
          Approve
        </Button>
      </>
    );
  } else if (ask !== null) {
    actions = (
      <>
        {closeMenu('Close as', false, 'secondary')}
        {ask === 'done' ? (
          <Button
            type="button"
            variant="primary"
            disabled={
              markDoneReason !== null ||
              ticking ||
              editing === 'acceptance' ||
              panel?.kind === 'accept' ||
              accept.isPending
            }
            title={markDoneReason ?? undefined}
            onClick={() => void markDone()}
            data-task-action="mark-done"
          >
            <Check aria-hidden strokeWidth={2} />
            {accept.isPending ? 'Marking done…' : 'Mark done'}
          </Button>
        ) : ask === 'answer' ? (
          <Button
            variant="primary"
            aria-expanded={panel?.kind === 'answer'}
            disabled={askReason !== null}
            title={askReason ?? undefined}
            onClick={() => {
              closeAs.cancel();
              setPanel(panel?.kind === 'answer' ? null : { kind: 'answer' });
            }}
            data-task-action="answer"
          >
            <Reply aria-hidden />
            Answer
          </Button>
        ) : null}
      </>
    );
  } else if (ask === null && !closed && !answered) {
    actions = closeMenu(
      projectRoot ? 'Close as' : 'Close',
      doneOffered,
      canManageNext || mark === 'waiting' ? 'secondary' : 'primary',
    );
  }

  const panelBody =
    closeAs.box ??
    (panel?.kind === 'close-done' && !projectRoot ? (
      <CloseDoneForm id={task.id} project={key} acceptance={task.acceptance} multiline onDone={() => setPanel(null)} />
    ) : panel?.kind === 'accept' && !closed && !projectRoot ? (
      <AcceptForm
        id={task.id}
        project={key}
        acceptance={task.acceptance}
        proposalVersion={shown}
        reviewing={ask === 'done'}
        onDone={() => setPanel(null)}
      />
    ) : panel?.kind === 'checks' && details.verificationVersion !== undefined && !closed && !project.disabled ? (
      <SetChecks
        key={details.verificationVersion}
        version={details.verificationVersion}
        area={project}
        task={task}
        plan={details.continuation?.verification}
        onCancel={() => setPanel(null)}
      />
    ) : panel?.kind === 'move' ? (
      <MoveForm task={task} project={project} parentTitle={parentTitle} onDone={() => setPanel(null)} />
    ) : panel?.kind === 'performed' && (ask === 'approve' || ask === 'do') ? (
      <PerformedForm
        id={task.id}
        steps={ask === 'do'}
        onSend={(note) => {
          answer({ kind: 'performed', ...scope, ...(note === undefined ? {} : { note }) });
          setPanel(null);
        }}
        onCancel={() => setPanel(null)}
      />
    ) : panel?.kind === 'answer' && (ask === 'answer' || ask === 'done') ? (
      <AnswerForm
        id={task.id}
        text={answerText}
        onText={setAnswerText}
        onSend={sendAnswer}
        onCancel={() => setPanel(null)}
        handBack={ask === 'done'}
      />
    ) : null);

  // A decision closed by a pick carries the pick as its reason; the record of the choice already says it.
  const closedByPick = task.choice
    ? task.closeReason?.trim() === `Chose ${choiceName(task.choice.option, task.choice.label)}`
    : false;
  const resolution: TaskResolution = task.resolution ?? 'done';
  const stalled = !closed && !!task.assignee && activityOf(task, nowMs) === 'stalled';
  const actionsInDetails = blocked && phone && ask === null;
  const tint = statusTint(mark, task.resolution);
  const status = {
    mark,
    label: closed ? RESOLUTION_LABELS[resolution] : STATUS_MARK_LABELS[mark],
    muted: tint === 'closed',
  };
  const closer = delivery === null ? closeAttribution(task) : null;
  // A person's acceptance with no reason of their own closes with the API's words for it, which its line already says.
  const closeWords =
    task.closeAcceptance && task.closeReason === ACCEPTED_REASON
      ? null
      : closeNote(task.closeReason, resolution, task.duplicateOf ?? null, task.delivery);
  const acceptance =
    !projectRoot && task.closeAcceptance
      ? {
          acceptance: task.closeAcceptance,
          person: actorOf(task.closeAcceptance.by, null, actors).name,
          relayer: task.closeAcceptance.relayed ? actorOf(task.closeAcceptance.relayed.by, null, actors).name : null,
        }
      : null;
  const writable = (field: string) =>
    !closed && !(projectRoot && field === 'acceptance') && fieldAvailable(capabilities, field);
  const nextAction = canManageNext ? (
    <NextTaskAction task={task} project={key} outlined={blocked || mark === 'waiting'} />
  ) : null;

  return (
    <div className="@container flex min-h-screen flex-col">
      {addingSubtask ? (
        <TaskComposer
          open
          onClose={() => setAddingSubtask(false)}
          projects={[project]}
          prefill={{ project: key, parent: task.id }}
        />
      ) : null}
      <TopBar
        title={path}
        className={cn(
          'shrink-0',
          STATUS_TINT[tint],
          delivery &&
            'h-auto min-h-14 flex-wrap content-center gap-y-0 py-2.5 max-sm:h-auto max-sm:min-h-13 @[48rem]:flex-nowrap',
        )}
      >
        {delivery ? <DeliveryLine delivery={delivery} /> : null}
        <div className="flex shrink-0 items-center gap-1.5" data-task-actions="">
          <IconButton label="Copy link" icon={<LinkIcon aria-hidden />} onClick={copyLink} className="max-sm:hidden" />
          <MoreMenu
            task={task}
            claim={claimable && ask === null && !answered ? { project: key, disabledReason: claimReason } : null}
            onEdit={setEditing}
            checks={
              <CheckAction
                details={details}
                area={project}
                onEdit={() => {
                  closeAs.cancel();
                  setPanel({ kind: 'checks' });
                }}
              />
            }
            onAddLink={() => setAddingLink(true)}
            onAddSubtask={
              !closed && !project.disabled && operationAvailable(capabilities, 'create')
                ? () => setAddingSubtask(true)
                : null
            }
            pause={
              // Only an Ntasks that lists asking to pause offers it, and only while nobody has asked yet.
              !closed &&
              task.status === 'in_progress' &&
              task.assignee &&
              task.pause?.state !== 'requested' &&
              capabilities.operations?.includes('pause') === true
                ? {
                    shown: {
                      holder: task.assignee,
                      ...(typeof task.assignment === 'number' ? { assignment: task.assignment } : {}),
                    },
                    project: key,
                    disabledReason: reasonFor(operationAvailable(capabilities, 'pause')),
                  }
                : null
            }
            onReply={
              ask === 'done' && askReason === null
                ? () => {
                    closeAs.cancel();
                    setPanel({ kind: 'answer' });
                  }
                : null
            }
            onMove={
              // Moving came after the other writes, so only an Ntasks that lists it offers it.
              !closed && operationAvailable(capabilities, 'move') && capabilities.operations?.includes('move') === true
                ? () => {
                    closeAs.cancel();
                    setPanel({ kind: 'move' });
                  }
                : null
            }
            canEdit={writable}
          />
          {!actionsInDetails && actions ? <span className="ms-1 flex items-center gap-2">{actions}</span> : null}
          {actionsInDetails ? null : nextAction}
        </div>
      </TopBar>
      {notice === null ? null : <div className="sticky top-0 z-20">{notice}</div>}
      <div
        className="grid flex-1 grid-cols-1 content-start lg:grid-cols-[minmax(0,1fr)_300px] lg:grid-rows-[auto_auto_1fr]"
        data-task-page=""
      >
        <header className={cn(COLUMN, 'flex flex-col gap-4 pt-9 max-lg:pb-4 lg:col-start-1 max-md:pt-5')}>
          <div className="flex flex-col items-start gap-2">
            <div className="flex w-full items-center gap-2 text-label text-ink-2 lg:hidden">
              <span className={cn('inline-flex items-center gap-1.5 font-medium', blocked && 'text-block-text')}>
                <StatusMark status={status.mark} muted={status.muted} label={null} />
                {status.label}
              </span>
              {task.assignee && !closed ? (
                <span className="truncate">· {actorLabel(task.assignee, actors)}</span>
              ) : null}
              {!choices && !closed && task.priority <= 1 ? (
                <span className="ms-auto shrink-0">{priorityLabel(task.priority)} priority</span>
              ) : null}
            </div>
            {projectRoot ? (
              <Badge icon={<FolderKanban size={12} aria-hidden />} className="rounded-sm bg-hover px-1.5 font-semibold">
                Project task
              </Badge>
            ) : task.issueType === 'epic' ? (
              <EpicBadge />
            ) : null}
            <h1
              className={cn(
                'm-0 text-task-title text-ink [overflow-wrap:anywhere]',
                choices ? 'font-bold' : 'max-sm:text-page-title',
              )}
            >
              <LinkedText text={choices?.question.trim() || task.title} />
            </h1>
            {capabilities.rules === true && typeof reviewRuleId === 'string' && RULE_ID.test(reviewRuleId) ? (
              <Button variant="ghost" size="sm" asChild className="-ms-2">
                <Link to={paths.rule(reviewRuleId)}>Open rule · {reviewRuleId}</Link>
              </Button>
            ) : null}
          </div>
          {gated ? <AutoMergeNote pullRequest={gated} id={mergeId} /> : null}
          {ask === 'approve' && askReason ? <p className="m-0 text-label text-ink-2">{askReason}</p> : null}
          {ask === 'answer' ? decisionImpact : null}
          {panelBody ? (
            <div className="rounded-xl bg-surface px-4 py-3.5 inset-ring inset-ring-border" data-task-panel="">
              {panelBody}
            </div>
          ) : null}
          {!closed && task.assignee && task.pause ? (
            <PauseRequest
              task={task}
              pause={task.pause}
              heldBy={task.assignee}
              holder={actorOf(task.assignee, null, actors).name}
              requester={actorOf(task.pause.requestedBy, null, actors).name}
              responder={task.pause.reply ? actorOf(task.pause.reply.by, null, actors).name : null}
              project={key}
              nowMs={nowMs}
              freeReason={reasonFor(operationAvailable(capabilities, 'release'))}
              withdrawReason={reasonFor(operationAvailable(capabilities, 'pause'))}
            />
          ) : stalled && task.assignee ? (
            <WhereItStopped
              task={task}
              heldBy={task.assignee}
              holder={actorOf(task.assignee, null, actors).name}
              comments={comments}
              project={key}
              nowMs={nowMs}
              disabledReason={reasonFor(operationAvailable(capabilities, 'release'))}
            />
          ) : null}
          {closed ? null : <ReliesOnDropped dropped={task.reliesOnDropped ?? []} />}
          {closed && !closedByPick ? (
            <ClosedSummary
              by={closer ? actorOf(closer.by, closer.model, actors) : null}
              at={delivery === null ? task.closedAt : null}
              nowMs={nowMs}
              resolution={resolution}
              link={task.closeLink ?? null}
              proof={task.proof ?? null}
              acceptance={acceptance}
              duplicate={
                task.duplicateOf ? (
                  <Link
                    to={paths.task(task.duplicateOf)}
                    className="nums text-accent-text no-underline hover:underline"
                  >
                    {task.duplicateOf}
                  </Link>
                ) : undefined
              }
            >
              {closeWords ? <MarkdownText source={closeWords} className="text-label text-ink-2" /> : null}
              {acceptanceDisputable ? (
                <DisputeAction id={task.id} project={key} disabledReason={disputeReason} />
              ) : null}
              {markableLive ? (
                <MarkLiveAction id={task.id} deploys={project.deploys === true} disabledReason={markLiveReason} />
              ) : null}
            </ClosedSummary>
          ) : null}
          {task.answer?.relayed ? (
            <AnswerSummary
              answer={task.answer}
              choices={task.choices ?? null}
              by={actorOf(task.answer.recordedBy, null, actors)}
              nowMs={nowMs}
            >
              {disputable ? <DisputeAction id={task.id} project={key} disabledReason={disputeReason} /> : null}
            </AnswerSummary>
          ) : null}
        </header>
        <div className={cn(COLUMN, 'flex flex-col gap-8 pt-5 max-lg:gap-5 max-lg:pt-0 lg:col-start-1 lg:row-start-2')}>
          <TaskRequests
            task={task}
            siblings={siblings}
            project={key}
            fetchedAt={fetchedAt}
            reasons={requestReasons}
            nowMs={nowMs}
          />
          {blocked || (task.requests ?? []).length > 0 ? (
            <TaskBlockers
              task={task}
              siblings={siblings}
              statuses={statuses}
              actors={actors}
              linksId={linksId}
              onShowLinks={() => setShowLinks(true)}
            />
          ) : null}
          {choices ? (
            <section aria-label="Decision" className="flex scroll-my-6 flex-col gap-3" data-task-decision="">
              <DecisionAnswer
                choices={choices}
                value={option}
                onChange={setOption}
                note={note}
                onNote={setNote}
                onAnswer={choose}
                disabledReason={chooseReason}
                beforeActions={decisionImpact}
              />
            </section>
          ) : null}
          {!choices && steps === null && task.choice ? (
            <ChoiceSummary
              choice={task.choice}
              choices={task.choices ?? null}
              by={actorOf(task.choice.by, null, actors)}
              nowMs={nowMs}
            />
          ) : answered && picked !== null && task.choices ? (
            <OptionList question={task.choices.question} options={cardOptions(task.choices)} value={picked} readOnly />
          ) : null}
          {hasAnswer ? decisionImpact : null}
          <WorkSummary details={details} stalled={stalled} />
          <TaskText
            task={task}
            project={key}
            projectRoot={projectRoot}
            editing={editing}
            onEditing={setEditing}
            ticking={ticking}
            reviewing={panel?.kind === 'accept' || accept.isPending}
            onTicking={setTicking}
            collapseChecklist={blocked}
            checksCoverList={
              !!details.continuation?.verification &&
              details.continuation.verification.required.length === criteriaOf(task.acceptance).length
            }
            concise={!isGate(task) && !projectRoot && ask === null}
            decision={
              steps !== null ? (
                <StepList
                  id={task.id}
                  project={key}
                  steps={steps}
                  proposalVersion={task.proposalVersion ?? null}
                  open={ask === 'do'}
                  disabledReason={askReason}
                  actors={actors}
                  nowMs={nowMs}
                />
              ) : null
            }
          />
          {task.issueType === 'epic' ||
          (closedChildren?.items.length ?? 0) > 0 ||
          siblings.some(
            (row) => row.parent === task.id && (row.status !== 'closed' || closedChildren === undefined),
          ) ? (
            <EpicTasks id={task.id} project={key} epic={epic} siblings={siblings} closedChildren={closedChildren} />
          ) : null}
          <TaskLinks
            linksId={linksId}
            collapsible={blocked}
            expanded={showLinks || addingLink}
            onToggle={() => setShowLinks(!showLinks)}
            task={task}
            project={key}
            siblings={siblings}
            shownImpactIds={shownImpactIds}
            adding={addingLink}
            onAdding={setAddingLink}
            canAdd={{ pages: writable('addExternalLinks'), tasks: writable('addLinks') }}
            canRemove={{ pages: writable('removeExternalLinks'), tasks: writable('removeLinks') }}
          />
          {parentContext ? <ParentNotes parent={parentContext} actors={actors} nowMs={nowMs} /> : null}
        </div>
        <div
          className="border-border px-4 max-lg:mt-5 lg:col-start-2 lg:row-span-3 lg:row-start-1 lg:border-s lg:bg-canvas lg:py-5"
          data-task-side=""
        >
          <DetailButton
            label="Details"
            icon={<List aria-hidden />}
            summary={closed && task.assignee ? actorLabel(task.assignee, actors) : undefined}
            open={showDetails}
            contentId={detailsId}
            onToggle={() => setShowDetails((open) => !open)}
          />
          <div
            id={detailsId}
            className={cn(
              'max-lg:pb-3',
              !showDetails && 'max-lg:hidden max-lg:has-[[data-fact-edit][aria-expanded=true]]:block',
            )}
          >
            <TaskFacts
              task={task}
              status={status}
              project={project}
              planning={planning}
              projectRoot={projectRoot}
              parent={parent}
              parentTitle={parentTitle}
              epics={epics}
              siblings={siblings}
              actors={actors}
              nowMs={nowMs}
            />
            {actionsInDetails && (actions || nextAction) ? (
              <div className="mt-3 flex flex-wrap items-center gap-2">
                {actions}
                {nextAction}
              </div>
            ) : null}
          </div>
        </div>
        <div className={cn(COLUMN, 'pb-16 lg:col-start-1 lg:row-start-3 lg:pt-8')}>
          <Activity
            task={task}
            project={key}
            comments={comments}
            actors={actors}
            nowMs={nowMs}
            collapseOnMobile={blocked}
          />
        </div>
      </div>
    </div>
  );
}

/** An actor id as an avatar draws it: their name, whether they are an agent, the model they named. */
function actorOf(actor: string, model: string | null, actors: readonly TaskActor[] | undefined): Actor {
  return { name: actorLabel(actor, actors), agent: isAgentActor(actor, actors), model };
}

/** Moves a closed task's change to Live by hand, for a release no deploy check or merge reports to Ntasks. */
function MarkLiveAction({
  id,
  deploys,
  disabledReason,
}: {
  id: string;
  deploys: boolean;
  disabledReason: string | null;
}) {
  const markLive = useMarkLive();
  const expectedStage = deploys ? 'live' : 'merged';
  return (
    <div>
      <Button
        disabled={disabledReason !== null || markLive.isPending}
        title={disabledReason ?? undefined}
        data-task-action="mark-live"
        onClick={() =>
          markLive.mutate(id, {
            onSuccess: (stage) =>
              stage === null
                ? toast.error(`${id} didn't move: it may already be ${expectedStage}, or you may only read its Area.`)
                : toast.success(stage === 'live' ? `Marked ${id} live` : `Marked ${id} merged`),
            onError: (error) => toast.error(error.message),
          })
        }
      >
        <Rocket aria-hidden />
        {markLive.isPending ? 'Marking…' : `Mark as ${expectedStage}`}
      </Button>
    </div>
  );
}

/** Withdraws an approval, or an acceptance as done, that an agent relayed: it opens again and the tasks waiting on it are told. */
function DisputeAction({
  id,
  project,
  disabledReason,
}: {
  id: string;
  project: string;
  disabledReason: string | null;
}) {
  const dispute = useDisputeTask();
  return (
    <div>
      <Button
        disabled={disabledReason !== null || dispute.isPending}
        title={disabledReason ?? undefined}
        data-task-action="dispute"
        onClick={() =>
          dispute.mutate(
            { id, project },
            {
              onSuccess: () => toast.success(`Disputed ${id}`),
              onError: (error) => toast.error(error.message),
            },
          )
        }
      >
        <Undo2 aria-hidden />
        {dispute.isPending ? 'Disputing…' : 'Dispute'}
      </Button>
    </div>
  );
}

/** The words a Markdown field goes by in the More menu, after Add or Edit. */
const TEXT_WORDS: Readonly<Record<TextField, string>> = {
  description: 'description',
  acceptance: 'Done when',
  design: 'design',
  notes: 'notes',
};

/** The top bar's menu: claiming, editing the task's text and links, moving it, and copying. */
function MoreMenu({
  task,
  claim,
  onEdit,
  checks,
  onAddLink,
  onAddSubtask,
  pause,
  onReply,
  onMove,
  canEdit,
}: {
  task: Pick<LiveTask, 'id' | 'description' | 'acceptance' | 'design' | 'notes'>;
  claim: { project: string; disabledReason: string | null } | null;
  /** Ask to pause, with the hold the page shows; null where it is not offered. */
  pause: { shown: ShownHold; project: string; disabledReason: string | null } | null;
  onEdit: (field: TextField) => void;
  checks: ReactNode;
  onAddLink: () => void;
  onAddSubtask: (() => void) | null;
  onReply: (() => void) | null;
  /** Opens Move to…; null where this sign-in may not move the task. */
  onMove: (() => void) | null;
  canEdit: (field: string) => boolean;
}) {
  const copyLink = useCopyLink();
  const claimTask = useClaimTask();
  const canClaim = claim !== null && claim.disabledReason === null && !claimTask.isPending;
  const take = () => {
    if (!canClaim) return;
    claimTask.mutate(
      { id: task.id, project: claim.project },
      {
        onSuccess: () => toast.success(`Claimed ${task.id}`),
        onError: (error) => toast.error(error.message),
      },
    );
  };
  useShortcut('m', take, canClaim);
  const pauseTask = usePauseTask();
  const askToPause = () => {
    if (pause === null || pause.disabledReason !== null) return;
    pauseTask.mutate(
      { id: task.id, project: pause.project, shown: pause.shown },
      {
        onSuccess: () => toast.success(`Asked to pause ${task.id}`),
        onError: (error) => toast.error(error.message),
      },
    );
  };
  const fields: TextField[] = ['description', 'acceptance', 'design', 'notes'];
  return (
    <Menu>
      <MenuTrigger asChild>
        <IconButton label="More" icon={<Ellipsis aria-hidden />} />
      </MenuTrigger>
      <MenuContent label={`Actions for ${task.id}`} align="end">
        {claim ? (
          <MenuItem icon={<Hand aria-hidden />} shortcut="M" disabled={!canClaim} onSelect={take}>
            <span title={claim.disabledReason ?? undefined}>{claimTask.isPending ? 'Claiming…' : 'Claim'}</span>
          </MenuItem>
        ) : null}
        {onReply ? (
          <MenuItem icon={<Reply aria-hidden />} onSelect={onReply}>
            Reply to agent
          </MenuItem>
        ) : null}
        {pause ? (
          <MenuItem
            icon={<CirclePause aria-hidden />}
            disabled={pause.disabledReason !== null || pauseTask.isPending}
            onSelect={askToPause}
          >
            <span title={pause.disabledReason ?? undefined}>{pauseTask.isPending ? 'Asking…' : 'Ask to pause'}</span>
          </MenuItem>
        ) : null}
        {onAddSubtask ? (
          <MenuItem icon={<Plus aria-hidden />} onSelect={onAddSubtask}>
            Add subtask
          </MenuItem>
        ) : null}
        {fields
          .filter((field) => canEdit(field))
          .map((field) => {
            const empty = (task[field] ?? '').trim() === '';
            return (
              <MenuItem
                key={field}
                icon={empty ? <Plus aria-hidden /> : <Pencil aria-hidden />}
                onSelect={() => onEdit(field)}
              >
                {empty ? 'Add' : 'Edit'} {TEXT_WORDS[field]}
              </MenuItem>
            );
          })}
        {checks}
        {canEdit('addExternalLinks') || canEdit('addLinks') ? (
          <MenuItem icon={<Plus aria-hidden />} onSelect={onAddLink}>
            Add link
          </MenuItem>
        ) : null}
        {onMove ? (
          <MenuItem icon={<FolderInput aria-hidden />} onSelect={onMove}>
            Move to…
          </MenuItem>
        ) : null}
        <MenuItem icon={<Copy aria-hidden />} onSelect={() => void copyText(task.id, task.id)}>
          Copy id
        </MenuItem>
        <MenuItem icon={<LinkIcon aria-hidden />} onSelect={copyLink}>
          Copy link
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

// --- The text: description, the decision, Done when, design, notes ----------

/** A section's heading: 14 px semibold, a count in Text 3 after it, and whatever its end holds. */
function SectionHeading({ title, count, children }: { title: string; count?: ReactNode; children?: ReactNode }) {
  return (
    <div className="flex min-h-7 items-center gap-2">
      <h2 className="m-0 text-sm font-semibold text-ink">{title}</h2>
      {count !== undefined ? <span className="nums text-sm font-medium text-ink-3">{count}</span> : null}
      {children}
    </div>
  );
}

function DetailButton({
  desktop = false,
  label,
  icon,
  summary,
  open,
  contentId,
  onToggle,
}: {
  desktop?: boolean;
  label: string;
  icon: ReactNode;
  summary?: string | undefined;
  open: boolean;
  contentId: string;
  onToggle: () => void;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={contentId}
      className={cn(
        'flex min-h-11 w-full min-w-0 items-center gap-2 border-t border-border bg-transparent text-start text-sm text-ink focus-visible:outline-2 focus-visible:outline-accent [&_svg]:size-4 [&_svg]:shrink-0',
        !desktop && 'lg:hidden',
      )}
      onClick={onToggle}
    >
      {icon}
      {label}
      <span className="ms-auto min-w-0 truncate text-label text-ink-3">{summary}</span>
      <ChevronDown aria-hidden className={cn('text-ink-3', open && 'rotate-180')} />
    </button>
  );
}

function Brief({ source }: { source: string }) {
  const [full, setFull] = useState(false);
  const plain = useMemo(() => markdownPlainText(source), [source]);
  return (
    <div className="flex flex-col items-start gap-1">
      {full ? (
        <MarkdownText source={source} />
      ) : (
        <p className="m-0 line-clamp-3 text-body text-ink [overflow-wrap:anywhere]">
          {plain.slice(0, 480)}
          {plain.length > 480 ? '…' : ''}
        </p>
      )}
      <Button variant="ghost" className="-ms-2" size="sm" aria-expanded={full} onClick={() => setFull(!full)}>
        {full ? 'Show less' : 'Read full description'}
      </Button>
    </div>
  );
}

function TaskText({
  task,
  project,
  projectRoot,
  editing,
  onEditing,
  ticking,
  reviewing,
  onTicking,
  collapseChecklist,
  checksCoverList,
  concise,
  decision,
}: {
  task: LiveTask;
  project: string;
  projectRoot: boolean;
  editing: TextField | null;
  onEditing: (field: TextField | null) => void;
  ticking: boolean;
  reviewing: boolean;
  onTicking: (ticking: boolean) => void;
  collapseChecklist: boolean;
  checksCoverList: boolean;
  concise: boolean;
  decision: ReactNode;
}) {
  const capabilities = useCapabilities(project);
  const save = useFieldSave(task.id, project);
  const closed = task.status === 'closed';
  const decided =
    closed && task.issueType === 'decision' && !!(task.choice || (task.answer && !task.answer.disputedBy));
  const description = projectRoot ? projectBrief(task.description, task.acceptance) : task.description;
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => setShown(null), [task.acceptance]);
  const acceptance = shown ?? task.acceptance;
  const checklist = projectRoot ? null : taskListItems(acceptance);
  const canRevise = !closed && fieldAvailable(capabilities, 'acceptance');
  const canTick = !projectRoot && canRevise;
  const mergeOutcome = projectRoot && canRevise && !!task.acceptance.trim();

  const { data: account, refetch: refetchAccount } = useAccount(
    capabilities.acceptanceChecks === true && (canTick || mergeOutcome),
  );
  const [revision, setRevision] = useState<{
    change: Parameters<typeof save>[0] & { from: LiveTask };
    checks: AcceptanceCheck[];
  } | null>(null);
  const [recordingEvidence, setRecordingEvidence] = useState(false);
  useEffect(() => setRevision(null), [task.id]);
  // Evidence is for the criteria as they were read. Once they change, the edit is shown again, and the evidence typed
  // so far waits for the criteria it still fits.
  const evidenceForm =
    revision !== null && !overtaken(revision.change.edit, revision.change.from, task) ? revision : null;

  async function editOutcome(value: string, tick = false): Promise<boolean> {
    // On the first brief edit, move the old outcome into the description in the same write.
    const next = mergeOutcome ? '' : value;
    if (next === acceptance || ticking) return false;
    const session =
      capabilities.acceptanceChecks === true ? (account ?? (await refetchAccount()).data)?.session : 'browser';
    const affected = session === 'browser' ? [] : changedOutstandingCriteria(acceptance, next);
    const canUndo = session === 'browser' || changedOutstandingCriteria(next, acceptance).length === 0;
    const change = {
      label: projectRoot ? 'the description' : 'Done when',
      edit: mergeOutcome ? { description: value, acceptance: next } : { acceptance: next },
      ...(canUndo ? { undo: mergeOutcome ? { description: task.description, acceptance } : { acceptance } } : {}),
      from: task,
    };
    if (affected.length > 0) {
      const typed = new Map(revision?.checks.map(({ criterion, evidence }) => [criterion, evidence]));
      setRevision({
        change,
        checks: affected.map(({ text }) => ({ criterion: text, evidence: typed.get(text) ?? '' })),
      });
      return false;
    }
    if (tick) {
      setShown(next);
      onTicking(true);
    }
    try {
      const saved = await save(change);
      if (!saved && tick) setShown(null);
      return saved;
    } finally {
      if (tick) onTicking(false);
    }
  }

  async function saveEvidence() {
    if (!evidenceForm || recordingEvidence || evidenceForm.checks.some(({ evidence }) => !evidence.trim())) return;
    setRecordingEvidence(true);
    try {
      const { change, checks } = evidenceForm;
      const saved = await save({ ...change, edit: { ...change.edit, checks } });
      if (saved) {
        setRevision(null);
        onEditing(null);
      }
    } finally {
      setRecordingEvidence(false);
    }
  }

  return (
    <>
      <LongText
        label="Description"
        field="description"
        value={mergeOutcome ? description : task.description}
        displayedValue={description}
        fold={decided}
        hidden={projectRoot && evidenceForm !== null}
        writable={!closed && fieldAvailable(capabilities, 'description')}
        editing={editing === 'description'}
        onEditing={(on) => onEditing(on ? 'description' : null)}
        onCommit={(next) =>
          mergeOutcome
            ? editOutcome(next)
            : save({
                label: 'the description',
                edit: { description: next },
                undo: { description: task.description },
                from: task,
              })
        }
      >
        {concise && !decided && description.length > 640 ? (
          <Brief source={description} />
        ) : (
          <MarkdownText source={description} />
        )}
      </LongText>
      {decision}
      {checklist && (
        <LongText
          label="Done when"
          field="acceptance"
          value={task.acceptance}
          heading
          collapseOnMobile={collapseChecklist}
          fold={checksCoverList || (concise && (closed || checklist.total > 5))}
          count={!checksCoverList && checklist.total > 0 ? `${checklist.done}/${checklist.total}` : undefined}
          writable={canTick}
          editing={editing === 'acceptance'}
          onEditing={(on) => onEditing(on ? 'acceptance' : null)}
          onCommit={editOutcome}
          hidden={evidenceForm !== null}
        >
          <MarkdownText
            source={acceptance}
            toggleDisabled={ticking || reviewing}
            {...(canTick && checklist.total > 0
              ? { onToggleTask: (line: number) => void editOutcome(toggleTaskListLine(acceptance, line), true) }
              : {})}
          />
        </LongText>
      )}
      {evidenceForm ? (
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void saveEvidence();
          }}
        >
          <AcceptanceFields
            label="Evidence for the affected acceptance criteria"
            disabled={recordingEvidence}
            checks={evidenceForm.checks}
            onChange={(checks) => setRevision({ ...evidenceForm, checks })}
          />
          <div className="flex flex-wrap gap-2">
            <Button
              variant="primary"
              type="submit"
              disabled={recordingEvidence || evidenceForm.checks.some(({ evidence }) => !evidence.trim())}
            >
              {recordingEvidence ? 'Saving…' : 'Save with evidence'}
            </Button>
            <Button type="button" variant="ghost" disabled={recordingEvidence} onClick={() => setRevision(null)}>
              Cancel
            </Button>
          </div>
        </form>
      ) : null}
      {(['design', 'notes'] as const).map((field) => {
        const label = field === 'design' ? 'Design' : 'Notes';
        const value = task[field] ?? '';
        return (
          <LongText
            key={field}
            label={label}
            field={field}
            value={value}
            fold={concise}
            heading
            writable={!closed && fieldAvailable(capabilities, field)}
            editing={editing === field}
            onEditing={(on) => onEditing(on ? field : null)}
            onCommit={(next) =>
              save({ label: `the ${field}`, edit: { [field]: next }, undo: { [field]: value }, from: task })
            }
          >
            <MarkdownText source={value} />
          </LongText>
        );
      })}
    </>
  );
}

/**
 * One Markdown field, read and edited in place. A pointer finds its Edit
 * beside it on hover, and the top bar's menu offers it too, and adds the
 * field when it is empty. When the field changes while someone types in it,
 * the form keeps their words and shows the lines that changed.
 */
function LongText({
  label,
  field,
  value,
  displayedValue = value,
  heading = false,
  hidden = false,
  collapseOnMobile = false,
  fold = false,
  count,
  writable,
  editing,
  onEditing,
  onCommit,
  children,
}: {
  label: string;
  field: string;
  value: string;
  displayedValue?: string;
  /** Whether the field shows its name above it; the description is the page's text and shows none. */
  heading?: boolean;
  hidden?: boolean;
  collapseOnMobile?: boolean;
  fold?: boolean;
  count?: string | undefined;
  writable: boolean;
  editing: boolean;
  onEditing: (on: boolean) => void;
  onCommit: (next: string) => Promise<boolean>;
  children: ReactNode;
}) {
  const [draft, setDraft] = useState(value);
  /** The text the draft was made from. */
  const [base, setBase] = useState(value);
  const [saving, setSaving] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  const changedId = useId();
  const saveButton = useRef<HTMLButtonElement>(null);
  const open = expanded || editing;
  const empty = displayedValue.trim() === '';
  // A form nobody typed in follows the task.
  if ((!editing || draft === base) && (draft !== value || base !== value)) {
    setDraft(value);
    setBase(value);
  }
  const changed = useMemo(
    () => (editing && !saving && !sameText(draft, value) ? changedLines(base, value) : []),
    [editing, saving, draft, base, value],
  );
  // An empty field takes no room; the top bar's menu adds it.
  if (empty && !editing) return null;

  async function commit() {
    if (saving || draft.trim() === value.trim()) return;
    setSaving(true);
    try {
      if (await onCommit(draft.trim())) onEditing(false);
    } finally {
      setSaving(false);
    }
  }

  const edit =
    writable && !empty && !editing ? (
      <IconButton
        size="sm"
        label={`Edit ${label.toLowerCase()}`}
        icon={<Pencil aria-hidden />}
        onClick={() => onEditing(true)}
        className="opacity-0 group-hover/text:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100"
      />
    ) : null;

  return (
    <section
      hidden={hidden}
      className={cn('group/text relative min-w-0 flex-col gap-2', hidden ? 'hidden' : 'flex')}
      data-task-field={label}
    >
      {collapseOnMobile || fold ? (
        <div className={cn('flex items-center gap-2', !fold && 'lg:hidden')}>
          <DetailButton
            desktop={fold}
            label={label}
            icon={field === 'acceptance' ? <ClipboardCheck aria-hidden /> : <FileText aria-hidden />}
            summary={count}
            open={open}
            contentId={contentId}
            onToggle={() => setExpanded(!expanded)}
          />
          {open ? edit : null}
        </div>
      ) : null}
      <div
        id={contentId}
        className={cn('flex min-w-0 flex-col gap-2', !open && (fold ? 'hidden' : collapseOnMobile && 'max-lg:hidden'))}
      >
        {fold ? null : heading ? (
          <div className={cn(collapseOnMobile && 'max-lg:hidden')}>
            <SectionHeading title={label} count={count}>
              {edit}
            </SectionHeading>
          </div>
        ) : (
          <>
            <h2 className="sr-only">{label}</h2>
            {edit ? <span className="absolute -end-10 top-0.5 max-md:hidden">{edit}</span> : null}
          </>
        )}
        {editing ? (
          <form
            className="flex flex-col gap-2"
            data-task-form={field}
            onSubmit={(event) => {
              event.preventDefault();
              void commit();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                onEditing(false);
              } else if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                // Replacing a newer text takes a press of the button that says so.
                if (changed.length > 0) saveButton.current?.focus();
                else void commit();
              }
            }}
          >
            <Textarea
              aria-label={label}
              aria-describedby={changed.length > 0 ? changedId : undefined}
              rows={8}
              autoFocus
              value={draft}
              disabled={saving}
              onChange={(event) => setDraft(event.target.value)}
              className="font-mono text-code"
            />
            {changed.length > 0 ? <ChangedSince id={changedId} lines={changed} /> : null}
            <div className="flex items-center gap-2">
              <Button
                ref={saveButton}
                variant="primary"
                type="submit"
                disabled={saving || draft.trim() === value.trim()}
              >
                {saving ? 'Saving…' : changed.length > 0 ? 'Replace with mine' : 'Save'}
              </Button>
              <Button type="button" variant="ghost" disabled={saving} onClick={() => onEditing(false)}>
                Cancel
              </Button>
            </div>
          </form>
        ) : (
          children
        )}
      </div>
    </section>
  );
}

/** The lines of a field that changed while a form edits it, removed ones struck through. */
function ChangedSince({ id, lines }: { id: string; lines: readonly ChangedLine[] }) {
  return (
    <div className="grid min-w-0 gap-1.5" data-text-changed="">
      <div role="alert">
        <FieldError id={id}>Changed since you opened it</FieldError>
      </div>
      <ul
        aria-label="What changed"
        tabIndex={0}
        className="m-0 max-h-48 min-w-0 list-none overflow-y-auto rounded-md bg-surface px-3 py-2 font-mono text-code"
      >
        {lines.map(({ kind, text }, index) => (
          <li key={index} className={cn('flex min-w-0 gap-2', kind === 'removed' ? 'text-ink-3' : 'text-ink')}>
            <span aria-hidden className="shrink-0 select-none">
              {kind === 'removed' ? '−' : '+'}
            </span>
            <span className="sr-only">{kind === 'removed' ? 'Removed:' : 'Added:'}</span>
            <span
              className={cn(
                'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]',
                kind === 'removed' && 'line-through',
              )}
            >
              {text === '' ? 'Blank line' : text.replace(/ +$/u, (spaces) => '·'.repeat(spaces.length))}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

// --- Links, the epic's tasks, activity ----------------------------------------

/** The words for a link between two tasks, by the link's type; a type this build does not know is shown as itself. */
const LINK_WORDS: Readonly<Record<string, string>> = {
  related: 'Related',
  'discovered-from': 'Found during',
  duplicates: 'Duplicates',
  supersedes: 'Replaces',
  'merges-after': 'Merges after',
};

/** An external link's words, by its kind. */
const EXTERNAL_WORDS: Readonly<Record<string, string>> = { 'pull-request': 'Pull request', document: 'Document' };

type LinkRow =
  /** `type` is the link's type when the task holds it, and absent for another task's link onto this one. */
  | { kind: 'task'; id: string; title: string | null; status: string | null; type?: string }
  | { kind: 'external'; url: string; title: string; linkKind: string | null };

/** The task's links in groups, each named once: what it waits on, what it holds back, the rest, then pages outside. */
export function linkGroups(
  task: Pick<LiveTask, 'id' | 'status' | 'dependencies' | 'externalLinks' | 'dependents'>,
  siblings: readonly Pick<LiveTask, 'id' | 'title' | 'status' | 'dependencies'>[],
  shownImpactIds?: ReadonlySet<string>,
): { label: string; rows: LinkRow[] }[] {
  const groups = new Map<string, LinkRow[]>();
  const closed = task.status === 'closed';
  const add = (label: string, row: LinkRow) => groups.set(label, [...(groups.get(label) ?? []), row]);
  for (const edge of task.dependencies) {
    if (edge.type === 'parent-child') continue;
    const label = isBlockingLink(edge.type)
      ? closed || edge.status === 'closed'
        ? 'Depends on'
        : 'Waits on'
      : (LINK_WORDS[edge.type] ?? edge.type.charAt(0).toUpperCase() + edge.type.slice(1).replace(/-/g, ' '));
    add(label, { kind: 'task', id: edge.id, title: edge.title, status: edge.status, type: edge.type });
  }
  // The other end of a link: the task's own dependents, which reach across projects, or, from a
  // server that sends none, the links its board's tasks hold onto it.
  const theirs = taskDependents(task, siblings);
  for (const edge of theirs) {
    const row: LinkRow = { kind: 'task', id: edge.id, title: edge.title, status: edge.status };
    // Only the inbound blocks links shown in the impact panel are duplicates.
    if (isBlockingLink(edge.type) && !(edge.type === 'blocks' && shownImpactIds?.has(edge.id))) {
      add(closed || edge.status === 'closed' ? 'Required by' : 'Holds back', row);
    }
    // That task's pull request lands after this one's.
    if (edge.type === 'merges-after') add('Merges before', row);
  }
  for (const link of task.externalLinks ?? []) {
    add(EXTERNAL_WORDS[link.kind ?? ''] ?? 'Link', {
      kind: 'external',
      url: link.url,
      title: link.title,
      linkKind: link.kind,
    });
  }
  const order = ['Waits on', 'Holds back', 'Depends on', 'Required by'];
  return [...groups.entries()]
    .sort(([a], [b]) => (order.indexOf(a) + 1 || order.length + 1) - (order.indexOf(b) + 1 || order.length + 1))
    .map(([label, rows]) => ({ label, rows }));
}

/** The host a link goes to, shown after its title; nothing when the address cannot be read. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

/** A control shown while its line or section is pointed at or holds focus, and always on a touch screen. */
const ON_HOVER = 'opacity-0 focus-visible:opacity-100 pointer-coarse:opacity-100';

function TaskLinks({
  linksId,
  collapsible,
  expanded,
  onToggle,
  task,
  project,
  siblings,
  shownImpactIds,
  adding,
  onAdding,
  canAdd,
  canRemove,
}: {
  linksId: string;
  collapsible: boolean;
  expanded: boolean;
  onToggle: () => void;
  task: LiveTask;
  project: string;
  siblings: readonly LiveTask[];
  shownImpactIds?: ReadonlySet<string> | undefined;
  /** The form that adds a link is open. */
  adding: boolean;
  onAdding: (on: boolean) => void;
  /** Whether this sign-in may link the task to pages outside Ntasks, and to other tasks. */
  canAdd: LinkWrites;
  canRemove: LinkWrites;
}) {
  const save = useFieldSave(task.id, project);
  const groups = linkGroups(task, siblings, shownImpactIds);
  const linked = new Map(siblings.map((sibling) => [sibling.id, sibling]));
  const addable = canAdd.pages || canAdd.tasks;
  // An empty section takes no room; the top bar's menu adds a link.
  if (groups.length === 0 && !(adding && addable)) return null;

  function remove(row: LinkRow) {
    if (row.kind === 'task') {
      if (row.type === undefined) return;
      void save({
        label: 'the link',
        said: 'Removed the link',
        edit: { removeLinks: [row.id] },
        undo: { addLinks: [{ taskId: row.id, type: row.type }] },
      });
      return;
    }
    void save({
      label: 'the link',
      said: 'Removed the link',
      edit: { removeExternalLinks: [row.url] },
      undo: {
        addExternalLinks: [{ url: row.url, title: row.title, ...(row.linkKind ? { kind: row.linkKind } : {}) }],
      },
    });
  }
  // A link another task holds onto this one is changed from that task.
  const removable = (row: LinkRow) =>
    row.kind === 'task' ? row.type !== undefined && canRemove.tasks : canRemove.pages;

  return (
    <section id={linksId} className="group/links flex flex-col gap-1" data-task-links="">
      {collapsible ? (
        <DetailButton
          desktop
          label="Related work and links"
          icon={<LinkIcon aria-hidden />}
          open={expanded}
          contentId={`${linksId}-content`}
          onToggle={onToggle}
        />
      ) : null}
      <div id={`${linksId}-content`} className={cn('flex flex-col gap-1', collapsible && !expanded && 'hidden')}>
        <SectionHeading title="Links">
          {addable && !adding ? (
            <IconButton
              size="sm"
              label="Add link"
              icon={<Plus aria-hidden />}
              onClick={() => onAdding(true)}
              className={cn(ON_HOVER, 'group-hover/links:opacity-100')}
            />
          ) : null}
        </SectionHeading>
        {groups.length > 0 ? (
          <dl className="m-0 flex flex-col">
            {groups.map((group) => (
              <div key={group.label} className="flex gap-2.5 max-sm:flex-col max-sm:gap-0">
                <dt className="w-28 shrink-0 pt-1.5 text-meta font-medium text-ink-3">{group.label}</dt>
                <div className="flex min-w-0 flex-1 flex-col">
                  {group.rows.map((row) => {
                    const related = row.kind === 'task' ? linked.get(row.id) : undefined;
                    // A link may supply only a stored status. A closed link needs its resolution to get the Done tint.
                    const mark = row.kind === 'task' && row.status !== null ? statusMarkOfStored(row.status) : null;
                    const tint =
                      mark === 'done' && related === undefined
                        ? 'closed'
                        : mark && statusTint(mark, related?.resolution);
                    return (
                      <dd
                        key={row.kind === 'task' ? row.id : row.url}
                        className={cn(
                          'group/link m-0 flex min-h-8 min-w-0 items-center gap-1',
                          tint && 'bg-status-tint hover:bg-hover focus-within:bg-hover',
                        )}
                        data-status-tint={tint ?? undefined}
                        {...(row.kind === 'task' ? { 'data-linked-task': row.id } : { 'data-external-link': row.url })}
                      >
                        {row.kind === 'task' ? (
                          <TaskLinkRow row={row} mark={mark} muted={tint === 'closed'} />
                        ) : (
                          <ExternalLinkRow row={row} />
                        )}
                        {removable(row) ? (
                          <IconButton
                            size="sm"
                            label={row.kind === 'task' ? `Remove the link to ${row.id}` : `Remove ${row.title}`}
                            icon={<X aria-hidden />}
                            onClick={() => remove(row)}
                            className={cn(ON_HOVER, 'ms-auto shrink-0 group-hover/link:opacity-100')}
                          />
                        ) : null}
                      </dd>
                    );
                  })}
                </div>
              </div>
            ))}
          </dl>
        ) : null}
        {adding && addable ? (
          <LinkForm task={task} project={project} can={canAdd} onDone={() => onAdding(false)} />
        ) : null}
      </div>
    </section>
  );
}

/** What a sign-in may do to one kind of link: to pages outside Ntasks, and to other tasks. */
interface LinkWrites {
  pages: boolean;
  tasks: boolean;
}

/** What a new link's Kind offers, in the words the Links section groups links under: a page's kinds, then a task's. */
const PAGE_KINDS: readonly { value: string; label: string }[] = [
  { value: 'other', label: 'Link' },
  { value: 'pull-request', label: 'Pull request' },
  { value: 'document', label: 'Document' },
];
const TASK_KINDS: readonly { value: string; label: string }[] = [
  { value: 'blocks', label: 'Waits on' },
  { value: 'related', label: 'Related' },
  { value: 'duplicates', label: 'Duplicates' },
  { value: 'supersedes', label: 'Replaces' },
  { value: 'merges-after', label: 'Merges after' },
];

/**
 * Add a link: first its Kind, then for a page its address and title, both
 * required, or for a task its id. Enter adds, Escape cancels.
 */
function LinkForm({
  task,
  project,
  can,
  onDone,
}: {
  task: LiveTask;
  project: string;
  can: LinkWrites;
  onDone: () => void;
}) {
  const save = useFieldSave(task.id, project);
  const retryKey = useRetryKey();
  const [kind, setKind] = useState(can.pages ? 'other' : 'related');
  const [url, setUrl] = useState('');
  const [title, setTitle] = useState('');
  const [other, setOther] = useState('');
  const [checked, setChecked] = useState(false);
  const [saving, setSaving] = useState(false);
  const toTask = TASK_KINDS.some((option) => option.value === kind);
  const address = httpUrl(url);
  const otherId = other.trim().toLowerCase();
  const urlError = checked && url.trim() !== '' && address === null ? 'Not an http or https address' : null;
  const taskError =
    !checked || otherId === ''
      ? null
      : !isTaskId(otherId)
        ? 'Not a task id'
        : otherId === task.id
          ? 'Another task than this one'
          : null;
  const ready =
    !saving && (toTask ? isTaskId(otherId) && otherId !== task.id : address !== null && title.trim() !== '');

  async function add() {
    setChecked(true);
    if (!ready) return;
    setSaving(true);
    try {
      const saved = toTask ? await addTask() : await addPage();
      if (saved) {
        retryKey.done();
        onDone();
      }
    } finally {
      setSaving(false);
    }
  }

  function addPage() {
    if (address === null) return Promise.resolve(false);
    const link = { url: address, title: title.trim(), kind };
    const held = task.externalLinks?.find((existing) => existing.url === address);
    return save({
      label: 'the link',
      said: 'Added the link',
      edit: { addExternalLinks: [link] },
      // A page the task linked to already keeps its old title and kind on Undo.
      undo: held
        ? { addExternalLinks: [{ url: held.url, title: held.title, ...(held.kind ? { kind: held.kind } : {}) }] }
        : { removeExternalLinks: [address] },
      idempotencyKey: retryKey.keyFor(JSON.stringify(link)),
    });
  }

  function addTask() {
    const link = { taskId: otherId, type: kind };
    const held = task.dependencies.find((edge) => edge.id === otherId);
    // The pair's one link replaces one the other task held onto this one, which Undo cannot put back from here.
    const theirs = (task.dependents ?? []).some((edge) => edge.id === otherId);
    return save({
      label: 'the link',
      said: 'Added the link',
      edit: { addLinks: [link] },
      ...(theirs
        ? {}
        : { undo: held ? { addLinks: [{ taskId: otherId, type: held.type }] } : { removeLinks: [otherId] } }),
    });
  }

  return (
    <form
      className="mt-1 flex flex-col gap-3 rounded-xl bg-surface px-4 py-3.5 inset-ring inset-ring-border"
      data-task-form="link"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void add();
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onDone();
      }}
    >
      <div
        className={cn(
          'grid gap-2 max-sm:grid-cols-1',
          toTask ? 'grid-cols-[140px_minmax(0,1fr)]' : 'grid-cols-[140px_minmax(0,1fr)_minmax(0,1fr)]',
        )}
      >
        <Field label="Kind">
          <Select
            value={kind}
            disabled={saving}
            onChange={(event) => {
              setKind(event.target.value);
              setChecked(false);
            }}
          >
            {can.pages ? (
              <optgroup label="Page">
                {PAGE_KINDS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
            {can.tasks ? (
              <optgroup label="Task">
                {TASK_KINDS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </optgroup>
            ) : null}
          </Select>
        </Field>
        {toTask ? (
          <Field label="Task" required error={taskError}>
            <Input
              autoFocus
              spellCheck={false}
              autoCapitalize="off"
              value={other}
              disabled={saving}
              onChange={(event) => setOther(event.target.value)}
              onBlur={() => setChecked(true)}
            />
          </Field>
        ) : (
          <>
            <Field label="URL" required error={urlError}>
              <Input
                type="url"
                autoFocus
                spellCheck={false}
                autoCapitalize="off"
                value={url}
                disabled={saving}
                onChange={(event) => setUrl(event.target.value)}
                onBlur={() => setChecked(true)}
              />
            </Field>
            <Field label="Title" required>
              <Input value={title} disabled={saving} onChange={(event) => setTitle(event.target.value)} />
            </Field>
          </>
        )}
      </div>
      <div className="flex items-center gap-2">
        <Button variant="primary" type="submit" disabled={!ready} data-task-confirm="link">
          {saving ? 'Adding…' : 'Add link'}
        </Button>
        <Button type="button" variant="ghost" disabled={saving} onClick={onDone}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

const ROW_LINK =
  'flex min-w-0 items-center gap-2 rounded-sm text-sm text-ink-2 no-underline hover:text-ink focus-visible:outline-2 focus-visible:outline-accent';

function TaskLinkRow({
  row,
  mark,
  muted,
}: {
  row: Extract<LinkRow, { kind: 'task' }>;
  mark: ReturnType<typeof statusMarkOfStored> | null;
  muted: boolean;
}) {
  const paths = usePaths();
  return (
    <Link to={paths.task(row.id)} className={ROW_LINK}>
      {mark === null ? (
        <span aria-hidden className="size-3.5 shrink-0 rounded-full border border-dashed border-ink-3" />
      ) : (
        <StatusMark status={mark} muted={muted} label={muted ? 'Closed' : undefined} />
      )}
      <span className="nums shrink-0 text-meta text-ink-3">{row.id}</span>
      <span className="truncate">{row.title ?? ''}</span>
    </Link>
  );
}

function ExternalLinkRow({ row }: { row: Extract<LinkRow, { kind: 'external' }> }) {
  const host = hostOf(row.url);
  const Icon = row.linkKind === 'pull-request' ? GitPullRequest : row.linkKind === 'document' ? FileText : LinkIcon;
  return (
    <a href={row.url} target="_blank" rel="noopener noreferrer" className={ROW_LINK}>
      <Icon aria-hidden size={14} className="shrink-0 text-ink-3" />
      <span className="truncate">{row.title}</span>
      {host ? <span className="shrink-0 text-meta text-ink-3">{host}</span> : null}
    </a>
  );
}

function ParentNotes({
  parent,
  actors,
  nowMs,
}: {
  parent: ParentContext;
  actors: readonly TaskActor[] | undefined;
  nowMs: number;
}) {
  const paths = usePaths();
  if (parent.pinned.length === 0) return null;
  const more = parent.pinnedTotal - parent.pinned.length;
  return (
    <section aria-label="From the parent task" className="flex flex-col gap-4" data-parent-context="">
      <SectionHeading title="From the parent task">
        <Link to={paths.task(parent.id)} className="nums text-sm text-ink-3 no-underline hover:underline">
          {parent.title}
        </Link>
      </SectionHeading>
      <div className="flex flex-col gap-2" data-parent-pinned="">
        <h3 className="m-0 text-xs font-semibold text-ink-2">Pinned for its tasks</h3>
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {parent.pinned.map((comment) => (
            <li key={comment.id} className="flex flex-col gap-1" data-pinned-comment={comment.id}>
              <CommentText source={comment.text} />
              <span className="text-xs text-ink-3">
                {actorOf(comment.author, null, actors).name}
                {comment.createdAt ? ` · ${formatAge(ageMs(nowMs, comment.createdAt))}` : ''}
              </span>
            </li>
          ))}
        </ul>
        {more > 0 ? (
          <Link to={paths.task(parent.id)} className="text-sm text-accent-text no-underline hover:underline">
            {more} more on {parent.id}
          </Link>
        ) : null}
      </div>
    </section>
  );
}

/** Filing, the claim, every comment and the close, oldest first, then the comment box. */
function Activity({
  task,
  project,
  comments,
  actors,
  nowMs,
  collapseOnMobile,
}: {
  task: LiveTask;
  project: string;
  comments: TaskComment[];
  actors: readonly TaskActor[] | undefined;
  nowMs: number;
  collapseOnMobile: boolean;
}) {
  const [open, setOpen] = useState(false);
  const activityId = useId();
  const lastChange = ageMs(nowMs, task.updatedAt);
  const entries = useMemo(() => {
    const out: TimelineEntry[] = [];
    if (task.createdAt) {
      const filer = filedAttribution(task);
      const who = filer ? actorOf(filer.by, filer.model, actors) : null;
      out.push({
        id: 'filed',
        at: task.createdAt,
        kind: 'filed',
        actor: who,
        icon: <Plus />,
        label: who ? (
          <>
            <b>{who.name}</b> filed this
          </>
        ) : (
          'Filed'
        ),
      });
    }
    if (task.startedAt && task.assignee) {
      const who = actorOf(task.assignee, claimedModel(task), actors);
      out.push({
        id: 'claimed',
        at: task.startedAt,
        kind: 'claimed',
        actor: who,
        label: (
          <>
            <b>{who.name}</b> claimed this
          </>
        ),
      });
    }
    for (const comment of comments) {
      const who = actorOf(comment.author, null, actors);
      out.push({
        id: `comment-${comment.id}`,
        at: comment.createdAt,
        kind: 'comment',
        pinned: !!comment.pinned,
        actor: who,
        label: (
          <>
            <b>{who.name}</b> commented
            {comment.pinned ? (
              <span className="ms-2" data-comment-pinned="">
                <Badge>Pinned</Badge>
              </span>
            ) : null}
          </>
        ),
        body: (
          <>
            <CommentText source={comment.text} />
            {comment.test ? <TestRun run={comment.test} /> : null}
          </>
        ),
      });
    }
    if (task.closedAt) {
      const closer = closeAttribution(task);
      const resolution = task.resolution ?? 'done';
      const how = resolution === 'done' ? '' : ` as ${RESOLUTION_LABELS[resolution]}`;
      const who = closer ? actorOf(closer.by, closer.model, actors) : null;
      const accepted = task.closeAcceptance ?? null;
      // A close an agent relayed names the person whose acceptance it records.
      const person =
        accepted && accepted.by !== closer?.by ? (
          <>
            , accepted as done by <b>{actorOf(accepted.by, null, actors).name}</b>
          </>
        ) : accepted ? (
          ' as done on their own call'
        ) : null;
      out.push({
        id: 'closed',
        at: task.closedAt,
        kind: 'closed',
        actor: who,
        icon: <Check />,
        label: who ? (
          <>
            <b>{who.name}</b> closed this{how}
            {person}
          </>
        ) : (
          `Closed${how}`
        ),
        ...(task.closeTest ? { body: <TestRun run={task.closeTest} /> } : {}),
      });
    }
    return out;
  }, [task, comments, actors]);
  return (
    <section className="flex flex-col gap-1" data-task-activity="">
      {collapseOnMobile ? (
        <DetailButton
          label="Activity"
          icon={<ActivityIcon aria-hidden />}
          summary={lastChange === null ? undefined : `${formatAge(lastChange)} ago`}
          open={open}
          contentId={activityId}
          onToggle={() => setOpen(!open)}
        />
      ) : null}
      <div id={activityId} className={cn('flex flex-col gap-1', collapseOnMobile && !open && 'max-lg:hidden')}>
        <div className={cn(collapseOnMobile && 'max-lg:hidden')}>
          <SectionHeading title="Activity" />
        </div>
        <TaskTimeline entries={entries} nowMs={nowMs} composer={<CommentBox id={task.id} project={project} />} />
      </div>
    </section>
  );
}

function CommentBox({ id, project }: { id: string; project: string }) {
  const writable = operationAvailable(useCapabilities(project), 'comment');
  const comment = useCommentOnTask();
  const retryKey = useRetryKey();
  const [text, setText] = useState('');
  if (!writable) return null;
  function send() {
    const words = text.trim();
    if (words === '' || comment.isPending) return;
    comment.mutate(
      { id, project, text: words, idempotencyKey: retryKey.keyFor(`${id}\n${words}`) },
      {
        onSuccess: () => {
          retryKey.done();
          setText('');
          toast.success('Comment added');
        },
        onError: (error) => toast.error(error.message),
      },
    );
  }
  return (
    <form
      className={cn(
        'group/comment mt-2 flex flex-col rounded-lg bg-background inset-ring inset-ring-border',
        'transition-[box-shadow] duration-120 focus-within:inset-ring-accent focus-within:ring-3 focus-within:ring-accent-soft',
      )}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <textarea
        aria-label="Comment"
        placeholder="Comment"
        rows={1}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
          event.preventDefault();
          send();
        }}
        className="max-h-80 min-h-11 w-full resize-none border-0 bg-transparent px-3.5 py-3 text-sm text-ink outline-none field-sizing-content placeholder:text-ink-3 focus:min-h-14"
      />
      <div
        className={cn(
          'items-center justify-end px-2.5 pb-2.5',
          text ? 'flex' : 'hidden group-focus-within/comment:flex',
        )}
      >
        <Button
          type="submit"
          size="sm"
          disabled={text.trim() === '' || comment.isPending}
          aria-keyshortcuts="Meta+Enter Control+Enter"
          data-task-comment=""
        >
          {comment.isPending ? 'Sending…' : 'Comment'}
          <Kbd>⌘↵</Kbd>
        </Button>
      </div>
    </form>
  );
}

export default TaskRoute;
