import { env } from 'cloudflare:workers';
import { describe, expect, it, vi } from 'vitest';
import { verifyRequest } from '../../src/access/verify.ts';
import { TEST_WORKSPACE } from '../store.ts';
import {
  addMember,
  allowAgent,
  Browser,
  call,
  choiceOf,
  connectAgent,
  createProject,
  locationOf,
  McpClient,
  type ClientAuth,
  MCP_RESOURCE,
  meWithToken,
  ORIGIN,
  OWNER_GITHUB_ID,
  REDIRECT_URI,
  userIdOf,
} from './client.ts';
import { standInForGitHub } from './github.ts';

standInForGitHub();

/** Calls an Ntasks tool over MCP with a bearer token, as an MCP client does after signing in. */
function callTool(token: string, name: string): Promise<Response> {
  return call('/api/mcp', {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: {} } }),
  });
}

/** The Areas `list_areas` lists for this token, which fails the test unless the call succeeds. */
async function listedAreas(token: string): Promise<string[]> {
  const response = await callTool(token, 'list_areas');
  expect(response.status).toBe(200);
  const reply = await response.json<{ result?: { isError?: boolean; content: { text: string }[] } }>();
  if (!reply.result || reply.result.isError) throw new Error(`list_areas failed: ${JSON.stringify(reply)}`);
  const answer = JSON.parse(reply.result.content[0]?.text ?? '{}') as { areas: { areaId: string }[] };
  return answer.areas.map((area) => area.areaId);
}

/** Ends every access token the client holds, as an hour passing does. */
async function expireAccess(clientId: string): Promise<void> {
  await env.DB.prepare('UPDATE auth_oauth_access_token SET expires_at = ? WHERE client_id = ?')
    .bind('2000-01-01T00:00:00.000Z', clientId)
    .run();
}

describe('OAuth discovery for MCP clients', () => {
  it('describes the MCP endpoint as a protected resource', async () => {
    const response = await call('/.well-known/oauth-protected-resource/api/mcp');

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      resource: MCP_RESOURCE,
      authorization_servers: [`${ORIGIN}/api/auth`],
      scopes_supported: ['tasks:read', 'tasks:write', 'offline_access'],
      bearer_methods_supported: ['header'],
      resource_name: 'Ntasks',
    });
  });

  it.each(['/.well-known/oauth-authorization-server/api/auth', '/.well-known/oauth-authorization-server'])(
    'describes the authorization server at %s',
    async (path) => {
      const response = await call(path);

      expect(response.status).toBe(200);
      const metadata = await response.json<Record<string, unknown>>();
      expect(metadata).toMatchObject({
        issuer: `${ORIGIN}/api/auth`,
        authorization_endpoint: `${ORIGIN}/api/auth/oauth2/authorize`,
        token_endpoint: `${ORIGIN}/api/auth/oauth2/token`,
        registration_endpoint: `${ORIGIN}/api/auth/oauth2/register`,
        revocation_endpoint: `${ORIGIN}/api/auth/oauth2/revoke`,
        code_challenge_methods_supported: ['S256'],
      });
      expect(metadata.scopes_supported).toEqual(
        expect.arrayContaining(['tasks:read', 'tasks:write', 'offline_access']),
      );
    },
  );

  it.each(['/api/auth/get-session', '/api/auth/oauth2/get-clients', '/api/auth/list-sessions'])(
    'keeps the library route %s private',
    async (path) => {
      expect((await call(path)).status).toBe(404);
    },
  );
});

describe('an agent connecting over OAuth', () => {
  it('signs the owner in, asks which projects, and gets a token that reaches only those', async () => {
    const chosen = await createProject('Chosen');
    const other = await createProject('Other');
    const browser = new Browser();
    const client = new McpClient();
    await client.register('Example Agent');

    const { landing, verifier } = await client.authorize(browser, 'tasks:read tasks:write offline_access');
    expect(landing.pathname).toBe('/sign-in');
    const signInPage = await (await browser.fetch(landing.pathname + landing.search)).text();
    expect(signInPage).toContain('An agent asks to connect');

    const afterSignIn = await browser.signInWithGitHub(OWNER_GITHUB_ID, landing.search.slice(1));
    expect(afterSignIn.pathname).toBe('/agent-access');
    const approval = await browser.fetch(afterSignIn.pathname + afterSignIn.search);
    expect(approval.status).toBe(200);
    const page = await approval.text();
    expect(page).toContain('Allow Example Agent to use Ntasks?');
    expect(page).toContain('<dt>Access</dt><dd>Read and change tasks</dd>');
    expect(page).toContain(`<dt>Returns to</dt><dd>${new URL(REDIRECT_URI).origin}</dd>`);
    expect(page).toContain('Chosen');
    expect(page).toContain('Other');

    const approved = await browser.fetch('/agent-access', {
      form: { oauth_query: afterSignIn.search.slice(1), decision: 'allow', project: choiceOf(chosen) },
    });
    const back = locationOf(approved);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT_URI);
    const tokens = await client.exchange(back.searchParams.get('code') ?? '', verifier);
    expect(tokens.refresh_token).toBeTruthy();

    const me = await meWithToken(tokens.access_token);
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      kind: 'agent',
      name: 'Example Agent',
      deploymentAdmin: false,
      projects: [{ workspaceId: TEST_WORKSPACE.id, projectId: chosen, access: 'write' }],
    });

    const verified = await verifyRequest(
      new Request(`${ORIGIN}/api/mcp`, { headers: { authorization: `Bearer ${tokens.access_token}` } }),
      env,
    );
    if (!verified.ok || verified.principal.kind !== 'agent') throw new Error('the agent should verify');
    expect(
      verified.principal.workspaces.map(({ workspace, areas }) => [
        workspace.id,
        areas === 'all' ? areas : [...areas.keys()],
      ]),
    ).toEqual([[TEST_WORKSPACE.id, [chosen]]]);

    const addedLater = await createProject('Added later');
    const bearer = { headers: { authorization: `Bearer ${tokens.access_token}` } };
    const listed = await (await call('/api/tasks/projects', bearer)).json<{ projects: { projectId: string }[] }>();
    expect(listed.projects.map((project) => project.projectId)).toEqual([chosen]);
    expect((await call(`/api/tasks?project=${other}`, bearer)).status).toBe(404);
    expect((await call(`/api/tasks?project=${addedLater}`, bearer)).status).toBe(404);
  });

  it('gives a read-only agent read access to the projects it was granted', async () => {
    const project = await createProject('Readable');
    const browser = new Browser();
    await browser.signInAsOwner();

    const { tokens } = await connectAgent(browser, [project], 'tasks:read offline_access');
    expect(await (await meWithToken(tokens.access_token)).json()).toMatchObject({
      projects: [{ workspaceId: TEST_WORKSPACE.id, projectId: project, access: 'read' }],
    });
  });

  it('renews after expiry with just the scopes in the MCP challenge', async () => {
    const response = await call('/api/mcp', { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
    const scope = response.headers.get('www-authenticate')?.match(/scope="([^"]+)"/u)?.[1];
    if (!scope) throw new Error('The MCP challenge must tell the client which scopes to request');

    const project = await createProject('Refreshed');
    await createProject('Not shared');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project], scope);
    expect(tokens.refresh_token).toBeTruthy();
    await env.DB.prepare('UPDATE auth_oauth_access_token SET expires_at = ? WHERE client_id = ?')
      .bind('2000-01-01T00:00:00.000Z', client.clientId)
      .run();
    expect((await meWithToken(tokens.access_token)).status).toBe(401);

    const refreshed = await client.refresh(tokens.refresh_token ?? '');
    expect(refreshed.status).toBe(200);
    const next = await refreshed.json<{ access_token: string; refresh_token: string }>();
    expect(next.access_token).not.toBe(tokens.access_token);
    expect(next.refresh_token).toBeTruthy();
    const me = await meWithToken(next.access_token);
    expect(me.status).toBe(200);
    expect(await me.json()).toMatchObject({
      projects: [{ workspaceId: TEST_WORKSPACE.id, projectId: project, access: 'write' }],
    });

    const revoked = await browser.fetch(`/api/access/agents/${client.clientId}/revoke`, { method: 'POST' });
    expect(revoked.status).toBe(200);
    expect((await meWithToken(next.access_token)).status).toBe(401);
    expect((await client.refresh(next.refresh_token)).status).toBe(400);
  });

  it('gets access_denied when the owner denies it, and no grant is recorded', async () => {
    await createProject('Denied');
    const browser = new Browser();
    await browser.signInAsOwner();
    const client = new McpClient();
    await client.register();
    const { landing } = await client.authorize(browser, 'tasks:write');

    const denied = await browser.fetch('/agent-access', {
      form: { oauth_query: landing.search.slice(1), decision: 'deny' },
    });
    const back = locationOf(denied);
    expect(`${back.origin}${back.pathname}`).toBe(REDIRECT_URI);
    expect(back.searchParams.get('error')).toBe('access_denied');
    const grants = await env.DB.prepare('SELECT count(*) AS n FROM access_agent_area_grants WHERE client_id = ?')
      .bind(client.clientId)
      .first<{ n: number }>();
    expect(grants?.n).toBe(0);
  });

  it('asks again when the owner allows it without choosing a project', async () => {
    await createProject('Unchosen');
    const browser = new Browser();
    await browser.signInAsOwner();
    const client = new McpClient();
    await client.register();
    const { landing } = await client.authorize(browser, 'tasks:write');

    const response = await browser.fetch('/agent-access', {
      form: { oauth_query: landing.search.slice(1), decision: 'allow' },
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain('role="alert"');
  });

  it('refuses an approval link whose signed query was changed', async () => {
    await createProject('Tampered');
    const browser = new Browser();
    await browser.signInAsOwner();
    const client = new McpClient();
    await client.register();
    const { landing } = await client.authorize(browser, 'tasks:read');
    const changed = landing.search
      .slice(1)
      .replace('tasks%3Aread', 'tasks%3Awrite')
      .replace('tasks:read', 'tasks:write');

    const response = await browser.fetch(`/agent-access?${changed}`);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('This link has expired');
  });

  it('refuses a token request sent as JSON, so only a form needs its fields rewritten', async () => {
    const response = await call('/api/auth/oauth2/token', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        grant_type: 'authorization_code',
        client_id: 'example-client',
        code: 'example-code',
        redirect_uri: 'http://127.0.0.1:8976/callback',
      }),
    });
    expect(response.status).toBe(415);
  });

  it('may not manage access: that is the owner’s own act', async () => {
    const project = await createProject('Managed');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { tokens } = await connectAgent(browser, [project]);

    const response = await call('/api/access/services', {
      headers: { authorization: `Bearer ${tokens.access_token}` },
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: 'owner_only',
      detail: 'only a person signed in in their browser may manage access, not an agent, a service or a connected app',
    });
  });
});

/** How many access and refresh tokens the client holds that are not revoked, whatever became of its approval. */
async function unrevoked(clientId: string): Promise<number> {
  const row = await env.DB.prepare(
    `SELECT (SELECT count(*) FROM auth_oauth_access_token WHERE client_id = ?1 AND revoked IS NULL)
       + (SELECT count(*) FROM auth_oauth_refresh_token WHERE client_id = ?1 AND revoked IS NULL) AS count`,
  )
    .bind(clientId)
    .first<{ count: number }>();
  return row?.count ?? -1;
}

/** The test bindings, with a database that fails the check of the approval behind tokens the library has just issued. */
function failingApprovalCheck(): Env {
  const DB = new Proxy(env.DB, {
    get(db, key) {
      const value: unknown = Reflect.get(db, key);
      if (typeof value !== 'function') return value;
      return (...args: unknown[]) => {
        if (key === 'prepare' && /AS approved\b/u.test(String(args[0]))) throw new Error('D1_ERROR: network lost');
        return Reflect.apply(value, db, args) as unknown;
      };
    },
  });
  return { ...env, DB };
}

/** Runs a step while a trigger runs `change` for the client at `between`, two of the writes the library makes. */
async function meanwhile<T>(client: McpClient, between: string, change: string, step: () => Promise<T>): Promise<T> {
  await env.DB.prepare(`CREATE TRIGGER meanwhile ${between} = '${client.clientId}' BEGIN ${change}; END`).run();
  try {
    return await step();
  } finally {
    await env.DB.prepare('DROP TRIGGER meanwhile').run();
  }
}

/** Runs a step while the client's approval ends at `between`. */
function endingAccess<T>(client: McpClient, between: string, step: () => Promise<T>): Promise<T> {
  return meanwhile(client, between, `DELETE FROM auth_oauth_consent WHERE client_id = '${client.clientId}'`, step);
}

const DURING_EXCHANGE = "AFTER DELETE ON auth_verification WHEN OLD.value ->> '$.query.client_id'";
const DURING_RENEWAL = 'AFTER UPDATE OF rotated_at ON auth_oauth_refresh_token WHEN NEW.client_id';

describe('an agent staying connected through renewals', () => {
  it.each<[ClientAuth, string]>([
    ['none', 'a public client with PKCE alone'],
    ['client_secret_post', 'a client with a secret in the form'],
    ['client_secret_basic', 'a client with a secret in a Basic header'],
  ])('keeps %s connected through renewal after renewal, using a tool each time (%s)', async (auth) => {
    const challenge = await call('/api/mcp', { method: 'POST', body: '{}' });
    const scope = challenge.headers.get('www-authenticate')?.match(/scope="([^"]+)"/u)?.[1] ?? '';
    expect(scope.split(' ')).toContain('offline_access');
    const project = await createProject(`Renewed ${auth}`);
    await createProject(`Not shared ${auth}`);
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project], scope, 'Example Agent', new McpClient(auth));
    expect(tokens.expires_in).toBe(3600);
    expect(await listedAreas(tokens.access_token)).toEqual([project]);

    let current = { access: tokens.access_token, refresh: tokens.refresh_token ?? '' };
    // Some clients name the resource again when they renew (RFC 8707) and some do not.
    for (const resource of [true, false, true]) {
      await expireAccess(client.clientId);
      const expired = await callTool(current.access, 'list_areas');
      expect(expired.status).toBe(401);
      expect(expired.headers.get('www-authenticate')).toContain('error="invalid_token"');

      const renewed = resource
        ? await client.refresh(current.refresh)
        : await client.token({ grant_type: 'refresh_token', refresh_token: current.refresh });
      expect(renewed.status).toBe(200);
      const next = await renewed.json<{ access_token: string; refresh_token?: string; scope: string }>();
      expect(next.refresh_token).toBeTruthy();
      expect(next.scope.split(' ')).toContain('offline_access');
      expect(await listedAreas(next.access_token)).toEqual([project]);
      current = { access: next.access_token, refresh: next.refresh_token ?? '' };
    }
  });

  it('keeps renewing after a renewal that names only the task scopes', async () => {
    const project = await createProject('Renewed for its task scopes');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project], 'tasks:read tasks:write offline_access');

    const named = await client.token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token ?? '',
      scope: 'tasks:read tasks:write',
    });
    expect(named.status).toBe(200);
    const second = await named.json<{ refresh_token?: string; scope: string }>();
    expect(second.scope.split(' ').sort()).toEqual(['offline_access', 'tasks:read', 'tasks:write']);
    expect(second.refresh_token).toBeTruthy();

    const unnamed = await client.token({ grant_type: 'refresh_token', refresh_token: second.refresh_token ?? '' });
    expect(unnamed.status).toBe(200);
    const third = await unnamed.json<{ refresh_token?: string }>();
    expect(third.refresh_token).toBeTruthy();

    const again = await client.refresh(third.refresh_token ?? '');
    expect(again.status).toBe(200);
    const fourth = await again.json<{ access_token: string; refresh_token?: string }>();
    expect(fourth.refresh_token).toBeTruthy();
    expect(await listedAreas(fourth.access_token)).toEqual([project]);
  });

  it('gives a renewal for fewer task scopes an access token with only those, and the next renewal every scope again', async () => {
    const project = await createProject('Renewed to read');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project], 'tasks:read tasks:write offline_access');
    const access = (level: string) => ({
      projects: [{ workspaceId: TEST_WORKSPACE.id, projectId: project, access: level }],
    });
    expect(await (await meWithToken(tokens.access_token)).json()).toMatchObject(access('write'));

    const narrowed = await client.token({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token ?? '',
      scope: 'tasks:read',
    });
    expect(narrowed.status).toBe(200);
    const reading = await narrowed.json<{ access_token: string; refresh_token?: string; scope: string }>();
    expect(reading.scope.split(' ').sort()).toEqual(['offline_access', 'tasks:read']);
    expect(await (await meWithToken(reading.access_token)).json()).toMatchObject(access('read'));

    const widened = await client.token({
      grant_type: 'refresh_token',
      refresh_token: reading.refresh_token ?? '',
      scope: 'tasks:read tasks:write',
    });
    expect(widened.status).toBe(200);
    const writing = await widened.json<{ access_token: string; refresh_token?: string }>();
    expect(await (await meWithToken(writing.access_token)).json()).toMatchObject(access('write'));

    // A renewal that names no scope gets every scope the person allowed.
    const renewed = await client.token({ grant_type: 'refresh_token', refresh_token: writing.refresh_token ?? '' });
    expect(renewed.status).toBe(200);
    const last = await renewed.json<{ refresh_token?: string; scope: string }>();
    expect(last.refresh_token).toBeTruthy();
    expect(last.scope.split(' ').sort()).toEqual(['offline_access', 'tasks:read', 'tasks:write']);

    // A scope the person never allowed stays out of reach.
    const beyond = await client.token({
      grant_type: 'refresh_token',
      refresh_token: last.refresh_token ?? '',
      scope: 'tasks:read workspace:manage',
    });
    expect(beyond.status).toBe(400);
    expect(await beyond.json()).toMatchObject({ error: 'invalid_scope' });
  });

  it('lets a client registered before renewal was advertised ask for it when it signs in again', async () => {
    const project = await createProject('Registered earlier');
    const browser = new Browser();
    await browser.signInAsOwner();
    const earlier = new McpClient();
    await earlier.register('Earlier Agent', 'tasks:read tasks:write');

    // A client that keeps asking for only the scopes it first asked for gets an hour and no renewal.
    const unchanged = await connectAgent(browser, [project], 'tasks:read tasks:write', 'Earlier Agent', earlier);
    expect(unchanged.tokens.refresh_token).toBeUndefined();

    const renewing = await connectAgent(browser, [project], 'tasks:read tasks:write offline_access', '', earlier);
    expect(renewing.tokens.refresh_token).toBeTruthy();
    await expireAccess(earlier.clientId);
    const renewed = await earlier.refresh(renewing.tokens.refresh_token ?? '');
    expect(renewed.status).toBe(200);
    expect(await listedAreas((await renewed.json<{ access_token: string }>()).access_token)).toEqual([project]);
  });

  it('ends the sign-in when a renewal token that was already used is sent again', async () => {
    const project = await createProject('Replayed');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);
    const renewed = await client.refresh(tokens.refresh_token ?? '');
    expect(renewed.status).toBe(200);
    const next = await renewed.json<{ access_token: string; refresh_token: string }>();

    // A stolen copy and the real client cannot both renew: the reuse revokes the newer tokens too.
    expect((await client.refresh(tokens.refresh_token ?? '')).status).toBe(400);
    expect((await callTool(next.access_token, 'list_areas')).status).toBe(401);
    expect((await client.refresh(next.refresh_token)).status).toBe(400);
  });
});

describe('revoking an agent', () => {
  it('lists the agent for the owner, and after revocation refuses its token and its refresh', async () => {
    const project = await createProject('Revoked');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);
    expect((await meWithToken(tokens.access_token)).status).toBe(200);

    const listed = await browser.fetch('/api/access/agents');
    const { agents } = await listed.json<{ agents: { clientId: string; name: string; grants: unknown[] }[] }>();
    expect(agents.find((agent) => agent.clientId === client.clientId)).toMatchObject({
      name: 'Example Agent',
      grants: [{ workspaceId: TEST_WORKSPACE.id, projectId: project, access: 'write' }],
    });

    const revoked = await browser.fetch(`/api/access/agents/${client.clientId}/revoke`, { method: 'POST' });
    expect(revoked.status).toBe(200);

    const refused = await meWithToken(tokens.access_token);
    expect(refused.status).toBe(401);
    expect(refused.headers.get('www-authenticate')).toContain('error="invalid_token"');
    const refresh = await client.refresh(tokens.refresh_token ?? '');
    expect(refresh.status).toBe(400);
  });

  it('lists and ends only the agents of the person signed in, even when the call names another person’s', async () => {
    const project = await createProject('Shared');
    const owner = new Browser();
    await owner.signInAsOwner();
    // An owner of the same workspace, so only whose agent it is can refuse them.
    const other = new Browser();
    await other.signInWithGitHub(1002);
    const owners = await connectAgent(owner, [project]);
    const others = await connectAgent(other, [project]);
    // One client that both people allowed: ending it for one leaves it to the other.
    const ownersShared = await connectAgent(owner, [project]);
    const { client: shared } = ownersShared;
    const othersShared = await connectAgent(other, [project], undefined, undefined, shared);

    const listed = await (await other.fetch('/api/access/agents')).json<{ agents: { clientId: string }[] }>();
    const ids = listed.agents.map((agent) => agent.clientId);
    expect(ids).toEqual(expect.arrayContaining([others.client.clientId, shared.clientId]));
    expect(ids).not.toContain(owners.client.clientId);

    const end = (clientId: string) => other.fetch(`/api/access/agents/${clientId}/revoke`, { method: 'POST' });
    const refused = await end(owners.client.clientId);
    expect(refused.status).toBe(404);
    // The same answer as for an id nobody has, so it does not say that the agent exists.
    expect(await refused.text()).toBe(await (await end('no-such-agent')).text());

    expect((await end(shared.clientId)).status).toBe(200);
    expect((await callTool(othersShared.tokens.access_token, 'list_areas')).status).toBe(401);
    expect((await shared.refresh(othersShared.tokens.refresh_token ?? '')).status).toBe(400);
    for (const { client, tokens } of [owners, ownersShared, others]) {
      expect(await listedAreas(tokens.access_token)).toEqual([project]);
      const renewed = await client.refresh(tokens.refresh_token ?? '');
      expect(renewed.status).toBe(200);
      expect(await listedAreas((await renewed.json<{ access_token: string }>()).access_token)).toEqual([project]);
    }
  });

  it('lists the 200 agents allowed last, and says whether the person allowed more', async () => {
    const browser = new Browser();
    await browser.signInWithGitHub(1003);
    const userId = (await userIdOf(1003))!;
    const listed = async (before?: string) =>
      (await browser.fetch('/api/access/agents' + (before ? '?before=' + encodeURIComponent(before) : ''))).json<{
        agents: { clientId: string }[];
        more: boolean;
        cursor?: string;
      }>();
    const before = (await listed()).agents.length;
    const numbers = `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${201 - before})`;
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO auth_oauth_client (id, client_id, redirect_uris, created_at, updated_at)
         ${numbers} SELECT 'many-' || i, 'many-' || i, '[]', '2026-12-01', '2026-12-01' FROM n`,
      ),
      // The two oldest share an approval time at the page boundary.
      env.DB.prepare(
        `INSERT INTO auth_oauth_consent (id, client_id, user_id, scopes, created_at, updated_at)
         ${numbers} SELECT 'many-' || i, 'many-' || i, ?, '["tasks:read"]', '2000-01-01',
           strftime('%Y-%m-%dT%H:%M:%fZ', '2000-01-01', '+' || max(2,i) || ' minutes') FROM n`,
      ).bind(userId),
    ]);

    const full = await listed();
    expect(full.agents).toHaveLength(200);
    expect(full.agents.map((agent) => agent.clientId)).not.toContain('many-1');
    expect(full.more).toBe(true);
    const older = await listed(full.cursor);
    expect(older.agents.map((agent) => agent.clientId)).toEqual(['many-1']);
    expect(older.more).toBe(false);
    expect((await browser.fetch('/api/access/agents/many-1/revoke', { method: 'POST' })).status).toBe(200);
    const all = await listed();
    expect(all.agents).toHaveLength(200);
    expect(all.agents).toEqual(full.agents);
    expect(all.more).toBe(false);
  });

  it('asks the person to allow an ended agent again, which leaves its old tokens refused', async () => {
    const project = await createProject('AllowedAgain');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);
    expect((await browser.fetch(`/api/access/agents/${client.clientId}/revoke`, { method: 'POST' })).status).toBe(200);

    // connectAgent goes through the approval page, and fails when the agent is let in without it.
    const again = await connectAgent(browser, [project], undefined, undefined, client);
    expect(await listedAreas(again.tokens.access_token)).toEqual([project]);
    expect((await callTool(tokens.access_token, 'list_areas')).status).toBe(401);
    expect((await client.refresh(tokens.refresh_token ?? '')).status).toBe(400);
  });

  it('refuses a sign-in code from before the agent ended, also after the person allows the agent again', async () => {
    const project = await createProject('EndedBeforeSignIn');
    const browser = new Browser();
    await browser.signInAsOwner();
    const client = new McpClient();
    await client.register();
    const end = () => browser.fetch(`/api/access/agents/${client.clientId}/revoke`, { method: 'POST' });

    const first = await allowAgent(browser, client, [project]);
    expect((await end()).status).toBe(200);
    const refused = await client.redeem(first.code, first.verifier);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: 'invalid_grant' });

    const second = await allowAgent(browser, client, [project]);
    expect((await end()).status).toBe(200);
    const third = await allowAgent(browser, client, [project]);
    expect((await client.redeem(second.code, second.verifier)).status).toBe(400);
    expect(await unrevoked(client.clientId)).toBe(0);
    const tokens = await client.exchange(third.code, third.verifier);
    expect(await listedAreas(tokens.access_token)).toEqual([project]);
  });

  // The library writes in steps, and no timing in a test could end access between two of them.
  it.each([
    ['the exchange of a sign-in code', DURING_EXCHANGE],
    ['a renewal', DURING_RENEWAL],
  ])('leaves no token that works when access ends during %s', async (_, between) => {
    const project = await createProject('EndedMeanwhile');
    const browser = new Browser();
    await browser.signInAsOwner();
    const client = new McpClient();
    await client.register();
    const { code, verifier } = await allowAgent(browser, client, [project]);
    const tokens = between === DURING_RENEWAL ? await client.exchange(code, verifier) : null;

    const refused = await endingAccess(client, between, () =>
      tokens ? client.refresh(tokens.refresh_token ?? '') : client.redeem(code, verifier),
    );
    expect(refused.status).toBe(400);
    expect(await refused.json()).toEqual({ error: 'invalid_grant', error_description: 'the person ended this access' });
    expect(await unrevoked(client.clientId)).toBe(0);
  });

  it('keeps a working agent signed in when the check of its approval fails', async () => {
    const project = await createProject('CheckFailed');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    client.bindings = failingApprovalCheck();
    const renewed = await client.refresh(tokens.refresh_token ?? '');
    client.bindings = undefined;
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();

    expect(renewed.status).toBe(200);
    const next = await renewed.json<{ access_token: string; refresh_token: string }>();
    expect(await listedAreas(next.access_token)).toEqual([project]);
    expect((await client.refresh(next.refresh_token)).status).toBe(200);
  });

  it('ends what a failed check let through before the person allows the agent again', async () => {
    const project = await createProject('CheckFailedAtTheEnd');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    client.bindings = failingApprovalCheck();
    const renewed = await endingAccess(client, DURING_RENEWAL, () => client.refresh(tokens.refresh_token ?? ''));
    client.bindings = undefined;
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();

    expect(renewed.status).toBe(200);
    const left = await renewed.json<{ access_token: string; refresh_token: string }>();
    expect((await callTool(left.access_token, 'list_areas')).status).toBe(401);
    const again = await connectAgent(browser, [project], undefined, undefined, client);
    expect(await listedAreas(again.tokens.access_token)).toEqual([project]);
    expect((await callTool(left.access_token, 'list_areas')).status).toBe(401);
    expect((await client.refresh(left.refresh_token)).status).toBe(400);
  });

  // An old device renews on its own, and sends its token when the person signs out there (RFC 7009).
  it.each([
    ['renews', '/api/auth/oauth2/token', { grant_type: 'refresh_token' }, 'refresh_token'],
    ['signs out', '/api/auth/oauth2/revoke', { token_type_hint: 'refresh_token' }, 'token'],
  ])('keeps the new sign-in when a device from before the agent ended %s', async (_, path, form, field) => {
    const project = await createProject('OldDevice');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens: used } = await connectAgent(browser, [project]);
    const held = await (await client.refresh(used.refresh_token ?? '')).json<{ refresh_token: string }>();
    expect((await browser.fetch(`/api/access/agents/${client.clientId}/revoke`, { method: 'POST' })).status).toBe(200);
    const again = await connectAgent(browser, [project], undefined, undefined, client);

    for (const old of [used.refresh_token ?? '', held.refresh_token]) {
      const body = new URLSearchParams({ ...form, client_id: client.clientId, [field]: old }).toString();
      const headers = { 'content-type': 'application/x-www-form-urlencoded' };
      const answer = await call(path, { method: 'POST', headers, body });
      if (field === 'refresh_token') expect(await answer.json()).toMatchObject({ error: 'invalid_grant' });
      expect(await listedAreas(again.tokens.access_token)).toEqual([project]);
    }
    expect((await client.refresh(again.tokens.refresh_token ?? '')).status).toBe(200);
  });

  it('refuses the old tokens of a removed member’s agent once they join and allow it again', async () => {
    const project = await createProject('JoinedAgain');
    const person = new Browser({ joinTestWorkspace: false });
    await person.signInWithGitHub(1004);
    const userId = (await userIdOf(1004))!;
    await addMember(TEST_WORKSPACE, userId, 'member');
    const { client, tokens } = await connectAgent(person, [project]);
    const owner = new Browser();
    await owner.signInAsOwner();
    const removed = await owner.fetch(`/api/access/members/${userId}/remove`, {
      method: 'POST',
      headers: { 'x-ntasks-workspace': TEST_WORKSPACE.id },
    });
    expect(removed.status).toBe(200);

    await addMember(TEST_WORKSPACE, userId, 'member');
    const again = await connectAgent(person, [project], undefined, undefined, client);
    expect(await listedAreas(again.tokens.access_token)).toEqual([project]);
    expect((await callTool(tokens.access_token, 'list_areas')).status).toBe(401);
    expect((await client.refresh(tokens.refresh_token ?? '')).status).toBe(400);
  });

  it.each([
    ['the exchange of a sign-in code', DURING_EXCHANGE],
    ['a renewal', DURING_RENEWAL],
  ])(
    'refuses %s from before a removal, even when the person is back and allows the agent meanwhile',
    async (_, between) => {
      const project = await createProject('BackMeanwhile');
      const person = new Browser({ joinTestWorkspace: false });
      await person.signInWithGitHub(1004);
      const userId = (await userIdOf(1004))!;
      await addMember(TEST_WORKSPACE, userId, 'member');
      const client = new McpClient();
      await client.register();
      const { code, verifier } = await allowAgent(person, client, [project]);
      const tokens = between === DURING_RENEWAL ? await client.exchange(code, verifier) : null;
      const owner = new Browser();
      await owner.signInAsOwner();
      const removed = await owner.fetch(`/api/access/members/${userId}/remove`, {
        method: 'POST',
        headers: { 'x-ntasks-workspace': TEST_WORKSPACE.id },
      });
      expect(removed.status).toBe(200);

      await addMember(TEST_WORKSPACE, userId, 'member');
      const allow = `INSERT INTO auth_oauth_consent (id, client_id, user_id, scopes, created_at, updated_at)
      VALUES ('back-meanwhile', '${client.clientId}', '${userId}', '["tasks:write","offline_access"]', '2026-12-01', '2026-12-01')`;
      const refused = await meanwhile(client, between, allow, () =>
        tokens ? client.refresh(tokens.refresh_token ?? '') : client.redeem(code, verifier),
      );
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error: 'invalid_grant' });
      expect(await unrevoked(client.clientId)).toBe(0);
      const again = await connectAgent(person, [project], undefined, undefined, client);
      expect(await listedAreas(again.tokens.access_token)).toEqual([project]);
    },
  );

  /** Asks Ntasks to end a token, as an agent that signs out does (RFC 7009). */
  function signOut(
    form: Record<string, string> | [string, string][],
    type = 'application/x-www-form-urlencoded',
  ): Promise<Response> {
    return call('/api/auth/oauth2/revoke', {
      method: 'POST',
      headers: { 'content-type': type },
      body: new URLSearchParams(form).toString(),
    });
  }

  it.each([
    ['no hint', {}, undefined],
    ['the hint access_token', { token_type_hint: 'access_token' }, undefined],
    ['the hint refresh_token', { token_type_hint: 'refresh_token' }, undefined],
    ['a hint and a type in capitals', { token_type_hint: 'refresh_token' }, 'Application/X-WWW-Form-Urlencoded'],
  ])('refuses both tokens after the client ended each itself, with %s', async (_, hint, type) => {
    const project = await createProject('SelfRevoked');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);
    const named = { client_id: client.clientId, ...hint };

    expect((await signOut({ ...named, token: tokens.access_token }, type)).status).toBe(200);
    expect((await meWithToken(tokens.access_token)).status).toBe(401);
    expect((await signOut({ ...named, token: tokens.refresh_token ?? '' }, type)).status).toBe(200);
    expect((await client.refresh(tokens.refresh_token ?? '')).status).toBe(400);
  });

  it('answers alike for a token it ended, does not know or another client holds, and leaves that one working', async () => {
    const project = await createProject('SignedOut');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);
    const other = await connectAgent(browser, [project], undefined, 'Other Agent');

    const answers: unknown[] = [];
    for (const token of [
      tokens.access_token,
      tokens.access_token,
      tokens.refresh_token,
      tokens.refresh_token,
      'unknown',
      other.tokens.access_token,
      other.tokens.refresh_token,
    ]) {
      const answer = await signOut({ client_id: client.clientId, token: token ?? '' });
      answers.push([answer.status, await answer.text(), [...answer.headers]]);
    }
    expect(answers[0]).toEqual([200, '', expect.anything()]);
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    expect((await meWithToken(other.tokens.access_token)).status).toBe(200);
    expect((await other.client.refresh(other.tokens.refresh_token ?? '')).status).toBe(200);
  });

  // Whoever sends a refresh token that no longer works may hold a stolen copy, and so may whoever renewed with it.
  it.each([
    ['used, with no hint', 'used', {}],
    ['used, with the hint access_token', 'used', { token_type_hint: 'access_token' }],
    ['used, with the hint refresh_token', 'used', { token_type_hint: 'refresh_token' }],
    ['ended, with no hint', 'ended', {}],
  ])('ends the newer sign-in of the client that sends a refresh token already %s', async (_, how, hint) => {
    const project = await createProject('SentAgain');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);
    const other = await connectAgent(browser, [project], undefined, 'Other Agent');
    const old = tokens.refresh_token ?? '';
    let newer: { access_token: string; refresh_token?: string };
    if (how === 'used') {
      newer = await (await client.refresh(old)).json();
    } else {
      expect((await signOut({ client_id: client.clientId, token: old })).status).toBe(200);
      // The person still allows the client, so it gets a code without the approval page.
      const { landing, verifier } = await client.authorize(browser, 'tasks:read tasks:write offline_access');
      newer = await client.exchange(landing.searchParams.get('code') ?? '', verifier);
    }

    const unknown = await signOut({ client_id: client.clientId, token: 'unknown', ...hint });
    const plain = [unknown.status, await unknown.text(), [...unknown.headers]];
    const send = async (clientId: string) => {
      const answer = await signOut({ client_id: clientId, token: old, ...hint });
      expect([answer.status, await answer.text(), [...answer.headers]]).toEqual(plain);
    };
    expect(plain[0]).toBe(200);
    await send(other.client.clientId);
    expect((await meWithToken(newer.access_token)).status).toBe(200);
    await send(client.clientId);
    expect((await meWithToken(newer.access_token)).status).toBe(401);
    expect((await client.refresh(newer.refresh_token ?? '')).status).toBe(400);
    expect((await meWithToken(other.tokens.access_token)).status).toBe(200);
  });

  it('still refuses to end a token for an unknown client, with a wrong secret, or when none is sent', async () => {
    const client = new McpClient('client_secret_post');
    await client.register();
    const known = { client_id: client.clientId, client_secret: client.clientSecret };

    for (const [form, error] of [
      [known, 'invalid_request'],
      [{ ...known, token: '' }, 'invalid_request'],
      [{ client_id: 'nobody', token: 'unknown' }, 'invalid_client'],
      [{ ...known, client_secret: 'wrong', token: 'unknown' }, 'invalid_client'],
    ] as const) {
      const refused = await signOut(form);
      expect(refused.status).toBe(400);
      expect(await refused.json()).toMatchObject({ error });
    }
    expect((await signOut({ ...known, token: 'unknown' })).status).toBe(200);
  });

  it('refuses a request that names two tokens, and ends neither', async () => {
    const project = await createProject('SignedOutTwice');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens } = await connectAgent(browser, [project]);

    const refused = await signOut([
      ['client_id', client.clientId],
      ['token', tokens.refresh_token ?? ''],
      ['token', tokens.access_token],
    ]);
    expect(refused.status).toBe(400);
    expect(await refused.json()).toMatchObject({ error: 'invalid_request' });
    expect((await meWithToken(tokens.access_token)).status).toBe(200);
    expect((await client.refresh(tokens.refresh_token ?? '')).status).toBe(200);
  });

  it('refuses the agent of a person who is no longer an admin or a member of any workspace', async () => {
    const project = await createProject('Departed');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { tokens } = await connectAgent(browser, [project]);
    const request = new Request(`${ORIGIN}/api/mcp`, { headers: { authorization: `Bearer ${tokens.access_token}` } });
    const departed = { ...env, OWNER_GITHUB_IDS: '3003' };

    expect((await verifyRequest(request, env)).ok).toBe(true);
    // Still a member of the test workspace, so the agent keeps its projects there.
    expect((await verifyRequest(request, departed)).ok).toBe(true);
    const userId = (await userIdOf(OWNER_GITHUB_ID))!;
    await env.DB.prepare('DELETE FROM workspace_members WHERE user_id = ?').bind(userId).run();
    try {
      expect(await verifyRequest(request, departed)).toMatchObject({ ok: false, reason: 'invalid_token' });
      expect((await verifyRequest(request, env)).ok).toBe(true);
    } finally {
      await addMember(TEST_WORKSPACE, userId, 'owner');
    }
  });
});
