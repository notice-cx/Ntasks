import { describe, expect, it } from 'vitest';
import { PAGE_COLOURS, PAGE_FONT_FILES } from '../../src/access/page-look.ts';
import { agentAccessPage, agentAreaReviewSignInPage, setupPage, signInPage } from '../../src/access/pages.ts';

const AGENT = {
  personName: 'Example Owner',
  client: { name: 'Example Agent', uri: 'https://agent.example.com' },
  returnsTo: 'https://agent.example.com',
  oauthQuery: 'client_id=c1',
  error: null,
};
const WORKSPACE_ID = '0b9c8d7e-6f5a-4b3c-9d2e-1f0a9b8c7d6e';
const WORKSPACES = [
  { id: WORKSPACE_ID, name: 'Example', areas: [{ id: 'p-web', key: 'web', name: 'Example web app' }] },
];

describe("the Worker's pages", () => {
  it('draw with Inter from this origin, which their policy lets them load, and no colour of their own', async () => {
    const response = signInPage({ signedInAs: null, oauthQuery: null, error: null });
    const html = await response.text();
    for (const file of PAGE_FONT_FILES) expect(html).toContain(`url(${file})`);
    expect(response.headers.get('content-security-policy')).toContain("font-src 'self'");
    // The pages' colours are the design system's tokens (packages/ui/test/design.test.tsx ties them to the app's).
    expect(html).not.toContain('--alert');
    const tokens = new Set<string>(Object.values(PAGE_COLOURS).flat());
    const used = html.match(/#[0-9a-f]{6}\b/giu) ?? [];
    expect(used.length).toBeGreaterThan(0);
    expect(used.filter((hex) => !tokens.has(hex.toLowerCase()))).toEqual([]);
  });

  it("let a browser send this origin with their own forms' posts, and no referrer to other sites", async () => {
    // Under no-referrer a browser posts these forms with Origin: null, and the
    // setup, sign-in and approval routes refuse a post whose Origin is not
    // this deployment's.
    for (const response of [
      signInPage({ signedInAs: null, oauthQuery: null, error: null }),
      setupPage({ error: null }),
      agentAccessPage({ ...AGENT, access: 'write', workspaces: WORKSPACES }),
      agentAreaReviewSignInPage(),
    ]) {
      expect(response.headers.get('referrer-policy')).toBe('same-origin');
      expect(await response.text()).toContain('<meta name="referrer" content="same-origin">');
    }
  });

  it('show an error in words after the alert icon, never in a colour of its own', async () => {
    const html = await signInPage({ signedInAs: null, oauthQuery: null, error: 'not_invited' }).text();
    expect(html).toMatch(
      /<p class="alert" role="alert"><svg[^>]*aria-hidden="true">.*<\/svg>This GitHub account is not a member of a workspace here\. [^<]*<\/p>/su,
    );
  });

  it('offer Allow only when the agent asks for access and there is a workspace to share', async () => {
    const allowing = await agentAccessPage({ ...AGENT, access: 'read', workspaces: WORKSPACES }).text();
    expect(allowing).toContain('<dt>Access</dt><dd>Read tasks</dd>');
    expect(allowing).toContain('value="allow"');
    expect(allowing).not.toContain('<dt>Website</dt>');
    expect(allowing).toContain('<dt>Returns to</dt><dd>https://agent.example.com</dd>');
    const separate = await agentAccessPage({
      ...AGENT,
      returnsTo: 'http://localhost:4180',
      access: 'read',
      workspaces: WORKSPACES,
    }).text();
    expect(separate).toContain('<dt>Website</dt><dd>https://agent.example.com</dd>');
    expect(separate).toContain('<dt>Returns to</dt><dd>http://localhost:4180</dd>');
    expect(allowing).toContain(`value="${WORKSPACE_ID}/p-web"`);

    const nothingAsked = await agentAccessPage({ ...AGENT, access: null, workspaces: WORKSPACES }).text();
    expect(nothingAsked).toContain('<dt>Access</dt><dd><span class="quiet">None</span></dd>');
    expect(nothingAsked).not.toContain('value="allow"');
    expect(nothingAsked).not.toContain('name="area"');
    expect(nothingAsked).not.toContain('name="all"');

    const noWorkspace = await agentAccessPage({ ...AGENT, access: 'write', workspaces: [] }).text();
    expect(noWorkspace).not.toContain('value="allow"');
    expect(noWorkspace).toContain('value="deny"');

    const empty = await agentAccessPage({
      ...AGENT,
      access: 'write',
      workspaces: [{ ...WORKSPACES[0]!, areas: [] }],
    }).text();
    expect(empty).toContain('value="allow"');
    expect(empty).toContain(`name="all" value="${WORKSPACE_ID}">All current and future Areas`);
    expect(empty).not.toContain('name="area"');
  });

  it("offer each workspace's areas, each naming its workspace", async () => {
    const other = { id: '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', name: 'Other', areas: WORKSPACES[0]!.areas };
    const html = await agentAccessPage({
      ...AGENT,
      access: 'write',
      workspaces: [...WORKSPACES, other],
      chosenAll: [other.id, 'not-listed'],
    }).text();
    const values = [...html.matchAll(/name="area" value="([^"]+)"/gu)].map((match) => match[1]);
    expect(values).toEqual([`${WORKSPACE_ID}/p-web`, `${other.id}/p-web`]);
    const blanket = [...html.matchAll(/name="all" value="([^"]+)"( checked)?>/gu)].map((match) => match.slice(1));
    expect(blanket).toEqual([
      [WORKSPACE_ID, undefined],
      [other.id, ' checked'],
    ]);
  });
});
