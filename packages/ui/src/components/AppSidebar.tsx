import { Activity, History, House, List, Plus, Search, Settings, ShieldCheck } from 'lucide-react';
import { startTransition } from 'react';
import { Link, matchPath, useLocation, useNavigate } from 'react-router-dom';
import { AreaIcon } from './AreaIcon';
import { Count } from './ui/badge';
import { IconButton } from './ui/button';
import { Menu, MenuContent, MenuItem, MenuSeparator, MenuTrigger } from './ui/menu';
import { NavItem, NavSection, Sidebar, SidebarHeader, SidebarSpacer, WorkspaceButton } from './ui/shell';
import { GitHubMark, StatusMark, WorkspaceIcon } from './ui/symbols';
import { useOperatorHome, useVisibleHomeAsks } from '../hooks/useOperatorHome';
import { useCapabilities, useTaskAreas } from '../hooks/useTasks';
import { useAccount, useWorkspace } from '../hooks/useWorkspace';
import { NEW_WORKSPACE_STATE, SEARCH_STATE, SOURCE_URL } from '../lib/page-state';
import { useHomeName } from '../lib/page-title';
import { appPathname, areaFilter, isHomeLocation, usePaths } from '../lib/paths';

/** Switches workspaces while keeping pages that have the same meaning in each. */
function WorkspaceSwitcher({ admin }: { admin: boolean }) {
  const { workspace, workspaces, switchTo } = useWorkspace();
  const navigate = useNavigate();
  const paths = usePaths();
  const location = useLocation();
  const { pathname, search, hash } = location;
  const path = appPathname(pathname);
  const sameInEvery =
    isHomeLocation(paths, location) ||
    [paths.activity, paths.activityRecent, paths.live, paths.rules].includes(path) ||
    paths.isSettings(path);
  return (
    <Menu>
      <MenuTrigger asChild>
        <WorkspaceButton data-workspace-switcher="">{workspace.name}</WorkspaceButton>
      </MenuTrigger>
      <MenuContent label="Workspaces">
        {workspaces.map((option) => (
          <MenuItem
            key={option.workspaceId}
            icon={<WorkspaceIcon workspaceId={option.workspaceId} name={option.name} size={16} />}
            checked={option.workspaceId === workspace.workspaceId}
            onSelect={() => {
              if (option.workspaceId === workspace.workspaceId) return;
              // One transition, so the page being left is never drawn in the workspace being opened.
              startTransition(() => {
                switchTo(option.workspaceId);
                if (!sameInEvery) void navigate(paths.home);
              });
            }}
          >
            {option.name}
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem icon={<Settings aria-hidden />} onSelect={() => void navigate(paths.settings)}>
          Settings
        </MenuItem>
        {admin ? (
          <MenuItem
            icon={<Plus aria-hidden />}
            onSelect={() => void navigate({ pathname, search, hash }, { state: { [NEW_WORKSPACE_STATE]: true } })}
          >
            New workspace
          </MenuItem>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

export function AppSidebar() {
  const { workspace, workspaces } = useWorkspace();
  const account = useAccount(true).data;
  const admin = account?.deploymentAdmin === true && (account.session === undefined || account.session === 'browser');
  const areas = (useTaskAreas().data ?? []).filter((area) => area.disabled !== true);
  const navigate = useNavigate();
  const paths = usePaths();
  const homeName = useHomeName();
  const location = useLocation();
  const { search } = location;
  const pathname = appPathname(location.pathname);
  const home = useOperatorHome({ keepFresh: true });
  const hasHome = home.supported;
  const onHome = hasHome && isHomeLocation(paths, location);
  const onBoard = !onHome && pathname === paths.board;
  const onFocus = pathname === paths.focus;
  const params = new URLSearchParams(search);
  const waiting = onBoard && params.get('view') === 'waiting';
  const scope = onBoard || onFocus ? areaFilter(params) : null;
  const onLive = pathname === paths.live || pathname === paths.activity;
  const onRecent = pathname === paths.activityRecent;
  const onRules = pathname === paths.rules || pathname.startsWith(`${paths.rules}/`);
  const hasRules = useCapabilities().rules === true;
  const activityArea = onRecent ? areaFilter(params) : null;
  const activityScope = activityArea ? `?${new URLSearchParams({ area: activityArea })}` : '';
  const taskId = matchPath(`${paths.board}/:id`, pathname)?.params.id;
  const activeArea = areas.find((area) => {
    const base = paths.area(area.key);
    return (
      pathname === base ||
      pathname.startsWith(`${base}/`) ||
      scope === area.key ||
      scope === area.areaId ||
      taskId?.startsWith(`${area.prefix}-`) === true
    );
  });
  const asks = useVisibleHomeAsks(home.data, home.dataUpdatedAt || null).filter((ask) => ask.canDecide);
  const count =
    asks.length === 0 ? undefined : home.data?.moreAsks ? (
      <span className="nums rounded-full bg-wait-soft px-1.5 text-xs leading-4.5 font-semibold text-wait-text">
        {asks.length}+
      </span>
    ) : (
      <Count value={asks.length} tone="wait" />
    );

  return (
    <Sidebar aria-label="Ntasks">
      <SidebarHeader
        icon={<WorkspaceIcon workspaceId={workspace.workspaceId} name={workspace.name} />}
        name={workspaces.length > 1 || admin ? <WorkspaceSwitcher admin={admin} /> : workspace.name}
      >
        <IconButton
          size="sm"
          label="Search"
          shortcut="/"
          icon={<Search aria-hidden />}
          onClick={() =>
            void navigate(onBoard ? `${paths.board}${search}` : paths.allTasks, {
              state: { [SEARCH_STATE]: Date.now() },
            })
          }
        />
      </SidebarHeader>
      {hasHome ? (
        <NavItem asChild icon={<House aria-hidden />} active={onHome}>
          <Link to={paths.home}>{homeName}</Link>
        </NavItem>
      ) : null}
      <NavItem
        asChild
        icon={<StatusMark status="waiting" label={null} />}
        count={count}
        active={(waiting || onFocus) && activeArea === undefined}
      >
        <Link to={paths.waiting}>Waiting for you</Link>
      </NavItem>
      <NavItem asChild icon={<List aria-hidden />} active={onBoard && !waiting && activeArea === undefined}>
        <Link to={paths.allTasks}>All tasks</Link>
      </NavItem>
      <NavSection title="Activity">
        <NavItem asChild icon={<Activity aria-hidden />} active={onLive}>
          <Link to={paths.live}>Live</Link>
        </NavItem>
        <NavItem asChild icon={<History aria-hidden />} active={onRecent}>
          <Link to={`${paths.activityRecent}${activityScope}`}>Recent activity</Link>
        </NavItem>
      </NavSection>
      {hasRules ? (
        <NavItem asChild icon={<ShieldCheck aria-hidden />} active={onRules}>
          <Link to={paths.rules}>Rules</Link>
        </NavItem>
      ) : null}
      {areas.length > 0 ? (
        <NavSection title="Areas">
          {areas.map((area) => (
            <NavItem key={area.key} asChild icon={<AreaIcon area={area} />} active={activeArea?.key === area.key}>
              <Link to={paths.area(area.key)}>{area.name}</Link>
            </NavItem>
          ))}
        </NavSection>
      ) : null}
      <SidebarSpacer />
      <NavItem asChild icon={<Settings aria-hidden />} active={paths.isSettings(pathname)}>
        <Link to={paths.settings}>Settings</Link>
      </NavItem>
      <NavItem href={SOURCE_URL} icon={<GitHubMark size={16} />} data-source-link="">
        Source code
      </NavItem>
    </Sidebar>
  );
}
