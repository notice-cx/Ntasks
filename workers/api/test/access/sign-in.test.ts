import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { verifyRequest } from '../../src/access/verify.ts';
import { TEST_WORKSPACE } from '../store.ts';
import { Browser, call, locationOf, ORIGIN, OWNER_GITHUB_ID } from './client.ts';
import { standInForGitHub } from './github.ts';

standInForGitHub();

const SESSION_COOKIE = '__Secure-ntasks.session_token';

describe('owner sign-in with GitHub', () => {
  it('signs in an allowlisted GitHub account and names it as a person', async () => {
    const browser = new Browser();
    await browser.signInAsOwner();

    const cookie = browser.cookie(SESSION_COOKIE);
    expect(cookie).toBeDefined();
    const response = await browser.me();
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      kind: 'person',
      name: `Person ${OWNER_GITHUB_ID}`,
      deploymentAdmin: true,
      projects: 'all',
      userId: expect.any(String),
      timeZone: null,
    });
  });

  it('keeps the GitHub token from sign-in encrypted', async () => {
    const browser = new Browser();
    await browser.signInAsOwner();

    const row = await env.DB.prepare(
      "SELECT access_token FROM auth_account WHERE provider_id = 'github' AND account_id = ?",
    )
      .bind(String(OWNER_GITHUB_ID))
      .first<{ access_token: string }>();
    expect(row?.access_token).toBeTruthy();
    expect(row?.access_token).not.toContain('stand-in-token');
  });

  it('refuses a GitHub account that is no admin, member or invitee, and creates no one', async () => {
    const browser = new Browser();
    const next = await browser.signInWithGitHub(2002);

    expect(next.pathname).toBe('/sign-in');
    expect(next.searchParams.get('error')).toBe('not_invited');
    expect(browser.cookie(SESSION_COOKIE)).toBeUndefined();
    const people = await env.DB.prepare("SELECT count(*) AS n FROM auth_account WHERE account_id = '2002'").first<{
      n: number;
    }>();
    expect(people?.n).toBe(0);

    const page = await browser.fetch(next.pathname + next.search);
    expect(await page.text()).toContain('This GitHub account is not a member of a workspace here.');
  });

  it('keeps a former admin in their workspaces, and cuts off one who belongs to none', async () => {
    const member = new Browser();
    await member.signInAsOwner();
    const loner = new Browser({ joinTestWorkspace: false });
    expect((await loner.signInWithGitHub(1002)).pathname).toBe('/');
    const asSent = (browser: Browser) =>
      new Request(`${ORIGIN}/api/access/me`, {
        headers: { cookie: `${SESSION_COOKIE}=${browser.cookie(SESSION_COOKIE)}` },
      });
    const departed = { ...env, OWNER_GITHUB_IDS: '3003' };

    expect((await verifyRequest(asSent(loner), env)).ok).toBe(true);
    expect(await verifyRequest(asSent(loner), departed)).toMatchObject({ ok: false, reason: 'invalid_token' });
    const kept = await verifyRequest(asSent(member), departed);
    expect(kept).toMatchObject({
      ok: true,
      principal: { kind: 'person', admin: false, memberships: [{ role: 'owner' }] },
    });
  });

  it('refuses a session cookie whose signature does not match', async () => {
    const browser = new Browser();
    await browser.signInAsOwner();
    const [token = ''] = decodeURIComponent(browser.cookie(SESSION_COOKIE) ?? '').split('.');
    browser.setCookie(SESSION_COOKIE, encodeURIComponent(`${token}.${'A'.repeat(43)}=`));

    const response = await browser.me();
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'invalid_token' });
  });

  it('refuses a change signed by the session cookie but sent from another site', async () => {
    const browser = new Browser();
    await browser.signInAsOwner();

    const response = await browser.fetch('/api/access/services', {
      method: 'POST',
      origin: 'https://elsewhere.example.com',
    });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: 'cross_site_request' });
  });

  it('refuses a sign-in form posted from another site', async () => {
    const browser = new Browser();
    const response = await browser.fetch('/sign-in', {
      form: { action: 'github' },
      origin: 'https://elsewhere.example.com',
    });
    expect(response.status).toBe(403);
  });

  it('signs out, and the old cookie no longer works', async () => {
    const browser = new Browser();
    await browser.signInAsOwner();
    const cookie = browser.cookie(SESSION_COOKIE) ?? '';

    const signedOut = await browser.fetch('/sign-in', { form: { action: 'sign-out' } });
    expect(locationOf(signedOut).pathname).toBe('/sign-in');
    expect(browser.cookie(SESSION_COOKIE)).toBeUndefined();

    browser.setCookie(SESSION_COOKIE, cookie);
    expect((await browser.me()).status).toBe(401);
  });

  it('shows the sign-in page, and who is signed in once they are', async () => {
    const browser = new Browser();
    const before = await browser.fetch('/sign-in');
    expect(before.status).toBe(200);
    expect(before.headers.get('x-frame-options')).toBe('DENY');
    expect(await before.text()).toContain('Sign in with GitHub');

    await browser.signInAsOwner();
    const after = await browser.fetch('/sign-in');
    expect(await after.text()).toContain(`<dt>Account</dt><dd>Person ${OWNER_GITHUB_ID}</dd>`);
  });
});

describe('signing in on the way to a page', () => {
  const TASK = '/tasks/web-a1b2?from=mail#request';
  const page = (returnTo: string) => `/sign-in?${new URLSearchParams({ return: returnTo })}`;
  /** The page the sign-in form carries to its next step, or undefined when it carries none. */
  const carried = (html: string) => /name="return" value="([^"]*)"/u.exec(html)?.[1];

  it('opens the page the person was opening, with its query and fragment', async () => {
    const browser = new Browser();
    const form = await (await browser.fetch(page(TASK))).text();
    expect(carried(form)).toBe(ORIGIN + TASK);

    const next = await browser.signInWithGitHub(OWNER_GITHUB_ID, undefined, undefined, carried(form));
    expect(next.href).toBe(ORIGIN + TASK);
    expect(await (await browser.fetch(page(TASK))).text()).toContain(`<a href="${ORIGIN}${TASK}"`);
  });

  it('keeps the page through a sign-in that was refused', async () => {
    const browser = new Browser();
    const next = await browser.signInWithGitHub(2002, undefined, undefined, TASK);
    expect(next.pathname).toBe('/sign-in');
    expect(next.searchParams.get('error')).toBe('not_invited');
    expect(carried(await (await browser.fetch(next.pathname + next.search)).text())).toBe(ORIGIN + TASK);
  });

  it('opens an agent’s Area review link again after a sign-in that was refused', async () => {
    const review = `/agent-access?review=consent-1&workspace=${TEST_WORKSPACE.id}`;
    const browser = new Browser();
    const github = locationOf(await browser.fetch(review, { form: { action: 'sign-in' } }));
    const state = encodeURIComponent(github.searchParams.get('state') ?? '');
    const refused = locationOf(await browser.fetch(`/api/auth/callback/github?error=access_denied&state=${state}`));
    expect(refused.pathname).toBe('/sign-in');

    const again = carried(await (await browser.fetch(refused.pathname + refused.search)).text());
    expect(again?.replaceAll('&#38;', '&')).toBe(ORIGIN + review);
    const next = await browser.signInWithGitHub(
      OWNER_GITHUB_ID,
      undefined,
      undefined,
      `${ORIGIN}${review}&to=https%3A%2F%2Felsewhere.example.com`,
    );
    expect(next.href).toBe(ORIGIN + review);
  });

  it.each([
    'https://elsewhere.example.com/tasks',
    '//elsewhere.example.com/tasks',
    '/\\elsewhere.example.com/tasks',
    'javascript:alert(1)',
    'http://',
    // What the Worker answers itself: the relay to a connected app's address, and every other path of its own.
    '/api/access/return?to=http%3A%2F%2Fboard.example.test%2F',
    '/healthz',
    '/sign-in?return=%2Ftasks',
    '/agent-access?review=a',
    '/.well-known/oauth-authorization-server',
    '/tasks/../api/access/return',
    // The same paths in spellings that Cloudflare may normalize before it routes them.
    '/%61pi/access/return?to=http%3A%2F%2Fboard.example.test%2F',
    `${ORIGIN}//api/access/return`,
    '/%zz',
  ])('opens Ntasks, never %s', async (elsewhere) => {
    const browser = new Browser();
    expect(carried(await (await browser.fetch(page(elsewhere))).text())).toBeUndefined();
    const next = await browser.signInWithGitHub(OWNER_GITHUB_ID, undefined, undefined, elsewhere);
    expect(next.href).toBe(`${ORIGIN}/`);
    expect(await (await browser.fetch(page(elsewhere))).text()).toContain('<a href="/" class="button primary">');
  });

  it('keeps a path that looks like another site on this one', async () => {
    const next = await new Browser().signInWithGitHub(
      OWNER_GITHUB_ID,
      undefined,
      undefined,
      '/.//elsewhere.example.com/tasks',
    );
    expect(next.origin).toBe(ORIGIN);
  });
});

describe('a request with no credential', () => {
  it('gets a bearer challenge naming the resource metadata', async () => {
    const response = await call('/api/access/me');

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toBe(
      `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/api/mcp", scope="tasks:read tasks:write offline_access"`,
    );
  });

  it('is refused as invalid when its Authorization header is malformed', async () => {
    const response = await call('/api/access/me', { headers: { authorization: 'Basic abc' } });

    expect(response.status).toBe(401);
    expect(response.headers.get('www-authenticate')).toContain('error="invalid_token"');
  });
});
