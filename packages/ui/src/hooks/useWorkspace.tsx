/**
 * The workspace the pages work in, and the reads and writes about workspaces,
 * their projects and their members. `WorkspaceGate` chooses the workspace and
 * provides it; every task read below it is made in that workspace.
 */
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, type Query } from '@tanstack/react-query';
import { createContext, useCallback, useContext } from 'react';
import type { TasksApi } from '../api/client';
import { useAreaApi, useTasksApi } from '../api/context';
import { AREAS_KEY, OPERATOR_HOME_KEY } from './useTasks';
import type {
  AreaEdit,
  AreaServiceCredential,
  AgentList,
  ConnectedApp,
  GitHubWebhook,
  GitHubWebhookSettings,
  NewApp,
  NewArea,
  NewAreaServiceCredential,
  NewInvitation,
  TaskRepository,
  Workspace,
  WorkspaceMembers,
} from '../api/types';

/** The reads about the sign-in itself, which stay when the workspace changes. */
export const WORKSPACES_KEY = ['workspaces'] as const;
export const ACCOUNT_KEY = ['account'] as const;
const MEMBERS_KEY = ['members'] as const;
const APPS_KEY = ['apps'] as const;
const AGENTS_KEY = ['agents'] as const;
const SERVICES_KEY = ['services'] as const;
const GITHUB_KEY = ['github'] as const;
const REPOSITORIES_KEY = ['repositories'] as const;

/** Whether a cached read belongs to the workspace open now, so a switch drops it. */
export function inWorkspace(query: Query): boolean {
  const [head] = query.queryKey;
  return head !== WORKSPACES_KEY[0] && head !== ACCOUNT_KEY[0];
}

export interface OpenWorkspace {
  workspace: Workspace;
  workspaces: readonly Workspace[];
  /** Opens another workspace: the pages read everything again in it. */
  switchTo: (workspaceId: string) => void;
  /** The workspace every call is made in from now on, read when it is needed: a write that ends after a switch,
   * on a page that has gone, sees that another workspace is open. */
  readonly openNow: { readonly current: string | null };
}

export const WorkspaceContext = createContext<OpenWorkspace | null>(null);

export function useWorkspace(): OpenWorkspace {
  const open = useContext(WorkspaceContext);
  if (!open) throw new Error('useWorkspace needs a WorkspaceGate around it.');
  return open;
}

/**
 * Starts a call in a workspace that may not be the open one any more, such as an answer that waited for the one before
 * it. A call is made in the workspace selected as it starts, so that workspace is selected only for as long.
 */
export function useCallIn() {
  const api = useTasksApi();
  const { openNow } = useWorkspace();
  return useCallback(
    <T,>(workspaceId: string, call: () => Promise<T>): Promise<T> => {
      if (openNow.current === workspaceId) return call();
      api.selectWorkspace(workspaceId);
      try {
        return call();
      } finally {
        api.selectWorkspace(openNow.current);
      }
    },
    [api, openNow],
  );
}

/**
 * The person's other workspaces that hold a task the open one does not have.
 * None opens by itself: the person opens one, as they do from the workspace
 * menu. `looking` lasts until the first answer since the page opened: an
 * answer kept from the page's last visit is checked before it counts.
 */
export function useOtherTaskWorkspaces(id: string, missing: boolean) {
  const api = useTasksApi();
  const { workspace, workspaces } = useWorkspace();
  const others = workspaces.map((row) => row.workspaceId).filter((other) => other !== workspace.workspaceId);
  const enabled = missing && others.length > 0 && api.workspacesOfTask !== undefined;
  const read = useQuery({
    queryKey: ['task-workspace', id, others],
    queryFn: ({ signal }) => api.workspacesOfTask!(id, others, signal),
    enabled,
    // Forgotten with the page. While the page is open the answer stays on it as a later read, such as one when the
    // window is focused, checks it.
    gcTime: 0,
  });
  const holders = enabled ? (read.data ?? []) : [];
  return {
    ...read,
    looking: enabled && (read.isPending || (read.isFetching && !read.isFetchedAfterMount)),
    holders: workspaces.filter((row) => holders.includes(row.workspaceId)),
  };
}

/** Whether the sign-in owns the open workspace, and so manages its members and projects. */
export function useIsOwner(): boolean {
  return useWorkspace().workspace.role === 'owner';
}

export function useWorkspaceList() {
  const api = useTasksApi();
  return useQuery<readonly Workspace[]>({
    queryKey: WORKSPACES_KEY,
    queryFn: ({ signal }) => api.workspaces(signal),
    staleTime: 60_000,
  });
}

/** Who is signed in. Read only while it decides something, such as the first step of a sign-in with no workspace. */
export function useAccount(enabled: boolean) {
  const api = useTasksApi();
  return useQuery({
    queryKey: ACCOUNT_KEY,
    queryFn: ({ signal }) => api.account(signal),
    staleTime: Infinity,
    enabled,
  });
}

/** Saves the time zone the person chose, or null for their browser's; the pages show dates in it at once. */
export function useSetTimeZone() {
  const api = useTasksApi();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (timeZone: string | null) => api.setTimeZone(timeZone),
    onSuccess: (account) => client.setQueryData(ACCOUNT_KEY, account),
  });
}

export function useCreateWorkspace() {
  const api = useTasksApi();
  return useMutation({
    mutationFn: ({ name, idempotencyKey }: { name: string; idempotencyKey: string }) =>
      api.createWorkspace(name, { idempotencyKey }),
  });
}

/**
 * Renames a workspace. The answer goes into the workspace list at once, so the
 * sidebar and the switcher show the new name before the list is read again.
 */
export function useRenameWorkspace() {
  const api = useTasksApi();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ workspaceId, name }: { workspaceId: string; name: string }) =>
      api.renameWorkspace(workspaceId, name),
    onSuccess: (renamed) => {
      client.setQueryData<readonly Workspace[]>(WORKSPACES_KEY, (known = []) =>
        known.map((row) => (row.workspaceId === renamed.workspaceId ? renamed : row)),
      );
      return client.invalidateQueries({ queryKey: WORKSPACES_KEY });
    },
  });
}

/** Refreshes the Area list after creation so the new Area appears in the sidebar. */
export function useCreateArea() {
  const api = useAreaApi();
  const refresh = useAreaCatalogRefresh();
  return useMutation({
    mutationFn: ({ input, idempotencyKey }: { input: NewArea; idempotencyKey: string }) =>
      api.createArea(input, { idempotencyKey }),
    onSuccess: refresh,
  });
}

/** The list refreshes so the sidebar and boards use the updated Area. */
export function useUpdateArea() {
  const api = useAreaApi();
  const refresh = useAreaCatalogRefresh();
  return useMutation({
    mutationFn: ({ area, edit }: { area: string; edit: AreaEdit }) => api.updateArea(area, edit),
    onSettled: refresh,
  });
}

function useAreaCatalogRefresh() {
  const client = useQueryClient();
  return async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: AREAS_KEY }),
      client.invalidateQueries({ queryKey: OPERATOR_HOME_KEY }),
    ]);
  };
}

/** The members and pending invitations, for an owner: nobody else may read them. */
export function useMembers(enabled: boolean) {
  const api = useTasksApi();
  return useQuery<WorkspaceMembers>({
    queryKey: MEMBERS_KEY,
    queryFn: ({ signal }) => api.members(signal),
    staleTime: 15_000,
    enabled,
  });
}

/** One write to the member list, which is read again once it lands. */
function useMembersWrite<Input>(send: (input: Input) => Promise<void>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => client.invalidateQueries({ queryKey: MEMBERS_KEY }),
  });
}

export function useInvite() {
  const api = useTasksApi();
  return useMembersWrite(({ input, idempotencyKey }: { input: NewInvitation; idempotencyKey: string }) =>
    api.invite(input, { idempotencyKey }),
  );
}

export function useRevokeInvitation() {
  const api = useTasksApi();
  return useMembersWrite((invitationId: string) => api.revokeInvitation(invitationId));
}

export function useRemoveMember() {
  const api = useTasksApi();
  return useMembersWrite((userId: string) => api.removeMember(userId));
}

/** The open workspace's connected apps, each with whether the person signed in to it. */
export function useApps() {
  const api = useTasksApi();
  return useQuery<ConnectedApp[]>({
    queryKey: APPS_KEY,
    queryFn: ({ signal }) => api.apps(signal),
    staleTime: 15_000,
  });
}

/** One write to the app list, which is read again once it lands. */
function useAppsWrite<Input, Output>(send: (input: Input) => Promise<Output>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSuccess: () => client.invalidateQueries({ queryKey: APPS_KEY }),
  });
}

export function useRegisterApp() {
  const api = useTasksApi();
  return useAppsWrite(({ input, idempotencyKey }: { input: NewApp; idempotencyKey: string }) =>
    api.registerApp(input, { idempotencyKey }),
  );
}

export function useRevokeApp() {
  const api = useTasksApi();
  return useAppsWrite((clientId: string) => api.revokeApp(clientId));
}

export function useRemoveApp() {
  const api = useTasksApi();
  return useAppsWrite((clientId: string) => api.removeApp(clientId));
}

const agentsRead = (api: TasksApi) => ({
  queryKey: AGENTS_KEY,
  initialPageParam: undefined as string | undefined,
  queryFn: ({ signal, pageParam }: { signal: AbortSignal; pageParam: string | undefined }) =>
    api.agents(signal, pageParam),
  getNextPageParam: (last: AgentList) => (last.more ? last.cursor : undefined),
});

/** The agents the person signed in allowed, in every workspace. */
export function useAgents() {
  return useInfiniteQuery({ ...agentsRead(useTasksApi()), staleTime: 15_000 });
}

/**
 * How a try to end an agent came out. `gone`: the server did not say that it
 * ended the agent, and the list no longer has it. `unknown`: the server did
 * not say so, and the list could not be read.
 */
export type EndedAgent = 'ended' | 'gone' | 'working' | 'unknown';

/**
 * Ends one agent, then reads the list again: an answer can be lost after the
 * server ended the agent. An agent missing from the list has not always
 * ended. Another tab may have ended it, or signed in another person, whose
 * list this then is.
 */
export function useRevokeAgent() {
  const api = useTasksApi();
  const client = useQueryClient();
  return useMutation({
    mutationFn: async (clientId: string): Promise<EndedAgent> => {
      const confirmed = await api.revokeAgent(clientId).then(
        () => true,
        () => false,
      );
      // A read that began before the agent ended would still list it.
      await client.cancelQueries({ queryKey: AGENTS_KEY });
      const list = await client.fetchInfiniteQuery({ ...agentsRead(api), staleTime: 0 }).catch(() => null);
      if (list?.pages.some((page) => page.agents.some((agent) => agent.clientId === clientId))) return 'working';
      if (confirmed) return 'ended';
      return list === null ? 'unknown' : 'gone';
    },
  });
}

/** The open workspace's service credentials, which only its owners read. */
export function useServiceCredentials() {
  const api = useAreaApi();
  return useQuery<AreaServiceCredential[]>({
    queryKey: SERVICES_KEY,
    queryFn: ({ signal }) => api.areaServiceCredentials(signal),
    staleTime: 15_000,
  });
}

/** One write to the credential list, which is read again once it settles: a write whose answer was lost may still
 * have made a credential, which then shows with Revoke. */
function useServicesWrite<Input, Output>(send: (input: Input) => Promise<Output>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn: send,
    onSettled: () => client.invalidateQueries({ queryKey: SERVICES_KEY }),
  });
}

export function useCreateServiceCredential() {
  const api = useAreaApi();
  return useServicesWrite(({ input, idempotencyKey }: { input: NewAreaServiceCredential; idempotencyKey: string }) =>
    api.createAreaServiceCredential(input, { idempotencyKey }),
  );
}

export function useRevokeServiceCredential() {
  const api = useTasksApi();
  return useServicesWrite((id: string) => api.revokeServiceCredential(id));
}

/** The open workspace's GitHub webhook, which only its owners read. */
export function useGitHubWebhook() {
  const api = useTasksApi();
  return useQuery<GitHubWebhook>({
    queryKey: GITHUB_KEY,
    queryFn: ({ signal }) => api.githubWebhook(signal),
    staleTime: 15_000,
  });
}

/** Saves the webhook's secret, its deploy checks or both, and keeps the saved webhook as the read. */
export function useSaveGitHubWebhook() {
  const api = useTasksApi();
  const client = useQueryClient();
  return useMutation({
    mutationFn: (settings: GitHubWebhookSettings) => api.saveGitHubWebhook(settings),
    onSuccess: (saved) => client.setQueryData(GITHUB_KEY, saved),
  });
}

/** Removes the webhook, then reads it again. */
export function useRemoveGitHubWebhook() {
  const api = useTasksApi();
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.removeGitHubWebhook(),
    onSuccess: () => client.invalidateQueries({ queryKey: GITHUB_KEY }),
  });
}

/** Starts Connect GitHub: the browser then posts the manifest to GitHub, which makes the app. */
export function useConnectGitHub() {
  const api = useTasksApi();
  return useMutation({ mutationFn: () => api.connectGitHub() });
}

/** Forgets the workspace's GitHub App, then reads the connection again. */
export function useDisconnectGitHub() {
  const api = useTasksApi();
  const client = useQueryClient();
  return useMutation({
    mutationFn: () => api.disconnectGitHub(),
    onSuccess: () => client.invalidateQueries({ queryKey: GITHUB_KEY }),
  });
}

/** The repositories whose changes moved a task, which only the workspace's owners read. */
export function useRepositories() {
  const api = useTasksApi();
  return useQuery<TaskRepository[]>({
    queryKey: REPOSITORIES_KEY,
    queryFn: ({ signal }) => api.repositories(signal),
    staleTime: 15_000,
  });
}

/** Says whether a repository's merges go live and keeps the answer as the read; the tasks it moved are read again. */
export function useSetRepository() {
  const api = useTasksApi();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ repository, mergesLive }: { repository: string; mergesLive: boolean }) =>
      api.setRepository(repository, mergesLive),
    onSuccess: async ({ repository, moved }) => {
      client.setQueryData<TaskRepository[]>(REPOSITORIES_KEY, (known = []) =>
        known.map((row) => (row.repository === repository.repository ? repository : row)),
      );
      if (moved.length > 0)
        await Promise.all([
          client.invalidateQueries({ queryKey: ['tasks'] }),
          client.invalidateQueries({ queryKey: ['task'] }),
        ]);
    },
  });
}

/** Counts a detected deploy check, or switches it off, and keeps the answer as the read. */
export function useSetDeployCheck() {
  const api = useTasksApi();
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ name, on }: { name: string; on: boolean }) => api.setDeployCheck(name, on),
    onSuccess: (saved) => client.setQueryData(GITHUB_KEY, saved),
  });
}
