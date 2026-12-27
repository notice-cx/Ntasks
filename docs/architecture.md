# Architecture

A Cloudflare Worker routes each request to the task store for its workspace. Each workspace keeps its Areas and tasks in its own SQLite-backed Durable Object. D1 holds sign-in, workspace membership and access. The same deployment serves the web app, HTTP API and MCP endpoint.

Use [The parts](#the-parts) to find the code, [How a request is routed](#how-a-request-is-routed) to follow a request and [Rules every change keeps](#rules-every-change-keeps) when making a change. [Concepts](concepts.md) defines the task model.

## What is built

| Part | Today |
|---|---|
| Worker | Answers a health check at `/healthz` and the MCP endpoint, signs each API request in, and hands it to the task store of the workspace it reaches |
| Web app | [The web app](web-app.md) serves Home, Waiting for you, Activity, All tasks, Areas, Goals, Projects, tasks and Rules. Settings manages workspace access and integrations. The pages ship in [`@notice-cx/ntasks-ui`](../packages/ui/README.md) and use the same API in the Worker and in an embedded app. |
| Task model | The task id format, the vocabulary and the engine contract |
| Workspaces | One deployment holds several workspaces, each with its own task store, people, agents and service credentials; a request reaches only its sender's workspaces |
| Task store | One Durable Object for each workspace, which holds its tasks, applies its schema, enforces the database rules and answers repeated reads from memory |
| Task engine | Reads and writes tasks, works out ready work, and makes writes safe to retry |
| API | The MCP endpoint's tools and the HTTP routes that read tasks and change them: filing, claiming, changing, commenting, closing, links, approval requests and each Area's custom fields; where a closed task's change is (not pushed, built, merged or live), which a repository's signals and GitHub's webhook move on; a person's answers, picks, dismissals, approvals and disputes; owner answers an agent records; and agent statistics ([the API](api.md)) |
| [Workspace Rules](api.md#workspace-rules) | An owner scopes a standing instruction to Areas. An agent reviews the draft through a linked task. The task store enforces rules for duplicate closures. Tools that act outside Ntasks check the relevant policy, enforce its conditions using their own access, and can report a specific result. |
| Sign-in | A new deployment registers its GitHub App on its setup page; people sign in with GitHub, AI agents connect over OAuth 2.1, and services use revocable credentials of one workspace, each reaching only the Areas granted to it; a person signs in through a workspace's connected app, such as another product's page, which then acts as them in that workspace |
| Deploys and updates | The npm package [`ntasks`](../tools/cli/README.md) holds a release: the bundled Worker, the web app's build and the D1 migrations. `npx ntasks deploy` deploys it to a Cloudflare account with wrangler and updates the deployment there, finding the Worker by name and keeping the D1 database it is bound to. The release workflow publishes the package after maintainer approval |
| Backups and loads | A workspace's owner, or a service credential made for backups, reads the workspace's whole store page by page; [`tools/migrate`](../tools/migrate/README.md#back-up-and-restore) writes it to one file, restores it into a local copy of the store, and loads an import or a backup into an empty deployed store |

Protected API and MCP requests require the caller to sign in and use the Areas their access allows. A deployment may also offer a read-only public workspace. [Sign-in](sign-in.md#who-can-call-ntasks) covers both cases and [SECURITY.md](../SECURITY.md) explains which credentials keep working after `AUTH_SECRET` changes.

## At a glance

<img src="images/how-ntasks-works.svg"
  alt="AI agents, people in the web app and services send task requests to the Ntasks Worker on Cloudflare. The Worker signs in each caller, checks their access and routes each request to its workspace. Workspace A and workspace B each have their own task store, a Durable Object with a SQLite database for tasks, links, history and a change feed. D1 holds sign-in data and Area grants. The web app reads changes from the selected workspace through /api/changes.">

Every task request goes through the Worker, which signs it in before the task
store answers it.

<img src="images/task-lifecycle.svg"
  alt="Diagram of a task's life in five steps. 1: tasks A and B are filed, and A blocks B, so only A is in the list of ready work. 2: Agent 1 claims A; only one claim succeeds, and nothing is ready. 3: Agent 1 works on A and comments on it. 4: Agent 1 closes A with a commit as proof. 5: B is ready, and the list of ready work that Agent 2 reads shows it.">

B becomes ready work once A is closed, and every agent that asks for ready
work gets the same list.

## The parts

```mermaid
flowchart LR
  person["A person, in a browser"] --> worker
  agent["An AI agent, over MCP"] --> worker
  service["A service, such as NoticeOS"] --> worker
  subgraph cf["Cloudflare"]
    files["Web app files"]
    worker["Ntasks Worker<br/>health · sign-in · MCP"] --> storeA[("Task store of workspace A<br/>a Durable Object<br/>tasks · history · API")]
    worker --> storeB[("Task store of workspace B")]
    worker --> db[("D1<br/>sign-in · workspaces")]
  end
  person --> files
```

| Part | Code | Built |
|---|---|---|
| Worker | [`workers/api/src/worker.ts`](../workers/api/src/worker.ts), [`index.ts`](../workers/api/src/index.ts), [`workspaces.ts`](../workers/api/src/workspaces.ts) | The health check at `/healthz`, sign-in, the MCP endpoint and the GitHub receiver ([`github.ts`](../workers/api/src/github.ts)); signs each API request in, picks the workspace it reaches, and hands it to that workspace's task store with its sender |
| Task store | [`workers/api/src/store/`](../workers/api/src/store/), [`parked.ts`](../workers/api/src/parked.ts), [`github-check.ts`](../workers/api/src/github-check.ts), [`approval-github.ts`](../workers/api/src/approval-github.ts) | The Durable Object that holds one workspace's tasks, applies its schema and answers repeated reads from memory; on its alarm, it returns tasks parked until a date to open once the date passes; as the workspace's GitHub App, it asks GitHub about work waiting for a merge or a deploy, and posts each answer to an approval that gates a pull request on it, turning on its auto-merge for a person's approval, and tries again while GitHub does not answer |
| Task store schema | [`workers/api/src/store/migrations/`](../workers/api/src/store/migrations/) | The tables and the rules the database enforces ([The task store](task-store.md)) |
| Sign-in schema | [`workers/api/migrations/`](../workers/api/migrations/) | The tables of sign-in and of workspaces, their members and invitations, in D1 ([Sign-in](sign-in.md#tables)) |
| Task model | [`packages/domain/src/`](../packages/domain/src/) | The task id format, the vocabulary and the engine contract |
| Task engine | [`workers/api/src/engine/`](../workers/api/src/engine/) | Every read and write of the engine contract, with retries and ready work |
| Web app | [`apps/web/`](../apps/web/) | The page the Worker serves at its own origin, which renders the web app's pages with its session cookie |
| Web app's pages | [`packages/ui/`](../packages/ui/) | The npm package `@notice-cx/ntasks-ui`: the task pages as one React component, reading and writing through the Worker's routes; `pnpm --filter @notice-cx/ntasks-ui dev` serves them with invented tasks |
| API and MCP endpoint | [`workers/api/src/api.ts`](../workers/api/src/api.ts), [`mcp/`](../workers/api/src/mcp/), [`http/`](../workers/api/src/http/), [`task-writes.ts`](../workers/api/src/task-writes.ts), [`owner-answers.ts`](../workers/api/src/owner-answers.ts), [`agent-stats.ts`](../workers/api/src/agent-stats.ts) | The MCP tools and the HTTP routes that read and change tasks ([The API](api.md)), the rules of a person's decisions and of the owner answers agents record, and agent statistics |
| Sign-in | [`workers/api/src/access/`](../workers/api/src/access/) | Sign-in with GitHub for people, OAuth 2.1 for AI agents and connected apps, service credentials, the workspace routes, and the token verifier every route calls ([Sign-in](sign-in.md)) |

**MCP**, the [Model Context Protocol](https://modelcontextprotocol.io), is how
AI agents call tools on a server. Ntasks offers its task operations, such
as listing ready work or claiming a task, as MCP tools.

## How a request is routed

The Worker's configuration, [`wrangler.jsonc`](../wrangler.jsonc),
lists the paths the Worker answers in `assets.run_worker_first`: `/healthz`,
every path under `/api/`, the sign-in pages and the OAuth discovery documents
([Sign-in](sign-in.md#routes)). Any other path is a file from the web app's
build. A page address with no file of its own returns the app's `index.html`,
and the app shows that page in the browser.
[`workers/api/test/node/routing.ts`](../workers/api/test/node/routing.ts)
checks this routing with the real configuration.

Cloudflare serves the web app's files without starting the Worker, so they do
not count against the Worker's request limit below. They hold no task data:
the app asks the API for everything it shows.

An API request goes from the Worker to one workspace's task store. The Worker
answers `404` for a path the API does not serve, signs the sender in, and
picks the workspace the request reaches ([below](#workspaces)). It then hands
an HTTP request to that workspace's store, with the sender as the store sees
it: its scopes and Areas in that workspace and nothing of any other. The
store answers it with the task engine, whose queries run beside the data with
no network trip. Each workspace has its own store, the Durable Object named
`workspace:` followed by the workspace's id, so no query of one workspace can
read another's rows.

The Worker answers the MCP endpoint itself: the list of tools,
`list_workspaces` and `get_task_guide` come from the sender's sign-in, and
each other tool call goes, over Durable Object RPC, to the store of the
workspace its `workspace` argument names.

## Workspaces

A workspace has an id, a UUID, and a name. The name is only shown, and an
owner can change it; the task store and every request name the workspace by
its id. Its people belong to it as its **owner** or as a **member**: both
read, write and decide there, and an owner also invites and removes its
people, creates its Areas, renames it, makes its service credentials, and
backs it up and loads it. The deployment's admins, the GitHub account that ran
the setup page and any in `OWNER_GITHUB_IDS` ([Sign-in](sign-in.md#settings)),
create workspaces, and each becomes the owner of the workspaces they create.
An owner invites people by their GitHub username, and an invited account
becomes a member when it signs in. Only admins, members and invited accounts
sign in; any other GitHub account is refused
([Sign-in](sign-in.md#members-and-invitations)).

A request reaches one workspace:

- A service credential belongs to one workspace and always reaches it.
- A person or an agent names one in the `x-ntasks-workspace` header, and an
  MCP tool call names one in its `workspace` argument.
- A sender that reaches exactly one workspace may leave the header out. One
  that reaches several and names none gets `400` with `workspace_required`.
- A workspace the sender does not reach answers as one that does not exist.

[The API](api.md#workspaces) lists the routes and answers.

## Who connects, and how they sign in

Ntasks is designed to be reachable from the internet, so authentication is its
boundary. Every API and MCP request names who sends it, and the Worker checks
which workspaces that sender reaches and what it may do in the Area the
request names. Only the health check, the sign-in steps themselves and the
GitHub receiver answer without it; the receiver reads a delivery only when
it is signed with the workspace's webhook secret.

- **People** sign in in the browser with GitHub, as a deployment admin, a
  member of a workspace or an invited account, and reach the workspaces they
  belong to.
- **Connected apps**, such as another product's page, are registered by a
  workspace's owner; a person who signs in through one lets it act as them
  in that workspace ([Sign-in](sign-in.md#connected-apps)).
- **AI agents** connect with OAuth 2.1, the sign-in method MCP clients use,
  and the person who approves an agent chooses which Areas of their
  workspaces it may reach.
- **Services**, such as a NoticeOS installation, use a named credential of
  one workspace with access to named Areas, which the workspace's owner
  can revoke.
- **Visitors** send no credential and read one workspace, the deployment's
  public workspace, when it has one, such as a product demo's; they change
  nothing ([Sign-in](sign-in.md#the-public-workspace)).
- **GitHub** sends the deliveries of a workspace's GitHub App, which its
  owner makes with Connect GitHub, each signed with the app's secret and
  read only from installations an owner made, and moves closed tasks to
  built, merged and live ([API](api.md#from-github)). The same app turns on the
  auto-merge of a pull request a person approved in Ntasks, and posts each
  answer to that approval on the pull request
  ([API](api.md#an-approval-that-gates-a-pull-request)).

[Sign-in](sign-in.md) describes each, the check made on every request, and
how to cut a caller off; [SECURITY.md](../SECURITY.md) says what it means
for a deployment.

## The free-plan budget

Ntasks is designed to run on Cloudflare's free plan. These are the plan's
limits that shape the design, from Cloudflare's documentation in November
2026:

| Resource | Free plan |
|---|---:|
| Worker requests | 100,000 a day |
| Worker CPU time | 10 ms per request |
| Subrequests | 50 per request |
| Durable Object requests | 100,000 a day |
| Rows read, by the task store | 5,000,000 a day |
| Rows written, by the task store | 100,000 a day |
| Rows read, by D1 (sign-in) | 5,000,000 a day |
| Rows written, by D1 (sign-in) | 100,000 a day |
| Data stored, by Durable Objects | 5 GB in all |

Each API request is one Worker request and one request to a task store. The
MCP endpoint's list of tools, `list_workspaces` and `get_task_guide` reach no
store. When a daily limit is reached, operations of that kind fail until
00:00 UTC. To stay inside these limits, Ntasks:

- reads the sender's workspaces in the same D1 query that signs the sender
  in, so picking a workspace takes no further query; that query reads about
  two more rows for each of the sender's memberships or grants;
- answers a read it has answered since the last write from the store's
  memory, which reads no rows;
- reaches every row it reads through an index, and returns a task's labels
  and links in the same query ([what a read costs](api.md#what-a-read-costs));
- lets clients ask for the changes since their last read, instead of
  reloading whole lists;
- keeps CPU time per request low, because time spent waiting on the database
  does not count but parsing and serializing large answers does;
- lists the Areas of at most 10 workspaces on the agent approval page,
  one task store call each, and none to deny, so a person in many
  workspaces chooses which to list instead of one request reaching every
  store ([How an AI agent connects](sign-in.md#how-an-ai-agent-connects));
- removes expired tokens from D1 each time it issues new ones, reading at
  most 40 rows and removing at most 10, so an agent that renews every hour
  removes at most 240 rows a day
  ([How an AI agent connects](sign-in.md#how-an-ai-agent-connects));
- answers a GitHub delivery that moves nothing, such as a check that is not a
  deploy, from D1 alone, in at most four queries of a few rows each, without
  reaching the task store. A GitHub App installed on an organization sends
  two deliveries for each check run of each repository, so it subscribes only
  to the three events that can move a task ([API](api.md#from-github)). A push
  to any branch and an opened pull request reach the task store once, which
  alone knows whether a task waits for them.

## Rules every change keeps

These rules hold for the task engine and for every route that changes a task.
They are what lets many agents work on one graph without corrupting it.

1. **One claim wins.** A claim checks and sets the holder in one statement. A
   second claimant is refused.
2. **A write names the version it read.** Every task has a version number
   that goes up with each change. A change carries the version it was based
   on, and a change based on an older version is refused. When the caller
   names no version, the server reads the task, plans the change and names
   the version it read, and reads and plans again when another change landed
   first. When the caller names the version its copy showed, the server
   refuses the change instead ([Editing from an older
   copy](api.md#editing-from-an-older-copy)).
3. **A retry never repeats a change.** A repeated idempotency key returns the
   first result, and a key reused for a different change is refused.
4. **A change and its history are written together.** Both commit in one
   transaction, or neither does.
5. **The server decides readiness and epic completion.** Dependencies,
   statuses and pending approvals are evaluated by the Worker, never by a
   client. The last child can close its Project when every descendant is
   closed or parked (status `deferred`) and at least one is closed, or an
   ordinary epic when every child is closed and the epic has no unchecked
   criteria. A `keep-open` label or a finding that still needs a scope
   decision keeps the source Project or epic open. Such a finding also
   keeps its source work from closing as done. Open work returning to a
   closed Project reopens it, including a parked task that someone opens
   again or whose date passes. Other epics reopen with a child if Ntasks
   closed them. A task parked with a date returns to open when that date
   passes, as a change Ntasks records. [Epics](concepts.md#epics) and [discovered
   work](concepts.md#discovered-work) describe these rules.
6. **Reopening keeps history.** A reopened task keeps its earlier closes and
   their evidence.
7. **Time alone never releases a claim.**

The task store runs a batch of statements as one transaction, but a
conditional update that matches no row does not fail the batch. The database's write guard turns
that case into a failure that rolls back the whole batch, so a refused write
leaves no history entry or retry record behind.
[The task store](task-store.md#the-write-guard) shows how.
