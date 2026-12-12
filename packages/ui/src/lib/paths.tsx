import { createContext, useContext, type ReactNode } from 'react';

/**
 * The addresses of the app's pages. The board is the base path itself, a task is
 * `<base>/<id>`, and workspace views include `<base>/focus`, `<base>/live`,
 * `<base>/activity/recent`, `<base>/rules` and `<base>/settings`, whose tabs are
 * `<base>/settings/<tab>`, Areas and Members among them. An Area's overview
 * and task queue share the Area base path. Older Area addresses still open
 * the same pages.
 */
export interface AppPaths {
  /** The board: the base path itself. */
  readonly board: string;
  readonly home: string;
  readonly allTasks: string;
  readonly waiting: string;
  readonly activity: string;
  readonly activityRecent: string;
  readonly rules: string;
  rule(id: string): string;
  readonly focus: string;
  readonly live: string;
  /** Settings's Areas tab. */
  readonly areas: string;
  /** Settings's Members tab. */
  readonly members: string;
  readonly settings: string;
  /** One of Settings's tabs. */
  settingsTab(tab: string): string;
  /** The prefix shared by Area pages. */
  readonly areaBase: string;
  /** Bases in use before Areas were renamed. */
  readonly legacyAreaBases: readonly string[];
  area(key: string): string;
  boundedProject(key: string, id: string): string;
  areaTasks(key: string): string;
  areaGoal(key: string, id: string): string;
  /** Whether a path is Settings or one of its tabs. */
  isSettings(pathname: string): boolean;
  task(id: string): string;
  /** Whether a path on this site is one of the app's pages, which a link routes to instead of loading. */
  isAppPage(pathname: string): boolean;
}

/**
 * `/tasks`, `tasks/` and `/tasks/` all name `/tasks`. The site's root is
 * refused: there a task's address, such as `/web-b2r6`, would look like the
 * site's own, such as `/sign-in`, and a link could not tell them apart.
 */
export function normalBasePath(basePath: string): string {
  const trimmed = basePath.replace(/^\/+|\/+$/g, '');
  if (trimmed === '') throw new Error('basePath names a path below the root, such as /tasks.');
  return `/${trimmed}`;
}

export function appPaths(basePath: string, areaBasePath?: string, legacyProjectBasePath?: string): AppPaths {
  const board = normalBasePath(basePath);
  const under = (rest: string) => `${board}/${rest}`;
  const areaBase = areaBasePath === undefined ? under('areas') : normalBasePath(areaBasePath);
  const oldBases = [
    under('projects'),
    ...(areaBasePath === undefined ? [] : ['/projects']),
    ...(legacyProjectBasePath === undefined ? [] : [normalBasePath(legacyProjectBasePath)]),
  ];
  const legacyAreaBases = [...new Set(oldBases)].filter((base) => base !== areaBase);
  const area = (key: string) => `${areaBase}/${encodeURIComponent(key)}`;
  return {
    board,
    home: board,
    allTasks: `${board}?view=all`,
    waiting: `${board}?view=waiting`,
    activity: under('activity'),
    activityRecent: under('activity/recent'),
    rules: under('rules'),
    rule: (id) => under(`rules/${encodeURIComponent(id)}`),
    focus: under('focus'),
    live: under('live'),
    areas: under('settings/areas'),
    members: under('settings/members'),
    settings: under('settings'),
    settingsTab: (tab) => under(`settings/${encodeURIComponent(tab)}`),
    areaBase,
    legacyAreaBases,
    area,
    boundedProject: (key, id) => `${area(key)}/projects/${encodeURIComponent(id)}`,
    areaTasks: (key) => `${area(key)}/tasks`,
    areaGoal: (key, id) => `${area(key)}/goals/${encodeURIComponent(id)}`,
    isSettings: (pathname) => pathname === under('settings') || pathname.startsWith(`${under('settings')}/`),
    task: (id) => under(encodeURIComponent(id)),
    isAppPage: (pathname) =>
      pathname === board ||
      pathname.startsWith(`${board}/`) ||
      [areaBase, ...legacyAreaBases].some((base) => pathname === base || pathname.startsWith(`${base}/`)),
  };
}

/** Decode a scope from current links and links made before the Area rename. */
export function areaFilter(params: URLSearchParams): string | null {
  return params.get('area') ?? params.get('project');
}

/** New links use one spelling, even when the reader opened an older link. */
export function setAreaFilter(params: URLSearchParams, area: string | null): void {
  params.delete('project');
  if (area === null) params.delete('area');
  else params.set('area', area);
}

/** Route matching accepts a trailing slash. Keep it in links back to the original location. */
export function appPathname(pathname: string): string {
  return pathname.replace(/\/+$/, '') || '/';
}

export function isHomeLocation(
  paths: AppPaths,
  { pathname, search, hash }: { pathname: string; search: string; hash: string },
): boolean {
  return appPathname(pathname) === paths.home && (paths.home !== paths.board || (search === '' && hash === ''));
}

const Paths = createContext<AppPaths>(appPaths('/tasks'));

export function PathsProvider({ paths, children }: { paths: AppPaths; children: ReactNode }) {
  return <Paths.Provider value={paths}>{children}</Paths.Provider>;
}

export function usePaths(): AppPaths {
  return useContext(Paths);
}
