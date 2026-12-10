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
import { retryRead, type TasksApi } from './api/client';
import type { TokenSource } from './api/connection';
import { TasksApiProvider } from './api/context';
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
import { useCapabilities, writesAvailable } from './hooks/useTasks';
import { useAccount } from './hooks/useWorkspace';
import { COMPOSE_STATE, SEARCH_STATE } from './lib/page-state';
import { PathsProvider, usePaths, type AppPaths } from './lib/paths';
import { browserTimeZone, TimeZoneProvider, useGivenTimeZone } from './lib/dates';
import { TitleProvider, usePageTitle } from './lib/page-title';

// Each page's code arrives when it is first opened, so the first screen loads only its own.
const TasksBoard = lazy(() => import('./routes/TasksBoard'));
const TaskRoute = lazy(() => import('./routes/TaskRoute'));
const FocusRoute = lazy(() => import('./routes/FocusRoute'));
const LiveRoute = lazy(() => import('./routes/LiveRoute'));
const ProductivityRoute = lazy(() => import('./routes/ProductivityRoute'));
const SettingsRoute = lazy(() => import('./routes/SettingsRoute'));
const ProjectWorkRoute = lazy(() => import('./routes/ProjectWorkRoute'));
const AreaRoute = lazy(() => import('./routes/AreaRoute'));
const GoalRoute = lazy(() => import('./routes/GoalRoute'));

export function newQueryClient(): QueryClient {
  return new QueryClient({ defaultOptions: { queries: { refetchOnWindowFocus: true, retry: retryRead } } });
}

/**
 * The app: its providers and its pages. The router and the route the pages
 * sit under are the caller's: the pages' routes are relative to it, and
 * `paths` names the same addresses for links.
 */
export function App({
  api,
  paths,
  atSiteRoot = false,
  signIn,
  queryClient,
  onTitle,
  timeZone,
  sidebar = 'beside',
}: {
  api: TasksApi;
  paths: AppPaths;
  atSiteRoot?: boolean;
  signIn?: TokenSource['signIn'];
  queryClient?: QueryClient;
  /** Receives each page's title in place of the document's title (`TitleProvider`). */
  onTitle?: (title: string) => void;
  /** The IANA time zone dates are shown in; the browser's when left out (`lib/dates.ts`). */
  timeZone?: string;
  /** Where the sidebar sits (`AppShell`). */
  sidebar?: SidebarPlace;
}) {
  const [client] = useState(() => queryClient ?? newQueryClient());
  const routeBase = (path: string) => (atSiteRoot ? path : path.slice(paths.board.length + 1));
  return (
    <QueryClientProvider client={client}>
      {/* Every icon is drawn at 16 px with a 1.75 stroke unless its control sizes it (docs/design.md). */}
      <LucideProvider size={16} strokeWidth={1.75}>
        <PathsProvider paths={paths}>
          <TitleProvider onTitle={onTitle}>
            <TasksApiProvider api={api} signIn={signIn}>
              <GivenTimeZone zone={timeZone}>
                <Routes>
                  <Route element={<WorkspaceGate />}>
                    <Route element={<Shell sidebar={sidebar} />}>
                      <Route path={atSiteRoot ? paths.board : undefined}>
                        <Route index element={<TasksBoard />} />
                        <Route path="focus" element={<FocusRoute />} />
                        <Route path=":id" element={<TaskRoute />} />
                        <Route path="live" element={<LiveRoute />} />
                        <Route path="productivity" element={<ProductivityRoute />} />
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
                  {atSiteRoot ? <Route path="*" element={<Navigate to={paths.board} replace />} /> : null}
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
 * Focus and `L` for Live. `AppShell` adds `[`, which hides or shows the
 * sidebar.
 */
function Shell({ sidebar }: { sidebar: SidebarPlace }) {
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  const paths = usePaths();
  const writable = writesAvailable(useCapabilities());
  const area = useMatch(`${paths.areaBase}/:area/*`)?.params.area;
  const queue = area === undefined ? paths.board : paths.areaTasks(area);
  const board = `${queue}${pathname === queue ? search : ''}`;
  const onProject = useMatch(`${paths.areaBase}/:area/projects/:projectId`) !== null;
  const focusFromProject =
    pathname === paths.focus &&
    typeof state?.returnTo === 'string' &&
    matchPath(`${paths.areaBase}/:area/projects/:projectId`, state.returnTo.split('?')[0] ?? '') !== null;
  useShortcut(
    'c',
    () => void navigate(board, { state: { [COMPOSE_STATE]: true } }),
    writable && !onProject && !focusFromProject,
  );
  useShortcut('/', () => void navigate(board, { state: { [SEARCH_STATE]: Date.now() } }));
  // On Focus itself, F would start it again and drop the decision and project its address names.
  useShortcut(
    'f',
    () => void navigate(paths.focus, { state: { returnTo: `${pathname}${search}` } }),
    pathname !== paths.focus,
  );
  useShortcut('l', () => void navigate(paths.live), pathname !== paths.live);
  return (
    <BoardsProvider pollMs={pathname === paths.live ? LIVE_POLL_MS : CHANGE_POLL_MS}>
      <AccountTimeZone>
        <AppShell sidebar={<AppSidebar />} place={sidebar}>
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
                <Outlet />
              </Suspense>
            </PageBoundary>
          </div>
        </AppShell>
      </AccountTimeZone>
    </BoardsProvider>
  );
}

/** Older settings links keep their query, hash and navigation state. */
function MovedTo({ page }: { page: 'areas' | 'members' }) {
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
            <Link to={paths.board}>Go to Tasks</Link>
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
