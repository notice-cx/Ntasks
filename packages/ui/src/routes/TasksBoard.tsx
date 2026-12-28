import { CircleAlert, Inbox, ListFilter, ListOrdered, Plus, Search, Target, X } from 'lucide-react';
import {
  startTransition,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useOptimistic,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from 'react';
import { Link, useLocation, useNavigate, useOutletContext, useSearchParams } from 'react-router-dom';
import { needsSignIn } from '../api/client';
import { useTasksApi } from '../api/context';
import { TaskComposer } from '../components/TaskComposer';
import { PageSkeleton, ReadBanner, ReadFailed } from '../components/surface';
import { Badge, Count } from '../components/ui/badge';
import { Button, IconButton } from '../components/ui/button';
import { Tabs } from '../components/ui/choice';
import { EmptyState } from '../components/ui/empty-state';
import { Field, Input, Select } from '../components/ui/field';
import { Kbd } from '../components/ui/kbd';
import { Popover, PopoverContent, PopoverTrigger } from '../components/ui/popover';
import { GroupHeader } from '../components/ui/row';
import { BarSpacer, TopBar } from '../components/ui/shell';
import { StatusMark } from '../components/ui/symbols';
import type { FieldFilters, LiveTask, TaskField } from '../api/types';
import { useBoard, type Board } from '../hooks/useBoard';
import { useMedia } from '../hooks/useMedia';
import { useNow } from '../hooks/useNow';
import { useCanManageRules } from '../hooks/useRules';
import {
  operationAvailable,
  READ_ONLY,
  useAnswerHides,
  useCapabilities,
  useAreaFields,
  areaCapabilities,
  writesAvailable,
} from '../hooks/useTasks';
import {
  FIELD_FILTER_PREFIX,
  boardFiltersOf,
  groupRows,
  isWork,
  NO_FILTERS,
  type BoardFilters,
} from '../lib/board-read';
import { useReviewFirst } from '../lib/decisions';
import { readEpics } from '../lib/epics';
import { fieldMatches, filterValueText, isKnownFieldType } from '../lib/custom-fields';
import { ageMs, fieldKeyName, formatAge, formatInt } from '../lib/format';
import { composeRequested, COMPOSE_STATE, searchRequested } from '../lib/page-state';
import { areaFilter, isHomeLocation, setAreaFilter, usePaths } from '../lib/paths';
import { PRIORITY_LABELS, STATUS_MARK_LABELS, type StatusMark as StatusMarkKey } from '../lib/symbols';
import { actorKey, byDefaultOrder } from '@ntasks/domain';
import { actorLabel, PRIORITY_BANDS, TASK_STATUSES, type BoardTask } from '../lib/task-model';
import { WaitingGroup } from './tasks/ask-queue';
import { LaterGroup } from './tasks/review-later';
import { queueReturnIds } from './tasks/request-summary';
import { EpicsSummary, EpicsView } from './tasks/epics-view';
import { isInNext } from './tasks/next';
import { SortMenu } from './tasks/sort-menu';
import { sorted, sortOf, sortParams, type PageSort } from '../lib/task-sort';
import { TaskRow, type RowContext } from './tasks/task-row';
import { usePageTitle } from '../lib/page-title';

/** Tailwind's `max-sm`: below it the top bar has no room for the search field. */
const PHONE = '(width < 40rem)';

/** Tailwind's `max-md`: below it the top bar has no room for the views. */
const NARROW = '(width < 48rem)';

/** Rows a group shows per press: enough to fill a laptop screen. */
const PAGE_ROWS = 25;

/** A row's height in pixels, as `Row` draws it (`h-9`). */
const ROW_PX = 36;

/** Rows the first frame after a change of view or order draws: as many as the window is tall enough to show. */
function firstFrameRows(): number {
  return Math.ceil(window.innerHeight / ROW_PX);
}

/** The board's views. Waiting for you is the sidebar's; the tabs offer the rest, and Epics while one project is in view. */
const VIEWS = ['all', 'active', 'done', 'waiting', 'epics'] as const;
type View = (typeof VIEWS)[number];
type TaskView = Exclude<View, 'epics'>;
const TABS: readonly { value: View; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'done', label: 'Done' },
];
const EPICS_TAB: { value: View; label: string } = { value: 'epics', label: 'Epics' };

/** Each view of tasks by name, as the tab's title leads with it. */
const VIEW_NAMES: Readonly<Record<TaskView, string>> = {
  all: 'Tasks',
  active: 'Active',
  done: 'Done',
  waiting: 'Waiting for you',
};

/** The groups each view of tasks shows, in order; Waiting for you is drawn by its own component. */
const VIEW_GROUPS: Readonly<Record<TaskView, readonly StatusMarkKey[]>> = {
  all: ['waiting', 'in-progress', 'open', 'blocked', 'parked', 'done'],
  active: ['waiting', 'in-progress', 'open', 'blocked'],
  done: ['done'],
  waiting: ['waiting'],
};

const NO_ROWS: ReadonlySet<string> = new Set();

/** A project's epics when its read named none. */
const NO_PROGRESS: ReadonlyMap<string, { closed: number; total: number }> = new Map();

/** The filters a person sets in the Filter menu, each a part of the address. */
const FILTER_NAMES = ['project', 'status', 'priority', 'assignee', 'label'] as const;

function viewOf(value: string | null): View {
  return VIEWS.find((view) => view === value) ?? 'all';
}

/** The name of whoever a filter names, as one of their tasks shows them; a filter names them by any spelling. */
function holderLabel(assignee: string, tasks: readonly BoardTask[]): string {
  const held = tasks.find((task) => task.assignee !== null && actorKey(task.assignee) === actorKey(assignee));
  return held?.assignee ? actorLabel(held.assignee, held.actors) : actorLabel(assignee);
}

/**
 * The board, at the base path itself: every project's tasks on one board,
 * grouped by status, with what waits for you first and answered in place.
 * The view, the search and the filters are the address, so a narrowed board
 * is a link; `?new=1` opens the composer. A row with a box open under it stays through a read that fails, with what is
 * typed in it.
 */

export function TasksBoard({ scoped = false }: { scoped?: boolean }) {
  const context = useOutletContext<{ key: string; name: string } | undefined>();
  const project = scoped ? (context ?? null) : null;
  const now = useNow();
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const paths = usePaths();
  const hasHome = useTasksApi().home !== undefined;
  const reviewFirst = useReviewFirst();
  const canManageRules = useCanManageRules();
  const navigate = useNavigate();
  const capabilities = useCapabilities(project?.key ?? areaFilter(params) ?? undefined);
  const writable = writesAvailable(capabilities);
  const canCreate = operationAvailable(capabilities, 'create');
  const filters = boardFiltersOf(params, project?.key ?? areaFilter(params));
  const named = sortOf(params);
  // Every address is read into a new object; one order keeps one object, so the groups sorted by it are kept.
  const addressSort = useMemo(() => named, [named?.by, named?.direction]);
  // React Router changes the address in a transition, and the browser paints a frame before it runs. A view or an
  // order picked here is shown at once instead, so its rows are drawn in the frame that paints the press.
  const requested = viewOf(params.get('view'));
  const [asked, showView] = useOptimistic(requested);
  const [sort, showSort] = useOptimistic(addressSort);
  const composing = canCreate && (params.get('new') === '1' || composeRequested(location.state));
  /** The rows with a box open under them, by task id. */
  const [openRows, setOpenRows] = useState(NO_ROWS);
  const onBox = useCallback(
    (id: string, open: boolean) =>
      setOpenRows((current) => {
        const next = new Set(current);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const [approvalLeads, setApprovalLeads] = useState(false);
  // A filter by custom field narrows the server's read to the tasks holding the value, which would shrink every
  // epic's counts; the Epics view reads the whole project and keeps those filters in the address for the task views.
  const board = useBoard(asked === 'epics' ? { ...filters, fields: {} } : filters, { keepRows: openRows });
  // A failed Area list or an ended session takes the board's place, unless that would drop what someone is typing.
  const stopped = openRows.size === 0 ? board.readFailure : null;
  // Epics are one project's: the tab is offered, and its address honoured, only while one project is in view.
  const epicsProject = board.projects.length === 1 && board.fieldProject !== null ? (board.projects[0] ?? null) : null;
  const epicsView = asked === 'epics' && epicsProject !== null;
  const view: TaskView = asked === 'epics' ? 'all' : asked;
  const tabs = epicsProject === null ? TABS : [...TABS, EPICS_TAB];
  const tabValue: View = epicsView ? 'epics' : view;
  // One set of views: in the top bar, or below 768 px on a row of its own under it.
  const narrow = useMedia(NARROW);
  const views = <Tabs label="View" items={tabs} value={tabValue} onChange={pickView} />;
  const epics = useMemo(
    () =>
      epicsView && epicsProject !== null && epicsProject.ok
        ? readEpics(epicsProject, board.statuses, board.held)
        : null,
    [epicsView, epicsProject, board.statuses, board.held],
  );
  // The tab's title: the view and its count, or the search, then the one project in view.
  const viewCount = epicsView
    ? (epics?.byId.size ?? 0)
    : view === 'waiting'
      ? board.inbox.length
      : board.allTasks.filter((task) =>
          view === 'done'
            ? task.status === 'closed'
            : task.status !== 'closed' && (view === 'all' || task.status !== 'deferred'),
        ).length;
  const viewName = epicsView ? 'Epics' : VIEW_NAMES[view];
  const searched = filters.q.trim();
  usePageTitle(
    searched !== '' ? `Search “${searched}”` : board.loading ? viewName : `${viewName} (${formatInt(viewCount)})`,
    project?.name ?? epicsProject?.name,
  );
  const fieldDefinitions = useAreaFields(board.fieldProject).data?.fields ?? [];
  // A filter by custom field holds only while its project is the one in view.
  const fieldFilters = board.fieldProject === null ? {} : filters.fields;
  const hides = useAnswerHides();
  const search = useRef<HTMLInputElement>(null);
  const phoneField = useRef<HTMLInputElement>(null);
  const [phoneSearch, setPhoneSearch] = useState(false);
  // A request to focus the phone's field, kept until the field has mounted.
  const [focusPhone, setFocusPhone] = useState<number | null>(null);
  const searchStamp = searchRequested(location.state);
  const waiting = view === 'waiting';
  const longQueue = board.inbox.length > 8;
  const showSearch = !waiting || longQueue || filters.q !== '' || searchStamp !== null || phoneSearch;
  const showFilters =
    !waiting ||
    longQueue ||
    params.has('area') ||
    params.has('project') ||
    ['assignee', 'status', 'priority', 'label'].some((name) => params.has(name)) ||
    Object.keys(fieldFilters).length > 0;
  const queue = new URLSearchParams(params);
  for (const name of ['view', 'new', 'task', 'sort', 'direction']) queue.delete(name);
  setAreaFilter(queue, filters.project === 'all' ? null : filters.project);
  const focus = queue.size ? paths.focus + '?' + queue : paths.focus;
  const returnTo = `${location.pathname}${location.search}${location.hash}`;

  // `/` or the sidebar's search button asked for the search field: the top
  // bar's, or on a phone, where the top bar has no room for it, the field under it.
  useEffect(() => {
    if (searchStamp === null) return;
    if (window.matchMedia(PHONE).matches) {
      setPhoneSearch(true);
      setFocusPhone(searchStamp);
    } else search.current?.focus();
  }, [searchStamp]);
  useEffect(() => {
    if (focusPhone !== null) phoneField.current?.focus();
  }, [focusPhone]);

  // The embedded Home shares the base path. Keep the inventory address when its last filter clears.
  function inventoryParams(query: URLSearchParams) {
    if (hasHome && query.size === 0 && isHomeLocation(paths, { ...location, search: '', hash: '' }))
      query.set('view', 'all');
    return query;
  }

  function setParam(name: string, value: string) {
    const next = new URLSearchParams(params);
    const field = name.startsWith(FIELD_FILTER_PREFIX);
    // Each filter's default leaves the address. A field's value is never a default.
    if (name === 'project') setAreaFilter(next, value === 'all' || value === '' ? null : value);
    else if ((name !== 'q' && !field && value === 'all') || value === '') next.delete(name);
    else next.set(name, value);
    // Each project defines its own fields, so another project drops the filters by them.
    if (name === 'project') {
      for (const key of [...next.keys()]) if (key.startsWith(FIELD_FILTER_PREFIX)) next.delete(key);
    }
    setParams(inventoryParams(next), { replace: true });
  }

  /** Clears the search and the filters, keeping the view of tasks and the sort; Epics, being one project's, goes with the project. */
  function clearFilters() {
    const kept = new URLSearchParams(asked === 'all' || asked === 'epics' ? {} : { view: asked });
    for (const name of ['sort', 'dir']) {
      const value = params.get(name);
      if (value !== null) kept.set(name, value);
    }
    setParams(inventoryParams(kept), { replace: true });
  }

  function pickView(next: View) {
    startTransition(() => {
      showView(next);
      setParam('view', next);
    });
  }

  /** Puts the sort chosen in the address; each list's own order takes none. */
  function pickSort(next: PageSort | null) {
    const query = new URLSearchParams(params);
    for (const [name, value] of Object.entries(sortParams(next))) {
      if (value === '') query.delete(name);
      else query.set(name, value);
    }
    startTransition(() => {
      showSort(next);
      setParams(inventoryParams(query), { replace: true });
    });
  }

  function openComposer() {
    void navigate(
      { pathname: location.pathname, search: location.search },
      { replace: true, state: { [COMPOSE_STATE]: true } },
    );
  }

  function closeComposer() {
    const next = new URLSearchParams(params);
    next.delete('new');
    const query = inventoryParams(next).toString();
    void navigate({ pathname: location.pathname, search: query ? `?${query}` : '' }, { replace: true, state: null });
  }

  const searchField = (className: string, ref?: Ref<HTMLInputElement>) => (
    <Input
      ref={ref}
      type="search"
      aria-label="Search tasks"
      aria-keyshortcuts="/"
      placeholder="Search tasks"
      icon={<Search aria-hidden />}
      end={<Kbd className="max-sm:hidden">/</Kbd>}
      boxClassName={className}
      value={filters.q}
      onChange={(event) => setParam('q', event.target.value)}
      data-tasks-search=""
    />
  );

  const bar = (
    <TopBar title={project ? null : view === 'waiting' ? 'Waiting for you' : 'Tasks'} compact={project !== null}>
      {narrow || waiting ? null : views}
      {epics !== null ? <EpicsSummary read={epics} /> : null}
      <BarSpacer />
      {showSearch ? (
        <>
          {searchField('w-60 max-lg:w-44 max-sm:hidden', search)}
          <IconButton
            label="Search"
            className="sm:hidden"
            icon={<Search aria-hidden />}
            aria-expanded={phoneSearch}
            onClick={() => {
              if (!phoneSearch) setFocusPhone(Date.now());
              setPhoneSearch(!phoneSearch);
            }}
          />
        </>
      ) : null}
      {!waiting || longQueue || sort !== null ? <SortMenu sort={sort} onPick={pickSort} /> : null}
      {!showFilters || epicsView ? null : (
        <FilterMenu
          scoped={project !== null}
          board={board}
          filters={filters}
          fieldFilters={fieldFilters}
          fields={fieldDefinitions}
          onPick={setParam}
        />
      )}
      {waiting ? (
        board.inbox.length > 0 ? (
          <Button asChild variant="ghost" size="sm">
            <Link to={focus} state={{ returnTo }} aria-keyshortcuts="F" data-focus-link="">
              <Target aria-hidden />
              {reviewFirst ? (
                'Review decisions'
              ) : (
                <>
                  <span className="max-sm:hidden">Review one at a time</span>
                  <span className="sm:hidden">Focus</span>
                </>
              )}
              <Kbd className="max-sm:hidden">F</Kbd>
            </Link>
          </Button>
        ) : null
      ) : (
        <Button
          // The board has one filled button: an approval to answer or an open box takes it from New task.
          variant={approvalLeads || openRows.size > 0 ? 'secondary' : 'primary'}
          disabled={!canCreate}
          onClick={openComposer}
          aria-label="New task"
          aria-keyshortcuts="C"
          className="max-sm:w-9 max-sm:px-0"
          data-new-task=""
        >
          <Plus aria-hidden strokeWidth={2} />
          <span className="max-sm:hidden">New task</span>
          <Kbd className="max-sm:hidden">C</Kbd>
        </Button>
      )}
    </TopBar>
  );

  let body: ReactNode;
  if (stopped !== null) {
    body = (
      <div className="p-6 max-sm:p-4">
        <ReadFailed
          title="Couldn't load your Areas"
          error={stopped}
          retrying={board.fetching}
          onRetry={() => void board.refetch()}
        />
      </div>
    );
  } else if (board.loading || (project && board.pending.length > 0)) {
    body = (
      <div className="p-6 max-sm:p-4">
        <PageSkeleton shape="list" />
      </div>
    );
  } else if (board.available.length === 0) {
    body = <EmptyState icon={<Inbox />} title="No Areas yet" />;
  } else if (epicsView) {
    body =
      epics === null ? (
        <EmptyState icon={<CircleAlert />} title="This Area's tasks could not be read" />
      ) : (
        <EpicsView read={epics} q={filters.q} sort={sort} nowMs={now} />
      );
  } else {
    body = (
      <Groups
        board={board}
        view={view}
        filters={filters}
        narrowedByFields={Object.keys(fieldFilters).length > 0}
        hides={hides}
        now={now}
        sort={sort}
        boxOpen={openRows.size > 0}
        onBox={onBox}
        onApprovalLeads={setApprovalLeads}
      />
    );
  }

  return (
    <div className="flex min-h-full flex-col" data-tasks-board="">
      {bar}
      {narrow && !waiting ? (
        <div className="border-b border-border px-4 py-1.5" data-narrow-views="">
          {views}
        </div>
      ) : null}
      {phoneSearch || filters.q !== '' ? (
        <div className="border-b border-border px-4 py-2 sm:hidden" data-phone-search="">
          {searchField('w-full', phoneField)}
        </div>
      ) : null}
      <ActiveFilters
        scoped={project !== null}
        // The filters other than the project and the search narrow tasks, so the Epics view sets them aside.
        filters={epicsView ? { ...NO_FILTERS, project: filters.project, q: filters.q } : filters}
        fieldFilters={epicsView ? {} : fieldFilters}
        fields={fieldDefinitions}
        board={board}
        onPick={setParam}
        onClear={clearFilters}
      />
      {waiting && canManageRules ? (
        <div className="flex justify-end border-b border-border px-4 py-1.5 sm:px-6">
          <Button variant="ghost" asChild>
            <Link
              to={`${paths.rules}?write=1${filters.project === 'all' ? '' : '&area=' + encodeURIComponent(filters.project)}`}
            >
              Set a rule
            </Link>
          </Button>
        </div>
      ) : null}
      {capabilities.live && !writable ? (
        <p className="m-0 border-b border-border px-5.5 py-2 text-label text-ink-2" data-tasks-readonly="">
          {READ_ONLY}
        </p>
      ) : null}
      {board.readFailure !== null && stopped === null ? (
        <ReadBanner
          title="Couldn't load your Areas"
          error={board.readFailure}
          retrying={board.fetching}
          onRetry={() => void board.refetch()}
          data-areas-unread=""
        />
      ) : null}
      {stopped === null && !needsSignIn(board.readFailure) && board.broken.length > 0 ? (
        <ReadBanner
          title={`${
            board.broken.length === 1
              ? '1 Area could not be read'
              : `${formatInt(board.broken.length)} Areas could not be read`
          }:`}
          onRetry={() => void board.refetch()}
          data-projects-unread=""
        >
          {board.broken.map((project) => project.name).join(', ')}
        </ReadBanner>
      ) : null}
      {board.searchFailure !== null ? (
        <ReadBanner title="Couldn't search every Area" onRetry={() => void board.refetch()} data-search-failed="" />
      ) : null}
      {composing ? (
        <TaskComposer
          open
          onClose={closeComposer}
          projects={board.active.filter((row) => writesAvailable(areaCapabilities(capabilities, row.key)))}
          loading={board.catalog.isPending}
          prefill={filters.project === 'all' ? null : { project: filters.project }}
        />
      ) : null}
      {body}
    </div>
  );
}

/** The board's groups in the view's order, each folding, each showing 25 rows a press. */
function Groups({
  board,
  view,
  filters,
  narrowedByFields,
  hides,
  now,
  sort,
  boxOpen,
  onBox,
  onApprovalLeads,
}: {
  board: Board;
  view: TaskView;
  filters: BoardFilters;
  /** A filter by custom field holds, which the server applied. */
  narrowedByFields: boolean;
  hides: (id: string, fetchedAt: number | null) => boolean;
  now: number;
  /** The order chosen in the Sort menu; null keeps each group's own. */
  sort: PageSort | null;
  /** A box is open under a row. */
  boxOpen: boolean;
  onBox: RowContext['onBox'];
  /** Told whether the waiting group has an approval to answer in place. */
  onApprovalLeads: (leads: boolean) => void;
}) {
  // A search opens Done too, since a pasted id is often a closed task's; each keeps its own folds.
  const searched = filters.q.trim() !== '';
  const [boardFolds, setBoardFolds] = useState<ReadonlySet<StatusMarkKey>>(() => new Set(['done']));
  const [searchFolds, setSearchFolds] = useState<ReadonlySet<StatusMarkKey>>(() => new Set());
  const [folded, setFolded] = searched ? [searchFolds, setSearchFolds] : [boardFolds, setBoardFolds];
  const [shown, setShown] = useState<Partial<Record<string, number>>>({});
  const location = useLocation();
  const groupsRef = useRef<HTMLDivElement>(null);
  const restored = useRef<string | null>(null);
  // Focus's way back names the rows it showed, from whichever view opened it.
  const returnIds = queueReturnIds(location.state);
  useLayoutEffect(() => {
    const region = groupsRef.current;
    if (!region || returnIds.length === 0 || restored.current === location.key) return;
    const rows = [...region.querySelectorAll<HTMLElement>('[data-inbox-row]')];
    const previous = returnIds
      .map((id) => rows.find((row) => row.dataset.inboxRow === id))
      .find((row) => row !== undefined);
    (previous?.querySelector('a') ?? rows[0]?.querySelector('a') ?? region).focus();
    restored.current = location.key;
  });
  // A change of view or order draws a screen of rows at once and the rest just after, so the rows a
  // person sees change within a frame however many the groups hold.
  const layout = `${view}:${sort?.by ?? ''}:${sort?.direction ?? ''}`;
  const [drawn, setDrawn] = useState(layout);
  useEffect(() => {
    if (drawn !== layout) startTransition(() => setDrawn(layout));
  }, [drawn, layout]);
  let room = drawn === layout ? Infinity : firstFrameRows();
  /** How many of a group's rows this draw shows: up to its limit, within the first frame's rows left. */
  const take = (total: number, limit: number) => {
    const count = Math.min(total, limit, room);
    room -= count;
    return count;
  };
  const projects = useMemo(
    () => new Map([...board.projects, ...board.lastRead].map((project) => [project.key, project])),
    [board.projects, board.lastRead],
  );
  /** The number a group's heading shows. A row kept from an earlier read may no longer be current, so it is not
   * counted, and a group of such rows alone shows no number: 0 would say that nothing is there. */
  const countOf = (rows: readonly BoardTask[]) => {
    const current = rows.filter((task) => !board.kept.has(task.id)).length;
    return current === 0 && rows.length > 0 ? undefined : current;
  };
  const tasksById = useMemo(() => new Map(board.allTasks.map((task) => [task.id, task])), [board.allTasks]);
  // Worked out once per read and answer, so a change of view, of folds or of order alone does not group every task again.
  const grouped = useMemo(() => {
    const fetchedAt = (task: BoardTask) => projects.get(task.project)?.fetchedAt ?? null;
    // An answered decision leaves its group at once, while its Undo window runs and until a later read says what the server holds.
    const inbox = board.inbox.filter((task) => !hides(task.id, fetchedAt(task)));
    const visible = board.rows.filter((task) => !hides(task.id, fetchedAt(task)));
    const canStart = (task: BoardTask) => task.ready && task.assignee === null;
    const next = view === 'all' ? visible.filter(isInNext) : [];
    // A search keeps its own order, best match first.
    if (!searched) next.sort((a, b) => Number(canStart(b)) - Number(canStart(a)) || byDefaultOrder(a, b));
    const rows = groupRows(
      view === 'all' ? visible.filter((task) => !isInNext(task)) : visible,
      board.statuses,
      board.held,
    );
    rows.waiting = [...inbox, ...rows.waiting];
    return { rows, next };
  }, [board.inbox, board.rows, board.statuses, board.held, projects, hides, view, searched]);
  // Only the groups drawn open are sorted, so a folded Done group of a thousand tasks costs a change of order nothing.
  const isOpen = (mark: StatusMarkKey) => mark === 'waiting' || view === 'done' || !folded.has(mark);
  const sortedMarks = VIEW_GROUPS[view].filter(isOpen).join(' ');
  const groups = useMemo(() => {
    if (sort === null) return grouped.rows;
    const next = { ...grouped.rows };
    for (const mark of sortedMarks.split(' ') as StatusMarkKey[]) next[mark] = sorted(grouped.rows[mark], sort);
    return next;
  }, [grouped, sort, sortedMarks]);
  const capabilities = useCapabilities();
  const actionable = (task: BoardTask) =>
    projects.get(task.project)?.ok === true && writesAvailable(areaCapabilities(capabilities, task.project));
  // The holders of every task read for the projects in view, not only of the rows the filters keep, and of rows only the search found.
  // Kept as one list per read: a row compares its context field by field, so a new list would draw every row again.
  const people = useMemo(
    () => [...board.allTasks, ...board.rows].flatMap((task) => (task.assignee ? [task.assignee] : [])),
    [board.allTasks, board.rows],
  );
  const contextOf = (task: BoardTask): RowContext => ({
    capabilities: areaCapabilities(capabilities, task.project),
    statuses: board.statuses,
    held: board.held,
    epicProgress: projects.get(task.project)?.epicProgress ?? NO_PROGRESS,
    actionable: actionable(task),
    people,
    age: formatAge(ageMs(now, task.updatedAt)),
    nowMs: now,
    onBox,
  });
  // What waits on a person shows how long it has waited: an edit by an agent moves its last change, not its creation.
  const waitingContextOf = (task: BoardTask): RowContext => {
    const since = ageMs(now, task.createdAt);
    const age = formatAge(since);
    // A task with no creation time recorded shows `unknown` and no tip.
    return { ...contextOf(task), age, ...(since === null ? {} : { ageTitle: `Created ${age} ago` }) };
  };
  const marks = VIEW_GROUPS[view].filter((mark) => groups[mark].length > 0);
  // The requests set aside for later follow the ones waiting for you, in each view that lists those.
  const laterGroup =
    VIEW_GROUPS[view].includes('waiting') && board.later.length > 0 ? (
      <LaterGroup
        tasks={board.later}
        laterUntil={board.laterUntil}
        areaNameOf={(task) => projects.get(task.project)?.name ?? task.project}
      />
    ) : null;
  const filtered =
    narrowedByFields ||
    FILTER_NAMES.some(
      (name) => name !== 'project' && (name === 'label' ? filters.label !== '' : filters[name] !== 'all'),
    );

  // Outside Waiting for you, a Later list is the view's one group rather than something under an empty one.
  if (marks.length === 0 && grouped.next.length === 0 && (view === 'waiting' || laterGroup === null)) {
    if (board.searching) return <EmptyState icon={<Search />} title="Searching…" />;
    if (searched && board.searchFailure !== null) return null;
    const area = board.catalog.data?.find(({ key, areaId }) => key === filters.project || areaId === filters.project);
    let title: string;
    if (searched) title = view === 'waiting' ? 'No requests match this search' : 'No tasks match this search';
    else if (filtered || (filters.project !== 'all' && !area))
      title = view === 'waiting' ? 'No requests match these filters' : 'No tasks match these filters';
    else if (view === 'waiting') {
      title = area ? `Nothing is waiting for you in ${area.name}` : 'Nothing is waiting for you';
    } else title = view === 'done' ? 'No tasks done lately' : 'No tasks yet';
    return (
      <div ref={groupsRef} tabIndex={view === 'waiting' ? -1 : undefined}>
        <EmptyState icon={searched || filtered ? <Search /> : <Inbox />} title={title} />
        {laterGroup}
      </div>
    );
  }

  // Only a group drawn up to its limit offers more.
  const more = (mark: string, total: number, limit: number, drawnRows: number) =>
    total > limit && drawnRows === limit ? (
      <div className="border-b border-border px-5.5 py-1.5 max-sm:px-4">
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setShown((current) => ({ ...current, [mark]: limit + PAGE_ROWS }))}
          data-tasks-more=""
        >
          Show {formatInt(Math.min(total - limit, PAGE_ROWS))} more
        </Button>
      </div>
    ) : null;

  // Each group keeps its place among the others whichever of them are empty, so a box open in a row stays open.
  const waitingGroup = () => {
    const rows = groups.waiting;
    const limit = shown.waiting ?? PAGE_ROWS;
    const returnIndex = returnIds.map((id) => rows.findIndex((row) => row.id === id)).find((index) => index >= 0);
    const throughReturn = Math.ceil(((returnIndex ?? -1) + 1) / PAGE_ROWS) * PAGE_ROWS;
    const waitingLimit = Math.max(limit, throughReturn);
    const drawnRows = take(rows.length, waitingLimit);
    return (
      <WaitingGroup
        asks={rows.slice(0, drawnRows)}
        count={countOf(rows)}
        reviewOnly={view === 'waiting'}
        areaNameOf={(task) => projects.get(task.project)?.name ?? task.project}
        areaScope={filters.project === 'all' ? null : filters.project}
        tasksById={tasksById}
        deploysOf={(task) => board.catalog.data?.find(({ key }) => key === task.project)?.deploys === true}
        contextOf={waitingContextOf}
        writable={actionable}
        boxOpen={boxOpen}
        onApprovalLeads={onApprovalLeads}
        more={more('waiting', rows.length, waitingLimit, drawnRows)}
      />
    );
  };
  const nextLimit = shown.next ?? PAGE_ROWS;
  const nextGroup = () => {
    const rows = sorted(grouped.next, sort);
    const drawnRows = take(rows.length, nextLimit);
    return (
      <section aria-label="Next" data-group="next">
        <GroupHeader mark={<ListOrdered aria-hidden size={15} />} label="Next" count={countOf(rows)} />
        {rows.slice(0, drawnRows).map((task) => (
          <TaskRow key={task.id} task={task} context={contextOf(task)} />
        ))}
        {more('next', rows.length, nextLimit, drawnRows)}
      </section>
    );
  };
  return (
    <div ref={groupsRef} tabIndex={view === 'waiting' ? -1 : undefined} className="pb-6" data-task-groups="">
      {marks.includes('waiting') ? waitingGroup() : null}
      {laterGroup}
      {view === 'all' && grouped.next.length > 0 ? nextGroup() : null}
      {marks.map((mark) => {
        if (mark === 'waiting') return null;
        const rows = groups[mark];
        const limit = shown[mark] ?? PAGE_ROWS;
        // In the Done view the one group stays open.
        const open = isOpen(mark);
        const drawnRows = open ? take(rows.length, limit) : 0;
        return (
          <section key={mark} aria-label={STATUS_MARK_LABELS[mark]} data-group={mark}>
            <GroupHeader
              mark={<StatusMark status={mark} label={null} />}
              label={STATUS_MARK_LABELS[mark]}
              count={countOf(rows)}
              {...(view === 'done'
                ? {}
                : {
                    open,
                    onToggle: () =>
                      setFolded((current) => {
                        const next = new Set(current);
                        if (next.has(mark)) next.delete(mark);
                        else next.add(mark);
                        return next;
                      }),
                  })}
            />
            {open ? (
              <>
                {rows.slice(0, drawnRows).map((task) => (
                  <TaskRow key={task.id} task={task} context={contextOf(task)} />
                ))}
                {more(mark, rows.length, limit, drawnRows)}
              </>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

/** The Filter button: a panel of the filters, each with its count, then the custom fields of the one project in view. */
function FilterMenu({
  board,
  scoped,
  filters,
  fieldFilters,
  fields,
  onPick,
}: {
  board: Board;
  scoped: boolean;
  filters: BoardFilters;
  fieldFilters: FieldFilters;
  /** The custom fields of the project in view; none with several projects in view. */
  fields: readonly TaskField[];
  onPick: (name: string, value: string) => void;
}) {
  const set =
    FILTER_NAMES.filter(
      (name) => (!scoped || name !== 'project') && (name === 'label' ? filters.label !== '' : filters[name] !== 'all'),
    ).length + Object.keys(fieldFilters).length;
  // Keyed as assigneeCounts is: one option per sender, whatever names their tasks were recorded under.
  const names = useMemo(
    () =>
      new Map(
        board.allTasks.flatMap((task) =>
          task.assignee ? [[actorKey(task.assignee), actorLabel(task.assignee, task.actors)] as const] : [],
        ),
      ),
    [board.allTasks],
  );
  // A retired field is offered while a filter by it holds, so its filter can be changed as well as cleared.
  const offered = fields.filter(
    (field) => isKnownFieldType(field.type) && (field.retiredAt === null || fieldFilters[field.key] !== undefined),
  );
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button aria-label={set > 0 ? `Filter, ${set} set` : 'Filter'} data-tasks-filters="">
          <ListFilter aria-hidden />
          <span className="max-sm:hidden">Filter</span>
          {set > 0 ? <Count value={set} /> : null}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="grid max-h-[min(80vh,640px)] w-64 gap-3 overflow-y-auto p-3">
        {!scoped && board.available.length > 1 ? (
          <Field label="Area">
            <Select value={filters.project} onChange={(event) => onPick('project', event.target.value)}>
              <option value="all">Every Area</option>
              {board.available.map((project) => (
                <option key={project.key} value={project.key}>
                  {project.name} · {board.projectCounts.get(project.key) ?? 0}
                </option>
              ))}
            </Select>
          </Field>
        ) : null}
        <Field label="Status">
          <Select
            value={filters.status}
            onChange={(event) => onPick('status', event.target.value)}
            data-tasks-filter="status"
          >
            <option value="all">Any status</option>
            {TASK_STATUSES.map((status) => (
              <option key={status.key} value={status.key}>
                {status.key === 'closed' ? 'Done' : status.label} · {board.statusCounts.get(status.key) ?? 0}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Priority">
          <Select value={filters.priority} onChange={(event) => onPick('priority', event.target.value)}>
            <option value="all">Any priority</option>
            {PRIORITY_BANDS.map((band, index) => (
              <option key={band} value={band}>
                {PRIORITY_LABELS[index]} · {board.priorityCounts.get(band) ?? 0}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Assignee">
          <Select
            value={filters.assignee === 'all' ? 'all' : actorKey(filters.assignee)}
            onChange={(event) => onPick('assignee', event.target.value)}
          >
            <option value="all">Anyone</option>
            {[...board.assigneeCounts.keys()].sort().map((actor) => (
              <option key={actor} value={actor}>
                {names.get(actor) ?? actor} · {board.assigneeCounts.get(actor) ?? 0}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Label">
          <Input value={filters.label} onChange={(event) => onPick('label', event.target.value)} />
        </Field>
        {offered.length > 0 ? <div role="separator" className="-mx-3 h-px bg-border" /> : null}
        {offered.map((field) => (
          <Field key={field.key} label={field.name}>
            <FieldFilterControl
              field={field}
              value={fieldFilters[field.key] ?? ''}
              tasks={board.fieldTasks}
              onPick={(value) => onPick(`${FIELD_FILTER_PREFIX}${field.key}`, value)}
            />
          </Field>
        ))}
      </PopoverContent>
    </Popover>
  );
}

/**
 * One custom field's filter, by its type: a choice of its options or of yes
 * and no, each with how many tasks hold it; a date; or a value typed out,
 * which applies on Enter or when the field loses focus, since each value is a
 * read of the server.
 */
function FieldFilterControl({
  field,
  value,
  tasks,
  onPick,
}: {
  field: TaskField;
  value: string;
  /** The project's tasks before any filter by custom field. */
  tasks: readonly LiveTask[];
  onPick: (value: string) => void;
}) {
  const count = (wanted: string) =>
    tasks.filter((task) => isWork(task) && fieldMatches(field, task.fields?.[field.key], wanted)).length;
  const choices =
    field.type === 'yes-no'
      ? [
          { value: 'true', label: 'Yes' },
          { value: 'false', label: 'No' },
        ]
      : field.type === 'single-choice' || field.type === 'multiple-choice'
        ? (field.options ?? []).map((option) => ({ value: option, label: option }))
        : null;
  if (choices !== null) {
    return (
      <Select
        value={value}
        onChange={(event) => onPick(event.target.value)}
        data-tasks-filter={`${FIELD_FILTER_PREFIX}${field.key}`}
      >
        <option value="">Any</option>
        {choices.map((choice) => (
          <option key={choice.value} value={choice.value}>
            {choice.label} · {count(choice.value)}
          </option>
        ))}
      </Select>
    );
  }
  if (field.type === 'date') {
    return (
      <Input
        type="date"
        value={value}
        onChange={(event) => onPick(event.target.value)}
        data-tasks-filter={`${FIELD_FILTER_PREFIX}${field.key}`}
      />
    );
  }
  return <TypedFilter key={value} type={field.type} value={value} fieldKey={field.key} onPick={onPick} />;
}

/** A filter value typed out: it applies on Enter or when the field loses focus. */
function TypedFilter({
  type,
  value,
  fieldKey,
  onPick,
}: {
  type: string;
  value: string;
  fieldKey: string;
  onPick: (value: string) => void;
}) {
  const [draft, setDraft] = useState(value);
  const apply = () => {
    if (draft.trim() !== value) onPick(draft.trim());
  };
  return (
    <Input
      type={type === 'url' ? 'url' : 'text'}
      inputMode={type === 'number' ? 'decimal' : undefined}
      value={draft}
      spellCheck={false}
      onChange={(event) => setDraft(event.target.value)}
      onBlur={apply}
      onKeyDown={(event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        apply();
      }}
      data-tasks-filter={`${FIELD_FILTER_PREFIX}${fieldKey}`}
    />
  );
}

/** The filters in force, under the top bar: each one a badge that clears it, then Clear filters. */
function ActiveFilters({
  filters,
  scoped,
  fieldFilters,
  fields,
  board,
  onPick,
  onClear,
}: {
  filters: BoardFilters;
  scoped: boolean;
  fieldFilters: FieldFilters;
  fields: readonly TaskField[];
  board: Board;
  onPick: (name: string, value: string) => void;
  onClear: () => void;
}) {
  const projectName = board.available.find((project) => project.key === filters.project)?.name ?? filters.project;
  const assignee = filters.assignee === 'all' ? null : holderLabel(filters.assignee, board.allTasks);
  const statusLabel =
    filters.status === 'closed'
      ? 'Done'
      : (TASK_STATUSES.find((status) => status.key === filters.status)?.label ?? filters.status);
  const priority = PRIORITY_LABELS[PRIORITY_BANDS.findIndex((band) => band === filters.priority)] ?? filters.priority;
  const set = [
    !scoped && filters.project !== 'all' ? { name: 'project', text: `Area: ${projectName}` } : null,
    filters.status !== 'all' ? { name: 'status', text: `Status: ${statusLabel}` } : null,
    filters.priority !== 'all' ? { name: 'priority', text: `Priority: ${priority}` } : null,
    assignee !== null ? { name: 'assignee', text: `Assignee: ${assignee}` } : null,
    filters.label !== '' ? { name: 'label', text: `Label: ${filters.label}` } : null,
    ...Object.entries(fieldFilters).map(([key, value]) => {
      const field = fields.find((candidate) => candidate.key === key);
      return {
        name: `${FIELD_FILTER_PREFIX}${key}`,
        text: `${field?.name ?? fieldKeyName(key)}: ${filterValueText(field, value)}`,
      };
    }),
  ].filter((entry) => entry !== null);
  const searching = filters.q.trim() !== '';
  const searchOnly = searching && set.every(({ name }) => name === 'project');
  if (set.length === 0 && !searching) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-1.5 border-b border-border px-5.5 py-1.5 max-sm:px-4"
      data-active-filters=""
    >
      {set.map((entry) => (
        <button
          key={entry.name}
          type="button"
          className="rounded-full outline-none focus-visible:outline-2 focus-visible:outline-accent"
          aria-label={`Clear ${entry.text}`}
          onClick={() => onPick(entry.name, '')}
        >
          <Badge icon={<X aria-hidden size={12} className="text-ink-3" />}>{entry.text}</Badge>
        </button>
      ))}
      {searchOnly ? (
        <Button variant="ghost" size="sm" onClick={() => onPick('q', '')}>
          Clear search
        </Button>
      ) : set.length + Number(searching) > 1 ? (
        <Button variant="ghost" size="sm" onClick={onClear}>
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}

export default TasksBoard;
