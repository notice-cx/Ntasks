/**
 * The Worker: it answers the health check, the API's version and GitHub's
 * signed deliveries (github.ts), signs each other API request in, and
 * picks the workspace the request reaches before any task store is called. An
 * HTTP route goes to that workspace's store with the sender scoped to it; the
 * MCP endpoint is answered here, and each of its tool calls goes to the store
 * of the workspace its `workspace` argument names.
 */
import { GITHUB_WEBHOOK_PATH } from './access/github-webhook.ts';
import { isApiPath, MCP_PATH } from './api.ts';
import type { Authenticator } from './auth.ts';
import { databaseBehind, databaseBehindBody, missingMigrations } from './d1-migrations.ts';
import { githubReceiver } from './github.ts';
import { json } from './http/respond.ts';
import { serveTaskMcp } from './mcp/server.ts';
import { workspaceStore } from './store/index.ts';
import { API_VERSION, OLDEST_API_VERSION, VERSION_PATH } from './version.ts';
import { chooseWorkspace, scopedTo, WORKSPACE_HEADER, type Sender } from './workspaces.ts';

export interface WorkerOptions {
  /** How this deployment signs a request in. */
  readonly authenticator: (env: Env) => Authenticator;
}

/** The Worker, signing each request in with the authenticator `options` gives. */
export function createWorker(options: WorkerOptions) {
  return {
    /** Answers the health check, the version and GitHub's deliveries, then signed-in API and MCP requests. */
    async fetch(request: Request, env: Env): Promise<Response> {
      const { pathname } = new URL(request.url);
      if (pathname === '/healthz') return health(request, env.DB);
      if (pathname === VERSION_PATH) return version(request);
      const hook = GITHUB_WEBHOOK_PATH.exec(pathname)?.[1];
      if (hook === undefined && !isApiPath(pathname)) return json({ error: 'not_found' }, 404);
      try {
        // GitHub signs its deliveries instead of signing in.
        if (hook !== undefined) return await githubReceiver(request, env, hook);
        const authenticator = options.authenticator(env);
        const sender = await signedIn(authenticator, request);
        // A failed check says nothing about the credential. Challenging here can
        // make a client discard a working token during a storage outage.
        if (sender === 'failed')
          return (await databaseBehind(env.DB)) ?? json({ error: 'authentication_unavailable' }, 503);
        if (!sender) return authenticator.challenge(request);
        if (pathname === MCP_PATH) {
          return await serveTaskMcp(
            request,
            sender.workspaces,
            (reach, name, args) =>
              workspaceStore(env, reach.workspace.id).callTool(name, args, scopedTo(sender, reach), reach.workspace),
            (reach) => workspaceStore(env, reach.workspace.id).heldTasks(scopedTo(sender, reach)),
          );
        }
        const chosen = chooseWorkspace(sender.workspaces, request.headers.get(WORKSPACE_HEADER));
        if ('refused' in chosen) return chosen.refused;
        return await workspaceStore(env, chosen.reach.workspace.id).serve(request, scopedTo(sender, chosen.reach));
      } catch {
        // A fault's message can carry storage internals: only the path is logged.
        console.error('request failed', pathname);
        return (await databaseBehind(env.DB)) ?? json({ error: 'internal_error' }, 500);
      }
    },
  } satisfies ExportedHandler<Env>;
}

async function signedIn(authenticator: Authenticator, request: Request): Promise<Sender | null | 'failed'> {
  try {
    return await authenticator.authenticate(request);
  } catch {
    // Exceptions can carry credential or database details.
    console.error('sign-in failed');
    return 'failed';
  }
}

/** The Worker is running and its D1 database has every migration its code needs. */
async function health(request: Request, db: D1Database): Promise<Response> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' });
  }
  let missing: string[];
  try {
    missing = await missingMigrations(db);
  } catch {
    console.error('health check failed');
    return json({ ok: false, error: 'internal_error' }, 500);
  }
  if (missing.length > 0) return json({ ok: false, ...databaseBehindBody(missing) }, 503);
  return json({ ok: true }, 200);
}

/** The API's versions, answered like the health check, before sign-in. */
function version(request: Request): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'method_not_allowed' }, 405, { allow: 'GET, HEAD' });
  }
  return json({ version: API_VERSION, oldest: OLDEST_API_VERSION }, 200);
}
