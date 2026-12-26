import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from 'react';
import type { UseQueryResult } from '@tanstack/react-query';
import { needsSignIn } from '../api/client';
import { useTasksApi } from '../api/context';
import type { LiveTasksPayload, TaskArea } from '../api/types';
import { fieldsArea, readBoard, type BoardFilters, type AreaRead } from '../lib/board-read';
import { useChangeFeed, type RecentChange } from './useChangeFeed';
import { useBoards, useFilteredBoard, useTaskAreas, useTaskRefresh, useTaskSearch } from './useTasks';

interface BoardsRead {
  catalog: UseQueryResult<readonly TaskArea[], Error>;
  /** The projects the board shows: every one but those disabled. */
  active: readonly TaskArea[];
  keys: readonly string[];
  boards: UseQueryResult<LiveTasksPayload, Error>[];
  /** Each task's latest change the feed brought in the last minute, in words. */
  recent: ReadonlyMap<string, RecentChange>;
}

const BoardsContext = createContext<BoardsRead | null>(null);

const NO_ROWS: ReadonlySet<string> = new Set();

/**
 * Combines the board again when the soonest request set aside for later, as
 * of the board's last combine, comes back, rather than at its next read. A
 * time that passed since that combine comes back at once. With a fixed time,
 * as for screenshots, nothing comes back on its own.
 */
function useLaterReturns(
  reads: readonly (LiveTasksPayload | undefined)[],
  fixed: number | undefined,
  combinedAt: number,
  comeBack: Dispatch<SetStateAction<number>>,
) {
  const times = reads.flatMap((read) => Object.values(read?.reviewLater ?? {})).join(' ');
  useEffect(() => {
    if (fixed !== undefined || times === '') return;
    const soonest = Math.min(
      ...times
        .split(' ')
        .map((time) => Date.parse(time))
        .filter((at) => at > combinedAt),
    );
    if (!Number.isFinite(soonest)) return;
    // A timer waits at most 2^31 - 1 ms; one set further ahead fires early and is set again.
    const wait = Math.min(Math.max(0, soonest - Date.now() + 50), 2 ** 31 - 1);
    const timer = setTimeout(() => comeBack((count) => count + 1), wait);
    return () => clearTimeout(timer);
  }, [times, fixed, combinedAt, comeBack]);
}

/**
 * Shares board reads across the routes that use them and keeps them current
 * with one change feed. A disabled Area leaves the sidebar, the board
 * and its menus, and its tasks still open on their own pages.
 */
export function BoardsProvider({
  children,
  pollMs,
  readBoards = true,
  taskId,
  areaScope = null,
}: {
  children: ReactNode;
  readBoards?: boolean;
  /** A direct task page only needs its Area's position to watch for changes. */
  taskId?: string;
  areaScope?: string | null;
  /** How often to ask the change feed. */
  pollMs?: number;
}) {
  const api = useTasksApi();
  const refresh = useTaskRefresh();
  useEffect(() => api.subscribeToTasks?.(() => void refresh()), [api, refresh]);
  const catalog = useTaskAreas();
  const active = useMemo(() => (catalog.data ?? []).filter((project) => project.disabled !== true), [catalog.data]);
  const keys = useMemo(() => {
    if (!readBoards) return [];
    if (taskId !== undefined) {
      return (catalog.data ?? []).filter((area) => taskId.startsWith(`${area.prefix}-`)).map((area) => area.key);
    }
    if (areaScope !== null && areaScope !== 'all') {
      return active.filter((area) => area.key === areaScope || area.areaId === areaScope).map((area) => area.key);
    }
    return active.map((area) => area.key);
  }, [active, areaScope, catalog.data, readBoards, taskId]);
  const boards = useBoards(keys);
  const recent = useChangeFeed(
    keys.map((project, index) => ({ project, lastSeq: boards[index]?.data?.lastSeq })),
    // Every project, so a change to a disabled project's task still refreshes its open page.
    catalog.data,
    pollMs,
  );
  // The query results are new objects on every draw, and the frame draws on
  // every navigation; the shared read changes only when a read's state does,
  // so pages only combine the boards again when they change.
  // `version` stands for the query results in the dependencies.
  const version = [catalog, ...boards]
    .map((query) => `${query.status}:${query.fetchStatus}:${query.dataUpdatedAt}:${query.errorUpdatedAt}`)
    .join('|');
  const value = useMemo(() => ({ catalog, active, keys, boards, recent }), [version, active, keys, recent]);
  return <BoardsContext.Provider value={value}>{children}</BoardsContext.Provider>;
}

/**
 * Every project's board, read and combined, with the filters applied. Inside
 * a `BoardsProvider`. A filter by custom field is the server's: the board of
 * the one project in view is read again with it, and that read takes the
 * project's place. The server also searches task descriptions and acceptance so it
 * finds what no board read holds; the boards' own rows match it meanwhile.
 *
 * An Area whose latest read failed counts as not read, so its rows go. A page
 * that holds what someone is typing passes `keepLast`: such an Area stays as
 * it last answered, and `refreshFailure` says why it is not current. A page
 * of many rows names in `keepRows` the ones someone is typing in: those alone
 * stay, and no count includes them.
 */
export function useBoard(
  filters: BoardFilters,
  { keepLast = false, keepRows = NO_ROWS }: { keepLast?: boolean; keepRows?: ReadonlySet<string> } = {},
) {
  const shared = useContext(BoardsContext);
  if (!shared) throw new Error('useBoard needs a BoardsProvider around it.');
  const fieldProject = fieldsArea(filters, shared.active);
  const fieldFilters = fieldProject === null ? {} : filters.fields;
  const filtering = fieldProject !== null && Object.keys(fieldFilters).length > 0;
  const narrowed = useFilteredBoard(filtering ? fieldProject : null, fieldFilters);
  const search = useTaskSearch(filters.q, filters.project === 'all' ? null : filters.project);
  // A page passes a new filters object on every draw; the same filters are the same read.
  const filterKey = JSON.stringify(filters);
  const narrowedVersion = `${narrowed.status}:${narrowed.fetchStatus}:${narrowed.dataUpdatedAt}:${narrowed.errorUpdatedAt}`;
  const fixed = useTasksApi().sampleNow;
  const [returns, setReturns] = useState(0);
  // Read only while something failed, so opening a box under a row does not combine the boards again.
  const keep = shared.boards.some((board) => board.isError) || narrowed.isError ? keepRows : NO_ROWS;
  const combined = useMemo(() => {
    const now = fixed ?? Date.now();
    const { catalog, active, keys, boards } = shared;
    const areaRead = (query: UseQueryResult<LiveTasksPayload, Error> | undefined, data = query?.data): AreaRead => ({
      data,
      error: keepLast && data !== undefined ? null : (query?.error ?? null),
      fetchedAt: query?.dataUpdatedAt || null,
    });
    const reads = new Map(keys.map((key, index) => [key, areaRead(boards[index])]));
    const boardFilters = JSON.parse(filterKey) as BoardFilters;
    let read = readBoard(active, reads, boardFilters, search.found, now, keep);
    if (filtering && fieldProject !== null) {
      const whole = read;
      const data = narrowed.data && withRequests(narrowed.data, reads.get(fieldProject)?.data);
      const included = new Set(data?.tasks.map((task) => task.id));
      read = readBoard(
        active,
        new Map(reads).set(fieldProject, areaRead(narrowed, data)),
        boardFilters,
        // A text match can come from a description. Keep those matches
        // without bringing rows excluded by the field query back in.
        search.found.filter((hit) => included.has(hit.id)),
        now,
        keep,
      );
      // The Filter menu's counts are the whole project's, as no other filter narrows them either.
      read = {
        ...read,
        statusCounts: whole.statusCounts,
        priorityCounts: whole.priorityCounts,
        assigneeCounts: whole.assigneeCounts,
        projectCounts: whole.projectCounts,
      };
    }
    // A refusal for want of sign-in is never one project's: every read gets it, so
    // the page asks for sign-in instead of naming the projects it could not read.
    const signedOut = boards.find((board) => needsSignIn(board.error))?.error ?? null;
    const inView = new Set(read.projects.map((project) => project.key));
    const outdated = [...boards.filter((_, index) => inView.has(keys[index]!)), ...(filtering ? [narrowed] : [])].find(
      (query) => query.isError,
    );
    const fieldIndex = fieldProject === null ? -1 : keys.indexOf(fieldProject);
    const board = {
      ...read,
      catalog,
      /** The projects that take new tasks, which the board shows. */
      active,
      /** The project the Filter menu offers custom fields of, or null with several projects in view. */
      fieldProject,
      /** That project's tasks before any filter by custom field, which the Filter menu counts values in. */
      fieldTasks: (fieldIndex < 0 ? undefined : boards[fieldIndex]?.data?.tasks) ?? [],
      /** What stops the whole page: the project list's failure, or a board read refused for want of sign-in. */
      readFailure: catalog.isError ? catalog.error : signedOut,
      /** With `keepLast`, why an Area in view shows an earlier read, or nothing: its latest read's failure. */
      refreshFailure: keepLast ? (outdated?.error ?? null) : null,
      loading:
        catalog.isPending ||
        (keys.length > 0 && boards.every((board) => board.isPending)) ||
        (filtering && narrowed.isPending),
      fetching: catalog.isFetching || boards.some((board) => board.isFetching) || narrowed.isFetching,
      /** The server has not yet answered the search typed. */
      searching: search.searching,
      /** Why the server's search failed, when it did: only the boards' own rows match it. */
      searchFailure: search.failure,
      refetch: async () => {
        await Promise.all([
          catalog.refetch(),
          ...boards.map((board) => board.refetch()),
          ...(filtering ? [narrowed.refetch()] : []),
          search.refetch(),
        ]);
      },
    };
    return { board, now };
    // `narrowedVersion` and `search.version` stand for those reads, as `shared` does for the others, and
    // `returns` for the time a decision set aside comes back.
  }, [shared, filterKey, narrowedVersion, search.version, fieldProject, filtering, fixed, returns, keepLast, keep]);
  // A board filtered by custom field shows that read's requests, so its times count too.
  useLaterReturns(
    [...shared.boards.map((board) => board.data), ...(filtering ? [narrowed.data] : [])],
    fixed,
    combined.now,
    setReturns,
  );
  return combined.board;
}

/**
 * The read a filter by custom field narrowed, with the request each task it
 * keeps has and the task each request it keeps is part of, and their Later
 * times, from the whole project's read. A request and its task are one row,
 * which either one holding the filters keeps, and a request seldom holds its
 * task's field values.
 */
function withRequests(narrowed: LiveTasksPayload, whole: LiveTasksPayload | undefined): LiveTasksPayload {
  if (!whole) return narrowed;
  const kept = new Set(narrowed.tasks.map((task) => task.id));
  const tasksOfKept = new Set(narrowed.tasks.flatMap((task) => (task.partOf ? [task.partOf] : [])));
  // The narrowed read's own requests, not the whole read's partOf: the whole read can be older, from before a
  // request closed.
  const requestsOfKept = new Set(narrowed.tasks.flatMap((task) => (task.requests ?? []).map((request) => request.id)));
  const pairs = whole.tasks.filter(
    (task) => !kept.has(task.id) && (requestsOfKept.has(task.id) || tasksOfKept.has(task.id)),
  );
  if (pairs.length === 0) return narrowed;
  const actors = new Map(
    [...(whole.actors ?? []), ...(narrowed.actors ?? [])].map((actor) => [actor.principalId, actor]),
  );
  const added = new Set(pairs.map((task) => task.id));
  const later = Object.entries(whole.reviewLater ?? {}).filter(([id]) => added.has(id));
  return {
    ...narrowed,
    tasks: [...narrowed.tasks, ...pairs],
    actors: [...actors.values()],
    ...(later.length === 0 ? {} : { reviewLater: { ...narrowed.reviewLater, ...Object.fromEntries(later) } }),
  };
}

export type Board = ReturnType<typeof useBoard>;

/** Each task's latest change the feed brought in the last minute, in words, by task id. Inside a `BoardsProvider`. */
export function useRecentChanges(): ReadonlyMap<string, RecentChange> {
  const shared = useContext(BoardsContext);
  if (!shared) throw new Error('useRecentChanges needs a BoardsProvider around it.');
  return shared.recent;
}
