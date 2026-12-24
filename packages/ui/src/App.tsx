import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Component, lazy, Suspense, useState, type ReactNode } from 'react';
import { LucideProvider } from 'lucide-react';
import {
  Link,
  matchPath,
  Navigate,
  Outlet,
  Route,
  Routes,
  useLocation,
  useMatch,
  useNavigate,
  useParams,
} from 'react-router-dom';
import { isTaskId } from '@ntasks/domain';
import { retryRead, type TasksApi } from './api/client';
import type { TokenSource } from './api/connection';
import { TasksApiProvider, useTasksApi } from './api/context';
import { AppSidebar } from './components/AppSidebar';
import { PageSkeleton } from './components/surface';
import { WorkspaceGate } from './components/WorkspaceGate';
import { Button } from './components/ui/button';
import { EmptyState } from './components/ui/empty-state';
import { AppToaster } from './components/ui/toaster';
import { AppShell, TopBar, type SidebarPlace } from './components/ui/shell';
import { BoardsProvider } from './hooks/useBoard';
import { CHANGE_POLL_MS, LIVE_POLL_MS } from './hooks/useChangeFeed';
import { useShortcut } from './hooks/useShortcut';
import { operationAvailable, useCapabilities, useKeptAnswers } from './hooks/useTasks';
import { useAccount } from './hooks/useWorkspace';
import { COMPOSE_STATE, SEARCH_STATE } from './lib/page-state';
import { appPathname, areaFilter, isHomeLocation, PathsProvider, usePaths, type AppPaths } from './lib/paths';
import { browserTimeZone, TimeZoneProvider, useGivenTimeZone } from './lib/dates';
import { DecisionsProvider, type DecisionsMode } from './lib/decisions';
import { TitleProvider, usePageTitle } from './lib/page-title';

// Each page's code arrives when it is first opened, so the first screen loads only its own.
const HomeRoute = lazy(() => import('./routes/HomeRoute'));
const TasksBoard = lazy(() => import('./routes/TasksBoard'));
const TaskRoute = lazy(() => import('./routes/TaskRoute'));
const FocusRoute = lazy(() => import('./routes/FocusRoute'));
const LiveRoute = lazy(() => import('./routes/LiveRoute'));
const RecentActivityRoute = lazy(() => import('./routes/RecentActivityRoute'));
const RulesRoute = lazy(() => import('./routes/RulesRoute'));
const SettingsRoute = lazy(() => import('./routes/SettingsRoute'));
const ProjectWorkRoute = lazy(() => import('./routes/ProjectWorkRoute'));
const AreaRoute = lazy(() => import('./routes/AreaRoute'));
const GoalRoute = lazy(() => import('./routes/GoalRoute'));

export function newQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { refetchOnWindowFocus: true, retry: retryRead },
      // A write goes when the person makes it, or says at once that it could not. By default one made offline waits for
      // the connection, and by then another workspace can be open and take it.
      mutations: { networkMode: 'always' },
    },
  });
}

/**
 * The app: its providers and its pages. The router and the route the pages
 * sit under are the caller's: the pages' routes are relative to it, and
 * `paths` names the same addresses for links.
 */
export function App({
  api,
  paths: embeddedPaths,
  atSiteRoot = false,
  homeAtRoot = false,
  signIn,
  queryClient,
  onTitle,
  homeName,
  timeZone,
  sidebar = 'beside',
  decisions = 'quick',
}: {
  api: TasksApi;
  paths: AppPaths;
  atSiteRoot?: boolean;
  homeAtRoot?: boolean;
  signIn?: TokenSource['signIn'];
  queryClient?: QueryClient;
  /** Receives each page's title in place of the document's title (`TitleProvider`). */
  onTitle?: (title: string) => void;
  /** What the front page is called (`TitleProvider`). */
  homeName?: string;
  /** The IANA time zone dates are shown in; the browser's when left out (`lib/dates.ts`). */
  timeZone?: string;
  /** Where the sidebar sits (`AppShell`). */
  sidebar?: SidebarPlace;
  /** How the board offers the requests waiting for a person (`lib/decisions.tsx`). */
  decisions?: DecisionsMode;
}) {
  const [client] = useState(() => queryClient ?? newQueryClient());
  const paths: AppPaths = homeAtRoot
    ? { ...embeddedPaths, home: '/', isAppPage: (path) => path === '/' || embeddedPaths.isAppPage(path) }
    : embeddedPaths;
  const routeBase = (path: string) => (atSiteRoot ? path : path.slice(paths.board.length + 1));
  return (
    <QueryClientProvider client={client}>
      {/* Every icon is drawn at 16 px with a 1.75 stroke unless its control sizes it (docs/design.md). */}
      <LucideProvider size={16} strokeWidth={1.75}>
        <PathsProvider paths={paths}>
          <TitleProvider onTitle={onTitle} homeName={homeName}>
            <TasksApiProvider api={api} signIn={signIn}>
              <GivenTimeZone zone={timeZone}>
                <Routes>
                  <Route element={<WorkspaceGate />}>
                    <Route element={<Shell sidebar={sidebar} decisions={decisions} />}>
                      {homeAtRoot ? <Route path="/" element={<HomeRoute />} /> : null}
                      <Route path={atSiteRoot ? paths.board : undefined}>
                        <Route index element={<WorkspaceEntry />} />
                        <Route path="focus" element={<FocusRoute />} />
                        <Route path=":id" element={<TaskRoute />} />
                        <Route path="activity" element={<LiveRoute />} />
                        <Route path="activity/recent" element={<RecentActivityRoute />} />
                        <Route path="rules/:ruleId?" element={<RulesRoute />} />
                        <Route path="live" element={<LiveRoute />} />
                        <Route path="productivity" element={<MovedTo page="activityRecent" />} />
                        <Route path="areas" element={<MovedTo page="areas" />} />
                        <Route path="projects" element={<MovedTo page="areas" />} />
                        <Route path="settings/projects" element={<MovedTo page="areas" />} />
                        <Route path="members" element={<MovedTo page="members" />} />
                        <Route path="settings/:tab?" element={<SettingsRoute />} />
                        <Route path="*" element={<NoPage />} />
                      </Route>
                      <Route
                        path={`${routeBase(paths.areaBase)}/:area/projects/:projectId`}
                        element={<ProjectWorkRoute />}
                      />
                      <Route path={`${routeBase(paths.areaBase)}/:area`} element={<AreaRoute />}>
                        <Route path="tasks" element={<TasksBoard scoped />} />
                        <Route path="goals/:goal" element={<GoalRoute />} />
                      </Route>
                    </Route>
                  </Route>
                  {paths.legacyAreaBases.map((base) => (
                    <Route key={base}>
                      <Route path={`${routeBase(base)}/:area`} element={<MovedArea />} />
                      <Route path={`${routeBase(base)}/:area/tasks`} element={<MovedArea tasks />} />
                    </Route>
                  ))}
                  {atSiteRoot ? <Route path="*" element={<UnknownAddress />} /> : null}
                </Routes>
                <AppToaster />
              </GivenTimeZone>
            </TasksApiProvider>
          </TitleProvider>
        </PathsProvider>
      </LucideProvider>
    </QueryClientProvider>
  );
}

function WorkspaceEntry() {
  const paths = usePaths();
  const location = useLocation();
  const api = useTasksApi();
  return api.home && isHomeLocation(paths, location) ? <HomeRoute /> : <TasksBoard />;
}

/** The time zone the app is given, which the person's own choice does not replace. */
function GivenTimeZone({ zone, children }: { zone: string | undefined; children: ReactNode }) {
  return zone === undefined ? children : <TimeZoneProvider zone={zone}>{children}</TimeZoneProvider>;
}

/**
 * The time zone a workspace's pages show dates in: the one the app is given,
 * else the one the person chose in Settings, else their browser's. It reads
 * the account once a workspace is open, never while the sign-in decides.
 */
function AccountTimeZone({ children }: { children: ReactNode }) {
  const given = useGivenTimeZone();
  const account = useAccount(given === null);
  if (given !== null) return children;
  return <TimeZoneProvider zone={account.data?.timeZone ?? browserTimeZone()}>{children}</TimeZoneProvider>;
}

/**
 * The frame every task page shares: the sidebar, the page, and the keys that
 * work on any of them: `C` for a new task, `/` to search the board, `F` for
 * Focus and `L` for Activity. `AppShell` adds `[`, which hides or shows the
 * sidebar.
 */
function Shell({ sidebar, decisions }: { sidebar: SidebarPlace; decisions: DecisionsMode }) {
  const location = useLocation();
  const { search, hash, state } = location;
  const pathname = appPathname(location.pathname);
  const navigate = useNavigate();
  const paths = usePaths();
  const area = useMatch(`${paths.areaBase}/:area/*`)?.params.area;
  const canCreate = operationAvailable(useCapabilities(area), 'create');
  const api = useTasksApi();
  const home = (paths.home !== paths.board || api.home !== undefined) && isHomeLocation(paths, location);
  const queue = area === undefined ? paths.board : paths.areaTasks(area);
  const board = !home && pathname === queue ? `${queue}${search}` : area ? queue : paths.allTasks;
  const focusArea = area ?? (pathname === paths.board ? areaFilter(new URLSearchParams(search)) : null);
  const focus = focusArea === null ? paths.focus : `${paths.focus}?area=${encodeURIComponent(focusArea)}`;
  const live = pathname === paths.live || pathname === paths.activity;
  const onProject = useMatch(`${paths.areaBase}/:area/projects/:projectId`) !== null;
  const focusScope = pathname === paths.focus ? areaFilter(new URLSearchParams(search)) : null;
  const taskId = matchPath(`${paths.board}/:id`, pathname)?.params.id;
  const directTask = taskId?.includes('-') ? taskId : undefined;
  const readBoards =
    !home &&
    (pathname === paths.board ||
      pathname === paths.focus ||
      live ||
      (area !== undefined && !onProject) ||
      directTask !== undefined);
  const focusFromProject =
    pathname === paths.focus &&
    typeof state?.returnTo === 'string' &&
    matchPath(`${paths.areaBase}/:area/projects/:projectId`, state.returnTo.split('?')[0] ?? '') !== null;
  useShortcut(
    'c',
    () => void navigate(board, { state: { [COMPOSE_STATE]: true } }),
    canCreate && !onProject && !focusFromProject,
  );
  useShortcut('/', () => void navigate(board, { state: { [SEARCH_STATE]: Date.now() } }));
  // On Focus itself, F would start it again and drop the decision and project its address names.
  useShortcut(
    'f',
    () => void navigate(focus, { state: { returnTo: `${location.pathname}${search}${hash}` } }),
    pathname !== paths.focus,
  );
  useShortcut('l', () => void navigate(paths.activity), !live);
  useKeptAnswers();
  return (
    <BoardsProvider
      readBoards={readBoards}
      taskId={directTask}
      areaScope={focusScope}
      pollMs={live ? LIVE_POLL_MS : CHANGE_POLL_MS}
    >
      <AccountTimeZone>
        <AppShell sidebar={<AppSidebar />} place={sidebar} remember={api.rememberWorkspace !== false}>
          <div className="page-arrive">
            {/* Moving to another address tries again, without rebuilding a page that did not fail. */}
            <PageBoundary resetKey={pathname}>
              <Suspense
                fallback={
                  <div className="p-6 max-sm:p-4">
                    <PageSkeleton shape="list" />
                  </div>
                }
              >
                <DecisionsProvider mode={decisions}>
                  <Outlet />
                </DecisionsProvider>
              </Suspense>
            </PageBoundary>
          </div>
        </AppShell>
      </AccountTimeZone>
    </BoardsProvider>
  );
}

/** Older links keep their query, hash and navigation state. */
function MovedTo({ page }: { page: 'areas' | 'members' | 'activityRecent' }) {
  const paths = usePaths();
  const { search, hash, state } = useLocation();
  return <Navigate to={{ pathname: paths[page], search, hash }} state={state} replace />;
}

/** An old overview or queue address still opens the same Area. */
function MovedArea({ tasks = false }: { tasks?: boolean }) {
  const paths = usePaths();
  const { area = '' } = useParams();
  const { search, hash, state } = useLocation();
  const pathname = tasks ? paths.areaTasks(area) : paths.area(area);
  return <Navigate to={{ pathname, search, hash }} state={state} replace />;
}

/** At the site's root, a task's id alone opens the task; any other address opens Home. */
function UnknownAddress() {
  const paths = usePaths();
  const { pathname, search, hash, state } = useLocation();
  const id = appPathname(pathname).slice(1);
  if (!isTaskId(id)) return <Navigate to={paths.home} replace />;
  return <Navigate to={{ pathname: paths.task(id), search, hash }} state={state} replace />;
}

function NoPage() {
  const paths = usePaths();
  usePageTitle('No page');
  return (
    <>
      <TopBar title="No page" />
      <EmptyState
        title="No page at this address"
        action={
          <Button asChild size="sm">
            <Link to={paths.allTasks}>Go to All tasks</Link>
          </Button>
        }
      />
    </>
  );
}

/**
 * A page that fails while it loads or draws, such as one whose code changed
 * under a new deployment, takes only itself down: the sidebar and its
 * source-code link stay, with a way to load the page again.
 */
export class PageBoundary extends Component<
  { children: ReactNode; resetKey?: string },
  { failed: boolean; resetKey: string | undefined }
> {
  override state = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true };
  }

  /** A new address clears a failure; the pages that did not fail keep their state. */
  static getDerivedStateFromProps(
    props: { resetKey?: string },
    state: { resetKey: string | undefined },
  ): { failed: boolean; resetKey: string | undefined } | null {
    return props.resetKey === state.resetKey ? null : { failed: false, resetKey: props.resetKey };
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return (
      <div role="alert" data-page-failed="">
        <TopBar title="Ntasks" />
        <EmptyState
          title="This page could not load"
          action={
            <Button variant="primary" size="sm" type="button" onClick={() => window.location.reload()}>
              Reload
            </Button>
          }
        />
      </div>
    );
  }
}
