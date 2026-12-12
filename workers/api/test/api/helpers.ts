// Shared set-up for the API tests: the API as the task store answers it, a
// sender the Worker signed in with the scopes a test gives them, and calls to
// its MCP endpoint and HTTP routes.
import type { AreaId, TaskEngine } from '@ntasks/domain';
import { MCP_PATH, serveApi } from '../../src/api.ts';
import { SCOPES, type Authenticator, type Principal, type AreaAccess } from '../../src/auth.ts';
import { createEngine } from '../../src/engine/index.ts';
import { heldBy, runTaskTool, serveTaskMcp } from '../../src/mcp/server.ts';
import type { Meter } from '../../src/store/sqlite.ts';
import { createWorker } from '../../src/worker.ts';
import type { Sender, WorkspaceReach } from '../../src/workspaces.ts';
import { store, storeDatabase, TEST_WORKSPACE } from '../store.ts';

export const WORKSPACE = TEST_WORKSPACE;
export const ORIGIN = 'https://ntasks.test';

/** The sender as sign-in gives it: reaching the test workspace alone, with `principal`'s scopes and projects there. */
export function senderOf(principal: Principal): Sender {
  const reach: WorkspaceReach = {
    workspace: WORKSPACE,
    role: null,
    scopes: principal.scopes,
    areas: principal.areas,
  };
  return Object.freeze({
    ...(principal.kind === undefined ? {} : { kind: principal.kind }),
    id: principal.id,
    name: principal.name,
    ...(principal.person === undefined ? {} : { person: principal.person }),
    workspaces: [reach],
  });
}

export const READER: Principal = Object.freeze({
  id: 'principal-reader',
  name: 'agent-a',
  scopes: [SCOPES.read],
  areas: 'all',
});
export const NOBODY: Principal = Object.freeze({ id: 'principal-none', name: 'agent-z', scopes: [], areas: 'all' });

/** A sender who may read and change every project. */
export const WRITER: Principal = Object.freeze({
  id: 'principal-writer',
  name: 'agent-w',
  scopes: [SCOPES.read, SCOPES.write],
  areas: 'all',
});

/** A sender with both scopes, granted these projects, each for reading or for writing too. */
export function granted(grants: Readonly<Record<AreaId, AreaAccess>>, name = 'agent-g'): Principal {
  return Object.freeze({
    id: `principal-${name}`,
    name,
    scopes: [SCOPES.read, SCOPES.write],
    areas: new Map(Object.entries(grants) as [AreaId, AreaAccess][]),
  });
}

/** A sender granted only these projects, for reading. */
export function grantedOnly(...areaIds: readonly AreaId[]): Principal {
  return Object.freeze({
    id: 'principal-granted',
    name: 'agent-g',
    scopes: [SCOPES.read],
    areas: new Map(areaIds.map((id) => [id, 'read'] as const)),
  });
}

/** Signs every request in as `principal`, in the test workspace, or refuses every one when it is null. */
export function signedInAs(principal: Principal | null): Authenticator {
  return {
    authenticate: async () => (principal === null ? null : senderOf(principal)),
    challenge: () => Response.json({ error: 'sign_in_required' }, { status: 401 }),
  };
}

/** The Worker as deployed, but signing every request in as `principal`. */
export function worker(principal: Principal | null) {
  return createWorker({ authenticator: () => signedInAs(principal) });
}

export interface TestApi {
  readonly engine: TaskEngine;
  fetch(request: Request): Promise<Response>;
}

/** The API as the Worker and the task store answer it for `principal`, in
 * the test workspace, on the store's storage, with a clock the test sets and
 * its statements counted in `meter`: the MCP endpoint as the Worker answers
 * it, running each tool as the store does, and the HTTP routes as the store
 * answers them. `wrap` puts a test's own engine around the store's, to stage a race. */
export function api(
  options: {
    principal?: Principal;
    now?: () => string;
    meter?: Meter;
    engine?: TaskEngine;
    wrap?: (engine: TaskEngine) => TaskEngine;
  } = {},
): TestApi {
  const now = options.now ?? (() => new Date().toISOString());
  const engine = options.engine ?? createEngine(storeDatabase(options.meter), { now });
  const served = options.wrap?.(engine) ?? engine;
  const principal = options.principal ?? READER;
  return {
    engine,
    fetch: (request) =>
      new URL(request.url).pathname === MCP_PATH
        ? serveTaskMcp(
            request,
            senderOf(principal).workspaces,
            (reach, name, args) =>
              runTaskTool({ engine: served, workspace: reach.workspace, principal, now }, name, args),
            async () => heldBy({ engine: served, principal }),
          )
        : serveApi(request, principal, {
            engine: served,
            now,
            backup: (token) => store().backupPage(token),
            load: {
              begin: (migrations, by) => store().loadBegin(migrations, by),
              rows: (load, table, rows) => store().loadRows(load, table, rows),
              commit: (load, counts) => store().loadCommit(load, counts),
              abort: (load) => store().loadAbort(load),
            },
          }),
  };
}

/** A JSON-RPC reply to a tools/call, with the fields the tests read. */
export interface ToolReply {
  readonly result?: {
    readonly isError?: boolean;
    readonly content: readonly { readonly text: string }[];
    readonly structuredContent?: unknown;
  };
  readonly error?: { readonly code: number; readonly message: string };
}

/** What a refused call answered, read apart. */
export interface Refusal {
  /** The whole text the agent reads. */
  readonly text: string;
  /** The task its last line names, when its sentence does not. */
  readonly task: string | null;
  /** Whether nothing was written, or the change may have been. */
  readonly retry: 'safe' | 'unsure';
}

/** A refusal's last line: the task the call named, then whether a retry is safe. */
const LAST_LINE =
  /\n(?:Task (\S+)\. )?(Nothing was written; retrying is safe\.|The change may have been written; read the task before retrying\.)$/u;

/** Calls one MCP tool in the initialize era; returns its result, or the
 * sentence it refused with as `refused` and the whole refusal as `refusal`.
 * A refusal that does not end by saying whether a retry is safe fails the test. */
export async function callTool<T = Record<string, unknown>>(
  target: TestApi,
  name: string,
  args: Record<string, unknown> = {},
): Promise<{ value: T; refused: null; refusal: null } | { value: null; refused: string; refusal: Refusal }> {
  const response = await target.fetch(
    new Request(`${ORIGIN}/api/mcp`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    }),
  );
  const reply = (await response.json()) as ToolReply;
  if (!reply.result) throw new Error(`${name} failed: ${JSON.stringify(reply.error)}`);
  const text = reply.result.content[0]!.text;
  if (!reply.result.isError) return { value: JSON.parse(text) as T, refused: null, refusal: null };
  const last = LAST_LINE.exec(text);
  if (!last) throw new Error(`${name} refused without saying whether a retry is safe: ${text}`);
  return {
    value: null,
    refused: text.slice(0, last.index),
    refusal: { text, task: last[1] ?? null, retry: last[2]!.startsWith('Nothing') ? 'safe' : 'unsure' },
  };
}

/** Calls a tool that must answer; fails the test with its refusal otherwise. */
export async function read<T = Record<string, unknown>>(
  target: TestApi,
  name: string,
  args: Record<string, unknown> = {},
): Promise<T> {
  const answer = await callTool<T>(target, name, { workspace: WORKSPACE.id, ...args });
  if (answer.refused !== null) throw new Error(`${name} refused: ${answer.refused}`);
  return answer.value;
}

/** Calls a write tool that must answer; fails the test with its refusal otherwise. */
export const write = read;

/** Calls a tool that must refuse; returns the sentence that says what to fix. */
export async function refusal(target: TestApi, name: string, args: Record<string, unknown>): Promise<string> {
  return (await refusalOf(target, name, args)).sentence;
}

/** Calls a tool that must refuse; returns the sentence and the whole refusal. */
export async function refusalOf(
  target: TestApi,
  name: string,
  args: Record<string, unknown>,
): Promise<Refusal & { readonly sentence: string }> {
  const answer = await callTool(target, name, args);
  if (answer.refused === null) throw new Error(`${name} answered: ${JSON.stringify(answer.value)}`);
  return { sentence: answer.refused, ...answer.refusal };
}

/** GETs an HTTP route. */
export async function get(target: TestApi, path: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await target.fetch(new Request(`${ORIGIN}${path}`));
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** Sends an HTTP write with a JSON body. */
export async function send(
  target: TestApi,
  method: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await target.fetch(
    new Request(`${ORIGIN}${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}
