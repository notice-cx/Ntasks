/**
 * The pages' reads and writes, over the one `TasksApi`. Every write refreshes
 * the board and the task page it changed. Answers to decisions wait in the
 * Undo window (`lib/answer-queue.ts`) before they are sent.
 */
import {
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import { markedStep, type TaskTemplate } from '@ntasks/domain';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { useAnswerQueue, useAreaApi, useTasksApi } from '../api/context';
import { ApiError, type ShownHold, type TasksApi, type WriteOptions } from '../api/client';
import type {
  Account,
  CloseOptions,
  FieldFilters,
  LiveTask,
  LiveTaskDetail,
  LiveTasksPayload,
  NewTask,
  ProjectFields,
  StepMarking,
  TaskChoiceKey,
  TaskEdit,
  TaskMove,
  TaskArea,
  TaskSearch,
  TasksCapabilities,
  Workspace,
} from '../api/types';
import { UNDO_WINDOW_MS, type AnswerSend } from '../lib/answer-queue';
import { KEEP_ANSWER_MS, takeAnswers, type KeptAnswer } from '../lib/kept-answers';
import { choiceName, closeAsReason, RESOLUTION_LABELS, type NotDone } from '../lib/task-model';
import { usePaths } from '../lib/paths';
import { newRequestId } from '../lib/request-id';
import { overtaken, TextChanged, type EditedFrom } from '../lib/text-edit';
import { ACCOUNT_KEY, useAccount, useCallIn, useWorkspace, WORKSPACES_KEY } from './useWorkspace';

/** Until the answer arrives, nothing is offered as writable: a button that
 * appears and then cannot work is a write the person believes happened. */
const UNANSWERED: TasksCapabilities = { live: false, writable: false, reason: null };

export function useCapabilitiesRead() {
  const api = useTasksApi();
  return useQuery({
    queryKey: ['tasks-capabilities'],
    queryFn: ({ signal }) => api.capabilities(signal),
    staleTime: Infinity,
    retry: false,
  });
}

export function useCapabilities(area?: string): TasksCapabilities {
  return areaCapabilities(useCapabilitiesRead().data ?? UNANSWERED, area);
}

export function areaCapabilities(capabilities: TasksCapabilities, area?: string): TasksCapabilities {
  if (area === undefined || capabilities.writableAreas === undefined || capabilities.writableAreas.includes(area))
    return capabilities;
  return { ...capabilities, writable: false, operations: [], editableFields: [] };
}

export function writesAvailable(capabilities: TasksCapabilities): boolean {
  return capabilities.live && capabilities.writable !== false;
}

export const READ_ONLY = 'Read-only: tasks cannot be changed here.';

/**
 * Why a verb is unavailable, as the words written beside it: null when it is
 * available, `unavailable` when this sign-in may not use it, and the empty
 * string while the answer has not arrived, which disables the verb without
 * claiming a reason it does not know yet.
 */
export function verbReason(capabilities: TasksCapabilities, available: boolean, unavailable: string): string | null {
  if (!capabilities.live) return '';
  if (capabilities.writable === false) return READ_ONLY;
  return available ? null : unavailable;
}

export function operationAvailable(capabilities: TasksCapabilities, operation: string): boolean {
  return (
    writesAvailable(capabilities) &&
    (capabilities.operations === undefined || capabilities.operations.includes(operation))
  );
}

export function fieldAvailable(capabilities: TasksCapabilities, field: string): boolean {
  return (
    operationAvailable(capabilities, 'update') &&
    (capabilities.editableFields === undefined || capabilities.editableFields.includes(field))
  );
}

export const AREAS_KEY = ['task-areas'] as const;
export const OPERATOR_HOME_KEY = ['tasks', { view: 'home' }] as const;

export function useTaskAreas() {
  const api = useAreaApi();
  return useQuery<readonly TaskArea[]>({
    queryKey: AREAS_KEY,
    queryFn: ({ signal }) => api.areas(signal),
    staleTime: 60_000,
  });
}

/**
 * A project's icon as an image address the page can draw, or null while it is
 * read, when it has none, or when it could not be read. The icon is read
 * through the API, with the sign-in every other read carries, so it draws on
 * a host's page too; an icon's address changes whenever the icon does, so
 * each is read once.
 */
export function useAreaIcon(icon: string | null | undefined): string | null {
  const api = useAreaApi();
  const read = useQuery<string>({
    queryKey: ['area-icon', icon],
    queryFn: async ({ signal }) => dataAddress(await api.areaIcon(icon!, signal)),
    enabled: typeof icon === 'string' && icon !== '',
    staleTime: Infinity,
    retry: 1,
  });
  return read.data ?? null;
}

/** An image as a data: address, which every page can draw and which needs no releasing. */
async function dataAddress(image: Blob): Promise<string> {
  let binary = '';
  for (const byte of new Uint8Array(await image.arrayBuffer())) binary += String.fromCharCode(byte);
  return `data:${image.type || 'image/png'};base64,${btoa(binary)}`;
}

/**
 * Every named project's board, in the order given. A board is the API's most
 * expensive read (about two database rows per task), so it is read when a
 * page opens, after a write, and when the change feed names a change in its
 * project; never on a timer, and never just because the window regained
 * focus. The app's frame reads every board once and runs the one change feed
 * (`BoardsProvider`); a page that asks for a board here shares that read.
 */
export function useBoards(projects: readonly string[]): UseQueryResult<LiveTasksPayload, Error>[] {
  const api = useTasksApi();
  return useQueries({
    queries: projects.map((project) => ({
      queryKey: ['tasks', project],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.board(project, signal),
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    })),
  });
}

/**
 * Each named project's closed tasks whose change is built or merged, read
 * while `enabled`. They share the board's key as their prefix, so whatever
 * reads a project's board again reads these again too.
 */
export function useDeliveryBoards(
  projects: readonly string[],
  enabled: boolean,
): UseQueryResult<LiveTasksPayload, Error>[] {
  const api = useTasksApi();
  return useQueries({
    queries: projects.map((project) => ({
      queryKey: ['tasks', project, 'delivery'],
      queryFn: ({ signal }: { signal: AbortSignal }) => api.delivery(project, signal),
      enabled,
      staleTime: 15_000,
      refetchOnWindowFocus: false,
    })),
  });
}

/**
 * One project's board with only the tasks holding each value of `fields`,
 * which the server filters. It shares the board's key as its prefix, so
 * whatever reads a project's board again reads this again too.
 */
export function useFilteredBoard(project: string | null, fields: FieldFilters) {
  const api = useTasksApi();
  return useQuery<LiveTasksPayload>({
    queryKey: ['tasks', project, { fields }],
    queryFn: ({ signal }) => api.board(project as string, signal, fields),
    enabled: project !== null && Object.keys(fields).length > 0,
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
}

/** How long the typed text holds still before the server is asked, and the shortest text it is asked for:
 * each search reads unfinished tasks in its scope. */
export const SEARCH_DELAY_MS = 250;
export const SEARCH_MIN_LENGTH = 2;

/**
 * The server's search of the selected Area or the workspace for `text`,
 * asked once the text has held still for `SEARCH_DELAY_MS`. Its key is under
 * the boards', so whatever reads every board again reads it again too.
 * `searching` holds while the answer for the text typed has not arrived.
 */
export function useTaskSearch(text: string, scope: string | null = null) {
  const area = useCapabilities().areaSearch && scope !== null ? scope : undefined;
  const api = useTasksApi();
  const typed = text.trim();
  const wanted = typed.length >= SEARCH_MIN_LENGTH ? typed : '';
  const [asked, setAsked] = useState(wanted);
  useEffect(() => {
    const timer = setTimeout(() => setAsked(wanted), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [wanted]);
  const search = useQuery<TaskSearch>({
    // An object, so no project's key, which is text, can name the same query.
    queryKey: ['tasks', { search: asked, area }],
    queryFn: async ({ signal }) => {
      const { tasks, actors, ...found } = await api.search(asked, signal, area);
      return { ...found, tasks: actors === undefined ? tasks : tasks.map((task) => ({ ...task, actors })) };
    },
    enabled: asked !== '',
    staleTime: 15_000,
    refetchOnWindowFocus: false,
  });
  const current = asked === wanted && wanted !== '';
  return {
    found: current ? (search.data?.tasks ?? []) : [],
    searching: wanted !== '' && (!current || search.isPending),
    failure: current ? search.error : null,
    version: `${asked}:${search.status}:${search.dataUpdatedAt}:${search.errorUpdatedAt}`,
    refetch: () => (current ? search.refetch() : Promise.resolve()),
  };
}

/** A project's custom fields, retired ones included. Fields are defined rarely, so a read lasts a minute. */
export function useAreaFields(project: string | null) {
  const api = useTasksApi();
  return useQuery<ProjectFields>({
    queryKey: ['fields', project],
    queryFn: ({ signal }) => api.fields(project as string, signal),
    enabled: project !== null,
    staleTime: 60_000,
  });
}

/** The templates a new task can start from; none where the server lists none. */
export function useTaskTemplates(): readonly TaskTemplate[] {
  const api = useTasksApi();
  const offered = useCapabilities().taskTemplates === true && api.taskTemplates !== undefined;
  const read = useQuery({
    queryKey: ['task-templates'],
    queryFn: ({ signal }) => api.taskTemplates!(signal),
    enabled: offered,
    staleTime: 60_000,
  });
  return read.data ?? NO_TEMPLATES;
}

const NO_TEMPLATES: readonly TaskTemplate[] = [];

export function useTask(
  id: string,
  project: string | null,
  followFormer = false,
  refetchInterval: number | false = false,
) {
  const api = useTasksApi();
  const client = useQueryClient();
  const supported = project !== null || (followFormer && api.formerTask !== undefined);
  const read = useQuery<LiveTaskDetail>({
    queryKey: ['task', project, id],
    queryFn: async ({ signal }) => {
      if (project !== null) return api.task(id, project, signal);
      const detail = await api.formerTask!(id, signal);
      if (!signal.aborted && detail.task.id !== id)
        client.setQueryData<LiveTaskDetail>(['task', detail.project, detail.task.id], (found) => found ?? detail);
      return detail;
    },
    enabled: supported && id !== '',
    staleTime: 15_000,
    refetchInterval,
  });
  return { ...read, supported };
}

/** A page at a time of work directly waiting on a decision, when the server offers it. */
export function useDecisionImpact(task: { id: string; project: string }, enabled: boolean, answered = false) {
  const api = useTasksApi();
  return useInfiniteQuery({
    queryKey: ['tasks', task.project, 'decision-impact', task.id, answered],
    queryFn: ({ pageParam, signal }) =>
      api.decisionImpact!(task.id, task.project, { after: pageParam, answered }, signal),
    initialPageParam: null as string | null,
    getNextPageParam: (page) => page.next,
    enabled: enabled && api.decisionImpact !== undefined,
    retry: false,
    refetchOnWindowFocus: answered,
  });
}

/**
 * What every write refreshes: the boards and the task pages. A read already on
 * its way started before the write and may answer with what the server held
 * before it, so it is cancelled first and every refresh is a new read.
 * `confirmed` puts what the write changed in the reads the pages hold, which
 * shows it before the new read, or without it when that read fails.
 */
export function useTaskRefresh(): (confirmed?: () => void) => Promise<void> {
  const client = useQueryClient();
  return useCallback(
    async (confirmed) => {
      const keys = [['tasks'], ['task']];
      await Promise.all(keys.map((queryKey) => client.cancelQueries({ queryKey })));
      // Only now: a read cancelled on its way goes back to what it held before.
      confirmed?.();
      await Promise.all(keys.map((queryKey) => client.invalidateQueries({ queryKey })));
    },
    [client],
  );
}

/**
 * A retry key per submission. Pressing again with the same content after a
 * failure reuses the key, so a write the server applied but whose answer was
 * lost is not applied twice; changed content is a new submission with a new
 * key, and `done` forgets the key once the write succeeds.
 */
export function useRetryKey(): { keyFor: (content: string) => string; done: () => void } {
  const last = useRef<{ content: string; key: string } | null>(null);
  return useMemo(
    () => ({
      keyFor: (content: string) => {
        if (last.current?.content !== content) last.current = { content, key: newRequestId() };
        return last.current.key;
      },
      done: () => {
        last.current = null;
      },
    }),
    [],
  );
}

export function useCreateTask() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: NewTask; idempotencyKey?: string }) =>
      api.createTask(input, idempotencyKey === undefined ? undefined : { idempotencyKey }),
    onSuccess: () => refresh(),
  });
}

/** How many times a text edit is sent while other changes to its task keep landing first. */
const EDIT_ATTEMPTS = 3;

/**
 * Edits a task in the workspace its page is in, even when the edit waits for the one before it, or its Undo is
 * pressed, after another workspace opened.
 *
 * With `from`, the task as its page showed it, the edit names the version it was made from. When the task has changed
 * since, it is read again: the edit is sent once more while the texts it replaces are as they were, and otherwise
 * refused as `TextChanged`, with the pages refreshed.
 */
export function useUpdateTask() {
  const api = useTasksApi();
  const { workspaceId } = useWorkspace().workspace;
  const callIn = useCallIn();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: async ({
      id,
      project,
      edit,
      from,
      idempotencyKey,
    }: {
      id: string;
      project: string;
      edit: TaskEdit;
      from?: EditedFrom;
      idempotencyKey?: string;
    }) => {
      const options = idempotencyKey === undefined ? undefined : { idempotencyKey };
      // A server that sends no version takes none.
      const send = (version?: number) =>
        callIn(workspaceId, () =>
          api.updateTask(id, project, version === undefined ? edit : { ...edit, expectedVersion: version }, options),
        );
      if (from === undefined) return send();
      let { version } = from;
      for (let attempt = 1; ; attempt += 1) {
        if (version !== null) {
          try {
            return await send(version);
          } catch (error) {
            const older = error instanceof ApiError && error.code === 'version_conflict';
            if (!older || attempt === EDIT_ATTEMPTS) throw error;
          }
        }
        const { task } = await callIn(workspaceId, () => api.task(id, project));
        if (overtaken(edit, from, task)) {
          await refresh();
          throw new TextChanged();
        }
        version = task.version;
      }
    },
    onSuccess: () => refresh(),
  });
}

/** Moves tasks to a project or an epic, and answers each new id; the reads refresh before it answers. */
export function useMoveTasks() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({ idempotencyKey, ...move }: TaskMove & { idempotencyKey?: string }) =>
      api.moveTasks(move, idempotencyKey === undefined ? undefined : { idempotencyKey }),
    onSuccess: () => refresh(),
  });
}

export function useClaimTask() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({ id, project }: { id: string; project: string }) => api.updateTask(id, project, { claim: true }),
    onSuccess: () => refresh(),
  });
}

export function useCloseTask() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({ id, project, reason, ...options }: { id: string; project: string; reason: string } & CloseOptions) =>
      api.closeTask(id, project, reason, options),
    onSuccess: () => refresh(),
  });
}

export function useCommentOnTask() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({
      id,
      project,
      text,
      idempotencyKey,
    }: {
      id: string;
      project: string;
      text: string;
      idempotencyKey?: string;
    }) => api.comment(id, project, text, idempotencyKey === undefined ? undefined : { idempotencyKey }),
    onSuccess: () => refresh(),
  });
}

/** A person's close of a task as done on their own call, with the criteria they found met. */
export function useAcceptTask() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  const retry = useRetryKey();
  return useMutation({
    mutationFn: ({
      id,
      project,
      met,
      reason,
      proposalVersion,
    }: {
      id: string;
      project: string;
      met: readonly number[];
      reason?: string;
      proposalVersion: string | null;
    }) =>
      api.accept(id, project, met, {
        ...(reason === undefined ? {} : { reason }),
        proposalVersion,
        idempotencyKey: retry.keyFor(JSON.stringify([id, project, met, reason, proposalVersion])),
      }),
    onSuccess: () => {
      retry.done();
      return refresh();
    },
  });
}

/**
 * Puts a mark the server took in the reads the pages hold, as the server
 * records it: the last tick closes the request. Each read keeps its time and
 * its failure, so a page still says when it is not current.
 */
function markHeldStep(client: QueryClient, id: string, marking: StepMarking) {
  const mark = { by: client.getQueryData<Account>(ACCOUNT_KEY)?.name ?? 'You', at: new Date().toISOString() };
  const marked = (task: LiveTask): LiveTask => {
    if (task.id !== id || !task.steps) return task;
    const steps = task.steps.map((step, index) =>
      index === marking.step - 1 ? markedStep(step, marking, mark) : step,
    );
    const closed = steps.every((step) => step.done !== null);
    return { ...task, steps, ...(closed ? { status: 'closed', resolution: 'done', closedAt: mark.at } : {}) };
  };
  const cache = client.getQueryCache();
  for (const list of cache.findAll({ queryKey: ['tasks'] })) {
    const data = list.state.data as { tasks?: readonly LiveTask[] } | undefined;
    if (Array.isArray(data?.tasks)) list.setState({ data: { ...data, tasks: data.tasks.map(marked) } });
  }
  // The same key starts the lists read beside a task's page, such as its closed tasks, which hold no `task`.
  for (const page of cache.findAll({ queryKey: ['task'] })) {
    const data = page.state.data as Partial<LiveTaskDetail> | undefined;
    if (data?.task?.id === id) page.setState({ data: { ...data, task: marked(data.task) } });
  }
}

/** Records a person's tick, note or stuck mark on one step of a request to do steps, right away: a tick is undone by unticking. */
export function useMarkStep() {
  const api = useTasksApi();
  const client = useQueryClient();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({
      id,
      project,
      proposalVersion,
      ...marking
    }: { id: string; project: string; proposalVersion: string | null } & StepMarking) =>
      api.markStep(id, project, marking, { proposalVersion }),
    onSuccess: (_, { id, project: _project, proposalVersion: _version, ...marking }) =>
      refresh(() => markHeldStep(client, id, marking)),
  });
}

/** A person's free of a task someone holds, on their own call. */
export function useReleaseTask() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({ id, project, shown }: { id: string; project: string; shown: ShownHold }) =>
      api.release(id, project, shown),
    onSuccess: () => refresh(),
  });
}

/** A person's request that a task's holder pause, or with `withdraw` its withdrawal. */
export function usePauseTask() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({
      id,
      project,
      shown,
      withdraw,
    }: {
      id: string;
      project: string;
      shown: ShownHold;
      withdraw?: boolean;
    }) =>
      api.pause?.(id, project, shown, withdraw) ??
      Promise.reject(new Error('Asking an agent to pause is unavailable.')),
    onSuccess: () => refresh(),
  });
}

/** Sets a request aside in the person's own Waiting for you until `at`, or with null brings it back now. Answers
 * until when the server set it aside: null when it is back. The refresh can unmount the control that pressed it, so
 * a caller follows up through `mutateAsync`, whose continuation runs either way. */
export function useReviewLater() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({
      id,
      project,
      at,
      proposalVersion,
    }: {
      id: string;
      project: string;
      at: string | null;
      proposalVersion?: string | null;
    }) =>
      api.reviewLater?.(id, project, at, proposalVersion ? { proposalVersion } : {}) ??
      Promise.reject(new Error('Review later is unavailable.')),
    onSuccess: () => refresh(),
  });
}

/** Says that a closed task's change went live, for a deploy no signal reports to Ntasks. */
export function useMarkLive() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: (id: string) => api.markLive(id),
    onSuccess: () => refresh(),
  });
}

export function useDisputeTask() {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  return useMutation({
    mutationFn: ({ id, project }: { id: string; project: string }) => api.dispute(id, project),
    onSuccess: () => refresh(),
  });
}

/** One answer from a person, as one press made it, with the proposal version
 * the page showed when the press was made. */
export type InboxAnswer = {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly proposalVersion?: string | null;
} & (
  | { kind: 'approve' }
  | { kind: 'decline' }
  /** The person achieved the requested outcome themselves, so no agent does it. */
  | { kind: 'performed'; note?: string }
  | { kind: 'answer'; text: string }
  | { kind: 'choose'; option: TaskChoiceKey; label?: string; note?: string }
  /** A close where nothing shipped. A task waiting on a person is declined
   * (`via: "dismiss"`) with the resolution; any other task is closed with it. */
  | { kind: 'close'; resolution: NotDone; note?: string; duplicateOf?: string; via?: 'dismiss' }
);

/** The API call for one answer. */
function sendInboxAnswer(api: TasksApi, answer: InboxAnswer, write: WriteOptions): Promise<void> {
  const shown = { ...write, proposalVersion: answer.proposalVersion ?? null };
  switch (answer.kind) {
    case 'approve':
      return api.resolveGate(answer.id, answer.project, undefined, shown);
    case 'decline':
      return (
        api.declineGate?.(answer.id, answer.project, shown) ??
        Promise.reject(new Error('Declining approvals is unavailable.'))
      );
    case 'performed':
      return api.reportPerformed(answer.id, answer.project, answer.note, shown);
    case 'answer':
      return api.respond(answer.id, answer.project, answer.text, shown);
    case 'choose':
      return api.choose(answer.id, answer.project, answer.option, answer.note, shown);
    case 'close': {
      const other = answer.duplicateOf === undefined ? {} : { duplicateOf: answer.duplicateOf };
      if (answer.via !== 'dismiss') {
        return api.closeTask(answer.id, answer.project, closeAsReason(answer), {
          ...write,
          resolution: answer.resolution,
          ...other,
        });
      }
      const note = answer.note?.trim() ? answer.note.trim() : undefined;
      return api.dismiss(answer.id, answer.project, note, { ...shown, resolution: answer.resolution, ...other });
    }
  }
}

const ANSWERED: Record<InboxAnswer['kind'], string> = {
  approve: 'Approved',
  decline: 'Declined',
  performed: 'Done by you',
  answer: 'Answered',
  choose: 'Chosen',
  close: 'Closed',
};

/** The toast's heading: a pick names its option and a close its resolution,
 * so Undo is offered against what was sent. */
function answeredAs(answer: InboxAnswer): string {
  if (answer.kind === 'choose' && answer.label !== undefined) return `Chose ${choiceName(answer.option, answer.label)}`;
  if (answer.kind === 'close') return `Closed as ${RESOLUTION_LABELS[answer.resolution]}`;
  return ANSWERED[answer.kind];
}

let toastCount = 0;

type AnswerPlace = Pick<Workspace, 'workspaceId' | 'name'>;

/** How an answer is sent and what the person reads when it was not, whichever workspace is open by then. */
function useAnswerSending() {
  const api = useTasksApi();
  const client = useQueryClient();
  const callIn = useCallIn();
  const navigate = useNavigate();
  const paths = usePaths();
  const { switchTo, openNow } = useWorkspace();
  return useMemo(() => {
    const isOpen = ({ workspaceId }: AnswerPlace) => openNow.current === workspaceId;
    // The task opens in its own workspace or not at all: when the person can't open that one any more, the gate opens
    // another, which can hold a task with the same id.
    const openTask = async (answer: InboxAnswer, place: AnswerPlace) => {
      if (!isOpen(place)) {
        const reached = await api.workspaces().catch(() => null);
        if (reached !== null) client.setQueryData(WORKSPACES_KEY, reached);
        if (!reached?.some((row) => row.workspaceId === place.workspaceId)) {
          const problem = reached === null ? `Could not open ${place.name}` : `${place.name} is not available any more`;
          toast.error(problem, { description: answer.title });
          return;
        }
        switchTo(place.workspaceId);
      }
      void navigate(paths.task(answer.id));
    };
    return {
      isOpen,
      send:
        (answer: InboxAnswer, idempotencyKey: string) =>
        ({ workspace, keepalive }: AnswerSend) =>
          callIn(workspace, () =>
            sendInboxAnswer(api, answer, { idempotencyKey, ...(keepalive ? { keepalive: true } : {}) }),
          ),
      /** `named` adds the task's title, for an answer the person did not give on this page. */
      failed(answer: InboxAnswer, place: AnswerPlace, words: string, named = false) {
        const here = isOpen(place);
        toast.error(words, {
          ...(here && !named ? {} : { description: answer.title }),
          // It stays until it is closed: the next answer's toast can cover it.
          duration: Infinity,
          action: { label: here ? 'Open' : `Open in ${place.name}`, onClick: () => void openTask(answer, place) },
        });
      },
    };
  }, [api, client, callIn, navigate, paths, switchTo, openNow]);
}

/** What a refusal says: the server's words, or that the answer was not sent. */
const failureWords = (error: unknown, id: string) =>
  error instanceof Error && error.message !== '' ? error.message : `Could not send ${id}`;

/**
 * Answer one decision. The toast names the task and carries Undo for the
 * window; the call follows; a refusal comes back in the server's words with
 * a way to open the task. Opening another workspace closes that toast, so an
 * answer that arrives after it says so there, with the name of its own.
 */
export function useInboxAnswer(): (answer: InboxAnswer, onConfirmed?: () => void) => void {
  const { rememberWorkspace, answerOrigin } = useTasksApi();
  const client = useQueryClient();
  const queue = useAnswerQueue();
  const refresh = useTaskRefresh();
  const { isOpen, send, failed } = useAnswerSending();
  const {
    workspace: { workspaceId, name },
  } = useWorkspace();
  return useCallback(
    (answer: InboxAnswer, onConfirmed?: () => void) => {
      const captured = Object.freeze({ ...answer });
      const place = { workspaceId, name };
      const retryKey = newRequestId();
      const givenAt = Date.now();
      const signedIn = () =>
        rememberWorkspace === false ? undefined : client.getQueryData<Account>(ACCOUNT_KEY)?.userId;
      const giver = signedIn();
      toastCount += 1;
      const toastId = `answer-${toastCount}`;
      toast.success(answeredAs(answer), {
        id: toastId,
        description: answer.title,
        duration: UNDO_WINDOW_MS,
        action: { label: 'Undo', onClick: () => queue.undoGroup(toastId) },
      });
      queue.schedule({
        workspace: workspaceId,
        id: answer.id,
        group: toastId,
        send: send(captured, retryKey),
        givenAt,
        // An answer can be given before the account is read, so who gave it is asked again as the page closes.
        keep: () => {
          const userId = giver ?? signedIn();
          return userId && answerOrigin
            ? { origin: answerOrigin, userId, workspace: place, answer: captured, retryKey, givenAt }
            : undefined;
        },
        onSent: () => {
          toast.dismiss(toastId);
          if (!isOpen(place)) {
            toast.success(`${answeredAs(answer)} in ${name}`, { description: answer.title });
            return;
          }
          void refresh();
          onConfirmed?.();
        },
        onFailed: (error) => {
          toast.dismiss(toastId);
          failed(captured, place, failureWords(error, answer.id));
        },
        onUndo: () => toast.dismiss(toastId),
      });
    },
    [rememberWorkspace, answerOrigin, client, queue, refresh, isOpen, send, failed, workspaceId, name],
  );
}

/**
 * Sends the answers the last page kept as it closed (`lib/kept-answers.ts`),
 * once it is known who is signed in. One that arrives says nothing: its toast
 * showed when it was given. One that does not says so, with its task.
 */
export function useKeptAnswers(): void {
  const { rememberWorkspace, answerOrigin } = useTasksApi();
  const queue = useAnswerQueue();
  const refresh = useTaskRefresh();
  const { isOpen, send, failed } = useAnswerSending();
  // Sample data can share this browser's storage with a real sign-in, and its account is read elsewhere on the page.
  const remember = rememberWorkspace !== false;
  const account = useAccount(remember).data;
  const userId = account?.userId;
  useEffect(() => {
    if (!remember || !account) return;
    const resend = (kept: KeptAnswer) => {
      const { answer, workspace, retryKey, givenAt } = kept;
      if (Date.now() - givenAt >= KEEP_ANSWER_MS) {
        failed(answer, workspace, 'Answer not sent', true);
        return;
      }
      queue.schedule({
        workspace: workspace.workspaceId,
        id: answer.id,
        send: send(answer, retryKey),
        delayMs: 0,
        givenAt,
        keep: () => kept,
        onSent: () => {
          if (isOpen(workspace)) void refresh();
        },
        onFailed: (error) => failed(answer, workspace, failureWords(error, answer.id), true),
      });
    };
    for (const kept of takeAnswers(answerOrigin, userId)) resend(kept);
  }, [remember, account, answerOrigin, userId, queue, refresh, isOpen, send, failed]);
}

/**
 * Whether a task's row stays hidden while its answer waits or is on its way.
 * The function is a new one whenever the queue changes, so what a page works
 * out from it can be kept until then. `untilRead` is the queue's (`lib/answer-queue.ts`).
 */
export function useAnswerHides({ untilRead = false } = {}): (id: string, fetchedAt: number | null) => boolean {
  const queue = useAnswerQueue();
  const { workspaceId } = useWorkspace().workspace;
  const version = useSyncExternalStore(queue.subscribe, queue.version, queue.version);
  return useMemo(
    () => (id: string, fetchedAt: number | null) => queue.hides(workspaceId, id, fetchedAt, untilRead),
    [queue, workspaceId, version, untilRead],
  );
}
