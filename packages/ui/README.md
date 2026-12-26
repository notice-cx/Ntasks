# @notice-cx/ntasks-ui

The Ntasks web app as a React component: the board, a task's page, Focus,
Live and Settings, with its Areas and Members tabs. The Ntasks Worker serves it as its own
web app ([`apps/web`](../../apps/web/README.md)), and another site renders it
inside one of its own pages, where it reads and writes as the person signed
in.

## Use it in a page

```sh
npm install @notice-cx/ntasks-ui react react-dom react-router-dom
```

React 19 and React Router 7 are peer dependencies: the app uses the host's
copies, so it shares the host's router.

```tsx
import { NtasksApp, type TokenSource } from '@notice-cx/ntasks-ui';
import '@notice-cx/ntasks-ui/styles.css';

const person: TokenSource = {
  token: () => tokens.current(), // the signed-in person's access token, or null
  signIn: () => tokens.signIn(), // what Sign in does
};

<Route
  path="/tasks/*"
  element={<NtasksApp apiOrigin="https://tasks.example.com" tokenSource={person} basePath="/tasks" />}
/>;
```

| Prop | Default | What it sets |
|---|---|---|
| `apiOrigin` | the page's own origin | The Ntasks the pages read and write, such as `https://tasks.example.com` |
| `tokenSource` | `sessionCookie(apiOrigin)` | How each request says who is asking ([Signing in](#signing-in)) |
| `basePath` | `/tasks` | The app's address, below the site's root ([Addresses](#addresses)) |
| `areaBasePath` | `<basePath>/areas` | A separate base for Area pages when the app is mounted at the router's root |
| `theme` | `system` | `light`, `dark`, or `system`, which follows the system's preference while the page is open |
| `api` | none | Calls to read and write through in place of `apiOrigin` and `tokenSource`, such as `createFixtureTasksApi()` ([Invented tasks](#invented-tasks)) |
| `onTitle` | none | Receives each page's title, such as `web-b2r6 · Fix the reset link — Ntasks`, in place of the app setting the document's title, so the host keeps its own tab title |
| `homeName` | `Home` | What the front page is called in its heading, its page title and the sidebar link to it, so a host with a Home of its own can call this one `Tasks` |
| `sidebar` | `beside` | `beside` draws the app's sidebar beside its pages, where its own Sidebar button hides it until the one at the start of each page's top bar shows it again, and on a phone behind that top-bar button. `sheet` keeps it behind that button at every width, for a host page with its own navigation beside the app; the pages then fill the host's area |
| `decisions` | `quick` | `quick` puts the answers of each request waiting for the person, such as Approve or an option, on its row on a wide board. `review` shows each row as its Area, its question and what answering changes, at every width; a row opens the request in Focus, with its evidence and choices, before any answer is offered, and the way into Focus reads Review decisions. A phone and the Waiting for you view show rows this way in either mode |

### Addresses

With `basePath="/tasks"`:

| Page | Address |
|---|---|
| Home | `/tasks` |
| All tasks | `/tasks?view=all` |
| Waiting for you | `/tasks?view=waiting` |
| A task | `/tasks/<id>`, such as `/tasks/web-b2r6`; `?workspace=<workspace id>` names the workspace it is in |
| Focus | `/tasks/focus` |
| Live | `/tasks/live`; `/tasks/activity` also opens the Live board |
| Recent activity | `/tasks/activity/recent` (also accepts `/tasks/productivity` and preserves its filters) |
| Area Overview and Tasks | `/tasks/areas/<key>` and `/tasks/areas/<key>/tasks`; with `areaBasePath="/areas"`, both start at `/areas/<key>` |
| Goal and Project | `/tasks/areas/<key>/goals/<id>` and `/tasks/areas/<key>/projects/<id>` |
| Settings | `/tasks/settings/<tab>`: `workspace`, `areas`, `members`, `github`, `apps`, `services`, `agents` or `you`. `/tasks/settings` opens `workspace`. |

A task id always holds a hyphen, so it is never the name of another page.
An address under `basePath` that is none of these shows No page.

### Routing

Inside a React Router 7 router, render `NtasksApp` as the element of the
route `<basePath>/*`, as above. Its links and its navigation go through the
host's router and history, and the router's `basename` applies to them as to
the host's own links. Without a router, `NtasksApp` makes its own on the
page's history and matches `basePath` itself.

The previous `projectBasePath` prop and saved `projects` URLs still open the
same Areas. Hosts with a custom `TasksApi` can keep their existing project
methods. The UI uses the optional Area methods when the host provides them.
HTTP clients select the Area endpoints and scope fields when the server
advertises them.

To give Areas a separate base, such as `/areas`, set
`areaBasePath="/areas"` and render `NtasksApp` at the router's root,
such as in its top-level `*` route.

### Signing in

```ts
interface TokenSource {
  token(): string | null | Promise<string | null>;
  signIn: string | (() => void);
}
```

`token()` is asked before every request, and its answer goes in the
`authorization: Bearer <token>` header. It answers from memory and
refreshes the token itself. A write sent while the page
closes, such as an answer still in its Undo window, waits for it.

When a host's `token()` returns null, Ntasks shows "Sign in to see your
tasks" before sending an API request. The same screen appears when the API
answers 401. A `signIn` string is opened as an address, and a function is called.

The default, `sessionCookie(apiOrigin)`, sends no token: the browser sends
the Ntasks session cookie to the Ntasks origin, and Sign in opens
`<apiOrigin>/sign-in`, which returns to the page the person was on. Only a
page served from the Ntasks origin has that cookie. A host on another origin
is a connected app of that Ntasks: an owner registers it, and the person signs
in to the Ntasks from the host's page and the host gets their token
([Connected apps](../../docs/sign-in.md#connected-apps)).

Every request goes to `apiOrigin` with `credentials: 'same-origin'`, so the
browser sends no cookie to another origin. Besides `authorization` it sends
`content-type`, `idempotency-key` on writes that accept it and `x-ntasks-workspace`, which
an Ntasks allows from the origin of a connected app's redirect address
([Calls from the app's page](../../docs/sign-in.md#calls-from-the-apps-page)).

Rule writes reject `idempotency-key`. Edits name the version the owner read.
If a save loses its response, read the list or rule again before retrying.

### Names of the people a host acts for

A host can send its people's requests through its own server with one
service credential, and name each person in the `x-ntasks-on-behalf-of` header
([A service acting for its agents](../../docs/sign-in.md#a-service-acting-for-its-agents)).
Ntasks then records them as `service:<credential name>/<their id at the host>`
and holds no display name for them. The host's server adds the names to an
answer as a top-level `actors` list:

```json
{ "actors": [{ "principalId": "service:Example/user-1", "displayName": "Sam Rivera" }] }
```

`principalId` is the recorded sender, unchanged. The pages show
`displayName` wherever that answer holds the sender, with the person's
initials. A sender with no entry shows the part after the `/`. The app reads
`actors` beside a board, a task, a search, the change feed, Home, an Area's
overview, a Project, a goal, a decision's affected tasks, Recent activity,
a rule and rule activity.

### The API version

`API_VERSION` is the version of the Ntasks HTTP API these pages are made
for. An Ntasks names its own version in the `x-ntasks-api-version` header of
every answer, and `GET /api/version` answers `{ version, oldest }` before
anyone signs in ([The API, Versions](../../docs/api.md#versions)). An Ntasks
whose `version` is lower than `API_VERSION` lacks something the pages read
and needs an update; one whose `oldest` is higher than `API_VERSION` no
longer answers this package's version. When the pages start reading an
addition, `API_VERSION` becomes the version main had once that addition
merged ([The version a client asks for](../../docs/api.md#the-version-a-client-asks-for)).

### Styles

Import `@notice-cx/ntasks-ui/styles.css` once. Every rule in it applies only inside the
app's root element, `<div data-ntasks>`: the design system's tokens
([Design system](../../docs/design.md)), Tailwind's reset and the utilities
the pages use. The host's page keeps its own styles, and the app keeps its
own. Menus, popovers and the composer render inside the root, so they keep
its theme and tokens.

A host changes a token by setting the same variable on the root, in a
stylesheet loaded after this one: `[data-ntasks]` for the light theme and
`[data-ntasks].dark` for the dark theme.

```css
[data-ntasks] {
  --accent: #2745d4;
}
```

The reset and the utilities are in cascade layers, as Tailwind's are, so a
host's rule outside any layer that matches an element inside the root, such
as a global `button { … }`, takes precedence over them.

The stylesheet imports Inter and JetBrains Mono from their `@fontsource`
packages, which install with this one. The host's bundler copies the font
files, and a page downloads only the scripts it shows; the bundler must
resolve a CSS `@import` of a package, as Vite and webpack's `css-loader` do.

### Invented tasks

`@notice-cx/ntasks-ui/fixture` holds `createFixtureTasksApi()`: the calls answered from
invented tasks held in the page, in two workspaces, Example and Example Labs.
Every change lasts until the page reloads. Pass it as `api` in a development
server or a test:

```tsx
import { createFixtureTasksApi } from '@notice-cx/ntasks-ui/fixture';

<NtasksApp api={createFixtureTasksApi()} basePath="/tasks" />;
```

Import the fixture only in a development build. When a sample shares an origin with a signed-in app, set `rememberWorkspace`
to `false` on the supplied API. The sample starts in the first workspace and
keeps workspace and sidebar choices in memory. Set `sampleNow` to the time
of the sample in milliseconds since the Unix epoch to show relative dates
as of that time. Polling and Undo still use real time.

```tsx
const sampleNow = Date.parse('2026-01-12T12:00:00Z');
const api = createFixtureTasksApi({ now: () => sampleNow });
<NtasksApp api={{ ...api, rememberWorkspace: false, sampleNow }} />;
```

### Names of agents and models

`@notice-cx/ntasks-ui/actors` gives the names the app shows, for a page or a
server of the host's own. It loads neither React nor the stylesheet.

```ts
import { actorIdentity, actorKey, modelIdentity } from '@notice-cx/ntasks-ui/actors';

actorIdentity('agent:claude-code'); // { id: 'agent:claude-code', kind: 'agent', name: 'Claude Code' }
actorKey('agent:claude-code'); // 'agent:Claude Code', the same for every spelling of one agent
modelIdentity('claude-opus-5.5'); // { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' }
```

`@notice-cx/ntasks-ui/naming.json` holds the rule's examples
([Shared Work Protocol, section 3.1.1](../../spec/protocol.md#311-display-names)), so the host
can test the names it shows against them.

### Everything the package exports

| Import | Names |
|---|---|
| `@notice-cx/ntasks-ui` | `NtasksApp` and `NtasksAppProps`; `DesignGallery`, the design system's gallery, which needs no router and no sign-in; `TokenSource` and `sessionCookie`; `API_VERSION`; the types `TasksApi`, `Theme` and `SidebarPlace` |
| `@notice-cx/ntasks-ui/fixture` | `createFixtureTasksApi` and `FixtureOptions` |
| `@notice-cx/ntasks-ui/actors` | `actorIdentity`, `actorKey`, `modelIdentity` and `ACTOR_KINDS`; the types `ActorIdentity`, `ActorKind` and `ModelIdentity` |
| `@notice-cx/ntasks-ui/naming.json` | The examples of the naming rule |
| `@notice-cx/ntasks-ui/styles.css` | The stylesheet |

The type declarations are written for TypeScript's `bundler` module
resolution, Vite's default.

## Pages

| Address under `/tasks` | Shows |
|---|---|
| `/tasks` | Home shows decisions, work across Areas and recent agent actions. An older embedded API without the Home read opens the task board. |
| `/tasks?view=all` | The board: what waits for you first, answered on its row, then every task grouped by status (In progress, Open, Blocked, Parked, Done). The view (`?view=active`, `done` or `waiting`), the search and the filters are part of the address. `?new=1` opens the composer. |
| `/tasks/:id` | One task: its title, description, a decision's options, Done when, design, notes, links, subtasks and activity, with a side panel of its facts. A fact this sign-in may change opens a menu of values; the others are plain words. |
| `/tasks/focus` | Your decisions one at a time, each on a card: an option's letter selects it, Enter submits a selected choice, → skips. An approval requires activating Approve. |
| `/tasks/activity/recent` | Recorded decisions, deliveries and completed epics by day, with links to the underlying work. |
| `/tasks/activity` | The board shows In progress, Waiting to ship and Live. The list shows every task in progress, grouped by its holder's last activity: Active (changed or commented on within the hour), Quiet (until the Stalled after choice: 4 hours, 1 day, 3 days or 1 week, kept in this browser) and Stalled (after it, or with nothing recorded, the five most recent first and the rest under Show more). Each row shows the next step, the pull request or else the branch, the helper, the holder and how long since their last change. Stalled changes nothing on the task (`src/lib/live.ts`). |
| `/tasks/settings/workspace` | The workspace's icon, name and ID, with Copy ID. An owner edits the name and saves it; anyone else reads it. |
| `/tasks/settings/areas` | The workspace's Areas and their icons and prefixes. An owner creates an Area with New Area (`N`) and sets its name, website, deployment settings and whether it takes new tasks. A disabled Area leaves the sidebar, board and composer. Its task pages still open. |
| `/tasks/settings/members` | For an owner: the workspace's members and pending invitations. Invite (`I`) takes a GitHub username and a role; each invitation has Revoke and each member Remove. Anyone else has no such tab. |
| `/tasks/settings/github` | For an owner: Connect GitHub, where it is installed, the deploys it saw, Disconnect, and the webhook set up by hand. |
| `/tasks/settings/apps` | Available to a person using a browser session. Lists the workspace's connected apps. An owner registers an app, copies its client ID and removes it; anyone else revokes their own sign-in to an app. |
| `/tasks/settings/services` | For an owner: the workspace's service credentials, each with the Areas it reaches, Backup and Load. New credential takes a Name, required, each Area's access (No access, Read, or Read and change), Back up the workspace and Load tasks into this workspace while it is empty; it needs an Area grant, Backup or Load. The token shows once, with Copy token, until Done. Each credential has Revoke; a revoked one stays listed under Revoked, since it keeps its name. Anyone else has no such tab. |
| `/tasks/settings/agents` | Available to a person using a browser session. Lists the agents they allowed in every workspace, each with its access, its Areas and when it was allowed. End access ends one: its next call and its next renewal are refused, and it has to sign in again and be allowed again. |
| `/tasks/settings/you` | The current identity’s name. A person can set the time zone for dates across workspaces. |

By default, every page opens in a workspace (`src/components/WorkspaceGate.tsx`): the
one chosen last in this browser, kept in local storage, else the first
`GET /api/workspaces` lists. A sign-in that reaches none sees one step
instead: a deployment admin (`deploymentAdmin` in `GET /api/access/me`)
creates a workspace and goes on to Settings's Areas tab; anyone else sees No
workspace. Opening another workspace sends an answer still in its Undo window,
drops every read of the last workspace, and draws the pages again. An answer
goes to the workspace it was given in, whenever it is sent, and a toast in the
one open by then says that it arrived, or why not with a button that opens the
task in its workspace. If the person can no longer open that workspace, the app
says so and stays where it is.

Every page sits in one frame (`src/App.tsx`): the sidebar
(`src/components/AppSidebar.tsx`) with the workspace's icon and name, Home, Waiting
for you, All tasks, Live and Recent activity, and each enabled Area, followed by Settings and
the source-code link. Filter All tasks by assignee to see one person's or
agent's work. With two or more workspaces, the name is a menu that
switches between them and opens Settings. For a deployment admin the name is
always that menu, and it ends with New workspace. A rename shows in the sidebar and
the menu at once. Home and the sidebar share the workspace summary. The
task board and Activity read the boards their views need.
On any page, `C` opens the
composer, `/` puts the cursor in the board's search, `F` opens Focus, `L`
opens Live and `[` hides or shows the sidebar.

Every page draws with the design system's tokens and the components in
`src/components/ui/`; [the design system](../../docs/design.md) gives the
rules. `test/ui-lexicon.test.ts` and `test/ui-noun.test.ts` fail on an
internal word in the copy.

The Worker's own pages (sign-in, agent approval) are server-rendered HTML,
so they carry their own copy of the tokens
(`workers/api/src/access/page-look.ts`, which `test/design.test.tsx` checks
against `src/index.css`).

An answer to a decision waits five seconds before it is sent, with Undo in the
toast, because an answer cannot be reversed once the server records it. Answers
go one at a time, in the order they were given, except that opening another
workspace sends the ones still in their Undo window at once, and leaving the
page sends every one not sent yet (`src/lib/answer-queue.ts`). An answer never
goes before an earlier one to the same task. The browser keeps each answer the
server had not confirmed when the page closed. The same person on the same
server can resume it for six days, with the same retry key so an answer that
arrived is recorded once. The next signed-in visit removes expired entries and
older entries without a server or account ID (`src/lib/kept-answers.ts`).
Custom APIs must supply a stable `answerOrigin` and account `userId` to
resume answers. Keep the same API instance across renders and replace it
when the sign-in changes. Replacing the API clears the previous account cache. An API with `rememberWorkspace: false` keeps none.

A write made offline fails at once and the form keeps what was typed. None
waits for the connection, since another workspace could be open by then.

## Task text

A task's description, Done when, notes, design and comments are Markdown,
drawn by `src/routes/tasks/task-markdown.tsx` with `react-markdown`: GitHub's
additions (tables, task-list checkboxes, strikethrough, bare links), code
blocks highlighted in a short list of languages, and a line break in the text
kept as a line break. People and agents write this text, so the page trusts
none of it:

- raw HTML is dropped, and a script's or style's contents with it;
- `rehype-sanitize`, with GitHub's rules, removes event-handler attributes,
  inline styles and any address that is not http(s), mailto or relative;
- a link to another site opens in a new tab with no opener and no referrer;
- an image on another site is not loaded; it shows as a link to the image.

A ticked box in Done when writes the text back with only that box changed.
`test/markdown.test.tsx` covers each case.

## Where the data comes from

Every read and write goes through one module, `src/api/client.ts`, and
`src/api/connection.ts` sends its requests to `apiOrigin` with the token
source's token. It speaks the `/api/tasks` format NoticeOS's Tower reads,
which the Ntasks API keeps. A person's answers go to the decision routes
([the API](../../docs/api.md#a-persons-decisions)): Approve to
`POST /api/gates/:id/resolve`, an option to `/choose`, Answer to `/respond`,
Close as on a question to `/dismiss`, and a disputed approval to `/dispute`.
Only a person may send them; anyone else gets `403` with
`insufficient_scope`, and the app shows the server's own sentence.

Every call in a workspace names it in the `x-ntasks-workspace` header, and
takes the workspace selected when the call starts, so a write still running
after a switch lands where it began. An answer or an edit can start after a
switch, so the app selects its workspace again while its call starts, then the
open one. The calls about the sign-in itself,
`GET /api/workspaces`, `POST /api/workspaces` and `GET /api/access/me`, name
none, and `PATCH /api/workspaces` names its workspace in its body. A refused
form shows the server's words under the field it is about: the refusal's
`field`, else the field its sentence starts with.

A refused read is shown at once, never retried. While a page is visible it
asks the API's change feed every 30 seconds, and every 5 seconds on the Live
page, what changed since the boards it shows (`src/hooks/useChangeFeed.ts`),
and reads an Area's board again only
when a change landed in that Area. A poll that finds nothing costs almost
no database reads. `test/worker-contract.test.ts` feeds the Worker's own task
answers through the board, so the two cannot drift apart unnoticed.

`src/api/fixture.ts` is `@notice-cx/ntasks-ui/fixture`'s source. In Example the
sign-in is an owner, and in Example Labs a member. The development server and
the tests use it, so the pages can be built and checked without a running
API.

## Commands

Run these from the repository root:

```sh
pnpm --filter @notice-cx/ntasks-ui dev           # the pages over invented tasks, at http://localhost:5173, with the gallery at /design
pnpm --filter @notice-cx/ntasks-ui test          # everything under test/: the pages, the copy rules and a host page over the source
pnpm --filter @notice-cx/ntasks-ui build         # dist/: index.js, fixture.js, actors.js, naming.json, ntasks-ui.css and types/
pnpm --filter @notice-cx/ntasks-ui check:host    # after the build: the packed package in an empty Vite and React project
```

`vite.config.ts` builds the package in Vite's library mode: one module per
entry and one for the code each page loads when it is first opened. The
dependencies stay out of the bundle, and the host installs them;
`@ntasks/domain`, the task model, is not published, so the bundle holds it.
`scope-styles.config.ts` scopes the stylesheet to `[data-ntasks]`, and
`scripts/declarations.ts` writes the type declarations, with the task model's
beside them. `scripts/check-host.ts` packs the package as npm would publish
it, installs the tarball from the file into a project made from `host/`, and
typechecks, builds and tests that project; CI runs it after `pnpm build`.

Inside this repository, the export condition `ntasks-source` names the
package's source, and `apps/web`'s typecheck and tests resolve with it, so
they need no build of the package first; its `vite build` takes the built
package. `publishConfig.exports` leaves the condition out of the published
manifest.

## Releasing

The package publishes to npm, at https://registry.npmjs.org, as
`@notice-cx/ntasks-ui`, under the owner's npm organization `notice-cx`.

A release is the owner approving the release pull request and its CI run,
merging the pull request, then pressing **Approve and deploy**. Agents never
approve, merge or turn on auto-merge for a release pull request.

After each push to `main`, the Release PRs workflow
(`.github/workflows/release-please.yml`) runs
[release-please](https://github.com/googleapis/release-please). It keeps one
release pull request, titled `chore: release main`, for this package and
the `ntasks` command together, so the two never conflict. It lists each package
with changes to release and its next version, and releases only those. While a
`feat`, `fix`, `perf` or `revert` commit or a breaking change made since this
package's last release changes a file under `packages/ui`, the pull request
includes it: it raises `version` in `package.json` and adds those commits to this
folder's `CHANGELOG.md`. Before 1.0.0, a `feat` commit or a breaking change
raises the minor version and any other commit the patch version
(`release-please-config.json`).

When the pull request lists `@notice-cx/ntasks-ui`, merging it creates the tag
`ui-v<version>` and its GitHub release, then starts the Release UI package
workflow (`.github/workflows/release-ui.yml`) on that tag. A pull request that
lists only `ntasks` starts no Release UI package run; its steps are in
[tools/cli](../../tools/cli/README.md#releasing). The workflow waits for the
owner to approve the `npm` environment. It then runs every check, the host
check, then `npm publish --provenance` of the tarball `pnpm pack` writes.

The owner's steps:

1. On the pull request `chore: release main`, open the
   **Files changed** tab, click **Awaiting approval** at the top right, then
   **Approve workflows to run**. GitHub holds the pull request's CI run until
   someone approves it, because a workflow, not a person, opened the pull
   request.
2. On the same tab, click **Review changes**, choose **Approve** and click
   **Submit review**. `main` requires one approval, and the check
   **Maintainer sign-off** requires a maintainer's, because a workflow opened
   the pull request.
3. Click **Merge when ready**, then **Confirm merge when ready**, at the
   bottom of the **Conversation** tab. You can click it before the checks
   pass: GitHub merges the pull request once they have.
4. When the pull request lists `@notice-cx/ntasks-ui`, its Release UI package
   run waits for review (GitHub emails the owner): open it, click **Review
   deployments**, tick **npm** and click **Approve and deploy**. When the pull
   request also releases `ntasks`, its Release run waits the same way.

release-please rebuilds the pull request when another change to release
reaches `main` before it merges, and on the first merge of a new UTC day,
because its changelogs carry the date. A rebuild drops your approval, and the
new CI run waits for approval again: repeat the steps from step 1.

If CI fails at **Check that a release changes only versions and changelogs**,
the pull request holds an old copy of a file and would take out a change that
`main` already has. The step lists the lines. Running the Release PRs workflow
again is not enough, because release-please rebuilds the files only when the
pull request's description differs from the one it writes. To rebuild it:

1. Edit the pull request's description: add a line with any text at its very
   end, below "This PR was generated with Release Please", and save it.
   release-please does not see text added between the packages. When the
   description is only a link to the full release notes, because they are too
   long for it, add the line at the end of the file that link opens instead,
   and commit it to the branch the file is on.
2. Open **Actions**, choose **Release PRs**, open the newest run and click
   **Re-run all jobs**. release-please writes the files again from `main` and
   removes your line.
3. Read the whole diff on the **Files changed** tab, then repeat the owner's
   steps from step 1.

If the Release PRs run fails because this package's tag is missing, create the
tag as [tools/cli](../../tools/cli/README.md#releasing) describes, then start the
workflow on it as below.

To run a failed or rejected publish again, open **Actions**, choose **Release
UI package**, click **Run workflow**, pick the tag `ui-v<version>` under **Use
workflow from** and click **Run workflow**. The workflow stops if it is run on
a branch, or on a tag that does not name the version in `package.json`.

The workflow signs in to npm with npm's trusted publisher for this repository
when the package has one, and otherwise with the `NPM_TOKEN` secret, as the
`ntasks` command's release does; the token must be allowed to publish to
`notice-cx`. The trusted publisher names the workflow file `release-ui.yml` and
the environment `npm`. The run that the Release PRs workflow starts is a run of
`release-ui.yml` itself, not a workflow it calls, so it matches. A trusted
publisher must allow `npm publish` as well as `npm stage publish`: npm sets a
new one to allow staging only, and the workflow publishes directly.
Publishing is the owner's step
([AGENTS.md](../../AGENTS.md#never-without-the-owners-explicit-approval)).

## License

AGPL-3.0-only, as all of Ntasks. The sidebar links to the source code, as
AGPL-3.0 section 13 requires of a modified copy people use over a network.
Keep that link in every version of the pages; with `sidebar="sheet"` it is in
the sheet the Sidebar button opens.
