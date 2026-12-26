import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createAuth } from '../../src/access/auth.ts';
import { loadSignIn, signInSecrets } from '../../src/access/config.ts';
import { registrationDay, registrationsOn, REGISTRATIONS_PER_DAY } from '../../src/access/grants.ts';
import { handleAccess } from '../../src/access/routes.ts';
import { refusal, verifyRequest } from '../../src/access/verify.ts';
import {
  appTokenRequest,
  Browser,
  call,
  connectAgent,
  connectApp,
  createProject,
  freshAddress,
  MCP_RESOURCE,
  ORIGIN,
} from './client.ts';
import { standInForGitHub } from './github.ts';

standInForGitHub();

describe('the sign-in tables', () => {
  it('match the schema Better Auth expects, column for column', async () => {
    const signIn = await loadSignIn(env);
    if (signIn.state !== 'on') throw new Error('the tests sign in with the GitHub secrets');
    const context = await createAuth(env.DB, signIn.config, { validateSchema: true }).$context;

    expect(context.checkSchema).toBeTypeOf('function');
    await expect(context.checkSchema?.()).resolves.toBeUndefined();
  });
});

describe('the sign-in settings', () => {
  const valid = {
    NTASKS_ORIGIN: 'https://ntasks.example.com',
    AUTH_SECRET: 'x'.repeat(32),
    GITHUB_CLIENT_ID: 'id',
    GITHUB_CLIENT_SECRET: 'secret',
    OWNER_GITHUB_IDS: '1001, 1002',
  };

  it('read an https origin, a long secret, a GitHub app and numeric GitHub ids', () => {
    expect(signInSecrets(valid)).toMatchObject({
      owners: new Set(['1001', '1002']),
      app: { origin: 'https://ntasks.example.com', github: { clientId: 'id', clientSecret: 'secret' } },
    });
  });

  it('accept a local http origin', () => {
    expect(signInSecrets({ ...valid, NTASKS_ORIGIN: 'http://localhost:8787' })).toMatchObject({
      app: { origin: 'http://localhost:8787' },
    });
  });

  it('need only AUTH_SECRET, leaving the GitHub app to the setup page', () => {
    expect(signInSecrets({ AUTH_SECRET: valid.AUTH_SECRET })).toEqual({
      secret: valid.AUTH_SECRET,
      owners: new Set(),
      app: null,
    });
  });

  it.each([
    ['an http origin that is not local', { NTASKS_ORIGIN: 'http://ntasks.example.com' }],
    ['an origin with a path', { NTASKS_ORIGIN: 'https://ntasks.example.com/app' }],
    ['a secret under 32 characters', { AUTH_SECRET: 'short' }],
    ['a GitHub login instead of an id', { OWNER_GITHUB_IDS: 'octocat' }],
    ['an origin and a client secret with no client id', { GITHUB_CLIENT_ID: '' }],
    ['a GitHub app with no origin', { NTASKS_ORIGIN: '' }],
  ])('turn sign-in off with %s', (_, change) => {
    expect(signInSecrets({ ...valid, ...change })).toBeNull();
  });

  it('refuse every caller while sign-in is off', async () => {
    const off = {
      DB: env.DB,
      SIGN_IN_LIMIT: env.SIGN_IN_LIMIT,
      REGISTER_LIMIT: env.REGISTER_LIMIT,
      REGISTER_ADDRESS_LIMIT: env.REGISTER_ADDRESS_LIMIT,
      TASK_STORE: env.TASK_STORE,
    };
    const request = new Request(`${ORIGIN}/api/access/me`, {
      headers: { authorization: 'Bearer some-token-of-sixteen-or-more' },
    });

    const verification = await verifyRequest(request, off);
    expect(verification).toEqual({ ok: false, reason: 'not_configured' });
    expect(verification.ok ? 0 : refusal(verification, {}).status).toBe(503);
    const page = await handleAccess(new Request(`${ORIGIN}/sign-in`), off);
    expect(page?.status).toBe(503);
  });
});

describe('a request body', () => {
  it('is refused once it passes 16 KiB, even with no Content-Length', async () => {
    let pulled = 0;
    const chunk = new TextEncoder().encode('a'.repeat(4096));
    // Endless unless the reader stops: proves the limit holds while reading.
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulled += 1;
        controller.enqueue(chunk);
      },
    });
    const request = new Request(`${ORIGIN}/sign-in`, {
      method: 'POST',
      headers: {
        origin: ORIGIN,
        'content-type': 'application/x-www-form-urlencoded',
        'cf-connecting-ip': freshAddress(),
      },
      body,
      duplex: 'half',
    } as RequestInit);
    expect(request.headers.get('content-length')).toBeNull();

    const response = await handleAccess(request, env);
    expect(response?.status).toBe(413);
    expect(pulled).toBeLessThan(10);
  });
});

// Cloudflare's rate limiting binding counts in fixed windows of a period, so
// a test that counts requests against the real binding fails whenever its
// requests straddle the start of a new window. These tests drive the limits
// with stand-ins that have no clock; test/node/routing.ts checks the limits
// wrangler.jsonc sets.
describe('the sign-in rate limit', () => {
  /**
   * A stand-in for a rate limiting binding: it allows `allowed` calls for
   * each key, for as long as the test runs, and records every key it is asked.
   */
  function limiter(allowed: number): RateLimit & { readonly keys: string[] } {
    const keys: string[] = [];
    return {
      keys,
      limit: ({ key }: RateLimitOptions) => {
        keys.push(key);
        return Promise.resolve({ success: keys.filter((asked) => asked === key).length <= allowed });
      },
    };
  }

  /** Limits that never refuse in a test. */
  const OPEN = 1_000;
  /** Two addresses that are never the same, for the tests whose limiter counts per address. */
  const ADDRESS = '198.51.100.1';
  const OTHER_ADDRESS = '198.51.100.2';

  it('refuses the 31st sign-in request from one address', async () => {
    const signIn = limiter(30);
    const me = (address: string) =>
      handleAccess(new Request(`${ORIGIN}/api/access/me`, { headers: { 'cf-connecting-ip': address } }), {
        ...env,
        SIGN_IN_LIMIT: signIn,
      });
    for (let i = 0; i < 30; i += 1) expect((await me(ADDRESS))?.status).toBe(401);

    const limited = await me(ADDRESS);
    expect(limited?.status).toBe(429);
    expect(limited?.headers.get('retry-after')).toBe('60');
    expect((await me(OTHER_ADDRESS))?.status).toBe(401);
    expect(new Set(signIn.keys).size).toBe(2);
  });

  /** Calls a path from ADDRESS with a bearer token, against `signIn` as the sign-in limit, and returns the status. */
  async function withToken(signIn: RateLimit, token: string, path = '/api/access/me'): Promise<number | undefined> {
    const headers = { 'cf-connecting-ip': ADDRESS, authorization: `Bearer ${token}` };
    return (await handleAccess(new Request(`${ORIGIN}${path}`, { headers }), { ...env, SIGN_IN_LIMIT: signIn }))
      ?.status;
  }

  /** A service credential of the test workspace, made by its owner. */
  async function serviceOf(owner: Browser): Promise<{ id: string; token: string }> {
    const projectId = await createProject('Served');
    const name = `Example host ${crypto.randomUUID().slice(0, 8)}`;
    const made = await owner.fetchJson('/api/access/services', { name, grants: [{ projectId, access: 'read' }] });
    expect(made.status).toBe(201);
    return (await made.json<{ service: { id: string; token: string } }>()).service;
  }

  it('counts a valid service key by itself, so another key from the same address still gets its answer', async () => {
    const owner = new Browser();
    await owner.signInAsOwner();
    const [busy, quiet] = [await serviceOf(owner), await serviceOf(owner)];
    const signIn = limiter(30);
    for (let i = 0; i < 30; i += 1) expect(await withToken(signIn, busy.token)).toBe(200);

    expect(await withToken(signIn, busy.token)).toBe(429);
    expect(await withToken(signIn, busy.token, '/api/workspaces')).toBe(429);
    expect(await withToken(signIn, quiet.token)).toBe(200);
    expect(await withToken(signIn, quiet.token, '/api/workspaces')).toBe(200);
    expect(new Set(signIn.keys)).toEqual(new Set([`service:${busy.id}`, `service:${quiet.id}`]));
  });

  it('refuses the 31st request from one address with keys Ntasks does not accept, and still answers a valid one', async () => {
    const owner = new Browser();
    await owner.signInAsOwner();
    const [valid, revoked] = [await serviceOf(owner), await serviceOf(owner)];
    expect((await owner.fetchJson(`/api/access/services/${revoked.id}/revoke`, {})).status).toBe(200);
    const secret = 'A'.repeat(43);
    const refused = [
      revoked.token,
      // A known key's ID with a guessed secret counts against the address, never against that key.
      `ntasks_service.${valid.id}.${secret}`,
      `ntasks_service.${crypto.randomUUID()}.${secret}`,
      'an-unknown-access-token',
      'short',
    ];
    const signIn = limiter(30);
    for (let i = 0; i < 30; i += 1) expect(await withToken(signIn, refused[i % refused.length]!)).toBe(401);

    for (const token of refused) expect(await withToken(signIn, token)).toBe(429);
    expect(new Set(signIn.keys)).toEqual(new Set([ADDRESS]));
    expect(await withToken(signIn, valid.token)).toBe(200);
  });

  it('counts an agent, and a person in a connected app, by who they are', async () => {
    const owner = new Browser();
    await owner.signInAsOwner();
    const agent = await connectAgent(owner, [await createProject('Granted')]);
    const redirect = `https://tower-${crypto.randomUUID().slice(0, 8)}.example.com/signed-in`;
    const made = await owner.fetchJson('/api/access/apps', { name: 'Example Tower', redirectUris: [redirect] });
    const { app } = await made.json<{ app: { clientId: string } }>();
    const person = await connectApp(owner, { clientId: app.clientId, redirect });
    const signIn = limiter(1);

    for (const { access_token: token } of [agent.tokens, person]) {
      expect(await withToken(signIn, token)).toBe(200);
      expect(await withToken(signIn, token)).toBe(429);
    }
    expect(signIn.keys.every((key) => /^(agent|person):/u.test(key))).toBe(true);
  });

  it('counts one person in two connected apps separately, and a renewed token with the one it replaces', async () => {
    const owner = new Browser();
    await owner.signInAsOwner();
    const appOf = async (name: string) => {
      const redirect = `https://${name}-${crypto.randomUUID().slice(0, 8)}.example.com/signed-in`;
      const made = await owner.fetchJson('/api/access/apps', { name: `Example ${name}`, redirectUris: [redirect] });
      expect(made.status).toBe(201);
      const { app } = await made.json<{ app: { clientId: string } }>();
      return { clientId: app.clientId, redirect };
    };
    const [busy, quiet] = [await appOf('busy'), await appOf('quiet')];
    const [tokens, other] = [await connectApp(owner, busy), await connectApp(owner, quiet)];
    const signIn = limiter(30);
    for (let i = 0; i < 30; i += 1) expect(await withToken(signIn, tokens.access_token)).toBe(200);
    expect(await withToken(signIn, tokens.access_token)).toBe(429);

    const renewal = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token ?? '', resource: MCP_RESOURCE };
    const renewed = await (await appTokenRequest(busy, renewal)).json<{ access_token: string }>();
    expect(renewed.access_token).not.toBe(tokens.access_token);
    expect(await withToken(signIn, renewed.access_token, '/api/workspaces')).toBe(429);
    expect(await withToken(signIn, other.access_token)).toBe(200);
    expect(await withToken(signIn, other.access_token, '/api/workspaces')).toBe(200);
    const [busyKey, quietKey, ...more] = new Set(signIn.keys);
    expect(more).toEqual([]);
    expect(busyKey).toMatch(new RegExp(`^person:[^:]+:${busy.clientId}$`, 'u'));
    expect(quietKey).toBe(busyKey!.replace(busy.clientId, quiet.clientId));
  });

  it('counts the steps of signing in by address, whatever key they carry', async () => {
    const owner = new Browser();
    await owner.signInAsOwner();
    const { token } = await serviceOf(owner);
    const signIn = limiter(OPEN);
    for (const path of ['/sign-in', '/agent-access', '/api/access/return', '/api/auth/get-session'])
      await withToken(signIn, token, path);
    expect(signIn.keys).toEqual([ADDRESS, ADDRESS, ADDRESS, ADDRESS]);
  });

  it('counts an IPv6 address by its /64 block', async () => {
    const signIn = limiter(1);
    const me = (address: string) =>
      handleAccess(new Request(`${ORIGIN}/api/access/me`, { headers: { 'cf-connecting-ip': address } }), {
        ...env,
        SIGN_IN_LIMIT: signIn,
      });

    expect((await me('2001:db8:1:2::1'))?.status).toBe(401);
    expect((await me('2001:0db8:0001:0002:ffff:0:0:9'))?.status).toBe(429);
    expect((await me('2001:db8:1:3::1'))?.status).toBe(401);
  });

  it('caps setup attempts from all addresses together, under one key, and then refuses the right secret too', async () => {
    const shared = limiter(3);
    const fromAddress = limiter(OPEN);
    const attempt = (secret: string) =>
      handleAccess(
        new Request(`${ORIGIN}/sign-in`, {
          method: 'POST',
          headers: {
            origin: ORIGIN,
            'content-type': 'application/x-www-form-urlencoded',
            'cf-connecting-ip': freshAddress(),
          },
          body: new URLSearchParams({ action: 'setup', auth_secret: secret }).toString(),
        }),
        {
          ...env,
          NTASKS_ORIGIN: undefined,
          GITHUB_CLIENT_ID: undefined,
          GITHUB_CLIENT_SECRET: undefined,
          OWNER_GITHUB_IDS: undefined,
          SIGN_IN_LIMIT: limiter(OPEN),
          REGISTER_LIMIT: shared,
          REGISTER_ADDRESS_LIMIT: fromAddress,
        },
      );

    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await attempt(`wrong-guess-${i}-0123456789abcdefghijk`))?.status);
    statuses.push((await attempt(env.AUTH_SECRET))?.status);
    expect(statuses).toEqual([403, 403, 403, 429]);
    expect(shared.keys).toEqual(['setup', 'setup', 'setup', 'setup']);
    expect(new Set(fromAddress.keys).size).toBe(4);
  });

  const validRegistration = {
    client_name: 'Example Agent',
    redirect_uris: ['http://127.0.0.1:43110/callback'],
    token_endpoint_auth_method: 'none',
  };

  function register(
    address: string,
    limits: { readonly shared?: RateLimit; readonly fromAddress?: RateLimit } = {},
    body: unknown = validRegistration,
  ): Promise<Response | null> {
    return handleAccess(
      new Request(`${ORIGIN}/api/auth/oauth2/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': address },
        body: JSON.stringify(body),
      }),
      {
        ...env,
        SIGN_IN_LIMIT: limiter(OPEN),
        REGISTER_LIMIT: limits.shared ?? limiter(OPEN),
        REGISTER_ADDRESS_LIMIT: limits.fromAddress ?? limiter(OPEN),
      },
    );
  }

  it('caps agent registrations from all addresses together, under one key', async () => {
    const shared = limiter(2);

    const statuses = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await register(freshAddress(), { shared }))?.status);
    expect(statuses).toEqual([201, 201, 429]);
    expect(shared.keys).toEqual(['registrations', 'registrations', 'registrations']);
  });

  it('refuses a fourth registration from one address, without spending the shared cap', async () => {
    const shared = limiter(OPEN);
    const fromAddress = limiter(3);

    const statuses = [];
    for (let i = 0; i < 4; i += 1) statuses.push((await register(ADDRESS, { shared, fromAddress }))?.status);
    expect(statuses).toEqual([201, 201, 201, 429]);
    expect(fromAddress.keys).toEqual([ADDRESS, ADDRESS, ADDRESS, ADDRESS]);
    expect(shared.keys).toHaveLength(3);
    expect((await register(OTHER_ADDRESS, { shared, fromAddress }))?.status).toBe(201);
  });

  /** Sets today's count of registrations, and clears it after the test. */
  async function withRegistrationsToday(count: number, test: (day: string) => Promise<void>): Promise<void> {
    const day = registrationDay();
    await env.DB.prepare(
      `INSERT INTO access_registration_days (day, registrations) VALUES (?, ?)
       ON CONFLICT (day) DO UPDATE SET registrations = excluded.registrations`,
    )
      .bind(day, count)
      .run();
    try {
      await test(day);
    } finally {
      await env.DB.prepare('DELETE FROM access_registration_days WHERE day = ?').bind(day).run();
    }
  }

  it('counts every registration that reaches the library in D1, failed ones too', async () => {
    await withRegistrationsToday(1, async (day) => {
      expect((await register(freshAddress()))?.status).toBe(201);
      expect(await registrationsOn(env.DB, day)).toBe(2);
      const malformed = await register(freshAddress(), {}, { client_name: 'No Redirect' });
      expect(malformed?.status).toBe(400);
      expect(await registrationsOn(env.DB, day)).toBe(3);
    });
  });

  it('refuses registration once the day’s budget is spent, until 00:00 UTC, writing nothing', async () => {
    await withRegistrationsToday(REGISTRATIONS_PER_DAY, async (day) => {
      const clients = await env.DB.prepare('SELECT count(*) AS n FROM auth_oauth_client').first<{ n: number }>();

      const response = await register(freshAddress());
      expect(response?.status).toBe(429);
      expect(await response?.json()).toEqual({ error: 'registration_budget_spent' });
      const retryAfter = Number(response?.headers.get('retry-after'));
      expect(retryAfter).toBeGreaterThan(0);
      expect(retryAfter).toBeLessThanOrEqual(86_400);
      expect(await registrationsOn(env.DB, day)).toBe(REGISTRATIONS_PER_DAY);
      expect(await env.DB.prepare('SELECT count(*) AS n FROM auth_oauth_client').first<{ n: number }>()).toEqual(
        clients,
      );
    });
  });

  it('lets registrations arriving at once take only what is left of the budget', async () => {
    await withRegistrationsToday(REGISTRATIONS_PER_DAY - 2, async (day) => {
      const responses = await Promise.all(Array.from({ length: 5 }, () => register(freshAddress())));

      const statuses = responses.map((response) => response?.status).sort();
      expect(statuses).toEqual([201, 201, 429, 429, 429]);
      expect(await registrationsOn(env.DB, day)).toBe(REGISTRATIONS_PER_DAY);
    });
  });

  it('leaves the resource metadata unlimited, since it reads nothing', async () => {
    const address = freshAddress();
    for (let i = 0; i < 31; i += 1) {
      expect((await call('/.well-known/oauth-protected-resource/api/mcp', {}, address)).status).toBe(200);
    }
  });
});
