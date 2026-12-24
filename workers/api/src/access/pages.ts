/**
 * The pages the Worker serves itself: setting sign-in up, signing in,
 * approving an AI agent or a connected app, and a link that expired. They are plain HTML forms
 * with no script, so they work before the web app loads and hold nothing an
 * agent could read; the one exception is the step that sends the setup's
 * manifest to GitHub, which submits its own form with one inline script and
 * shows its button when scripts are off. They draw in the design system's
 * look (page-look.ts). This module imports no runtime code beyond that, so
 * tools/screenshots can draw the pages in Node.
 */
import { ALERT_SVG, githubSvg, LOGO_SVG, PAGE_STYLE } from './page-look.ts';
import type { AreaAccess } from '../auth.ts';

/** The owner's sign-in page. It is also the OAuth login page. */
export const SIGN_IN_PAGE = '/sign-in';
/** The sign-in page's query parameter and form field for the page of this Ntasks to open afterwards. */
export const RETURN_FIELD = 'return';
/** The page where a person approves or denies an agent and picks its projects, or allows or denies a connected app. */
export const AGENT_ACCESS_PAGE = '/agent-access';

/** AGPL-3.0 section 13: people who use Ntasks over a network can get its source. */
const SOURCE_URL = 'https://github.com/notice-cx/Ntasks';

function escape(value: string): string {
  return value.replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);
}

/** A page; `scriptNonce` lets the one inline script that carries it run. */
function page(title: string, body: string, scriptNonce?: string): Response {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="same-origin">
<meta name="robots" content="noindex">
<link rel="icon" type="image/png" sizes="32x32" href="/brand/notice-icon-32.png">
<link rel="icon" type="image/svg+xml" href="/brand/notice-icon.svg">
<link rel="apple-touch-icon" href="/brand/notice-icon-180.png">
<title>${escape(title)} · Ntasks</title>
<style>${PAGE_STYLE}</style>
</head>
<body>
<main>
${LOGO_SVG}
${body}
</main>
<footer><a href="${SOURCE_URL}">${githubSvg(14)}Source code</a></footer>
</body>
</html>`;
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': 'no-store',
      // No script, no framing: another site cannot overlay the approval
      // buttons. form-action is left out because an approval redirects to the
      // agent's own address. Fonts and the favicon come from this origin's
      // static files.
      'content-security-policy': `default-src 'none'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; frame-ancestors 'none'; base-uri 'none'${scriptNonce === undefined ? '' : `; script-src 'nonce-${scriptNonce}'`}`,
      'x-frame-options': 'DENY',
      // same-origin, not no-referrer: under no-referrer a browser sends
      // Origin: null with these pages' own form posts, and the routes refuse
      // a post whose Origin is not this deployment's. Other sites still get
      // no referrer, so a page's address never leaves this origin.
      'referrer-policy': 'same-origin',
    },
  });
}

/** An error's words after the alert icon, in Text: an error is never red. */
function alert(words: string | null): string {
  return words ? `<p class="alert" role="alert">${ALERT_SVG}${escape(words)}</p>` : '';
}

/** The error code sign-in sends a GitHub account back with when it is not a
 * deployment admin, a member of a workspace or invited to one (auth.ts). */
export const NOT_INVITED = 'not_invited';

/** What went wrong on the way back from GitHub, in words. */
function signInError(code: string | null): string | null {
  if (code === null) return null;
  if (code === NOT_INVITED) {
    return 'This GitHub account is not a member of a workspace here. Ask a workspace owner to invite this GitHub username, then sign in again.';
  }
  return 'Signing in did not finish. Try again.';
}

/**
 * The sign-in page: who is signed in, with Sign out, or the Sign in with
 * GitHub button, which carries an agent's or a connected app's signed OAuth
 * query when there is one. `app` names the connected app that asks.
 * `returnTo` is the address on this origin that the person was opening.
 */
export function signInPage(input: {
  readonly signedInAs: string | null;
  readonly oauthQuery: string | null;
  readonly error: string | null;
  readonly app?: string | null;
  readonly returnTo?: string | null;
}): Response {
  const returnTo = input.returnTo ?? null;
  const error = alert(signInError(input.error));
  if (input.signedInAs !== null && input.oauthQuery === null) {
    return page(
      'Signed in',
      `<h1>Signed in</h1>
${error}
<dl><dt>Account</dt><dd>${escape(input.signedInAs)}</dd></dl>
<form method="post" action="${SIGN_IN_PAGE}" class="actions">
<button type="submit" name="action" value="sign-out" class="button secondary">Sign out</button>
<a href="${escape(returnTo ?? '/')}" class="button primary">Open Ntasks</a>
</form>`,
    );
  }
  const agent =
    input.oauthQuery === null
      ? ''
      : input.app
        ? `<p class="sub">${escape(input.app)} asks you to sign in</p>`
        : '<p class="sub">An agent asks to connect</p>';
  const query =
    input.oauthQuery !== null
      ? `<input type="hidden" name="oauth_query" value="${escape(input.oauthQuery)}">`
      : returnTo !== null
        ? `<input type="hidden" name="${RETURN_FIELD}" value="${escape(returnTo)}">`
        : '';
  return page(
    'Sign in',
    `<h1>Sign in to Ntasks</h1>
${agent}
${error}
<form method="post" action="${SIGN_IN_PAGE}">
${query}
<button type="submit" name="action" value="github" class="button primary wide">${githubSvg(16)}Sign in with GitHub</button>
</form>`,
  );
}

/** The value of the setup page's button, which starts the setup. */
export const SETUP_ACTION = 'setup';
/** The setup page's field for AUTH_SECRET. */
export const AUTH_SECRET_FIELD = 'auth_secret';

/**
 * The setup page, which /sign-in shows until the deployment can sign in with
 * GitHub: AUTH_SECRET, and the button that has GitHub create the app people
 * sign in through.
 */
export function setupPage(input: { readonly error: string | null; readonly status?: number }): Response {
  const response = page(
    'Set up sign-in',
    `<h1>Set up sign-in</h1>
<p class="sub">Enter your deployment’s AUTH_SECRET to set up GitHub sign-in. The GitHub account you use becomes the deployment admin.</p>
${alert(input.error)}
<form method="post" action="${SIGN_IN_PAGE}">
<label class="field"><span>AUTH_SECRET <span aria-hidden="true">*</span></span><input type="password" name="${AUTH_SECRET_FIELD}" required autocomplete="off" spellcheck="false"></label>
<button type="submit" name="action" value="${SETUP_ACTION}" class="button primary wide">${githubSvg(16)}Create the GitHub App</button>
</form>`,
  );
  return new Response(response.body, { status: input.status ?? 200, headers: response.headers });
}

/**
 * The step after the setup page: a form that posts the app's manifest to
 * GitHub, which its script submits at once. Its button stays for a browser
 * that runs no script.
 */
export function manifestPage(input: { readonly action: string; readonly manifest: string }, nonce: string): Response {
  return page(
    'Continue on GitHub',
    `<h1>Continue on GitHub</h1>
<p class="sub">GitHub shows the app it will create. Once you create it, GitHub returns here and you sign in.</p>
<form method="post" action="${escape(input.action)}" id="manifest">
<input type="hidden" name="manifest" value="${escape(input.manifest)}">
<button type="submit" class="button primary wide">${githubSvg(16)}Continue to GitHub</button>
</form>
<script nonce="${escape(nonce)}">document.getElementById('manifest').submit();</script>`,
    nonce,
  );
}

/** Where a setup stopped: why, and the link back to /sign-in, labelled `next`. */
export function setupEndPage(input: {
  readonly status: number;
  readonly heading: string;
  readonly words: string;
  readonly next: string;
}): Response {
  const response = page(
    input.heading,
    `<h1>${escape(input.heading)}</h1>
<p class="sub">${escape(input.words)}</p>
<div class="actions"><a href="${SIGN_IN_PAGE}" class="button primary">${escape(input.next)}</a></div>`,
  );
  return new Response(response.body, { status: input.status, headers: response.headers });
}

/** The access an agent's scopes ask for, in words. */
const ACCESS_WORDS: Readonly<Record<AreaAccess, string>> = {
  write: 'Read and change tasks',
  read: 'Read tasks',
};

/** The form value that names one area of one workspace on the approval
 * page: the workspace's id, which holds no slash, a slash, then the area's id. */
export function areaChoice(workspaceId: string, areaId: string): string {
  return `${workspaceId}/${areaId}`;
}

/**
 * The most workspaces whose areas one request of the approval page lists.
 * Each is one task store call, and a request on the free plan may make 50
 * subrequests; a person in more workspaces chooses which to list.
 */
export const APPROVAL_WORKSPACES = 10;

/** A workspace and its areas, as the approval page lists them. */
export interface WorkspaceAreas {
  readonly id: string;
  readonly name: string;
  readonly areas: readonly { readonly id: string; readonly key: string; readonly name: string }[];
}

function tick(on: boolean): string {
  return on ? ' checked' : '';
}

function areaOptions(workspace: WorkspaceAreas, legend: string, chosen: ReadonlySet<string>, all: boolean): string {
  const options = workspace.areas.map((area) => {
    const value = areaChoice(workspace.id, area.id);
    return `<label><input type="checkbox" name="area" value="${escape(value)}"${tick(chosen.has(value))}>${escape(area.name)}<span class="key">${escape(area.key)}</span></label>`;
  });
  return `<fieldset>
<legend>${escape(legend)}</legend>
<div class="options all-areas">
<label><input type="checkbox" name="all" value="${escape(workspace.id)}"${tick(all)}>All current and future Areas</label>
</div>
${options.length ? `<div class="options individual-areas">${options.join('\n')}</div>` : ''}
</fieldset>`;
}

/**
 * The page where a person allows or denies an agent and chooses its
 * areas, in each workspace they belong to: who asks, for what access, for
 * whom and where the answer goes. Allow is left out when the agent asked for
 * no access to tasks or there is no workspace to choose. A person in more than
 * APPROVAL_WORKSPACES workspaces gets `choosable`, every one of them, and
 * picks which to list with Show areas; `workspaces` holds the listed ones.
 */
export function agentAccessPage(input: {
  readonly personName: string;
  readonly client: { readonly name: string; readonly uri: string | null };
  /**
   * Where the browser goes after the person answers: the agent's registered
   * redirect address. Any client can register with any name, but the code
   * only ever goes here, so the page shows it.
   */
  readonly returnsTo: string;
  /** The most the agent's scopes let it do; null when it asked for no access to tasks. */
  readonly access: AreaAccess | null;
  readonly workspaces: readonly WorkspaceAreas[];
  /** Every workspace of a person in more than APPROVAL_WORKSPACES, to choose which to list. */
  readonly choosable?: readonly { readonly id: string; readonly name: string }[];
  /**
   * The areas the person had ticked, as `areaChoice` values: those in a
   * listed workspace stay ticked. A tick in a workspace no longer listed is
   * dropped, so Allow grants only areas the page shows.
   */
  readonly chosen?: readonly string[];
  /** Listed workspace ids where the person already ticked the choice for all Areas. */
  readonly chosenAll?: readonly string[];
  readonly oauthQuery: string;
  readonly error: string | null;
}): Response {
  const website =
    input.client.uri && input.client.uri !== input.returnsTo
      ? `<dt>Website</dt><dd>${escape(input.client.uri)}</dd>`
      : '';
  const access = input.access === null ? '<span class="quiet">None</span>' : ACCESS_WORDS[input.access];
  const choosing = input.access !== null && input.workspaces.length > 0;
  const chosen = new Set(input.chosen ?? []);
  const chosenAll = new Set(input.chosenAll ?? []);
  const shown = new Set(input.workspaces.map((workspace) => workspace.id));
  const chooser =
    input.access !== null && input.choosable !== undefined
      ? `<fieldset>
<legend>Workspaces</legend>
<p class="sub">Choose up to ${APPROVAL_WORKSPACES} workspaces to see their Areas.</p>
<div class="options">
${input.choosable
  .map(
    (workspace) =>
      `<label><input type="checkbox" name="workspace" value="${escape(workspace.id)}"${tick(shown.has(workspace.id))}>${escape(workspace.name)}</label>`,
  )
  .join('\n')}
</div>
<div class="actions"><button type="submit" name="decision" value="show" class="button secondary">Show areas</button></div>
</fieldset>`
      : '';
  const areas = choosing
    ? input.workspaces
        .map((workspace) => areaOptions(workspace, `Areas in ${workspace.name}`, chosen, chosenAll.has(workspace.id)))
        .join('\n')
    : '';
  return page(
    'Allow an agent',
    `<h1>Allow ${escape(input.client.name)} to use Ntasks?</h1>
${choosing ? '<p class="sub">Choose individual Areas or all Areas in a workspace. Allow replaces this agent’s previous selections.</p>' : ''}
${alert(input.error)}
<dl>
${website}
<dt>Access</dt><dd>${access}</dd>
<dt>Account</dt><dd>${escape(input.personName)}</dd>
<dt>Returns to</dt><dd>${escape(input.returnsTo)}</dd>
</dl>
<form method="post" action="${AGENT_ACCESS_PAGE}">
<input type="hidden" name="oauth_query" value="${escape(input.oauthQuery)}">
${chooser}
${input.access !== null && !choosing && !chooser ? '<p class="sub">You don’t belong to any workspaces.</p>' : ''}
${areas}
<div class="actions">
<button type="submit" name="decision" value="deny" class="button ${choosing ? 'secondary' : 'primary'}">Deny</button>
${choosing ? '<button type="submit" name="decision" value="allow" class="button primary">Allow</button>' : ''}
</div>
</form>`,
  );
}

/** Review adds Areas to the existing grant. `workspace.areas` lists the choices still to give. */
export function agentAreaReviewPage(input: {
  readonly personName: string;
  readonly client: { readonly name: string; readonly clientId: string; readonly uri?: string | null };
  readonly access: AreaAccess;
  readonly workspace: WorkspaceAreas;
  readonly error?: string | null;
}): Response {
  const website = input.client.uri ? `<dt>Website</dt><dd>${escape(input.client.uri)}</dd>` : '';
  const areas = areaOptions(input.workspace, 'Additional Areas', new Set(), false);
  return page(
    'Review Area access',
    `<h1>Allow ${escape(input.client.name)} to access more Areas?</h1>
<p class="sub">Choose which Areas to add. This agent keeps its current access.</p>
${alert(input.error ?? null)}
<dl>
<dt>Account</dt><dd>${escape(input.personName)}</dd>
<dt>Workspace</dt><dd>${escape(input.workspace.name)}</dd>
<dt>Access</dt><dd>${ACCESS_WORDS[input.access]}</dd>
${website}
<dt>Client ID</dt><dd>${escape(input.client.clientId)}</dd>
</dl>
<form method="post">
<input type="hidden" name="access" value="${escape(input.access)}">
${areas}
<div class="actions">
<button type="submit" name="decision" value="deny" class="button secondary">Deny</button>
<button type="submit" name="decision" value="allow" class="button primary">Allow</button>
</div>
</form>`,
  );
}

/** No grant details are shown before sign-in. The form posts to the link being reviewed. */
export function agentAreaReviewSignInPage(): Response {
  return page(
    'Sign in to review Area access',
    `<h1>Sign in to review Area access</h1>
<form method="post">
<button type="submit" name="action" value="sign-in" class="button primary wide">${githubSvg(16)}Sign in with GitHub</button>
</form>`,
  );
}

export function agentAreaReviewResultPage(allowed: boolean): Response {
  const heading = allowed ? 'Area access added' : 'Area access request denied';
  return page(heading, `<h1>${heading}</h1>\n<p class="sub">Return to your agent to continue.</p>`);
}

export function agentAreaReviewUnavailablePage(status = 410): Response {
  const response = page(
    'Review link unavailable',
    `<h1>This review link is unavailable</h1>
<p class="sub">Ask the agent for a new link to review Area access.</p>`,
  );
  return new Response(response.body, { status, headers: response.headers });
}

/**
 * The page where a person allows or denies a connected app: which app, the
 * workspace it acts in as them, what it may do there, and where the answer
 * goes. Allow is left out when the person is not a member of the app's
 * workspace, the app asked for no access to tasks, or the answer goes to a
 * home-network address no owner has allowed and the person is not an owner.
 * An owner's Allow there also allows the address for everyone in the workspace.
 */
export function appAccessPage(input: {
  readonly personName: string;
  readonly app: { readonly name: string; readonly uri: string | null };
  readonly workspaceName: string;
  /** What the app's scopes let it do, in words, or null when they let it do nothing with tasks. */
  readonly access: string | null;
  /** Whether the person is a member of the app's workspace. */
  readonly member: boolean;
  /** Set when the answer goes to an http address on a home network that no owner has allowed yet. */
  readonly held?: { readonly owner: boolean } | null;
  readonly returnsTo: string;
  readonly oauthQuery: string;
  readonly error: string | null;
}): Response {
  const website = input.app.uri ? `<dt>Website</dt><dd>${escape(input.app.uri)}</dd>` : '';
  const held = input.held ?? null;
  const error = !input.member
    ? `You are not a member of ${input.workspaceName}.`
    : held?.owner === false
      ? `A workspace owner has to allow ${input.returnsTo} before anyone signs in from it.`
      : input.error;
  const allowing = input.member && input.access !== null && held?.owner !== false;
  const homeNetwork =
    held?.owner === true && input.member
      ? `<p class="sub">Allow also lets everyone in ${escape(input.workspaceName)} sign in from ${escape(input.returnsTo)}. The sign-in token crosses your home network unencrypted.</p>`
      : '';
  return page(
    'Allow an app',
    `<h1>Allow ${escape(input.app.name)} to act as you?</h1>
<p class="sub">This app uses your account in ${escape(input.workspaceName)}. Any changes it makes are recorded under your name.</p>
${homeNetwork}
${alert(error)}
<dl>
${website}
<dt>Workspace</dt><dd>${escape(input.workspaceName)}</dd>
<dt>Access</dt><dd>${input.access === null ? '<span class="quiet">None</span>' : escape(input.access)}</dd>
<dt>Account</dt><dd>${escape(input.personName)}</dd>
<dt>Returns to</dt><dd>${escape(input.returnsTo)}</dd>
</dl>
<form method="post" action="${AGENT_ACCESS_PAGE}">
<input type="hidden" name="oauth_query" value="${escape(input.oauthQuery)}">
<div class="actions">
<button type="submit" name="decision" value="deny" class="button ${allowing ? 'secondary' : 'primary'}">Deny</button>
${allowing ? '<button type="submit" name="decision" value="allow" class="button primary">Allow</button>' : ''}
</div>
</form>`,
  );
}

/** The page a sign-in to a home-network address stops on while no owner has allowed the address. */
export function addressHeldPage(input: { readonly address: string }): Response {
  const response = page(
    'Waiting for an owner',
    `<h1>A workspace owner has to allow this address</h1>
<p class="sub">Ask a workspace owner to approve sign-in from ${escape(input.address)}, then try again in your app.</p>`,
  );
  return new Response(response.body, { status: 403, headers: response.headers });
}

/** A page for a link that no longer works, such as an approval that expired. */
export function expiredPage(): Response {
  const response = page(
    'Link expired',
    `<h1>This link has expired</h1>
<p class="sub">Start again in the app or agent that opened this link.</p>
<div class="actions"><a class="button secondary" href="/">Open Ntasks</a></div>`,
  );
  return new Response(response.body, { status: 400, headers: response.headers });
}
