/** The prefix a task id starts with: everything before its first hyphen. */
export function taskPrefix(id: string): string {
  const at = id.indexOf('-');
  return at < 0 ? '' : id.slice(0, at);
}

/**
 * The part of a task link that names its workspace, since two workspaces can hold a task with the same id. The Worker
 * writes such links too (`workers/api/src/approval-github.ts`).
 */
const WORKSPACE_PARAM = 'workspace';

/** The workspace a task link names, or null when it names none. */
export function linkedWorkspace(search: string): string | null {
  return new URLSearchParams(search).get(WORKSPACE_PARAM) || null;
}

/** A task page's address, naming the workspace its task is in. */
export function linkInWorkspace(href: string, workspaceId: string): string {
  const url = new URL(href);
  url.searchParams.set(WORKSPACE_PARAM, workspaceId);
  return url.href;
}
