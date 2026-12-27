import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appTokenRequest,
  Browser,
  connectAgent,
  connectApp,
  createProject,
  type McpClient,
  meWithToken,
  type Tokens,
} from './client.ts';
import { standInForGitHub } from './github.ts';

standInForGitHub();

const TABLES = ['auth_oauth_access_token', 'auth_oauth_refresh_token'] as const;

// The removal looks at the rows issued first, which must be the test's own.
beforeEach(async () => {
  await env.DB.batch(TABLES.map((table) => env.DB.prepare(`DELETE FROM ${table}`)));
});

/** Moves every token `days` into the past, as that much time passing does. */
async function daysPass(days: number): Promise<void> {
  await env.DB.batch(
    TABLES.map((table) =>
      env.DB.prepare(`UPDATE ${table} SET expires_at = strftime('%Y-%m-%dT%H:%M:%fZ', expires_at, ?)`).bind(
        `-${days} days`,
      ),
    ),
  );
}

/** The ids of the access and refresh tokens that expired more than a day ago, or of the others. */
async function tokens(expired: 'expired' | 'others'): Promise<string[]> {
  const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
  const rows = await env.DB.batch<{ id: string }>(
    TABLES.map((table) =>
      env.DB.prepare(`SELECT id FROM ${table} WHERE expires_at ${expired === 'expired' ? '<' : '>='} ?`).bind(dayAgo),
    ),
  );
  return rows.flatMap(({ results }) => results.map(({ id }) => id));
}

async function renew(client: McpClient, held: Tokens): Promise<Tokens> {
  const renewed = await client.refresh(held.refresh_token ?? '');
  expect(renewed.status).toBe(200);
  return renewed.json<Tokens>();
}

describe('removing expired tokens', () => {
  it('removes those that expired more than a day ago, and keeps an agent and a connected app signed in', async () => {
    const project = await createProject('Long connected');
    const browser = new Browser();
    await browser.signInAsOwner();
    const redirect = 'https://tower.example.com/return';
    const made = await browser.fetchJson('/api/access/apps', { name: 'Tower', redirectUris: [redirect] });
    const app = { clientId: (await made.json<{ app: { clientId: string } }>()).app.clientId, redirect };
    const renewApp = async (held: Tokens): Promise<Tokens> => {
      const form = { grant_type: 'refresh_token', refresh_token: held.refresh_token ?? '' };
      const renewed = await appTokenRequest(app, form);
      expect(renewed.status).toBe(200);
      return renewed.json<Tokens>();
    };

    const agent = await connectAgent(browser, [project]);
    let agentHolds = agent.tokens;
    let appHolds = await connectApp(browser, app);
    await daysPass(20);
    agentHolds = await renew(agent.client, agentHolds);
    appHolds = await renewApp(appHolds);
    // The first refresh tokens expired half a day ago, then a day and a half ago. The ones held last weeks more.
    for (const days of [10.5, 1]) {
      await daysPass(days);
      expect(await tokens('expired')).not.toEqual([]);
      const others = await tokens('others');
      expect(others).toHaveLength(4);
      agentHolds = await renew(agent.client, agentHolds);
      await vi.waitFor(async () => expect(await tokens('expired')).toEqual([]));
      expect(await tokens('others')).toEqual(expect.arrayContaining(others));
    }
    appHolds = await renewApp(appHolds);
    for (const held of [agentHolds, appHolds]) expect((await meWithToken(held.access_token)).status).toBe(200);
  });

  it('keeps a used refresh token until it expires, so that sending it again still ends the sign-in', async () => {
    const project = await createProject('Stolen');
    const browser = new Browser();
    await browser.signInAsOwner();
    const { client, tokens: used } = await connectAgent(browser, [project]);
    const held = await renew(client, used);
    await daysPass(29);
    const other = await connectAgent(browser, [project], undefined, 'Other Agent');
    await vi.waitFor(async () => expect(await tokens('expired')).toEqual([]));

    expect((await client.refresh(used.refresh_token ?? '')).status).toBe(400);
    expect((await client.refresh(held.refresh_token ?? '')).status).toBe(400);
    expect((await other.client.refresh(other.tokens.refresh_token ?? '')).status).toBe(200);
  });

  it('removes at most 5 access tokens and 5 refresh tokens each time tokens are issued', async () => {
    const project = await createProject('Many renewals');
    const browser = new Browser();
    await browser.signInAsOwner();
    const gone = await connectAgent(browser, [project]);
    let held = gone.tokens;
    for (let renewal = 0; renewal < 6; renewal += 1) held = await renew(gone.client, held);
    await daysPass(32);
    expect(await tokens('expired')).toHaveLength(14);

    const other = await connectAgent(browser, [project], undefined, 'Other Agent');
    await vi.waitFor(async () => expect(await tokens('expired')).toHaveLength(4));
    await renew(other.client, other.tokens);
    await vi.waitFor(async () => expect(await tokens('expired')).toEqual([]));
  });
});
