// Drives the Worker the way a browser and an MCP client do: a browser keeps
// cookies and submits forms; an MCP client registers, sends the person
// through authorization and exchanges the code for tokens.
import type { AreaId } from '@ntasks/domain';
import { runInDurableObject } from 'cloudflare:test';
import { env, exports } from 'cloudflare:workers';
import { expect } from 'vitest';
import { areaChoice } from '../../src/access/pages.ts';
import entry from '../../src/index.ts';
import type { TaskStore } from '../../src/store/index.ts';
import { store, TEST_WORKSPACE } from '../store.ts';
import { codeFor, GITHUB_AUTHORIZE } from './github.ts';

export const ORIGIN = 'https://ntasks.test';
export const MCP_RESOURCE = `${ORIGIN}/api/mcp`;
export const REDIRECT_URI = 'http://127.0.0.1:43110/callback';
export const OWNER_GITHUB_ID = 1001;

const worker = exports.default;

/** A client address the sign-in rate limit has not seen, so tests do not share a budget. */
export function freshAddress(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(2));
  return `198.51.${bytes[0]}.${bytes[1]}`;
}

/**
 * Calls the Worker as a client at `address`, without following redirects,
 * with the test bindings or, given `bindings`, with those instead.
 */
export function call(
  path: string,
  init: RequestInit = {},
  address = freshAddress(),
  bindings?: Env,
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set('cf-connecting-ip', address);
  const request = new Request(new URL(path, ORIGIN), { ...init, headers, redirect: 'manual' });
  if (bindings === undefined) return worker.fetch(request);
  return entry.fetch(request as Parameters<typeof entry.fetch>[0], bindings);
}

/** Where a redirect goes, as a URL. */
export function locationOf(response: Response): URL {
  expect([302, 303, 307]).toContain(response.status);
  const location = response.headers.get('location');
  expect(location).not.toBeNull();
  return new URL(location ?? '', ORIGIN);
}

/** The id of the person a GitHub account belongs to, once it has signed in. */
export async function userIdOf(githubId: number): Promise<string | null> {
  const row = await env.DB.prepare("SELECT user_id FROM auth_account WHERE provider_id = 'github' AND account_id = ?")
    .bind(String(githubId))
    .first<{ user_id: string }>();
  return row?.user_id ?? null;
}

/** Makes the person a member of the workspace, with this role, creating the
 * workspace when it does not exist yet. Invitations are how a person joins
 * one through the API; tests write the rows. */
export async function addMember(
  workspace: { readonly id: string; readonly name: string },
  userId: string,
  role: 'owner' | 'member',
): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.batch([
    env.DB.prepare('INSERT OR IGNORE INTO workspaces (id, name, created_by, created_at) VALUES (?, ?, ?, ?)').bind(
      workspace.id,
      workspace.name,
      userId,
      now,
    ),
    env.DB.prepare(
      'INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
    ).bind(workspace.id, userId, role, now),
  ]);
}

export class Browser {
  readonly address = freshAddress();
  private readonly cookies = new Map<string, string>();
  /** Whether a person who signs in becomes an owner of the test workspace, where most tests work. */
  private readonly joinTestWorkspace: boolean;
  /** The Worker's bindings for this browser's requests, when not the test bindings. */
  private readonly bindings: Env | undefined;

  constructor(options: { readonly joinTestWorkspace?: boolean; readonly bindings?: Env } = {}) {
    this.joinTestWorkspace = options.joinTestWorkspace ?? true;
    this.bindings = options.bindings;
  }

  cookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  setCookie(name: string, value: string): void {
    this.cookies.set(name, value);
  }

  /** Sends JSON from a script on this origin, as the web app does. */
  fetchJson(path: string, body: unknown): Promise<Response> {
    return this.fetch(path, { method: 'POST', json: body });
  }

  /** Loads a page or submits a form, as a browser on this origin does. */
  async fetch(
    path: string,
    init: {
      method?: string;
      form?: Record<string, string | string[]>;
      json?: unknown;
      origin?: string;
      headers?: Record<string, string>;
    } = {},
  ): Promise<Response> {
    const method = init.method ?? (init.form ? 'POST' : 'GET');
    const headers = new Headers({ accept: 'text/html', 'sec-fetch-mode': 'navigate', ...init.headers });
    if (this.cookies.size > 0) {
      headers.set('cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    }
    let body: string | undefined;
    if (method !== 'GET') headers.set('origin', init.origin ?? ORIGIN);
    if (init.json !== undefined) {
      body = JSON.stringify(init.json);
      headers.set('content-type', 'application/json');
      headers.set('accept', 'application/json');
      headers.set('sec-fetch-mode', 'cors');
    }
    if (init.form) {
      const form = new URLSearchParams();
      for (const [name, value] of Object.entries(init.form)) {
        for (const item of Array.isArray(value) ? value : [value]) form.append(name, item);
      }
      body = form.toString();
      headers.set('content-type', 'application/x-www-form-urlencoded');
    }
    const response = await call(path, { method, headers, body }, this.address, this.bindings);
    for (const line of response.headers.getSetCookie()) {
      const [pair = '', ...attributes] = line.split(';');
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator).trim();
      const value = pair.slice(separator + 1).trim();
      const expired = value === '' || attributes.some((attribute) => /^\s*max-age=0\s*$/iu.test(attribute));
      if (expired) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  /**
   * Signs in with GitHub as the given GitHub user, from the sign-in page,
   * and returns where the Worker sends the browser afterwards. The user's
   * login is `person-<id>` unless `login` names another.
   */
  async signInWithGitHub(githubId: number, oauthQuery?: string, login?: string, returnTo?: string): Promise<URL> {
    const started = await this.fetch('/sign-in', {
      form: {
        action: 'github',
        ...(oauthQuery === undefined ? {} : { oauth_query: oauthQuery }),
        ...(returnTo === undefined ? {} : { return: returnTo }),
      },
    });
    const github = locationOf(started);
    expect(`${github.origin}${github.pathname}`).toBe(GITHUB_AUTHORIZE);
    expect(github.searchParams.get('redirect_uri')).toBe(`${ORIGIN}/api/auth/callback/github`);
    const state = github.searchParams.get('state') ?? '';
    const back = await this.fetch(
      `/api/auth/callback/github?code=${codeFor(githubId, login)}&state=${encodeURIComponent(state)}`,
    );
    const userId = await userIdOf(githubId);
    if (this.joinTestWorkspace && userId !== null) await addMember(TEST_WORKSPACE, userId, 'owner');
    return locationOf(back);
  }

  /** Signs in as the allowlisted owner. */
  async signInAsOwner(): Promise<void> {
    const next = await this.signInWithGitHub(OWNER_GITHUB_ID);
    expect(next.pathname).toBe('/');
  }

  /** GET /api/access/me with this browser's cookies. */
  async me(): Promise<Response> {
    return this.fetch('/api/access/me', { method: 'GET' });
  }
}

/** Projects to add to the task store, each with a key and a prefix. */
export interface NewProject {
  readonly name: string;
  readonly key?: string;
  readonly prefix?: string;
}

/** Adds projects to the task store through its own engine, and returns their ids in order. */
export async function createProjects(projects: readonly NewProject[]): Promise<AreaId[]> {
  return runInDurableObject(store(), async (instance: TaskStore) => {
    const ids: AreaId[] = [];
    for (const project of projects) {
      const id = crypto.randomUUID();
      const suffix = id.replace(/-/gu, '').slice(0, 8);
      const area = await instance.tasks.createArea({
        id,
        key: project.key ?? `${project.name.toLowerCase()}-${suffix}.example.com`,
        name: project.name,
        prefix: project.prefix ?? `p${suffix}`,
      });
      ids.push(area.id);
    }
    return ids;
  });
}

/** Adds one project to the task store, and returns its id. */
export async function createProject(name = 'Example'): Promise<AreaId> {
  const [id] = await createProjects([{ name }]);
  if (!id) throw new Error('no project was made');
  return id;
}

/** A PKCE verifier and its S256 challenge. */
export async function pkce(): Promise<{ verifier: string; challenge: string }> {
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest))
    .replace(/\+/gu, '-')
    .replace(/\//gu, '_')
    .replace(/=+$/u, '');
  return { verifier, challenge };
}

export interface Tokens {
  readonly access_token: string;
  readonly refresh_token?: string;
  readonly scope: string;
  readonly expires_in: number;
}

/** An MCP client: it registers itself, then gets tokens through a person's browser. */
/**
 * How a client proves itself at the token endpoint: `none` for a public
 * client with PKCE alone, or the secret it was issued, sent in the form or
 * in a Basic Authorization header.
 */
export type ClientAuth = 'none' | 'client_secret_post' | 'client_secret_basic';

export class McpClient {
  readonly address = freshAddress();
  clientId = '';
  clientSecret = '';
  /** The Worker's bindings for this client's token requests, when not the test bindings. */
  bindings: Env | undefined;

  constructor(readonly auth: ClientAuth = 'none') {}

  async register(name = 'Example Agent', scope = 'tasks:read tasks:write offline_access'): Promise<void> {
    const response = await call(
      '/api/auth/oauth2/register',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          client_name: name,
          redirect_uris: [REDIRECT_URI],
          token_endpoint_auth_method: this.auth,
          grant_types: ['authorization_code', 'refresh_token'],
          response_types: ['code'],
          scope,
        }),
      },
      this.address,
    );
    expect(response.status).toBe(201);
    const body = await response.json<{ client_id: string; client_secret?: string }>();
    this.clientId = body.client_id;
    this.clientSecret = body.client_secret ?? '';
    expect(this.clientSecret === '').toBe(this.auth === 'none');
  }

  /**
   * Sends the browser to authorize with the given scopes and returns the
   * page it lands on, with the PKCE verifier for the token exchange.
   */
  async authorize(browser: Browser, scope: string): Promise<{ landing: URL; verifier: string }> {
    const { verifier, challenge } = await pkce();
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: REDIRECT_URI,
      scope,
      state: 'client-state',
      code_challenge: challenge,
      code_challenge_method: 'S256',
      resource: MCP_RESOURCE,
    });
    const response = await browser.fetch(`/api/auth/oauth2/authorize?${query}`);
    return { landing: locationOf(response), verifier };
  }

  async token(form: Record<string, string>): Promise<Response> {
    const headers: Record<string, string> = {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
    };
    const credentials: Record<string, string> = { client_id: this.clientId };
    if (this.auth === 'client_secret_post') credentials.client_secret = this.clientSecret;
    if (this.auth === 'client_secret_basic') {
      headers.authorization = `Basic ${btoa(`${encodeURIComponent(this.clientId)}:${encodeURIComponent(this.clientSecret)}`)}`;
    }
    return call(
      '/api/auth/oauth2/token',
      { method: 'POST', headers, body: new URLSearchParams({ ...credentials, ...form }).toString() },
      this.address,
      this.bindings,
    );
  }

  /** Asks for tokens with a sign-in code, and returns the answer whatever it is. */
  redeem(code: string, verifier: string): Promise<Response> {
    return this.token({
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: verifier,
      resource: MCP_RESOURCE,
    });
  }

  async exchange(code: string, verifier: string): Promise<Tokens> {
    const response = await this.redeem(code, verifier);
    expect(response.status).toBe(200);
    return response.json<Tokens>();
  }

  async refresh(refreshToken: string): Promise<Response> {
    return this.token({ grant_type: 'refresh_token', refresh_token: refreshToken, resource: MCP_RESOURCE });
  }
}

/** The approval page's value for a project: one of the test workspace's, unless it already names its workspace. */
export function choiceOf(project: string): string {
  return project.includes('/') ? project : areaChoice(TEST_WORKSPACE.id, project);
}

/** Allows the client the given projects through the person's signed-in browser, and returns the sign-in code it gets. */
export async function allowAgent(
  browser: Browser,
  client: McpClient,
  projects: readonly string[] | { areas: readonly string[]; all: string[] },
  scope = 'tasks:read tasks:write offline_access',
): Promise<{ code: string; verifier: string }> {
  const { landing, verifier } = await client.authorize(browser, scope);
  expect(landing.pathname).toBe('/agent-access');
  const approved = await browser.fetch('/agent-access', {
    form: {
      oauth_query: landing.search.slice(1),
      decision: 'allow',
      ...('all' in projects
        ? { area: projects.areas.map(choiceOf), all: projects.all }
        : { project: projects.map(choiceOf) }),
    },
  });
  const back = locationOf(approved);
  expect(`${back.origin}${back.pathname}`).toBe(REDIRECT_URI);
  expect(back.searchParams.get('state')).toBe('client-state');
  return { code: back.searchParams.get('code') ?? '', verifier };
}

/**
 * The whole connection: register, unless the client given already has,
 * authorize through the person's signed-in browser, allow the given
 * projects, and exchange the code for tokens. A project is the test
 * workspace's unless it is named with `areaChoice`.
 */
export async function connectAgent(
  browser: Browser,
  projects: readonly string[] | { areas: readonly string[]; all: string[] },
  scope = 'tasks:read tasks:write offline_access',
  name = 'Example Agent',
  client = new McpClient(),
): Promise<{ client: McpClient; tokens: Tokens }> {
  if (client.clientId === '') await client.register(name);
  const { code, verifier } = await allowAgent(browser, client, projects, scope);
  return { client, tokens: await client.exchange(code, verifier) };
}

/** A connected app as a test signs in to it: its client id and one of its redirect addresses, whose origin its page runs at. */
export interface AppClient {
  readonly clientId: string;
  readonly redirect: string;
}

/** Every scope a connected app may ask for, with a refresh token. */
export const EVERY_APP_SCOPE = 'tasks:read tasks:write tasks:decide offline_access';

/** Sends the person's browser to authorize the app, and returns where it lands with the PKCE verifier. */
export async function authorizeApp(
  browser: Browser,
  app: AppClient,
  scope: string,
): Promise<{ landing: URL; verifier: string }> {
  const { verifier, challenge } = await pkce();
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: app.clientId,
    redirect_uri: app.redirect,
    scope,
    state: 'app-state',
    code_challenge: challenge,
    code_challenge_method: 'S256',
    resource: MCP_RESOURCE,
  });
  return { landing: locationOf(await browser.fetch(`/api/auth/oauth2/authorize?${query}`)), verifier };
}

/** A token request from the app's page, as a browser sends it from the app's origin. */
export function appTokenRequest(app: AppClient, form: Record<string, string>): Promise<Response> {
  return call('/api/auth/oauth2/token', {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded',
      accept: 'application/json',
      origin: new URL(app.redirect).origin,
    },
    body: new URLSearchParams({ client_id: app.clientId, ...form }).toString(),
  });
}

/** Signs the person in to the app: authorize, allow it on the approval page, and exchange the code from the app's page. */
export async function connectApp(browser: Browser, app: AppClient, scope = EVERY_APP_SCOPE): Promise<Tokens> {
  const { landing, verifier } = await authorizeApp(browser, app, scope);
  expect(landing.pathname).toBe('/agent-access');
  const allowed = await browser.fetch('/agent-access', {
    form: { oauth_query: landing.search.slice(1), decision: 'allow' },
  });
  const back = locationOf(allowed);
  expect(`${back.origin}${back.pathname}`).toBe(app.redirect);
  expect(back.searchParams.get('state')).toBe('app-state');
  const response = await appTokenRequest(app, {
    grant_type: 'authorization_code',
    code: back.searchParams.get('code') ?? '',
    redirect_uri: app.redirect,
    code_verifier: verifier,
    resource: MCP_RESOURCE,
  });
  expect(response.status).toBe(200);
  expect(response.headers.get('access-control-allow-origin')).toBe(new URL(app.redirect).origin);
  return response.json<Tokens>();
}

/** Calls GET /api/access/me with a bearer token. */
export function meWithToken(token: string): Promise<Response> {
  return call('/api/access/me', { headers: { authorization: `Bearer ${token}` } });
}
