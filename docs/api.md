# The API

Agents use the [MCP endpoint](#the-mcp-endpoint) at `/api/mcp`. The web app and other clients use the [HTTP routes](#the-http-routes) under `/api`. Both use the same task engine. [Sign-in](#signing-in) covers credentials and access. [Versions](#versions) covers compatibility.

An [Area](concepts.md#areas) owns its task prefix and access grants. Use
`list_areas` over MCP or `GET /api/areas` over HTTP to discover the Areas a
sign-in can reach. A [Project](concepts.md#goals-projects-and-phases) is a
bounded effort inside an Area. In [Shared Work Protocol v0](../spec/protocol.md),
`project` names the long-lived container Ntasks now calls an Area. Older
Ntasks routes, tool names and response fields keep that spelling where published.

`/api/workspaces` lists the workspaces a sender reaches, creates one and
renames one ([below](#workspaces)). `/api/version` answers the API's version
([below](#versions)). Two more serve a workspace's store as a
whole: `/api/backup` hands it out for a backup
([below](#backing-up-the-whole-store)), and `/api/restore` loads an import or
a backup into an empty store ([below](#loading-an-empty-store)).

Both read tasks and change them: they file, claim, change, comment on and
close tasks, link one task to another and ask a person for an approval. A
repository's automation and the agents that merge and deploy say where a
closed task's change is: not pushed, built, merged or live ([below](#delivery)). A
person signed in to the web app makes their own decisions through the HTTP
routes: answering a task that waits on them, choosing one of its options,
declining it, approving an approval and disputing an approval an agent
recorded ([below](#a-persons-decisions)). An agent records an answer the
owner gave it elsewhere with `reconcile_task`
([below](#recording-an-owner-answer)). Both also give agent statistics: who
is working on what, and how fast work closes, by model.

Agents written for NoticeOS's task tools work against Ntasks unchanged: the
tool names, their arguments, the fields of their results and the sentences of
their refusals are the ones NoticeOS used, except that a refusal that sent a
person to NoticeOS's Tower sends them to the web app.
Ntasks adds optional arguments for what NoticeOS's tools lacked, such as a
task's notes; every argument NoticeOS's tools take is unchanged, and
[`write-tools.test.ts`](../workers/api/test/api/write-tools.test.ts) compares
the tools' schemas with NoticeOS's own. The HTTP routes take the bodies and
give the answers NoticeOS's task pages used, with the same additions. The
HTTP routes only add, and every answer under `/api` names their version
([below](#versions)), so a page made for one version of Ntasks keeps working
with every later one.

## Signing in

Every request under `/api` names who sends it, and the Worker checks it
before anything else. Each request reaches one workspace
([below](#workspaces)). In it, a sender holds **scopes**, the kinds of call it
may make: `tasks:read` to read and `tasks:write` to change tasks. A person
signed in to the web app also holds `tasks:decide`, which a person's
decisions need, and so does a person through a
[connected app](sign-in.md#connected-apps) they allowed it; no agent or
service holds it, whatever it was granted. A
workspace's owner also holds `tasks:backup`, `tasks:restore` and
`workspace:manage`, which creating an Area and renaming the workspace need.

| Answer | When |
|---|---|
| `401` | Nobody is signed in. |
| `403` with `insufficient_scope` | The sender lacks the scope an HTTP route needs in the request's workspace. An MCP tool refuses the same call with a sentence instead. A decision from anyone but a person who holds `tasks:decide` says so in `detail`, which a client relaying a person's click can show as it is. |

People can reach every **Area** in a workspace they belong to. An agent
or service reaches only the Areas it was granted, with read or write access
to each. Lists, links, history and the change feed omit work in Areas the
sender cannot reach. An inaccessible Area gets the same response as a missing
one. A task ID's prefix names its Area.

A write to a read-only Area returns `403` with `forbidden` over HTTP or a
`refused: …` sentence over MCP.

The Worker signs every request in as [Sign-in](sign-in.md) describes: a
person's browser session, a person's access token from a
[connected app](sign-in.md#connected-apps), an agent's OAuth access token,
or a service credential. A request with none, or with one that is invalid, revoked or
expired, gets `401` with a bearer challenge that tells an MCP client where to
sign in. The one exception is a request with no credential that names the
deployment's public workspace in the `x-ntasks-workspace` header: it reads
that workspace with `tasks:read` alone
([The public workspace](sign-in.md#the-public-workspace)). A service names the agent each request is for in the
`x-ntasks-on-behalf-of` header, and the request is recorded as that agent's
([A service acting for its agents](sign-in.md#a-service-acting-for-its-agents)). The sign-in routes under `/api/auth` and `/api/access` answer as
[Sign-in](sign-in.md#routes) describes.

A page at another origin reads the API's answers only when it is a
connected app's page, with its bearer token and without cookies
([Calls from the app's page](sign-in.md#calls-from-the-apps-page)). A
change sent from any other site's page is refused with `403`.

## Workspaces

One Ntasks deployment holds several **workspaces**, each the set of Areas
its people, agents and services share, kept in its own task store
([Architecture](architecture.md#workspaces)). A workspace's id is a UUID.

Which workspace a request reaches:

| The sender | Reaches |
|---|---|
| A service | Its credential's one workspace. It may leave the header out; a header naming another workspace gets `404`. |
| A person or an agent, over HTTP | The workspace the `x-ntasks-workspace` header names, or the only one it reaches when the header is left out. Which one that is changes when its memberships or grants change, so a client that writes names the workspace. |
| Anyone, over MCP | The workspace a tool call's `workspace` argument names, or the only one the sender reaches when the argument is left out. Workspace tools take it, as NoticeOS's tools did. The server-wide `list_workspaces`, `get_task_guide` and `get_task_template` take no workspace, and the MCP endpoint does not read the header for signed-in callers. |
| A visitor, with no credential | The public workspace, which it names in the header, over HTTP and over MCP alike ([Sign-in](sign-in.md#the-public-workspace)). |

A person reaches the workspaces they belong to, an agent the workspaces where
it was granted an Area, and a service its credential's workspace.

| Answer | When |
|---|---|
| `400` with `{ "error": "workspace_required", "detail": … }` | The header is left out and the sender reaches several workspaces. |
| `404` with `{ "error": "not_found", "detail": … }` | The header names a workspace the sender does not reach, whether or not it exists, or the sender reaches none. |
| `refused: workspace <id> is not one of yours; list_workspaces lists yours.` | An MCP tool call names a workspace the sender does not reach. |
| `invalid arguments: workspace (required: you reach 2 workspaces; name one by its workspaceId: …)` | An MCP tool call names none and the sender reaches several. The sentence lists each workspace's id and name. |
| `invalid arguments: workspace (a workspaceId from list_workspaces)` | An MCP tool call names a workspace with something other than text. |

| Route | Body | Answer |
|---|---|---|
| `GET /api/workspaces` | none | `{ workspaces }`: each workspace the sender reaches, ordered by name, with its `workspaceId`, `name` and the sender's `role`: `owner` or `member` for a person, `null` for an agent or a service |
| `POST /api/workspaces` | `name`, one line of 1 to 128 characters, and optionally `workspaceId`, a lowercase UUID | `201` with `{ workspace: { workspaceId, name, role: "owner" } }`. Only a deployment admin may send it, and becomes the new workspace's owner; anyone else gets `403` with `admin_only`. A workspace that takes over a NoticeOS workspace's tasks can keep that workspace's id, so agent instructions that name it keep working. |
| `PATCH /api/workspaces` | `workspaceId` and `name`, which `POST` checks the same way | `{ workspace }`, as `GET` lists it, with the new name. Only an owner of the workspace may send it; anyone else who reaches it gets `403` with `insufficient_scope`. The name is only shown: the task store, the `x-ntasks-workspace` header and the MCP tools' `workspace` argument name a workspace by its id, so a rename changes nothing else. |

`POST /api/workspaces` refuses a bad `name` or `workspaceId` with `400` and
`invalid_request`, and an id another workspace has with `409` and
`workspace_exists`; each refusal names the body field in `field`. `PATCH
/api/workspaces` refuses a bad `name` the same way, and answers a
`workspaceId` the sender does not reach, whether or not it exists, with `404`
and `not_found`. These routes, like `GET /api/access/me`, do not read the
`x-ntasks-workspace` header, so a client that sends a workspace the sender no
longer reaches still gets its list. They are answered beside sign-in, so they
count against its limit of about 30 requests a minute: from one sender when
the request carries a valid bearer token, and from one address otherwise
([Sign-in](sign-in.md#routes)).

A workspace's owners manage its people with four routes in the request's
workspace, which [Sign-in](sign-in.md#members-and-invitations) describes with
their refusals. A member, an agent or a service gets `403` with
`owner_only`.

| Route | Body | Answer |
|---|---|---|
| `GET /api/access/members` | none | `{ members, invitations }`: each member as `{ userId, name, githubLogin, role }`, and each open invitation that has not expired as `{ invitationId, githubLogin, role, createdAt, expiresAt }` |
| `POST /api/access/invitations` | `githubLogin`, a GitHub username, and optionally `role`, `owner` or `member` (the default) | `201` with `{ invitation }`. The account holding that login joins the workspace with that role when it next signs in. |
| `POST /api/access/invitations/<invitation id>/revoke` | none, or `{}` | `{ "revoked": true }` |
| `POST /api/access/members/<user id>/remove` | none, or `{}` | `{ "removed": true }`. The member's session and their agents stop reaching the workspace; a workspace's only owner cannot be removed. |

## The MCP endpoint

`POST /api/mcp` takes one JSON-RPC message of at most 256 KB and answers it. It speaks both
versions of the protocol in use: the 2026-07-28 revision, where every request
names its version, and the earlier revisions that agree a version in an
`initialize` handshake. It keeps no session and streams nothing. A browser
may call it only from the Worker's own origin. The Worker answers the list
of tools and the server-wide reads (`list_workspaces`, `get_task_guide` and
`get_task_template`) from the sender's sign-in. It runs every other tool in
the task store of the workspace the call names.

The server's instructions include a writing checklist and show how to read
the [task templates](agents.md#task-templates) through MCP.
`get_task_guide` returns the full writing guide and workflow. The
`initialize` response lists the sender's open tasks before the checklist,
up to ten, most recently active first, one line each
with the task's id, title, helper, branch, next step and last activity. Past
ten, or past the room the list has, one more line gives how many more there
are and the `list_tasks` call that lists them; a sender who holds none gets no
list. The checklist, template instructions and list fit within the first
4,096 characters so clients that cut the instructions there still show them. The Worker reads the
list with one statement per workspace through the store's index of holders.
The handshake waits at most 1.5 seconds for those reads and lists tasks from
the stores that answer in time.

On the Area-scoped core tools below, use `area` with the ID, key or prefix
returned by `list_areas`. For example, `list_tasks` with
`{"area": "web", "ready": true}` lists ready tasks in the Area with key `web`.
Core tools that originally took `project` still accept it as an alias. On
those tools, give identical values if you send both names.

| Tool | What it returns | Arguments |
|---|---|---|
| `list_workspaces` | Every accessible workspace by name, its `workspaceId`, `name`, `status`, `role` (`owner`, `operator` or `viewer`) and `access` scopes, plus the guide version. OAuth agents with individual grants also receive the workspace’s [`areaAccessUrl`](agents.md#give-an-agent-access-to-more-areas) to share with the person. | none |
| `get_task_guide` | The rules for task work as Markdown, with a version that changes whenever the text does | none |
| `get_task_template` | The starter template bundled with the server, as `{ type, markdown }`. The Markdown includes prompts and instructions for filling the tool fields. `GET /api/task-templates` reads the same files into a task's fields. | `type` (`task` including epics, `bug`, `decision`, `human_action`, `goal` or `project`) |
| `reconcile_task` | The task's `id`, `status`, `assignee`, `resolution`, `awaitingHuman`, `answer` and `version`, `closeAcceptance` when it recorded one, and `replayed` ([below](#recording-an-owner-answer)) | `workspace`, `task`, `action`, `proposal_version`, as the action needs `description`, `acceptance`, `checks`, `option`, `met`, `quote`, `source`, `explanation`, `evidence`, `duplicate_of`, `holder`, `inactive`, `activity_check` and `progress`, and optionally `area`, `model`, `idempotency_key` and `detail` |
| `list_areas` | `{ areas }` with each Area's `areaId`, `key`, `name`, `prefix`, `deploys`, `disabled` and `websiteUrl` | `workspace` |
| `list_projects` | Legacy `{ projects }` with the same Area fields and `projectId` in place of `areaId` | `workspace` |
| `get_agent_stats` | Agent statistics: `readAt`, `projects` (how many Areas were read), `broken` (always empty because one store answers for every Area of a workspace) and `stats` ([below](#agent-statistics)) | `workspace`, and optionally `area` (without it, every Area the sender can reach) |
| `list_tasks` | Tasks most urgent first, with `query` [best match first](#searching-tasks), or in the order `sort` names: by default, open work and tasks closed in the last 7 days. [Closed children](#what-a-parent-holds-for-its-tasks) and searches by delivery stage can include older work. | `workspace`, and optionally `area`, `query`, `status`, `ready`, `assignee` (`"me"` for your own), `parent`, `labels`, `type`, `created_after`, `created_before`, `updated_after`, `updated_before`, `closed_days` (1 to 56), `stage`, `stalled` (`true` for only [stalled](#work-in-hand) tasks), `activity` (one or more of `active`, `quiet` and `stalled`: tasks in progress by [how recently their holder worked on them](#work-in-hand)), `limit` (1 to 200, default 50), `offset`, `sort` (`priority`, `created`, `updated`, `closed` or `title`), `direction` (`asc` or `desc`; left out, priority reads most urgent first, title A to Z and the dates newest first) and `fields` (with `area`), and `changed_by` (a name, `"me"` for your own), `changed_for` (a helper agent) and `changed_in` (a session): only the tasks with a change in their history by that name, through that helper or in that session ([below](#who-changed-a-task)) |
| `get_task` | One task in full, with its recorded `answer`; its comments; its `proposal`, the text a person answers, and `proposalVersion`, which an answer names ([below](#recording-an-owner-answer)); for an epic, also `openChildren`; for a task with a parent, also `parent` ([below](#what-a-parent-holds-for-its-tasks)). A single read includes `planning` for a Project or Goal. Without either, `planning.rootEpic` gives the ID and title of the active top-level epic, when present. With `tasks`, `tasks`: the same for each, without `parent` or `planning`, or `{ id, error }` for one it cannot read. Use `detail: "summary"` with `tasks` for compact results. | `workspace`, `task` or `tasks` (1 to 50 task IDs), and optionally `area`, `detail` or `include_project` |
| `get_decision_impact` | The work directly blocked by a decision as `{ tasks: [{ id, title, ready }], next }`. The preview treats the decision as closed. With `answered: true`, the same read reports current readiness, including when a relayed answer leaves the decision open. The first answered page includes the current [review result](#decision-reviews) when one exists. Use `next` as `after` on the next page. | `workspace`, `task`, and optionally `area`, `after`, `limit` (1 to 200, default 6) and `answered` |
| `list_maintenance_reviews` | Pending answers and Goal changes as `{ reviews, next }`, with possible `approvalConflicts`, `nextApproval`, `unclassifiedDiscoveries` and `recheck`. [Review changes when you reconnect](agents.md#review-changes-when-you-reconnect). | `workspace`, and optionally `area`, `after` or `after_approval`, and `limit` (1 to 200, default 10) |
| `resolve_maintenance_review` | The recorded `id`, `outcome`, `reason`, `by`, `at` and `taskId`. The `follow_up` outcome files one unassigned task and returns its ID. Repeating a resolution returns the existing result. | `workspace`, `area`, `review`, `outcome` (`routine`, `reviewed` or `follow_up`) and `reason` |
| `get_task_history` | The task's changes newest first, each field with its old and new value, or whole versions with `snapshots` | `workspace`, `task`, and optionally `area`, `limit` (1 to 200, default 50) and `snapshots` |
| `create_task` | The new task's `id`, `status`, `parent` (a task ID or `null`) and `version`, `assignee`, `resolution` and `delivery` when it was filed claimed or done, `replayed`, the approval it opened if any, `lint` when it finds something, `possibleDuplicates` when it finds some ([below](#filing-claiming-and-closing-in-one-call)), and `warnings` when a link was left out, a text cites something a reader cannot check, work done has no proof or a finding needs a [scope decision](#filing-discovered-work) | `workspace`, `title`, and optionally `area`, `description`, `type`, `priority`, `labels`, `parent`, `acceptance`, `notes`, `design`, `estimate_minutes`, `depends_on`, `blocks`, `related`, `discovered_from`, `duplicates`, `supersedes`, `external_links`, `fields`, `approval` (an object with `title`, `description` and optionally `pr`, as `request_human_approval` takes them, or one text of at most 400 characters, its first line the title), `choices`, `card`, `change_class`, `metadata`, `claim`, `done`, `model`, `idempotency_key` and `detail` |
| `create_tasks` | `results`: one for each task, in the call's order, with its `index` and either what `create_task` answers or the `error` that refused it; `warnings` as `create_task` gives them; and `retry` when a task was refused | `workspace`, `tasks` (1 to 25 entries with `create_task`'s task fields), and optionally `area`, `model` and `idempotency_key` at the call level |
| `claim_task` | The task's `id`, `status` (now `in_progress`), `assignee` (now the sender), `for` and `work` when the call names them, and `version`, and `replayed`; for a task with a parent, also `parent` ([below](#what-a-parent-holds-for-its-tasks)); with `touches`, `overlaps` when other work in progress changes the same ([below](#work-that-changes-the-same-files)) | `workspace`, `task` or `pr`, and optionally `area`, `model`, `for`, `session`, `worktree`, `branch`, `commit`, `next`, `touches`, `idempotency_key` and `detail` |
| `update_task` | The task's `id` and `version`, each field the call changed as `get_task` names it, except `description`, `acceptance`, `notes` and `design`, `replayed`, `lint` when it finds something, and `warnings` when a link was left out or a text cites something a reader cannot check | `workspace`, `task`, at least one of `status`, `promote_to_epic`, `priority`, `title`, `description`, `assignee`, `parent`, `defer`, `acceptance`, `notes`, `design`, `estimate_minutes`, `add_labels`, `remove_labels`, `related`, `duplicates`, `supersedes`, `add_external_links`, `remove_external_links`, `fields`, `choices`, `card` and `change_class`, or `next` alone, as the paragraphs after this table describe, and optionally `expected_version` ([below](#editing-from-an-older-copy)), `checks` for acceptance edits, `area`, `model`, `idempotency_key` and `detail` |
| `comment_on_task` | The `task` and the comment's `commentId`, `pinned: true` when it pinned it, `overlaps` as `claim_task` answers it, and `replayed`; with `detail: "full"`, the whole comment. With `tasks`, `results`: the same for each, or `{ task, error }` | `workspace`, `task` or `tasks` (1 to 50 task ids), `text`, and optionally `area`, `pin`, `unpin` (with `task` only), `test` ([a test run](#a-test-run)), `model`, `for`, `session`, `worktree`, `branch`, `pr`, `commit`, `next`, `touches`, `idempotency_key` and `detail` |
| `link_tasks` | `{ task, to, type }`, and `replaced`, the link it replaced, when there was another; or `{ task, to, removed: true }` | `workspace`, `task`, `to`, `type` or `remove: true`, and optionally `area` and `model` ([below](#linking-two-tasks)) |
| `request_human_approval` | The approval the task now waits on, as `{ id, status, title, reason }` and `pr` when it gates a pull request, `created`: whether this call opened it, and `lint` with advice when its title or description breaks the [rules for writing a task](concepts.md#writing-a-task) | `workspace`, `task`, either `title` (one line of at most 70 characters) and `description` (Markdown, at most 2,048 characters) or `reason` (at most 400 characters, its first line the title), and optionally `pr` (the GitHub pull request it gates, [below](#an-approval-that-gates-a-pull-request)), `area` and `model` |
| `request_human_action` | The request the task now waits on, as `request` with its `id`, `status`, `title` and number of `steps`, `created`: whether this call opened it, and `lint` with advice when its title breaks the [rules for writing a task](concepts.md#writing-a-task) or a step's text holds a command. Asking again on that task with the same title, context and steps returns the open one | `workspace`, `task`, `title` (one line of at most 70 characters), `context` (Markdown: what doing the steps changes and how the agent will confirm the result), `steps` (1 to 20, each with `text` and optionally `command`), and optionally `area` and `model` |
| `close_task` | The task's `id`, `status` (now `closed`), `resolution`, `delivery` when the close records one, and `version`, `replayed`, `closedEpics` when the close also closed epics whose last open task it was (each `{ id, resolution }`), `unblocked`, and `warnings` when the reason cites something a reader cannot check or work done has no proof. With `tasks` or `with_children`, `results`: the same for each task closed, or `{ id, error }`, then `closedEpics`, `unblocked` and `warnings` | `workspace`, `task` or `tasks` (1 to 50 task ids), `reason`, and optionally `area`, `resolution` (`done` when left out), `duplicate_of`, `commit`, `pushed`, `pr`, `link`, `checks`, `with_children`, `test` ([a test run](#a-test-run)), `model`, `idempotency_key` and `detail` |
| `move_tasks` | `tasks`: each task named, after the move, as `{ id, parent, version }`, or as `get_task` shows it with `detail: "full"`; `moved`: each task whose id changed, old id to new; `fieldsKept` when a task kept field values its new Area does not define, by its new id; `epics` when the move closed or reopened epics, each `{ id, status, resolution }`; and `replayed` | `workspace`, `task` or `tasks` (1 to 50 task ids), and `area`, `parent` or both, and optionally `with_children`, `model`, `idempotency_key` and `detail` ([below](#moving-tasks)) |
| `report_delivery` | `{ moved }`: each task the signal moved, as `{ id, stage }` ([below](#delivery)) | `workspace`, `stage`, at least one of `pull_requests`, `commits` and `tasks`, `repository` with `pull_requests` or `commits`, and optionally `model` |
| `list_fields` | The Area's key as `project` and its `fields`, retired ones included, in the order they were defined. Each field has `key`, `name`, `type`, `options`, `createdAt` and `retiredAt` | `workspace`, `area` |
| `define_field` | The field, and `replayed` | `workspace`, `area`, `key`, `name`, `type`, `options` for a choice field, and optionally `model` and `idempotency_key` |
| `retire_field` | The field as retired, and `replayed` | `workspace`, `area`, `field` (its key), and optionally `model` and `idempotency_key` |

`workspace`, which the table lists first for every tool that takes it, may
be left out by a sender who reaches one workspace ([above](#workspaces)).

A tool that takes a task ID can usually infer the Area from the ID's
prefix. If an Area key also names another accessible Area's prefix, use the
Area ID. With no `area`, `create_task` and `create_tasks` infer the destination
from the parent or tasks named in `depends_on`, `blocks` or `discovered_from`.
A batch has one destination. If those references name different Areas or
the first reference cannot be verified, specify `area` or split the batch
by Area. With an explicit destination, an invalid entry fails individually.
Without those references the tools use the only writable Area. If several
are writable, the refusal lists their keys and prefixes.
A task outside the sender's accessible Areas gets the same refusal as a
task that does not exist.

The default `list_tasks` order for `ready: true` puts unassigned [Next](concepts.md#next)
tasks first. Add `labels: ["ntasks:next"]` to read only tasks with the queue
label. An explicit sort or direction controls the order. Each summary's
`nextUntil` is when the task's place in Next ends, or null, and `get_task`
shows `nextPlace` as `{ until, source, by, at }` when the place has an end
or a source. `update_task` with `next` and no other change adds or removes
the task: `next.queued`, and optionally `next.until`, `next.source` and
`next.note`, as `PATCH /api/tasks/:id` takes them
([below](#writes)).

For a review of several known tasks, `get_task` with `tasks` and
`detail: "summary"` returns `project` (the Area key), `task` (a `list_tasks`
summary) and `proposalVersion` for each task it can read. It leaves out
the full proposal, brief and comments. Read a task individually before
acting on it. Both full tasks and summaries show `dueAt` in UTC when
a due date is set.

`model` names the model the agent runs as. Every write takes it, and the task
records it beside the sender's name.

A write answers with the task's id, its version, which goes up with each
change, and the fields it changed, as the table says. `detail: "full"` makes
it answer with the whole task as `get_task` shows it, as `task`, and
`comment_on_task` with the whole comment, as `comment`.

`list_tasks` without `area` reads all accessible Areas in the workspace.
Each result names its Area with the published fields `project` (key),
`projectId` and `projectName`. A scoped list returns the Area key as
`project` at the top level.

An approval or a request to do steps that is part of a task
([Part of its task](concepts.md#part-of-its-task)) is not a result of its
own: `list_tasks` lists the task, whose `requests` holds each such request
not closed as `{ id, kind, title, status }`, with `kind` `approval` or
`steps`. `list_tasks` with `type` including `gate` lists the requests too,
each with `partOf`, the id of the task it is part of. `get_task` returns
`requests` on the task and `partOf` on the request, and `GET /api/tasks` and
`GET /api/tasks/:id` return both fields on every task, `requests` empty and
`partOf` null when they name nothing. The Area overview leaves such requests
out of its standalone work.

`notes` and `design` are Markdown, at most 8,192 characters each, and
`estimate_minutes` is a whole number of minutes from 0 to 525,600 (a year).
`get_task` returns them as `notes`, `design` and `estimateMinutes`, and
`list_tasks` returns `estimateMinutes` on each task that has one, beside
`updatedAt`, when the task last changed, so a ready task's size and age show
without reading it in full; like `description`, `notes` and `design` are left
out of `list_tasks`.

`for`, `session`, `worktree`, `branch`, `pr`, `commit`, `next` and
`touches` record the holder's work in hand
([concepts](concepts.md#claiming-a-task)). `for` is one line of at most 64
characters; `pr` is an http or https URL; `touches` is a list of at most 16
lines of at most 200 characters each, and `[]` takes it off; the others are
one line each, `branch` at most 255 characters, `commit` 128 and the rest
512. Each replaces the value the task has. On `comment_on_task` only the
task's holder may send them, and only while the task is open; details that
change nothing leave the task's version as a plain comment does. Closing or
releasing the task clears them. `get_task` returns `for`, `work` (the
details recorded, by name) and `lastActivityAt`, when the holder last
changed or commented on the task, which is null while nobody holds it.
`list_tasks` returns `for` and `lastActivityAt`, and `get_task` of an epic
returns `openChildren`: each child that is not closed, with its `id`,
`title`, `status`, `assignee`, `for` and `lastActivityAt`.
`get_task_history` records each change of them as `assigneeFor` and `work`.

### Maintenance reviews

Over MCP, `list_maintenance_reviews` returns pending owner answers and Goal
criterion changes in order of receipt. Without `area` it reads across
active Areas you can write and includes `areaId` on each review. With `area` it
returns reviews for that Area only, including for read-only access. Pass `next` as `after` with the same scope for
the next page.

The first page also includes `approvalConflicts` when closed approvals
in active Areas have conflicting records. Each has `taskId`, `areaId` and
`reviewReason`. This check considers all dates and returns up to ten indexed
candidates per page, fewer for a smaller `limit`. Pass `nextApproval` as
`after_approval` in the same scope for more conflicts only. Continue even
when protected history excludes every candidate on a page. These items use
[`reconcile_task`](#recording-an-owner-answer) and have no numeric review ID.

The first page can also return `unclassifiedDiscoveries` for one closed
source with at least two open findings that still need a
[scope decision](#filing-discovered-work). The object gives `taskId`, `areaId`
and `count`. The Area must be active and writable by the caller. Read the source with `get_task` to review its
dependents. The suggestion has no review ID.

A first page with no pending answers or Goal changes can include `recheck` with `taskId`, `areaId`, `title` and
`lastActivityAt`. It suggests one unassigned open task, bug, feature or
chore with no change, comment or recorded activity for more than 30 days.
It skips archived Areas, work in Next, human requests, future schedules
and work waiting on an approval or a person's steps. Read the task with
`get_task`. A suggestion has no review ID and writes nothing.

For a pending review, call `resolve_maintenance_review` with its `area`, the numeric
`review` ID, an `outcome` and a `reason` recording the evidence. Reading
requires read access to the Area. Resolving requires write access.
[How agents handle each outcome](agents.md#review-changes-when-you-reconnect).

### Who changed a task

Each change in a task's history records, beside its `actor`, the helper
agent and the agent session it was made through. A change the task's holder
makes is made through the task's `for` and `work.session` as the change
leaves them, or as they stood before a close or a release cleared them; a
change by anyone else names neither. `get_task_history` shows them on each
change as `for` and `session`, and leaves out the ones it has none of.
`list_tasks` with `changed_by`, `changed_for` or `changed_in` lists only the
tasks with a change by that name, through that helper or in that session, so
a coordinator lists what each of its helpers changed, closed tasks within
`closed_days` included. A task keeps one `for` at a time; its history keeps
the helper of each change.

### A test run

`comment_on_task` and `close_task` take `test`, the test run the comment or
the close reports:

| Field | Holds |
|---|---|
| `command` | The command that ran, such as `pnpm test`: one line of at most 512 characters. Required |
| `result` | `passed` or `failed`. Required |
| `passed`, `failed` | How many tests passed and failed: whole numbers from 0 to 1,000,000 |
| `commit` | The commit it ran on, 7 to 64 hexadecimal characters |

A comment's run is its `test`, and a close's is the task's `closeTest`, null
when it reported none; a reopen clears `closeTest`. The task page shows each
run under its comment or its close. `get_task_history` records a comment's
run as `test` in its `commented` change, and a close's in its `close`.

`duplicates` names earlier tasks for the same work, and `supersedes` the
tasks this one replaces. `get_task` lists them among `dependencies`, with
those types, and lists the links other tasks hold onto this one among
`dependents`.

### Work that changes the same files

`touches` names the files or other things the work changes: a path, a
folder, a migration number or a table. When a claim or a comment records
`touches`, its answer lists in `overlaps` each other task of the project that
is in progress or blocked, held by someone, whose `touches` meet these. Two
entries meet when they are the same path, or one is a folder holding the
other; a leading `./` and a trailing `/` are ignored. Each overlap has:

| Field | Holds |
|---|---|
| `id`, `title`, `assignee`, `status` | The other task |
| `pr` | Its pull request, from its holder's work details, or null |
| `touches` | Its entries that meet this task's |
| `mergeOrder` | `after` when this task merges after it, `before` when it merges after this task, null while no `merges-after` link says |

An overlap is advice: the claim or comment is never refused because of it.
The holders agree which pull request lands first and record it with
`link_tasks` type `merges-after` ([below](#linking-two-tasks)).

### What a parent holds for its tasks

A comment with `pin: true` is pinned on its task: on an epic, a fact the
epic's tasks need ([concepts](concepts.md#epics)). `unpin` names up to 32
pinned comments of the same task to unpin, such as the facts the new comment
corrects; a comment that is not pinned on the task is refused, and the call
then adds nothing. Pinning and unpinning leave the task's version as a plain
comment does, and its history records them in the comment's `commented`
change as `pinned: true` and `unpinned`, the ids. Every comment `get_task`
returns says whether it is `pinned`, and holds the `test` run it reported, or null.

`get_task` of one task with a parent, `claim_task` and `GET /api/tasks/:id`
answer `parent`:

| Field | Holds |
|---|---|
| `id`, `title`, `type`, `status` | The parent |
| `pinned` | Its 10 newest pinned comments, newest first, each with `id`, `author`, `text` and `createdAt` |
| `pinnedTotal` | How many comments are pinned on it |
| `closedSiblings` | Its 5 most recently closed other children, most recently closed first, each with `id`, `title`, `resolution`, `closedAt`, `closedBy`, `closeReason`, and its proof: `commit`, `pullRequest` and `closeLink`, null when it has none |
| `closedSiblingsTotal` | How many of its other children are closed |

`get_task` of the parent shows every comment, and `list_tasks` with `parent`
and `status: ["closed"]` lists every closed direct child, a page at a time.
Set `closed_days` to restrict the time window. A mix of open and closed
statuses keeps the default seven-day window for closed tasks.

A task links to another task once. A task named in two link arguments of
one `create_task`, `create_tasks` entry or `update_task` is linked once, as
the more specific kind: `depends_on` or `blocks`, then `discovered_from`,
`supersedes`, `duplicates` and `related`. The answer's `warnings` names each
link left out. A task named in both `depends_on` and `blocks` is refused,
since the two tasks would wait on each other.

`warnings` also names each text that cites something its next reader cannot
check: `description` and `acceptance` in `create_task`, each `create_tasks`
entry (as `tasks[2].description`) and `update_task`, `done.evidence` in a
task filed done, and `reason` in `close_task`. Two things are named: a path on one machine, under `/tmp`,
`/private/tmp`, `/var/folders` or a home folder (`/Users/<name>`,
`/home/<name>` or `~/`); and an exact count of tests that passed or failed,
such as `123 passed` or `Tests: 5 failed`. Each warning says what to cite
instead: a path in the repository, a commit or a link, or the command that
runs the tests. The write lands either way.

`external_links` and `add_external_links` are each an array of objects, and
each object has a `url`, an http or https URL of at most 2,048 characters, a
`title`, one line of at most 512 characters, and optionally a `kind`:
`pull-request`, `document` or `other`. `remove_external_links` is an array of
URLs. A task links to at most 32 pages, and to a URL once: a URL is kept as
the URL standard writes it, so `HTTPS://Example.com` and
`https://example.com/` are one URL, and adding a URL the task has gives that
link the new title and kind. `get_task` and `list_tasks` return them as
`externalLinks`, ordered by URL, each with its `url`, `title` and `kind`,
which is null when none was given.

Each Area defines its own **custom fields**, and its tasks carry values
of them. A field has a `key`, which names it in values and filters: a
lowercase letter, then up to 63 lowercase letters, digits, underscores or
hyphens. It has a `name`, one line of at most 128 characters, and a `type`.
A value of each type is:

| Type | Value |
|---|---|
| `text` | Text of 1 to 1,024 characters |
| `number` | A number |
| `date` | A date as `YYYY-MM-DD` |
| `single-choice` | One of the field's `options` |
| `multiple-choice` | A list of the field's `options`, none twice, kept in the field's order |
| `url` | An http or https URL of at most 2,048 characters, kept as the URL standard writes it |
| `yes-no` | `true` or `false` |

A choice field has 1 to 64 options, each one line of at most 128
characters. An Area defines at most 64 fields, retired ones included, and
a key names one field for good: defining a key the Area has used, retired
or not, is refused. A field keeps its key, type and options.

`fields` in `create_task`, `create_tasks` and `update_task` is an object of
values by field key, and in `update_task` `null` takes a value off.
`get_task` and `list_tasks` return a task's values as `fields`. A value that
is not of its field's type is refused with a sentence that names the field and
its type, such as
`invalid arguments: fields.points must be a number: Points is a number field`.
`fields` in `list_tasks` lists only the tasks holding each value, by key; for
a multiple-choice field, the value is one option, which the task's options
include. Filtering by `fields` requires `area` because field definitions belong to an Area.

A retired field takes no new values: a task keeps the value it has, filters
still find it, its history keeps every change, and `update_task` can take it
off with `null`. Retiring a retired field changes nothing.

In `update_task`, `""` releases the task (`assignee`), takes it out of its
parent (`parent`) or clears its defer date (`defer`), and `null` takes off its
`choices`, `card`, `change_class` or `estimate_minutes`.
Both `update_task` and `PATCH /api/tasks/:id` require a holder to set
`in_progress`. Releasing a task in progress sets it to `open` when the
request leaves out `status`. A status on a closed task opens it again.

Pass `promote_to_epic: true` to `update_task` or `promoteToEpic: true` to
`PATCH /api/tasks/:id` to turn an open task, bug, feature or chore into an
epic. Promotion preserves its ID, parent, children, status, claim, links,
evidence and history. Closed tasks, decisions, gates, human requests and
tasks with choices cannot be promoted. Promoting an existing open epic
again makes no change to its type. MCP returns `type: "epic"` and HTTP
returns `task.issueType: "epic"`. HTTP advertises the field in
`GET /api/tasks/capabilities` under `editableFields`.

In `create_tasks`, a parent or a link may name another task of the same
call by its place, counting from zero: `#0` for the first, `#1` for the
second, earlier or later in the call.

A refused call answers with a tool result marked as an error. Its first
line is one sentence the agent can act on:

- `invalid arguments: …` names the argument by its path and what it must be,
  such as `invalid arguments: limit (1–200)` or
  `invalid arguments: tasks[2].depends_on[0] (a task id such as abc-1x2)`.
  An argument the tool does not take is named with the one it most likely
  means, such as `invalid arguments: unknown argument id; this tool takes task`.
- `refused: …` names what is missing and where to find it, such as
  `refused: no accessible Area matches p1. Use an Area ID, key or prefix from list_areas.`,
  or what in the task's state stops the change and what to do instead.
- `conflict: …` says the idempotency key was first used for a different
  change ([retrying a write](#retrying-a-write)).
- `unavailable: …` says the task store did not complete the change.

Its last line names the task the call named, as `Task abc-1x2.`, when the
sentence does not, and then says whether a retry is safe: `Nothing was
written; retrying is safe.`, or, only after `unavailable: …`, `The change may
have been written; read the task before retrying.`

A client whose copy of the tool list is older than an argument sends an
object argument, such as `card`, as text. The tools read it as JSON, and the
answer starts with `staleClient`, a sentence telling the agent to reconnect.

## The rules a write keeps

These are the rules NoticeOS's task tools kept, and the HTTP writes keep them
too.

For writes that accept both Area spellings, changing the spelling for a
retry keeps the same receipt ([retrying a write](#retrying-a-write)).

- **A claim** takes an open task. It is refused when someone else holds the
  task, when the task is closed, and when its status is `blocked`, `deferred`
  or `in_progress` with nobody holding it. On an active claim, a different
  supplied helper (`for`) or `session` conflicts with an existing one,
  including when two helpers share the same sign-in.
- **A close** is refused when someone else holds the task, when an approval it
  waits on is still open, when it has children that are not closed, and when
  the task is a person's decision: an approval, or a task labelled `human`.
  A task it depends on may still be open. A close as `done` keeps the task's
  card as it stood, with the commit hash its reason names, and `get_task`
  returns it as `cardShipped`. A close as `duplicate` links the two tasks as
  `related`.
- **A change** may not replace a task's choices once a person has chosen, or
  its card once it has shipped. Taking the `human` label off a person's
  decision is refused. A task someone is working on goes to someone else only
  from its holder.
- **A link** between two tasks is one: `link_tasks` replaces the kind or the
  direction it has, and asking for the link it has changes nothing. A
  `related`, `duplicates`, `supersedes` or `merges-after` link may name a task in another
  project the sender reaches; every other link stays inside the project. A
  link that would make tasks wait on each other in a loop is refused. A link
  to or from a person's decision changes and goes only when the person
  decides; a new one may be added.
- **An approval** asked again with the same title and description, or the
  same reason, returns the open one, with `created: false`. The same
  description under another title opens another approval. A `description`
  with a line that starts `Reason:` and has text after it is refused: an
  approval imported from Beads asks only what follows that label, and every
  answer reads it so. A `Reason:` line with nothing after it leaves the
  approval asking its whole description. The `pr` must match, including
  when omitted. A supplied URL must name a GitHub pull request. Different
  tasks in the same Area can share one open approval when the normalized
  `pr`, explicit `title` and entire `description` match. Attaching a task
  changes the approval task's version. The proposal and its scope stay
  the same. Each task waits for the same answer.
  `create_task` and each entry of `create_tasks` can open or reuse an
  approval from `approval`: `{ title, description, pr }`, checked as
  `request_human_approval` checks them, or one text whose first line is the
  title. Its answer has the approval and `replayed`, not `created`, and its
  `lint` advises on that approval as `request_human_approval` does, each
  line starting `approval`: `approval.title` or `approval.description` for
  advice on either, and `approval` alone for the object form.
- **Who did it**: the task records the sender's name as its filer, holder,
  closer or the author of a comment, and the `model` argument beside it. The
  server records who wrote a card and when, and a card's kill date is also the
  task's due date.
- **A custom field** needs Area write access for definition or retirement.
  Area read access is enough to list the fields.
- **Lint**: `create_task`, `create_tasks` and `update_task` return `lint`
  when it finds something: in `missing`, what the task's type expects that
  it still lacks, and advice. A bug lacks `## Steps to Reproduce` when its
  description never names it. A bug, task, feature or ordinary epic lacks
  `acceptance` when that field is blank. A [Project](#bounded-projects)
  checks the brief's sections instead. See the
  [rules for writing a task](concepts.md#writing-a-task). Advice names a
  title over 70 characters or holding a command, a file path or a commit
  hash; a description that writes a command inline, or has a fenced block
  with no language tag or a `$` prompt; a description whose first line
  repeats the title; an ask to a person, an approval or a task labelled
  `human`, that names no link, control to press or command; and lettered
  options to pass as `choices`. Nothing is refused for it.

## Filing, claiming and closing in one call

Give each independent outcome a task ID before starting or reporting it.
Search first and reuse a task only if its scope matches. With `create_tasks`,
check each result for an ID and `parent` or a refusal. Link the tasks even
when a single pull request delivers them. Define scope in the title,
description and acceptance criteria. A clarification updates those fields
together.

On HTTP and MCP writes, use comments and notes for context, decisions,
evidence and links to existing work. Use `next` for a resume point within
that scope. Ntasks rejects unchecked Markdown list items, explicit TODO or
FIXME markers and lists under headings such as “Follow-ups” without leading
task IDs in those fields. Explicit scope declarations such as “Scope changed”
followed by a colon must cite the task ID on the same line. Record the
revision on the task first. Quoted and fenced examples are allowed. The check
recognizes ID syntax. Callers must verify the actual tasks and review prose
for unfiled work before handoff or closure.

Each step of a piece of work is one call, and a step taken on many tasks is
one call too.

- **Filing.** `claim: true` on `create_task`, or on an entry of
  `create_tasks`, files the task claimed by the sender: assigned to it and in
  progress. `done` files work already finished closed as done by the sender,
  held by nobody: an object with `evidence`, the reason
  `close_task` takes, and optionally `commit`, `pr` and `link`, as
  `close_task` takes them. A task is filed claimed or done, not both; one
  that opens an approval, waits on an approval still open or is labelled
  `human` is not filed done. Either way
  the task and its claim or close are one write, with one history event.
- **Possible duplicates.** A new task's answer names `possibleDuplicates`
  when it finds some: up to three open tasks in its project whose titles
  share more than half the words of the longer title, most alike first, each
  as `{ id, title, status }`. They are scored over the project's open tasks
  as one board read, which the store serves from memory when nothing was
  written since it last read them; a call's own tasks are not each other's.
- **A batch.** `create_tasks` files each task it can: a task refused gets its
  sentence as its result and the rest are still filed. A task that names a
  refused one with `#n` is refused too, and tasks that name each other in a
  loop are refused, each naming the loop. Tasks are filed in the call's
  order, except that a task is filed after the tasks it names with `#n`.
  A call that cannot file any task, such as one naming a project the sender
  cannot change, is refused whole.
- **Claiming by pull request.** `claim_task` with `pr` and no `task` claims
  the open task whose work details name that pull request, or that links to
  it with an external link of kind `pull-request`, in the project the call
  names or in every project the sender reaches. A GitHub pull request is
  matched as one page whatever tab its URL shows. No such task, or several,
  is refused, naming them.
- **Closing many.** `close_task` with `tasks` closes each with the same
  `reason`, resolution and proof, and `with_children: true` first closes
  every open task under each one named, deepest first, in a project the
  sender may change. One call closes at most 50 tasks in all, counting the
  tasks under them; a call that would close more is refused whole, naming
  how many, before anything is written. Each task closed or
  refused is a result of its own: a task someone else holds is refused alone.
  `unblocked` lists, as `{ id, title }`, each task that waited on the closed
  ones through a `blocks` link and is now ready.
- **Commenting on and reading many.** `comment_on_task` with `tasks` records
  the same comment, and work details, on each; `get_task` with `tasks` reads
  each. A task refused or not found is a result of its own.

A call that names `task` keeps answering as before; `task` and `tasks`
together are refused.

### Filing discovered work

[Findings along the way](agents.md#findings-along-the-way) says which
findings get a task. For work required to finish the current task, set
`parent` to its ID and omit `discovered_from` for that same task. For a separate standalone finding, set
`discovered_from` to the source and include `independent` in `labels`. Use
`related` for other connections and `depends_on` for a task that must wait.

Every successful `create_task` or `create_tasks` result includes the task's
`parent`, or `null` for standalone work. In a full `create_task` reply, read
`task.parent`. If a newly filed open finding has a
`discovered_from` link, no parent and no `independent` label, the call returns
one warning per affected source. Standalone work with no discovery link
does not trigger this warning. Use `move_tasks` to place required findings
under the source or `update_task` with `add_labels: ["independent"]` to mark
separate work.

### Proof of work done

When closing a task as done, supply evidence for every unchecked criterion
except those covered by [independent checks](#independent-checks).
Use `checks` with `close_task` on a single task or the HTTP close route.
Each entry has `criterion`, the current text without the list marker or
checkbox, and `evidence`, the verified result or a link to it. Send them in
the order on the task. Ntasks records this evidence in the same write as
the close. A task with no outstanding criteria needs no checks. A task
created with `done` must have no outstanding criteria.

Before closing delivery work as done, classify every
[open finding that needs a scope decision](#filing-discovered-work). Even
one keeps the source from closing as done through a manual close, acceptance
as done or a verified merge. An automatic epic or Project closure also
waits while such a finding remains open. A standalone finding labelled
`independent` can stay open.

Give the check, observed result and scope of each claim. Distinguish
successful writes from results that met the criterion. Identify samples
and unchecked cases. Ntasks checks the criterion text, order and presence
of evidence. The caller verifies that the evidence supports the claim.
Ntasks attributes this report to the caller. A test with a failed result
or a positive failure count belongs on a progress comment. A close as done
with that test is refused.

The same `checks` format applies to `update_task` and API edits that remove,
reword, replace or tick unchecked criteria. Supply only those affected, in their
previous order. Give the proof, the ID of the replacement task or the
decision that superseded the requirement. The accepted edit records that
evidence in a comment. Adding or reordering criteria needs no checks.
People signed in through the browser can tick and edit items without
independent checks directly. A connected app editing an unchecked criterion supplies
`checks` even when it embeds the web interface.

A close as `done` shows what proves the work: `commit` or `pr`, which start
the task's [delivery](#delivery), or `link`, an http or https URL that shows
work no commit or pull request shows, such as a document. `get_task`
returns the link as `closeLink`. A task, bug, feature or chore closed as
done with none of the three, where the work details its holder recorded
count as they do for delivery, reads `proof: "none"` in `get_task` and
`list_tasks`, and its close answers with a warning that names the proof
`close_task` takes. An ordinary task can still close without proof. A decision, an approval and an
epic close without proof.

### Independent checks

A workspace owner can require a result from a specific service for up to
20 unchecked items on an open task, feature, bug or chore. Use a separate
[service credential](sign-in.md) with write access to the Area. Keep it in
the trusted runner and out of the agent's environment. The credential
grants ordinary write access too. Ntasks authenticates the sender and
matches the result to the task and commit. The service runs the tests and
is responsible for checking the right repository, revision and outcome.

1. In **Settings → Services**, give the runner write access to the Area.
   Open the task, choose **More → Require independent checks**, select the runner
   and tick the items. The task needs unchecked criteria first.
2. Record the full commit (40 or 64 hexadecimal digits) and any pull
   request in the holder's work details, for example with
   `comment_on_task`. Releasing a claim preserves the check target.
3. As the service, read `GET /api/tasks/:id?area=<areaId>` with the service
   bearer token. Read `verificationVersion`, `task.acceptance` and
   `continuation.verification`. Its `required` numbers count criteria from 1.
   Check the recorded `commit` and `pr` against the revision your runner
   actually tested. Reject an unexpected item or target in the runner.
4. Send one `POST /api/tasks/:id/results` per item using the same token,
   without an agent delegation header. Use the current
   `verificationVersion` as `version` and the verification object's `id` as
   `plan`. For example, the runner can report the following result.

```json
{
  "version": 12,
  "plan": "b2262c82-1170-407b-844c-a3ba022865ed",
  "number": 2,
  "commit": "fedcba9876543210fedcba9876543210fedcba98",
  "result": "passed",
  "evidence": "Pricing opened the plans page for a signed-out visitor."
}
```

`result` is `passed` or `failed`. Supply 1 to 512 characters of evidence.
The latest result for each item includes the service name and time.
A new commit makes earlier results outdated. Changing the pull request,
reopening the task or changing the requirement clears current results.
Read again before reporting another item. A stale version or target returns
`409`. Never attach an old observation to a new target.

The owner action uses `POST /api/tasks/:id/verification` with
`version`, `serviceId` (the credential UUID) and `required` (for example
`[1, 2, 3]`). To remove the requirement, send `version` and `required: []`
alone. Both write routes return the new `version` and use that version
for concurrency control. They refuse an idempotency header.

A required item stays in its original position with its original text
until the owner changes the requirement. Neither ticking the box, a merge
nor relaying a person's acceptance can bypass a missing result. To close
as done, use the checked commit and pull request. The close can take them
from the task. Send `checks` for the other outstanding items in order.
Older clients may still send all items. Ntasks checks the service results
in either case. A person can still [accept the task directly](#done-on-a-persons-call).
Waived items remain distinct from service results.

### Done on a person's call

A person can close a task as done on their own call, even when some of its
acceptance is unmet. Each line or list item of `acceptance` is one
criterion, numbered from 1 (`criteriaOf` in
[`packages/domain`](../packages/domain/src/criteria.ts)): a list item without
its marker or task-list box, or any other line that is not blank or a
heading, with an indented line joined to the item it wraps. The person names
the criteria that are met, and the rest are recorded as waived. Only a person
does this, in the web app or through a connected app
([`POST /api/tasks/:id/accept`](#a-persons-decisions)); an agent records an
acceptance the owner gave elsewhere with `reconcile_task` action `accepted`
([above](#recording-an-owner-answer)). An agent using `close_task` supplies evidence for outstanding criteria.
Only a person can waive them.

The task answers the acceptance as `closeAcceptance`, null on any other
task:

| Field | Holds |
|---|---|
| `by` | The person who accepted it |
| `app` | The client id of the connected app they accepted it through; absent in the web app and when relayed |
| `relayed` | `{ by, source, quote }`: the sender that recorded it with `reconcile_task`, where the owner said it and their words; absent when the person accepted it themselves |
| `criteria` | Each criterion as `{ text, met }`, in order, `met: false` for one the person waived |

A task accepted as done has proof, so it reads `proof: null`. Its history
records the acceptance in the close, and a reopen clears it.

## Linking two tasks

Two tasks hold at most one link. `link_tasks` sets it: `task` links to `to`
as `type`, read as `get_task` lists it among the task's `dependencies`, and
among `to`'s `dependents`:

| `type` | `task` … `to` |
|---|---|
| `blocks` | waits on: `task` is not ready until `to` closes |
| `related` | relates to, holding nothing back |
| `discovered-from` | was found from the work of |
| `duplicates` | is the same work as, filed later |
| `supersedes` | replaces |
| `merges-after` | merges after: `task`'s pull request lands only once `to`'s has. Both stay ready |

A link the pair already has, either way round, is replaced in the same write,
so changing `blocks` to `related` is one call. `remove: true` removes the
pair's link, whichever way it points. Asking for a link the pair has, or to
remove one it does not have, changes nothing. A link the other task holds in
another Area is changed from that task's side. `link_tasks` takes no
idempotency key, since asking again changes nothing.

## Moving tasks

`move_tasks` over MCP and `POST /api/tasks/move` over HTTP move tasks
under another parent or into another Area of the same workspace. The move
applies to all named tasks at once. A refusal names the task at fault.
A call moves at most 50 tasks, including children that move with them.

- Use `area` over MCP or `areaId` over HTTP to name the destination Area.
  Use `parent` to name the task they go under. With `parent` alone, they
  move to its Area. A destination Area alone, or `parent: ""`, leaves
  them under no task.
- A task that stays in its Area keeps its id, and its children stay under
  it.
- A task that goes to another Area takes a new id with that Area's
  prefix: the next child id of its new parent, such as `docs-k2m1.3`, or a
  new key, such as `docs-x7q2`. So a task id's prefix still names its
  Area. A task with tasks under it goes to another Area only with
  `with_children: true`, which moves every task under it too, each keeping
  its parent and taking a child id of its parent's new id.
- Everything recorded on a task comes along: its comments, its history, its
  labels, its links to other tasks both ways, its external links, its
  delivery, its holder and work details, and its custom field values. A
  value its new Area does not define, or defines with another type or
  options, stays on the task, and the answer names it in `fieldsKept`.
- An open approval or request to do steps that a task waits on moves with
  it, when every task waiting on it moves too; otherwise it stays, and still
  holds the task back from the other Area.
- A task closed as a duplicate of a moved task names the new id, with a
  change in its own history.
- The task's history records the move as one change whose `id` and
  `projectId` fields show the old and new task ID and Area ID. The changes of
  both Areas show it ([reading changes](#reading-changes-instead-of-reloading)),
  so a client that reads one Area's changes sees the task leave it: the
  change in the Area it left also names the id it had there, in
  `formerId`. A sender who cannot reach the Area it went to sees that
  change by the task's former id, with `formerId` alone in its `changes`.
- The epic a task leaves and the epic it joins close or reopen as when a task
  under them closes or reopens ([epics](concepts.md#epics)).

A task's old id stays its former id. Every MCP tool reads an argument that
names it as the task: `get_task`, `update_task`, `link_tasks`, `close_task`
and the rest, and the answer then holds `formerIds`, each old id the call
named with the task's id now. An HTTP route under `/api/tasks/:id` or
`/api/gates/:id` whose path names a former ID answers for the task as it is
now. An `area` query or `areaId` body field naming the old Area resolves to
the new one. `GET /api/tasks/:id` can also follow a former ID without an
`area` query when the sender can read the destination. A current ID without
an Area returns `404`. The web app opens a moved task at its new address. A former ID never becomes another task's ID. To a
sender without access to the destination, the former ID names no task.

Each workspace keeps its own tasks. File the work again to take it to a
different workspace. A move is refused when the destination Area is disabled,
the named parent belongs to a different Area from the destination, or the
sender can only read the task. With `idempotency_key` over MCP or the
`Idempotency-Key` header over HTTP, a retry answers the first move without moving
again ([retrying a write](#retrying-a-write)), even once the Area no longer
takes tasks or the tasks have moved on; it leaves out a task now in an Area
the sender cannot reach. A retry of another write whose task has moved since
answers with the task where it is now, also over HTTP when it names the old
id in its path and the old Area in its body, as first sent.

## Recording an owner answer

`reconcile_task` records an owner answer, revises open work or maintains a
person's request (a **human request**: an approval, or a task labelled
`human`) with evidence. It never makes a decision itself, and retiring a
request grants no permission. [`owner-answers.ts`](../workers/api/src/owner-answers.ts)
holds its rules. Each call is one write. A revision saves the brief and
criteria together with a comment citing the quote, source and previous
proposal version. Other actions keep the disposition
in the task's metadata as `noticeos_maintenance` with every earlier one in its
`events`. That write also records a comment, any close or hand-back and the comments
and hand-backs of the tasks waiting on an approval.

| `action` | What it does |
|---|---|
| `revise` | Updates an open agent task, feature, bug or chore in response to the owner’s direction. Send the full new `description` and `acceptance`, `quote` and `source`. Include a new unchecked outcome and preserve verified criteria in order. Supply `checks` in the original order for each unchecked criterion removed or replaced, as for `update_task`. The task keeps its holder, status, earlier answers and permissions. Use a separate task for a distinct outcome. |
| `answer` | Records the owner's answer on a task that is not an approval: the `option` the owner chose, if any. It takes off the `human` label and returns the task to agents, unassigned; an agent then closes it with implementation evidence. On an approval it is refused, since it names no decision: send `approved`, `declined` or `owner_performed`. |
| `approved` | On an approval only: the owner approved its request. The approval closes as `done` and records `permission: approved-scope-only`. Each task waiting on it that is labelled `human` without `you-do`, is neither a decision nor an approval, and offers no options goes back to agents: open, unassigned, without the label, with a comment to keep within the approval. Other waiting tasks keep their labels. |
| `declined` | On an approval or a request to do steps only: closes it as `wont-do`, tells each task waiting on it that the action must not happen, or that the steps are not done, and hands back the same waiting tasks as `approved`. |
| `accepted` | On any open task but an approval or a request to do steps, from a sender that acts for a person (a service, which acts for nobody, is refused): the owner accepts it as done on their own call. `met` lists the numbers of the criteria they found met, counting each line or list item of `acceptance` from 1, `[]` when none is; the rest are recorded as waived. The task closes as `done` with the reason `explanation`, or `Accepted as done`, and its `closeAcceptance` names the owner as `by` and the sender in `relayed`, with the quote and the source ([Done on a person's call](#done-on-a-persons-call)). |
| `owner_performed` | On an approval or a request to do steps only: the owner did the action, or the steps, themselves. On an open one it closes it as `done` with the reason `Done by the owner`, tells each task waiting on it that the owner did it and to check the result, and hands back the same waiting tasks as `approved`; on a closed approval it records the report. Either way it records `permission: none`, and the answer reads `option: "done"`: the same answer a person gives with Did it myself in the web app (`POST /api/gates/:id/performed`). A request's steps stay as the person left them: ticks come only from the person. |
| `completed`, `obsolete`, `superseded`, `duplicate` | Retires the request with evidence: `already-handled`, `no-longer-needed` or `duplicate`. A duplicate approval must ask exactly what the one it names asks, and a duplicate request to do steps must have the same context and steps; the tasks waiting on it wait on that one instead. An approval, a request to do steps and a decision are never retired as `completed`. |
| `routine` | Takes the `human` label off a task that needs no person, returning it to agents. |
| `release` | Releases a task whose holder stopped working on it: `holder` names the holder, `assignment` the assignment `get_task` showed (null when it showed none), `inactive: true`, `activity_check` how that was checked, and `progress` what they left. A release without `assignment` is refused, and so is one whose task was claimed again since, even under the same name. A task in progress becomes open; a blocked or deferred one keeps its status. |

Every call names `proposal_version`: the `proposalVersion` that `get_task`
returned, the first 32 hexadecimal characters (128 bits) of the SHA-256 of
the task's `proposal`, so nobody can write two proposals with one version. A
task's proposal is its id, title, description, acceptance, type and options,
and on a request to do steps the text and command of each step, without the
person's marks, so a tick leaves it as it was; an approval's description is
the action it asks for, with its environment, scope and verification. A call whose version is not the task's
current one is refused, so a task edited after the owner saw it cannot borrow
the answer.

An owner answer (`answer`, `approved`, `declined`, `owner_performed` or `accepted`) names the owner's
exact words in `quote`, where they said it in `source`, such as
`claude-code:session/<id>`, a conversation URL or `comment:<id>`, and on a
task with choices the `option` they chose; it leaves `option` out when they
chose none, and on an approval. Nothing reads the quote: a quote such as
`maybe?` or `Approve web-g1` is recorded as given. `explanation` and
`evidence` are required for maintenance. A revision uses the owner’s exact
words and source as evidence for the changed scope. It grants no permission.

On a closed approval, `list_tasks` and `get_task` can include `reviewReason`
when an older retirement conflicts with a `wont-do` resolution. Read the
original reply and linked work. A refusal, a replacement and a completed
action can all have that older resolution. The hint changes no record.
Only a flagged approval accepts a historical correction. Send `obsolete`,
`superseded` or `declined` with `explanation` and `evidence`. A refusal
also requires `quote` and `source`. The write records the previous close,
keeps the original close time and leaves related work untouched. It grants
no permission and sends no pull request notification.

An answer's record keeps the fields NoticeOS reads, with NoticeOS's meaning:
`response`, the quote; `question`, what the proposal asked (an approval's
request, a decision's question, else the task's title); `scope`, what the
answer covers (an approval's request, the chosen option's label, else the
quote); `source`; `by`, who recorded it; `verification`; and on an approval
`outcome`, `approved`, `performedBy` for an owner-performed action, and
`disputed` once disputed.

An answer is recorded as relayed by the sender (`verification:
agent-recorded`), whoever it is: an agent, a service, or a person calling the
MCP endpoint. A pick it records names as the chooser the person the sender
acts for, or the sender when it acts for nobody, as a service does. The owner
can dispute a relayed approval ([below](#a-persons-decisions)): the approval
opens again, the tasks waiting on it are told to stop, and an answer from the
disputed source cannot approve it again. A relayed acceptance is disputed the
same way: the task opens again, and an answer from the disputed source cannot
close it again.

A request to do steps takes no `answer` or `approved`: the owner's report
that they did the steps is `owner_performed`.

On an approval the action names the owner's decision, so a relayed answer
grants permission only when the sender names it `approved`. `answer` is
refused on an approval and writes nothing, so an answer such as "wait for
the scheduled backup" cannot be recorded as an approval by mistake: the
approval stays open until the owner approves or declines it.

A closed approval with an existing answer takes only `owner_performed`, and that
only while the approval it follows is in force and covers the approval's
request as it stands; any other answer recorded there would replace the
owner's. A person's own approval in the web app is final: no dispute
withdraws it, including after an agent relays on the closed approval that
the owner did the action. Once the gate is opened again, its next answer is
the one it stands on, and a relayed one can be disputed.

An approval, relayed or direct, permits exactly the request of the proposal
version it answered: its action, environment, scope and verification. It
grants nothing beyond that request, and nothing to any other approval: a task
that waits on several approvals stays held until each is approved. The
permission lasts while the gate stays closed as `done` with `permission:
approved-scope-only` in its record. A dispute withdraws it: the record's
`permission` becomes `none`, the gate opens again, and the tasks waiting on it
are told to stop. The owner's report that they did the action
(`owner_performed`) records `permission: none`: it permits no agent to do the
action.

A refused owner answer names the argument at fault first, such as
`refused: proposal_version: The proposal changed after the owner saw it; show it again.`,
and ends as every refusal does, with `Nothing was written; retrying is safe.`

`get_task` and the HTTP task reads return the task's latest recorded answer
as `answer`, or null:

| Field of `answer` | Holds |
|---|---|
| `option` | The option chosen: a letter on a task with choices, or null when the answer chose none. On an approval, `approve` for an approval, `decline` for a refusal, and `done` for the owner's report that they did the action themselves, which permits no agent to do it. On a request to do steps, `done` for the owner's report that they did them and `decline` for a refusal. It names the latest answer, not a standing permission: a disputed approval keeps `approve` and has `disputedBy` set. Whether the approved action may proceed is shown by the gate, as above |
| `quote` | The owner's words, or null when a person answered in the web app without words: a pick with no note, or an approval with no reason |
| `source` | Where the owner said it, as the relaying sender named it; null for an answer made in the web app |
| `recordedBy` | The person who answered in the web app or through a connected app, or the agent or service that relayed the answer |
| `relayed` | `false` for a person's own answer, in the web app or through a connected app, `true` for any other |
| `app` | The client id of the [connected app](sign-in.md#connected-apps) the person answered through, or null |
| `proposalVersion` | The proposal version it answered |
| `at` | When it was recorded |
| `disputedBy` | The person who disputed it, or null |

### An approval that gates a pull request

An approval opened with `pr` gates that GitHub pull request: an approval to
merge a pull request that waits for the owner, such as one that changes the
database. The approval keeps it as its link of kind `pull-request`, every
task read answers it as `pullRequest` (null on any other task), and it is
part of what the person approves. It stays as the approval was asked for:
`update_task` refuses to remove, replace or relabel that link, and another
pull request takes a new approval. The agent leaves the pull request's
auto-merge off.

Each answer to such an approval acts on the pull request through the
workspace's [GitHub App](github.md), right after the answer is recorded:

| Answer | On the pull request |
|---|---|
| A person's Approve in the web app or a connected app (`POST /api/gates/:id/resolve`) | Turns on its auto-merge, or merges it at once when GitHub can merge it already, then posts one comment |
| An approval an agent relays (`reconcile_task` `approved`) | Posts one comment; turns on no auto-merge, since the owner can dispute it |
| A decline on an open approval (`reconcile_task` `declined`) | Posts one comment and leaves auto-merge off |
| The person's report that they did it themselves (Did it myself, or `reconcile_task` `owner_performed`) | Posts one comment; turns on no auto-merge |
| A dispute of a relayed approval | Posts one comment |

The comment names the answer, the person who gave it, the agent that
relayed it, and the approval with a link to it, each name and title as plain
text that links and mentions nothing, so an agent that watches the
pull request learns the answer without anyone passing it on. Auto-merge uses
squash when the repository allows it, then a merge commit, then rebase; on a
branch with a merge queue the pull request joins the queue.

What GitHub did is recorded on the approval as one comment by
`service:GitHub`: auto-merge turned on or the pull request merged, the
comment posted, or why GitHub refused. When GitHub refuses because the app
lacks a permission, the comment names it and gives the two links that grant
it: the app's permissions page and the installation's page, where the
account accepts them. The answer stands whatever GitHub does. An approval
with no pull request asks nothing of GitHub, and so does one in a workspace
without the app, or on an account the app is not installed on; the comment
on the approval says which.

Ntasks keeps the answer until GitHub confirms it. When GitHub does not
answer, or the store stops before it does, the store tries again after 1, 5,
15 and 60 minutes, then every hour, for a day from the answer. After a first
attempt GitHub did not confirm, a comment by `service:GitHub` says that
Ntasks tries again, and another records what the last attempt came to. Only
the original attempt can ask GitHub to merge or enable auto-merge, for
the exact commit it just read. Retries check the result and look for an
existing comment before posting. If the original attempt stopped before a
merge request, check the pull request and merge it on GitHub if appropriate. A newer answer to the same approval takes the place of one
GitHub has not confirmed.

## Agent statistics

`get_agent_stats` and `GET /api/tasks/agent-stats` count the work of agents
by the model each named, in the shape NoticeOS's Agents page reads
([`agent-stats.ts`](../workers/api/src/agent-stats.ts)): the tasks in
progress and blocked now, those closed since the start of the day 56 days
ago, and the changes among them that merged or went live. A task counts for
the model its closer named, and otherwise for the model of the agent that
claimed it; a model nobody named, or a name Ntasks does not recognize, counts
as `Other`. Approvals and epics are left out.

Nothing ranks one model against another or gives one an award. Closes, how
fast work closes and runs of days are counts an agent can raise by splitting
or rushing work, so the rows are in name order, with `Other` last. A change
that shipped counts as the [wins feed](#wins) counts it: once for each pull
request, at the time it merged, or went live where no merge was recorded.

| Field of `stats` | Holds |
|---|---|
| `workers` | One row for each model with work this week, in hand, or shipped this week, in name order: `inHand`, `blocked`, closes on each of the last 7 days (`days`), this week's (`week`) and the week before's (`lastWeek`), the median hours from claim to close (`medianHours`), and the changes shipped in the last 7 days with one of its tasks (`shipped`) |
| `velocity` | Closes in each of the last eight weeks, from Monday, by the three models that closed the most (`counts`), and of those the closes of tasks created the same day, in UTC (`sameDay`) |
| `shipped`, `shippedLastWeek` | The changes shipped in the last 7 days and the 7 before. A change with tasks of two models counts once here and once in each model's row |
| `race` | The last 7 days, as `from` and `to`; its `players` is always empty |
| `trophies` | Always empty |
| `week`, `lastWeek`, `inHand`, `blocked`, `medianHours` | The same as each row's, for every model together |

`shipped`, `shippedLastWeek` and each row's `shipped` are null when no task
read has merged or gone live, because Ntasks then holds no record of merges
to count. `race` and `trophies` stay in the answer for clients made before
they were [emptied](#an-array-that-answers-empty).

The answer holds counts, model names and times: no task's text, id or metadata.

## Wins

`GET /api/tasks/wins` supplies Recent activity
([`wins.ts`](../workers/api/src/wins.ts)): what a workspace got done that
matters over seven days, day by day. A win is one of these:

- **Shipped**: a change that reached merged or live ([delivery](#delivery)),
  at the time it merged, or went live where no merge was recorded. A pull
  request is one win however many tasks closed with it; a change with none
  counts by its commit.
- **Decided**: a person's answer to a task's choices, at the time they
  answered, whether or not the task has closed since.
- **Finished**: a Project's backing task or another epic closed as done,
  with how many of its direct children closed as done.

The separate `results` list contains up to eight ordinary tasks per day
closed as done by agents or services with a recorded artifact link or
a passing test. Each entry has the task, actor, close summary and available
proof. Shipped changes, decisions, approvals and epics stay out of this
list. These results leave the win totals and daily counts unchanged.

Approvals closed as done are counted in `totals.approved` and not listed. A
close as won't do, duplicate, can't reproduce, already handled or no longer
needed is never a win, and nothing counts tasks closed. A change that merges
more than 28 days after its task closed is not found.

Each day runs from midnight to midnight in `timeZone`, an IANA time zone
such as `America/Los_Angeles`, or in UTC when the request names none; the web
app sends the person's own. Without `before`, the seven days are today and
the six before it. `before`, a day as `YYYY-MM-DD`, reads the seven days
before it, back to 56 days ago; `earlier` in each answer is the `before` that
reads the seven days before those, and null at the oldest.

| Field | Holds |
|---|---|
| `readAt`, `from`, `to` | When it was read, and the first instant and the instant after the last that it covers: midnights in `timeZone` |
| `timeZone` | The time zone the days are cut in |
| `earlier` | The `before` for the seven days before these, or null |
| `projects` | How many projects were read |
| `shippedBefore` | Whether any change in these projects shipped before `from`. When none did, merges may not have been recorded yet |
| `totals` | `shipped`, `decided`, `finished` and `approved` over the seven days |
| `days` | Each day, oldest first: `day` and its `shipped`, `decided` and `finished` |
| `wins` | Every win, newest first. Each has `kind` (`shipped`, `decided` or `finished`), `at` and `projectId`. A shipped win has `stage` (`merged` or `live`), `pullRequest`, `commit` (null when it has a pull request) and `tasks`, each `{ id, title }`; a decided one `id`, `title`, `option`, `label` and `by`, the person who answered; a finished one `id`, `title` and `done`, plus `projectAreaKey` when the completed root is a registered Project |

## Burn-down

`GET /api/tasks/burndown` supplies the Recent activity chart of open
tasks ([`burndown.ts`](../workers/api/src/burndown.ts), with the rule in
[`@ntasks/domain`](../packages/domain/src/burndown.ts)): for each day of the
last eight weeks, today included, the tasks created, closed as done and
closed any other way that day, and the tasks still open at its end. It
covers one project, or every project the sender reaches.

A task is open from when it was created until it closes. A task records only
its latest close, so a task reopened counts as open from its creation until
it closes again, and only that close counts; a task created and closed on a
day and reopened is no longer counted as closed that day. A task moved to
another Area keeps the times it was created and closed, so it counts in the
Area it is in now on every day, and never in the Area it left.

An approval or a request to do steps that is part of a task
([Part of its task](concepts.md#part-of-its-task)) is left out, so the pair
counts once, as the task. Today's links decide which requests are part of a
task, on every day of the chart.

Each day also counts the tasks created and closed that same day, which were
never open at a day's end. A day's open count is the day before's, plus the
tasks created that day and not closed by its end (`created` less
`closedSameDay`), less the tasks closed that day that were created earlier
(`done` and `closedNotDone` less `closedSameDay`). A day that ends before the
projects' first record holds null in every count, never zero: the first
record is the earliest of the projects' creation, a task's creation, or any
close before the eight weeks. Each day runs from midnight to midnight in
`timeZone`, as in [wins](#wins).

| Field | Holds |
|---|---|
| `readAt`, `from`, `to` | When it was read, the first day's midnight and tomorrow's midnight in `timeZone` |
| `timeZone` | The time zone the days are cut in |
| `projects` | How many projects were read |
| `recordedFrom` | The first day with a record, or null when no day has one |
| `days` | Each of the 56 days, oldest first: `day`, `open` (at the day's end; for today, now), `created`, `done`, `closedNotDone` (won't do, duplicate, can't reproduce, already handled or no longer needed), `closedSameDay` (of `created`, the tasks closed by the day's end in any way) and `doneSameDay` (of `done`, the tasks created that day), each null on a day not recorded |

## Delivery

A task's **delivery** says where its change is, so a closed task shows
whether its work still waits for a push, a merge or a deploy. It has four stages:

| Stage | Means |
|---|---|
| `committed` | The task closed as `done` with a commit that is only on the machine that made it. The web app shows **Not pushed**. |
| `built` | The task closed as `done` with a commit or a pull request, or its commit was pushed since: the change exists where others can reach it. |
| `merged` | The change is merged. |
| `live` | A deploy shipped the change. |

A close as `done` with `commit` (7 to 64 hexadecimal characters) or `pr` (the
pull request's URL) over MCP, or `commit` or `pullRequest` over HTTP, starts
the task at `built`; either is refused with any other resolution. A close
that also says `pushed: false` starts it at `committed`, for a commit that is
not pushed yet. It needs a commit and takes no pull request, and it leaves out
a pull request the work details name. When GitHub already reported that commit
on a default branch, the task starts at `merged` or `live` all the same. One the
close leaves out comes from the work details its holder recorded (`commit`,
when it is a commit's hexadecimal name, and `pr`), which the close clears. A
close as done with neither leaves the task with no delivery, and a reopen
clears it; the task's history keeps each delivery and each move.

Only work that ships code waits for a merge, so two closes start no
delivery:

- A decision or an approval ships no code. Its close records no delivery,
  and a pull request it names becomes its `link` when it names none. The same
  holds for one filed as done with `create_task`.
- A close that names `link`, and neither `commit` nor `pr`, shows its work by
  that link, so the work details' commit and pull request start no delivery
  either.

A **signal** moves tasks on: `report_delivery` over MCP, or
`POST /api/delivery` over HTTP, which takes the same fields. It names a
`repository` (`owner/name`), a `stage` (`built`, `merged` or `live`), and pull
requests, commits or tasks, at most 100 of each. A pull request is its URL, or its
number in the repository, which names
`https://github.com/<repository>/pull/<number>`; a GitHub pull request's URL
is kept as that page whatever tab it shows. The signal moves each closed task
whose pull request, commit or merge commit matches one it names, in the
Areas of the workspace the sender may change, to its stage:

- Two commits match when one starts with the other.
- A task never moves back, so a repeated signal moves nothing.
- A `built` signal says that commits are pushed, and moves the tasks at
  `committed`. One that names exactly one pull request records it on each
  task it matches at `committed` or `built` that has none, so the merge of
  that pull request then moves the task.
- A `merged` signal that names exactly one commit records it as the task's
  merge commit, which a later `live` signal matches.
- A `merged` signal that names a merge commit also completes a task already
  at `merged` without one, such as a task an agent reported merged by its
  pull request alone before GitHub's own event came: the task takes that
  merge commit, the signal's repository when it has none, and the earlier of
  the two merge times, so its deploy can then move it to `live`.
- A push to GitHub that lands several pull requests at once records its
  newest commit on each task it moves. A `merged` signal that names a task's
  pull request and another commit of that push then puts that commit in its
  place, as the pull request's own merge commit, also on a task at `live`.
- A `live` signal that names the newest commit of a push from GitHub also
  matches the push's other commits, which the same deploy shipped.
- A signal records its `repository`, in lowercase, on each task it moves
  that has none yet, so the task store's check of GitHub can read the deploy
  of a task closed with only a commit ([From GitHub](#from-github)).
- An Area's `deploys` setting says whether its changes go live through a
  deployment. The default is `false`. Its owner edits **Changes go live by a
  deploy** under **Settings → Areas** or sends `PATCH /api/areas`. For an
  Area without deployments, a `live` signal moves tasks to `merged`,
  their final stage.
- A repository says whether a merge there is the change going live
  (`mergesLive`, `false` when Ntasks first sees it), for a repository with
  no deploy in an Area whose other repositories deploy. A `merged` or
  `live` signal moves a task whose change reached such a repository to
  `live`, whatever its Area's `deploys` says. A task's change reached the
  `repository` its delivery records, or else the repository its GitHub pull
  request is in. Ntasks lists a repository once a task whose change reached
  it moves to `merged` or `live`. Its owner sets it in Settings, GitHub, under **Merges
  go live**, or with `PATCH /api/tasks/repositories`, which, turned on, also
  moves that repository's tasks at `merged` to `live`, at the time they
  merged.
- A signal may also name closed tasks by id (`tasks` over HTTP and MCP), for
  a change that no pull request or commit signal reaches Ntasks for, such as
  a deploy by hand, an app-store release, or a commit that a rebase renamed
  before its push. Each moves to
  the signal's stage by the same rules, and a signal that names only tasks
  needs no `repository`. A `built` signal that names tasks and exactly one
  commit records that commit on those at `committed`. The web app sends one from a closed task at
  Built, or at Merged in an Area that deploys. Its action reads **Mark as live**
  in Areas that deploy and **Mark as merged** in other Areas.

The answer lists each task moved, as `{ id, stage }`; a task in a project
the sender may only read is left as it is. `get_task` returns a task's
delivery as `delivery`, with its `stage`, `commit`, `pullRequest`,
`mergeCommit`, `repository`, `builtAt` (when the task closed, or when a commit that was not pushed then was), `mergedAt` and `liveAt`, and leaves it out when the
task has none; `list_tasks` returns it on each task that has one.
`list_tasks` with `stage` lists the closed tasks at that stage, whenever they
closed unless `closed_days` is given. With `stage`, or with a `status` that
includes `closed`, its answer carries `stages`: how many of the tasks it lists
are `committed`, `built`, `merged` and `live`.

A repository's automation sends the signals in one of two ways: a
[GitHub App or webhook](#from-github), which needs no workflow, or a
workflow that calls `POST /api/delivery` with a
[service credential](sign-in.md) granted the project for writing. This
GitHub Actions workflow sends `merged` when a pull request merges and `live`
when the deploy job finishes; `NTASKS_URL` and `NTASKS_TOKEN` are the
repository's secrets, and `deploy` stands for the repository's own deploy
job:

```yaml
name: Delivery
on:
  pull_request:
    types: [closed]
  push:
    branches: [main]
jobs:
  merged:
    if: github.event.pull_request.merged
    runs-on: ubuntu-latest
    steps:
      - run: |
          curl --fail -X POST "$NTASKS_URL/api/delivery" \
            -H "Authorization: Bearer $NTASKS_TOKEN" -H 'content-type: application/json' \
            -d '{"repository":"${{ github.repository }}","stage":"merged",
                 "pullRequests":["${{ github.event.pull_request.number }}"],
                 "commits":["${{ github.event.pull_request.merge_commit_sha }}"]}'
        env:
          NTASKS_URL: ${{ secrets.NTASKS_URL }}
          NTASKS_TOKEN: ${{ secrets.NTASKS_TOKEN }}
  deploy:
    if: github.event_name == 'push'
    runs-on: ubuntu-latest
    steps:
      - run: echo "The repository's own deploy steps go here."
  live:
    needs: deploy
    runs-on: ubuntu-latest
    steps:
      - run: |
          curl --fail -X POST "$NTASKS_URL/api/delivery" \
            -H "Authorization: Bearer $NTASKS_TOKEN" -H 'content-type: application/json' \
            -d '{"repository":"${{ github.repository }}","stage":"live","commits":["${{ github.sha }}"]}'
        env:
          NTASKS_URL: ${{ secrets.NTASKS_URL }}
          NTASKS_TOKEN: ${{ secrets.NTASKS_TOKEN }}
```

The merge commit the first job sends is the commit the push to `main`
carries, so the `live` signal matches the tasks the merge moved. Ntasks's own
repository sends no signals, since no deployment of it exists.

### From GitHub

GitHub can send the signals itself, so a task moves to `merged` and `live`
when its pull request merges and its deploy passes, whether or not the agent
that did the work is still running. The workspace's owner connects GitHub
once, on the web app's Settings page, under GitHub:

1. Press **Connect GitHub**.
2. On GitHub, press **Create GitHub App**. GitHub makes a GitHub App for the
   workspace and sends the browser back to Ntasks, which keeps the app's
   webhook secret and private key, and opens the app's install page for the
   person's own GitHub account.
3. Press **Install**, with **All repositories** chosen.

Each organization takes one more install: in Settings, press **Install on
an organization**, pick the organization, and press **Install**. No secret
is copied, no webhook is added by hand, and no name is typed.

The app reads checks, deployments and the repository's metadata, writes
pull requests and contents, which reading pushed commits, turning on a pull
request's auto-merge, merging it and commenting on it take
([an approval that gates a pull request](#an-approval-that-gates-a-pull-request)),
and receives the `pull_request`, `push`, `check_run` and
`deployment_status` events of every repository it is installed on, at
`POST /api/github/<workspace id>`. Each becomes a signal for every project
of the workspace:

| GitHub event | Signal |
|---|---|
| `push` to another branch | `built`, naming each commit pushed and each task id on a `Refs:` line of the commits new to the repository, which moves the tasks at `committed`. A task found by that line alone moves only when its work named this branch, since another commit may name it too, and then records the commit that names it: a rebase renamed its own. One that deletes the branch, or pushes a tag, moves nothing |
| `pull_request`, opened, reopened or pushed to, from a branch of the same repository into its default branch | `built`, naming the pull request and its newest commit |
| `pull_request`, closed and merged into the repository's default branch | `merged`, naming the pull request and its merge commit. When the pull request has several commits, the receiver first reads them through the app, up to the 250 GitHub lists, and sends `built` with them and the pull request: a task closed with only one of them records the pull request, and the merge then moves it. If GitHub does not answer that read, the merge moves the tasks that name the pull request, and sending the delivery again from GitHub moves the others |
| `push` to the repository's default branch | `merged`, naming each commit pushed (GitHub lists up to 2,048) and each task id on a `Refs:` line of their messages (`taskIds`), which moves a task at `committed` by the same rule as above, with the push's newest commit as each task's merge commit until its own pull request names another; the deploy check on that newest commit then moves the tasks of the whole push. A push longer than one signal takes is sent as several, of up to 100 commits and 100 tasks each. The task store keeps the pushed commits for 28 days: a task closed as done with one of them and no pull request after the push moves to `merged` at its close, as the push would have moved it, and the store's check of GitHub then reads that newest commit's deploy. |
| `check_run`, completed with `success` on the default branch, when it is a deploy | `live`, naming the commit the check ran on, once every other deploy check on that commit passed too ([below](#more-than-one-deploy-on-a-commit)). A commit the merge queue landed counts too: GitHub names its check suite for the queue's branch, `gh-readonly-queue/<default branch>/…`, and a build there counts only for tasks merged before it started, since one that started earlier was a preview |
| `deployment_status` with `success`, when it is a deploy | `live`, naming the deployed commit |

A **deploy** is a check run whose name starts with `Workers Builds:` or
`Cloudflare Pages`, the checks Cloudflare's builds report; a deployment to
the production environment, which GitHub marks as `production_environment`
or which is named `production`; or a name typed by hand
([below](#set-up-by-hand)). The first time a deploy is seen, Settings lists
its name under **Deploys**, with a box that switches it off; a deploy
switched off moves no task.

A deploy also turns on **Changes go live by a deploy** for the projects of
the tasks it names, so their tasks go live without anyone ticking it. It does
so once for each project: an owner who turns the setting off again in
Settings, Areas keeps it off.

A merge GitHub made before the task closed sends its event too early to move
the task, and a deploy can ship a task that no delivery names, so the
workspace's task store also asks GitHub itself, as the app:

- about 5 seconds after a task closes as done with a pull request;
- about 5 seconds after a delivery from GitHub moves a task;
- when an owner installs the app, for the tasks already waiting for a merge,
  such as the ones closed before GitHub was connected.

Each check first reads the pull requests of the newest tasks waiting for a
merge in repositories an installation reaches, and moves each one merged into
its repository's default branch to `merged`, with its merge commit. The
tasks waiting for a merge are the closed tasks at `built`, the tasks in
progress whose work names a pull request, which a merge closes as its event
would ([below](#work-still-in-progress-when-its-pull-request-merges)), and
the tasks at `merged` with no merge commit that merged or closed in the last
day, in projects whose changes go live by a deploy, which the merge GitHub
reports completes with its merge commit. An
installation on all of its account's repositories reaches every one; for an
installation on selected repositories, the check lists them first, up to 200,
and reads only pull requests in the ones listed.

Then it looks for the deploys of the tasks at `merged` that merged in the last
day, in projects whose changes go live by a deploy, newest merge first. Such a
task moves to `live` when either of these is true:

- A later merge in its repository is `live`, and GitHub's comparison of the
  two commits shows the task's merge commit in that merge's history. This is
  the case when several pull requests merge within a minute and the host
  builds only the last. The task goes live at the time the later merge did.
- A deploy check on the task's merge commit, or on the newest commit of the
  push that brought it, passed on the default branch or the merge queue's
  branch, started at or after the merge, and no other deploy check on that
  commit is still running or failed. This is the case when GitHub delivers the deploy before the merge event, or the task
  closed after its deploy. The task goes live at the time the check
  completed. A deploy check that started before the merge was a preview, and
  so is one on any other branch, as for a delivery: neither moves anything.
  GitHub deletes the merge queue's branch once its commit lands, and its
  answer for that commit's checks then names no branch for the suite: such a
  suite counts as the merge queue's.

A check makes at most 45 requests to GitHub, within the free plan's 50
requests to other servers: two for each installation it reads through, and
up to two more to list one's selected repositories; one for each pull
request; and one or two for each merged task. Merged tasks keep two
requests each, up to half of what is left after the installations, so open
pull requests cannot take every request. So a check reads up to about 40
pull requests and merged tasks, and the next check reads the rest. When
GitHub fails to answer a merged task's read, with no answer, a server error
or a rate limit, the check runs again 1 minute later, then after 5 and 15
minutes, then every 60 minutes, until GitHub answers every read or no merged
task waits on a deploy, which a task stops doing a day after its merge. It
signs in to GitHub with the app's private key.

- A delivery is read only when its `X-Hub-Signature-256` header is the
  HMAC-SHA-256 of its body under the app's webhook secret, or the secret
  saved by hand, compared in constant time. Without the header the answer
  is `401` with `signature_required`. With a signature that does not match,
  for a workspace with no app and no secret or one that does not exist, it
  is `401` with `bad_signature`, the same answer in each case.
- Anyone can install a GitHub App made public, which an app must be to be
  installed on an organization as well as an account. So the app's events
  are read only from an installation that an owner of the workspace made:
  GitHub's `installation` event names the GitHub account that made it, and
  Ntasks records the installation when that account is one an owner signs in
  with. Made by anyone else, it answers `403` with `not_an_owner`, and every
  event from an installation not recorded answers `403` with
  `unknown_installation`. An installation removed or suspended in GitHub is
  forgotten.
- A signed delivery answers `200` with `{ moved }`, as `POST /api/delivery`
  does, and a merge also with `closed` when it closed a task in progress and
  `kept` when it left one in progress, each only when it lists a task
  ([below](#work-still-in-progress-when-its-pull-request-merges)).
  When its event moves nothing, such as GitHub's `ping`, an
  installation, a pull request closed without merging, a check that is not a
  deploy, a deploy whose commit's other deploy check has not passed, or
  another event, the answer also holds `ignored`, a sentence
  saying why. GitHub shows each answer under the app's, or the webhook's,
  Recent Deliveries.
- Each move and each close is recorded in the task's history under
  `service:GitHub`.
- A task never moves back, and a task a merge closed is no longer in
  progress, so a delivery sent again, by GitHub or with Redeliver, moves and
  closes nothing twice.
- A pull request's URL names its repository, so a merge moves only the tasks
  of that pull request, whichever repository sends it.
- A deploy moves the tasks whose commit or merge commit is the commit it ran
  on, or landed in the same push when that is the push's newest commit. The
  task store's next check moves the earlier merges that deploy
  shipped ([above](#from-github)). A deploy that moves no task, such as one
  of a pull request that no task names, leaves the merges before it at
  `merged` until a later deploy in the same day moves a task.
- A delivery is at most 1 MB, sent as `application/json` or as GitHub's form
  (`application/x-www-form-urlencoded`).
- The app's webhook secret and private key are kept in D1, encrypted under a
  key derived from `AUTH_SECRET`. After `AUTH_SECRET` changes they no longer
  decrypt and every delivery is refused, until the owner presses
  **Disconnect**, deletes the old app on its GitHub page and connects again.

#### More than one deploy on a commit

A commit can carry more than one deploy check, such as one for an app's
Worker and one for its website's Worker. Its tasks move to `live` once every
deploy check on it passed: for each deploy name on the default branch or the
merge queue's branch, the latest run completed with `success`, or with
`skipped` or `neutral`, which deploy nothing.

- While another deploy check on the commit runs, a passing one's delivery
  answers `200` with `ignored` and moves nothing. The other check's own
  delivery moves the tasks once it passes. When it completes as `skipped` or
  `neutral` instead, its delivery moves nothing itself, and the task store's
  check reads the commit again a few seconds later.
- Once a deploy check on the commit failed, its tasks stay at `merged` until
  that check passes on a rerun, which **Re-run** on the check in GitHub
  starts, or a later merge's deploy ships them ([above](#from-github)).
- The receiver reads the commit's checks through the app's installation that
  sent the delivery, with two requests to GitHub. When GitHub does not
  answer, or answers without every check, the delivery answers `503` with
  `unavailable` and moves nothing, and the task store's check reads the
  commit again a few seconds later.
- A webhook set up by hand reads them through the app's installation on the
  repository's account. Without one, or when it does not reach the
  repository, Ntasks cannot read a commit's other checks, and each deploy
  check counts on its own.

#### Work still in progress when its pull request merges

A merge into the repository's default branch also closes the work it
finishes when the agent that did it has stopped. Each task in progress whose
work in hand names the pull request
(`pr` on `claim_task` or `comment_on_task`) closes as done before the merge
moves anything:

- Its proof is the pull request and the merge commit, and the same delivery
  then moves it to `merged`.
- It is closed by `service:GitHub`, not by its holder, with a reason that
  names the pull request and the merge commit. A comment keeps what the
  holder's work in hand recorded, such as its branch and next step, since a
  close clears it.
- A task stays in progress with unchecked acceptance criteria. The merge
  and commit are recorded in a comment for the agent to verify.
- A task also stays in progress when it is an epic, a person's request, labelled
  `keep-open`, waiting on an approval or a request to do steps that is still
  open, has open tasks under it, or has open findings that still need a
  [scope decision](#filing-discovered-work). Label a task `keep-open` when its pull
  request covers only part of it; its holder then closes it.
- Closing the last open child can also close its Project or epic in the
  same write. [Epics](concepts.md#epics) describes the conditions.
- Only GitHub's own word closes a task: a delivery Ntasks checked came from
  GitHub, or the task store's check, which asks GitHub as the app
  ([above](#from-github)). It closes a task whose merge event GitHub never
  delivered, such as one sent during an outage or before the app was
  installed, with the same proof, comment and exceptions. A merge sent to
  `POST /api/delivery` or with `report_delivery` closes nothing.

The answer lists the tasks the merge closed as `closed`, and each task it
left in progress as `kept`, with `why`. Each list is left out when it is
empty, so an answer can hold either one, both or neither. A merge that GitHub
reports with no merge commit closes nothing, and lists each such task under
`kept`.

#### Set up by hand

Where an app cannot be installed, a webhook added by hand sends the same
events. The owner sets it up in Settings, under GitHub, **Set up by hand**,
or with `POST /api/access/github` ([Sign-in](sign-in.md#routes)):

- **Payload URL**: the address to enter in GitHub.
- **Secret**: 32 to 255 letters, digits and punctuation, with no spaces.
  Make a secret fills in a new random one to copy into GitHub. Ntasks keeps
  it encrypted under a key derived from `AUTH_SECRET`, and never shows it
  again. After `AUTH_SECRET` changes, the saved secret no longer decrypts,
  every delivery is refused, and the owner saves the secret again.
- **Deploy checks**: names that count as a deploy besides the ones detected,
  such as a check run named `deploy` or an environment named `live`. At
  most 20.

Then, in GitHub:

1. Open the new webhook page. For every repository of an organization, an
   organization owner opens
   `https://github.com/organizations/<organization>/settings/hooks/new`.
   For one repository, its admin opens
   `https://github.com/<owner>/<repository>/settings/hooks/new`. A personal
   account has no webhook of its own, so each of its repositories gets one,
   all with the same Payload URL and secret.
2. Set **Payload URL** to the one Settings shows, **Content type** to
   `application/json`, and **Secret** to the saved secret.
3. Under **Which events would you like to trigger this webhook?**, choose
   **Let me select individual events**, and tick **Pull requests**,
   **Pushes**, **Check runs** and **Deployment statuses**.
4. Leave **Active** ticked and press **Add webhook**.

GitHub then sends a `ping`; under Recent Deliveries its answer says
`GitHub reaches Ntasks`. An answer of `401` means the secret in GitHub and
the one saved in Settings differ.

## Retrying a write

A write that would repeat its effect takes an idempotency key, a string of 8
to 128 letters, digits, dots, underscores, colons or hyphens: the optional
`idempotency_key` argument of `reconcile_task`, `create_task`,
`create_tasks`, `claim_task`, `update_task`, `comment_on_task`, `close_task`,
`define_field` and `retire_field`, and the optional `Idempotency-Key` header
of an HTTP write, a person's decisions included. A retry with the same key and the
same arguments answers what the first call answered, with the tasks as they
stand now, and changes nothing. MCP marks the answer with `replayed: true`.
HTTP marks it with the `Idempotent-Replayed: true` response header. The same key with other
arguments, for another task or in another project is refused. A key is kept
for seven days, for each sender and each tool. A call that finds nothing to
change, such as a title set to the title the task has, still keeps its key,
so a retry of it answers again rather than writing that title over a newer
one.

An MCP write sent without `idempotency_key` is keyed by the SHA-256 of its
workspace, its sender, the tool and its arguments with their keys sorted,
`detail` left out. Without a key, an identical call repeats the first answer
only while every task that answer wrote is unchanged since; a create also
stops repeating after 24 hours. So a call interrupted and sent again writes
once, and claiming, releasing and claiming a task again claims it twice. A
comment leaves its task unchanged, so the same comment sent again with
nothing changed between is answered with the first one. `create_tasks`
repeats its whole answer or none of it: when one task it filed has changed,
the call files every task again; a task it refused is tried again. A call
that names `tasks` keeps a record for each task: under its key and the task,
or without a key, under the key the same call naming that task alone would
have, so each task it closed or commented on answers once, as that call would.
A key of the caller's own is also held to the whole call: sent again with
other arguments, such as other tasks, it is refused before any task is
written.

`link_tasks`, `request_human_approval` and `request_human_action` take no
key, because asking again changes nothing.

A write that another write beats to the same task reads the task again,
checks the rules again and tries again, up to three times. After that it
answers `unavailable: …`, or `503` over HTTP, and has changed nothing.

## Versions

The HTTP API has a version: a whole number that goes up by one each time a
route, a query parameter, a body field, a field of an answer or a value a
field can hold is added, or an array of an answer is emptied
([below](#an-array-that-answers-empty)).

Each version is one file in
[`workers/api/api-versions/`](../workers/api/api-versions/), and the version
is the number of files there. A file is named with the UTC time it was
written, then what its version adds, such as
`2026-11-10T0137Z-stalled-tasks.json`. In name order, the order GitHub lists
them in, the files are versions 1, 2, 3 and on. Each file's `added` says what
its version added, and the rest records the fields it added
([below](#the-recorded-contract)).

| Where | What it holds |
|---|---|
| The `x-ntasks-api-version` header | The version, on every answer under `/api`: a route's answer, a refusal, a `401` and a `404` alike |
| `GET /api/version` | `{ version, oldest }`: the version, and `oldest`, the earliest version a client may be made for. It answers `GET` and `HEAD` before sign-in, so a client can check it before it sends a person to sign in. |

The API only adds. A route, a query parameter, a body field and a field of an
answer that one version has, every later version keeps, with the same name,
meaning and type: none is renamed, removed or given another type, and a field
that was never `null` or left out does not become so. A client made for
version N therefore works with every Ntasks that answers version N or later,
and `oldest` stays 1.

A client made for version N compares it with the version an answer names:

- **Lower than N**: the Ntasks is older than the client. The client shows the
  person that this Ntasks must be updated to version N, instead of failing on
  a field it does not answer yet.
- **N or higher, with `oldest` at most N**: the client works.
- **`oldest` higher than N**: the Ntasks no longer answers something the
  client uses, and the client must be updated.

A client can also use a route or a field only when the version shows it is
there, so one client works with older deployments too. A client treats a
value it does not know, such as a status added later, as it treats any value
it has no special case for.

The MCP tools keep their own contract ([above](#the-mcp-endpoint)); the version
counts the HTTP routes.

### The version a client asks for

A client made for an addition asks for the version main has once that
addition has merged, or a later one: the number of files in `api-versions/`
then. Main only gains files, so every Ntasks built from main that answers
that version or a later one was built after the addition merged, and has it.

A file's place in name order can be lower than the first version that had
it. Two additions open at the same time both merge, and when the one written
first merges second, its file sorts before the other's: its place is one
lower than the version main had when it merged, and the other's place moves
up by one. The rule above never names a version too low.

### A change that would break a client

Removing or renaming a route, a parameter or a field, or giving one another
type, breaks every client made for an earlier version. It is the owner's
decision, never a refactor. Where it can, such a change is made as an
addition: the new field beside the old one, which keeps its answer. A
removal raises the version, and raises `oldest` to that version, so a client
made for an earlier one finds out that it is too old.

### An array that answers empty

A product change can stop filling an array, such as the awards agent
statistics no longer give. The array stays in the answer, empty, with the
fields its entries had, so a client made for an earlier version still reads
it. The version file of that change lists it under `emptied`, by route and
path, and the [recorded contract](#the-recorded-contract) test then fails
when an answer gives it an entry. An array that answers empty is no
removal: `oldest` stays where it is.

### The recorded contract

Each file in `api-versions/` records the fields its version added to each
route's answer, and the type of each. A field several answers hold, such as
a task, is recorded once, as a shape. Together the files are the record.
[`http-contract.test.ts`](../workers/api/test/api/http-contract.test.ts)
signs in as a person, sends every route the record names through the Worker,
and compares the answers with the record, so it fails when an answer:

- leaves out a recorded field, or gives it a type the record does not allow;
- holds a field the record lacks. The failure names the line that records it;
- gives an entry to an array a version emptied.

A recorded field is never edited or removed, and the test refuses a field
recorded twice. One field was corrected after it was recorded: version 1
recorded a pick's `choice.note` as always a string, but a pick made without
a note has always answered no `note`. Version 1's file now records it as
`absent|string`, which is what version 1 always answered.

### Adding a version

A change that adds to the HTTP API adds one file to `api-versions/`, and
changes no other file's record and no number:

1. Name the file with the current UTC time and what it adds, such as
   `2026-11-12T0930Z-task-due-dates.json`. This prints the time:

   ```bash
   date -u +%Y-%m-%dT%H%MZ
   ```

2. Write `added`, one line saying what the version adds, and record each
   field it adds, with the line the test's failure prints:

   ```json
   {
     "added": "`stalled` on a task, `POST /api/tasks/:id/release`, and `release` among a person's `operations` in `GET /api/tasks/capabilities`",
     "shapes": { "task": { "stalled": "boolean" } },
     "routes": { "POST /api/tasks/:id/release": { "task": "@task" } }
   }
   ```

The Worker counts the files, so the version goes up by one when the change
merges, whichever other additions merge before or after it. Two changes
that each add a version touch no line in common and merge in either order;
[`api-versions.ts`](../workers/api/test/node/api-versions.ts) merges two such
changes in both orders to show it.

The Worker's bundler cannot list a folder, so
[`scripts/api-versions.ts`](../workers/api/scripts/api-versions.ts) writes
the files' names, in order, to `workers/api/src/api-versions.generated.json`,
which git ignores. `pnpm install` runs it, and so do the Worker's build,
`pnpm dev`, its deploy, its typecheck and its tests.

The record covers every HTTP route this page and
[Sign-in](sign-in.md#routes) list, except three. The OAuth routes under
`/api/auth` follow the OAuth standards. The routes under `/api/restore` take
only rows made with the store's own migrations, so their bodies follow the
store's tables rather than the API's version. `GET
/api/access/github/app/created` answers a browser that GitHub sends back
with a redirect, not JSON.

## The HTTP routes

JSON responses use `cache-control: no-store` and the
[`x-ntasks-api-version` header](#versions). Area icons have separate cache
rules. Each route acts in the workspace the request reaches
([above](#workspaces)). A person or agent who reaches several names it in
the `x-ntasks-workspace` header.

Use the `areaId` from `GET /api/areas` as the value of `area` in a scoped
read query or `areaId` in a task, field or decision write body. These
requests also accept their former names, `project` in the query and
`projectId` in the body. If you give both names for a scope, their values
must be identical. The legacy task response field `project` still holds
the Area key. History and change events keep `projectId` for the Area ID.

### Reads

A read refuses a query parameter it does not take, or one given twice, so a
misspelt filter fails instead of being ignored.

| Route | Parameters | Answer |
|---|---|---|
| `GET /api/home` | none | A workspace summary of the requests, Areas and recent agent work the caller can see ([Home](#home)). |
| `GET /api/tasks/projects` | none | `{ projects }`: each `projectId`, `logicalKey`, `displayName`, `prefix`, `deploys`, `disabled`, `websiteUrl`, `icon`: the address of the light icon read from its website, such as `/api/tasks/projects/<projectId>/icon?v=20261110120000000`, or null when it has none, and `darkIcon`: the address of the icon it declares for a dark colour scheme, such as `/api/tasks/projects/<projectId>/icon?scheme=dark&v=20261110120000000`, or null |
| `GET /api/tasks/repositories` | none | `{ repositories }`: each repository whose changes moved a task, by name, as `{ repository, mergesLive }`, with `repository` as owner/name in lowercase ([delivery](#delivery)). It needs `workspace:manage`. |
| `GET /api/tasks/projects/:projectId/icon` | Optionally `scheme` and `v`, as `icon` and `darkIcon` give them | Legacy route with the same response and cache rules as `GET /api/areas/:areaId/icon`. |
| `GET /api/areas` | none | `{ areas }` lists the Areas the sender can reach. Each has `areaId`, `key`, `name`, `prefix`, `deploys`, `disabled`, `websiteUrl`, `iconUrl` and `darkIconUrl`. |
| `GET /api/areas/:areaId/icon` | Optionally `scheme` (`light` by default or `dark`) and `v`, as `iconUrl` and `darkIconUrl` give them | The icon bytes with the detected image type. A current versioned icon URL can be cached privately for a year. Other values of `v` use `no-cache`. Returns `404` when the Area has no icon for that scheme. |
| `GET /api/areas/:areaId/repositories` | none | `{ repositories }`: each repository a task of the Area reached when it moved to `merged` or `live` ([delivery](#delivery)), by name, as `{ repository }`, owner/name in lowercase. An Area with none answers an empty list. A connected app reads it to match an Area to its code. |
| `GET /api/tasks/capabilities` | none | Reports `areas: true` when the Area routes are available. `taskTemplates: true` advertises `GET /api/task-templates`. `areaSearch: true` enables an Area filter on search. `acceptanceChecks: true` advertises [criterion evidence](#proof-of-work-done). `unpushedWork: true` says `GET /api/tasks` takes the stage `committed`. `projectTaskVisibility: true` enables the Project child filter `includeClosed`. For a scoped writer, `writableAreas` lists the Area keys where the caller can write. What the web app may offer: for a sender who holds `tasks:write` and may change an Area, `writable: true`, the write `operations` (`create`, `update`, `comment`, `close`, `move`, `deliver`, a signal that names tasks by id, and for a person who holds `tasks:decide`, in the web app or through a connected app, also `respond`, `dismiss`, `resolve`, `performed`, `choose`, `dispute`, `step`, `accept`, `release`, `pause` and `reviewLater`) and the `editableFields` an update may change; for any other sender, `writable: false` and none. `decisionImpact: true` advertises the decision impact read. |
| `GET /api/tasks` | `area`, optionally `status` (comma-separated), `closedDays`, `field.<key>` and `externalLinks=none` | A board: the Area's tasks in those statuses and those closed in the last 7 days, the open epics with how many of their children are closed, `closedSince`, and `lastSeq`, the latest change the board reflects. `closedDays` (1 to 56) reaches further back and is taken only with `status=closed`. Each `field.<key>` parameter, such as `field.severity=high`, keeps only the tasks holding that value of the custom field, as `fields` in `list_tasks` does; a number field reads the parameter as a number, and a yes-no field reads `true` or `false`. `externalLinks=none` leaves the tasks' external links unread: each task's `externalLinks` is empty, apart from an open approval's pull-request links, which its `proposalVersion` is made of, and `GET /api/tasks/:id` reads them; the web app's board sends it, with `stage` and `activity` too. Each task carries `proposalVersion` while it waits on a person, and null otherwise. |
| `GET /api/tasks` with `label` | `area` and `label` (one label), optionally `limit` (1 to 200, default 100) and `after` | Every task in the Area carrying the label, in every status and closed at any time, ordered by id, with `label` and `next`. `next` is the last task's id when more remain, and null on the last page; ask again with `after` set to it. `status`, `closedDays`, `field.<key>` and `externalLinks` are refused with `label`, and `limit` and `after` without it. |
| `GET /api/tasks` with `stage` | `area` and `stage`, a comma-separated list of `committed`, `built`, `merged` and `live`; optionally `status=closed` and `closedDays` | The board's answer, holding the Area's closed tasks at those stages, whenever they closed unless `closedDays` is given ([delivery](#delivery)) |
| `GET /api/tasks` with `activity` | `area` and `activity`, a comma-separated list of `active`, `quiet` and `stalled`; optionally `status` naming `in_progress` and `field.<key>` | The board's answer, holding the Area's tasks in progress in those groups of [activity](#work-in-hand), and `activities`, which counts the tasks in progress in each group. A board read with `status` naming `in_progress` answers `activities` too. `stage` is refused with `activity`. |
| `GET /api/tasks/search` | `q`, 1 to 512 characters. Give `area` an Area ID to narrow matches before paging. Optionally give `limit` (1 to 200, default 100) | `{ readAt, closedSince, total, tasks }`: the tasks in the selected Area or all accessible Areas that hold every word of `q`, among the open ones and those closed in the last 7 days, [best match first](#searching-tasks), as `list_tasks` searches with `query`. When `q` is a task id whose prefix names an Area the sender can reach, that task comes first, closed at any time. Each task carries `project`, its Area's key; `total` counts every match, and `tasks` holds the first `limit`. |
| `GET /api/tasks/:id` | `area`. Omit it only when following a former task ID whose destination the sender can read. | The task, its comments, its `proposal` and its `proposalVersion`, as `get_task` returns them ([recording an owner answer](#recording-an-owner-answer)), and `parent`: what its parent holds for it, or null when it has none ([above](#what-a-parent-holds-for-its-tasks)), and `planning`: the Project and Goal inherited from the current root. With neither link, an open, in-progress or blocked root epic gives `planning.rootEpic` with its `id` and `title` and null `project` and `goal`. Otherwise `planning` is null. When the task has completed children, `closedChildren` contains their first page. |
| `GET /api/tasks/:id/closed-children` | `area`, optionally `after` | The first 8 completed direct children in `items`, then up to 25 per page, newest first by closure time and descending ID. Pass `nextCursor` as `after` for older entries. A null cursor ends the list. |
| `GET /api/tasks/:id/decision-impact` | `area` (Area ID), optionally `after`, `limit` (1 to 200, default 6) and `answered=true` | `{ tasks: [{ id, title, ready }], next }` for work directly waiting on a decision through a blocking link. Before the answer, `ready` applies the same rule as the board with that decision treated as closed. With `answered=true`, it reports current readiness and the [review result](#decision-reviews) for the answer. `next` is the id to send as `after` on the next page, or null on the last page. |
| `GET /api/tasks/:id/history` | `area`, optionally `limit` (1 to 200, default 100) | `{ changes }`, newest first |
| `GET /api/changes` | optionally `after` (default 0), `limit` (1 to 200, default 100) and `area` | `{ events, lastSeq }` |
| `GET /api/task-templates` | none | `{ templates }`: the [templates](agents.md#task-templates) that start a task, each as `{ name, areas, task }`. `areas` holds the keys of the Areas the template is for, or null when it is for every Area; one for some Areas names those the sender can reach, and is left out when it reaches none. `task` holds the `type`, `title`, `labels`, `description`, `acceptance` and `fields` the file gives, named as `POST /api/tasks` takes them, so a client fills in a new task with them and lets its author change them first. |
| `GET /api/fields` | `area` | `{ project, fields }`: the Area's key and its custom fields, as `list_fields` lists them |
| `GET /api/tasks/agent-stats` | optionally `area` | `{ readAt, projects, broken, stats }`, as `get_agent_stats` answers ([agent statistics](#agent-statistics)): for the Area or for every Area the sender can reach |
| `GET /api/tasks/wins` | optionally `area`, `before` and `timeZone` | The wins of seven days ([wins](#wins)): for the Area or for every Area the sender can reach |
| `GET /api/tasks/burndown` | optionally `area` and `timeZone` | The open, created and closed tasks of each day of the last eight weeks ([burn-down](#burn-down)): for the Area or for every Area the sender can reach |

### Writes

Each write takes one JSON object of at most 32 KB, sent as
`application/json`, with no key twice, and no query. A browser may send one
only from the Worker's own origin, or from a
[connected app](sign-in.md#calls-from-the-apps-page)'s page with the app's
bearer token. Each runs the same write as the MCP tool
that does the same thing, so it keeps [the same rules](#the-rules-a-write-keeps).

| Route | Body | Answer |
|---|---|---|
| `POST /api/tasks` | `areaId`, `title`, and optionally `description`, `type`, `priority`, `labels`, `parent`, `acceptance`, `notes`, `design`, `estimateMinutes`, `dueAt`, `externalLinks`, `fields`, `metadata`, `card` and `changeClass` | `{ id, project }`: the new task's ID and its Area's key |
| `PATCH /api/tasks/:id` | `areaId` and at least one of `status`, `promoteToEpic`, `priority`, `title`, `description`, `assignee`, `parent`, `defer`, `acceptance`, `notes`, `design`, `estimateMinutes`, `dueAt`, `addLabels`, `removeLabels`, `addExternalLinks`, `removeExternalLinks`, `fields`, `card` and `changeClass`, with `checks` for acceptance edits where needed and optionally `expectedVersion` ([below](#editing-from-an-older-copy)); or `areaId` and `claim: true` to take the task, optionally with `for` and `work`, an object of the work details `claim_task` takes; or `areaId` and one or both of `addLinks` and `removeLinks`, with no other field, to link the task to other tasks ([below](#links-between-tasks)) | `{ task }`, the task as changed |
| `POST /api/tasks/:id/comments` | `areaId`, `text`, optionally `pin: true` and `unpin`, the ids of pinned comments of the task to unpin | `{ comment }` |
| `POST /api/tasks/:id/close` | `areaId`, `reason`, and optionally `resolution`, `duplicateOf`, `commit`, `pushed`, `pullRequest`, `link` and `checks` | `{ task }`, the task as closed |
| `POST /api/tasks/move` | `tasks`, 1 to 50 task ids, and `areaId`, `parent` or both, and optionally `withChildren` ([moving tasks](#moving-tasks)) | `{ tasks, moved }`: each task named, after the move, and each task whose id changed, old id to new; `fieldsKept` as `move_tasks` answers it, and `epics`, each `{ id, status }`, when the move closed or reopened epics |
| `POST /api/delivery` | `stage`, at least one of `pullRequests`, `commits` and `tasks`, and `repository` with `pullRequests` or `commits` | `{ moved }`: each task the signal moved, as `{ id, stage }` ([delivery](#delivery)) |
| `POST /api/github/:workspaceId` | A delivery from the workspace's GitHub App or webhook, signed with its secret instead of signed in, as GitHub sends it | `{ moved }`, `closed` and `kept` when a merge closed or kept work in progress, and `ignored` when it moves nothing ([from GitHub](#from-github)) |
| `POST /api/fields` | `areaId`, `key`, `name`, `type`, and `options` for a choice field | `{ field }`, the field defined |
| `POST /api/fields/:key/retire` | `areaId` | `{ field }`, the field as retired |
| `POST /api/areas` | `name` and optionally `key`, each one line of 1 to 128 characters, and `prefix`, 1 to 32 lowercase letters or digits. The key defaults to the prefix. | `201` with `{ area }` as `GET /api/areas` lists it. The prefix starts every task ID in the new Area. Only a workspace owner can create an Area. |
| `PATCH /api/areas` | `areaId` and one or more of `name`, `deploys`, `disabled` and `websiteUrl`. The name is one line of 1 to 128 characters. The flags are booleans. Send `null` or an empty string to clear the website. | Returns `{ area }` with the updated settings. Only a workspace owner can make these changes, also available under **Settings → Areas**. A rename keeps the key and prefix. Existing tasks stay readable and changeable when an Area stops accepting new tasks. A website update also reads its icons ([below](#a-projects-website-and-icon)). |
| `POST /api/tasks/projects` | Same body as `POST /api/areas` | Legacy `201` with `{ project: { projectId, logicalKey, displayName, prefix } }`. Only a workspace owner can create an Area. |
| `PATCH /api/tasks/repositories` | `repository`, owner/name, and `mergesLive`, `true` or `false` | `{ repository, moved }`: the repository as `GET /api/tasks/repositories` lists it, and each task at `merged` whose change reached it that turning it on moved to `live`, as `{ id, stage }`. It needs `workspace:manage`. A repository whose changes moved no task is refused with `404` and `field` `repository`. |
| `PATCH /api/tasks/projects` | `projectId` and one or more of `displayName`, `deploys`, `disabled` and `websiteUrl` | Legacy `{ project }` as `GET /api/tasks/projects` lists it. The same update rules apply as on `PATCH /api/areas`, with `displayName` as the name field. |

A refused Area creation names the body field at fault in `field`.
An invalid name, prefix or key returns `400` with `invalid_request`.
A prefix or key matching either the prefix or the key of an existing Area
in the workspace returns `409` with
`area_exists`, or `project_exists` on the legacy route. A prefix may be
reused in another workspace. If an Area already has this exact name, prefix
and key, a request with `Idempotency-Key` returns it with status `201`
and `replayed: true`. A disabled Area refuses new tasks with `409`.
A website address without a scheme uses HTTPS. An invalid website or
name in an Area update returns `400` with the field at fault.

`PATCH /api/tasks/:id` also accepts `areaId` and `next` on their own
when capabilities lists the `next` operation. Set `next.queued` to true
to add the task or false to remove it. Adding accepts `next.note`, a
Markdown comment, and requires `next.reopen: true` for a closed task.
Reopening clears the former assignee and defer date. The queue change,
comment and reopen commit together. Adding also accepts `next.until`, a
date `YYYY-MM-DD` or an ISO time with its offset after now, when the
place ends, and `next.source`, one line of up to 200 characters naming the
plan that sets it. Removing accepts `next.source` too. A change that names
a source is refused with `409` and `field: "source"` when the task's place
in Next was set by a person, by adding the label, or by another source; a
change that names none replaces or ends any place. The task's `nextPlace`
is `{ until, source, by, at }` while its place has an end or a source, and
null otherwise. When `until` passes, the task store takes the task out of
Next, as [Next](concepts.md#next) describes.

A new task's `metadata` holds where it came from, under the keys NoticeOS
used for that: `noticeos_source`, `noticeos_asset`, `noticeos_kind`,
`noticeos_rule`, `noticeos_key`, `noticeos_panel_asset`,
`noticeos_panel_date`, `noticeos_panel_version` and
`noticeos_task_map_asset`. In a change, `""` releases the task, takes it out
of its parent or clears its defer date, and `null` takes off its card, change
class, estimate or due date.

`dueAt` is a date, `YYYY-MM-DD`, or an ISO time with its offset, and the task
answers it as `dueAt` in UTC. Writing a card with a kill date also sets the
task's `dueAt` to that date, so one body gives either a card with a kill date
or a `dueAt`, not both. After that each changes on its own: a later change
can set or clear `dueAt` and leave the card as it is, and taking the card off
leaves `dueAt`, so the two dates can differ until a card with a kill date is
written again.

`externalLinks` and `addExternalLinks` are each an array of objects, and each
object has a `url`, a `title` and optionally a `kind`, with the limits that
[`external_links`](#the-mcp-endpoint) has over MCP. `removeExternalLinks` is
an array of URLs.

#### Links between tasks

`addLinks` is an array of objects, each a `taskId` and a `type`: `blocks`
(the task waits on that task), `related`, `discovered-from`, `duplicates`,
`supersedes` or `merges-after`, as `link_tasks` takes them.
`removeLinks` is an array of task ids. Each array holds 1 to 32 entries,
each task once, and none is the task itself. Each entry runs the write
`link_tasks` runs, so the same rules hold: two tasks hold one link, so a
new type replaces the one the pair had; a `blocks` link that would make two
tasks wait on each other is refused; only `related`, `duplicates`,
`supersedes` and `merges-after` may name a task in another Area. A link
to or from a person's decision changes only when the person decides.
Removals run first, then additions, in the order sent. A link a rule
refuses answers `409`, a malformed body `400`, and a `blocks` link to a task
outside the Area `404`; in each case the links before it stay in place.
Each is safe to send again, so the route keeps no retry record for them.

`fields` is an object of custom field values by key, as `fields` is over MCP,
and in a change `null` takes a value off. The task answers its values as
`fields`.

A task answers its [delivery](#delivery) as `delivery`, null when it has
none, the pull request an approval gates as `pullRequest`
([above](#an-approval-that-gates-a-pull-request)), null on any other task,
the link its close named as `closeLink`, a person's acceptance as
`closeAcceptance` ([above](#done-on-a-persons-call)), and `proof`: `"none"` for
work closed as done without proof ([above](#proof-of-work-done)), and null
otherwise.

A task answers its holder's work in hand as `for`, `work`,
`lastActivityAt`, `stalled` and `activity`, as `get_task` does.

A task answers who filed it as `filedBy` and the model they named as
`filedModel`; each is null on a task imported without them.

### Decision reviews

On the first page after an answer, HTTP and MCP include `review`
when the current answer has a review in this Area. It is `null` until
someone reviews the answer. A completed review has the same fields as
`resolve_maintenance_review`, including who recorded the result, when and
why. The `taskId` links to the follow-up only while it belongs to this Area.
A follow-up means someone filed work. Open that task to check its progress.

### Home

`GET /api/home` reads the enabled Areas the caller can access. It returns
up to three requests in `asks`, up to twelve Area summaries in `areas` and
up to three recent agent actions in `outcomes`. `moreAsks` means the queue
contains another request. Each ask names its Area, its Project and `filedBy`
when known, and whether this caller can answer it. `canManageAreas` indicates
whether the caller can create the first Area. `hasTasks` indicates whether
the Areas included in `areas` contain any task. A decision can include
its recorded recommendation and a preview of the tasks its answer would
release. An approval includes `pullRequest` when approval enables auto-merge.
A request for approval or steps can also include `otherBlocker`, one other
open task that holds up the same work in that Area. Its absence does
not establish that the work is ready. A request the caller set aside for
later is left out until it comes back, before the three are picked and
`moreAsks` is counted ([Review later](#review-later)).

An Area summary can carry a Goal and its latest measurement, a Project and
its task and phase counts, or work in progress outside a Project. Each
outcome identifies the agent, action and underlying task. A task closed
without marking it done includes its `resolution` and the agent's reason.
For completed work, the response includes the recorded `deliveryStage`
and a pull request, commit URL or proof link when those are available. If a card shows a Project or a
standalone task, the only Goal it can show is that work's assigned Goal.
The summary uses the same task, Goal and delivery records as the detail pages.

### Area overview

`GET /api/areas/:areaId/overview` returns `areaId`, `goals`, `nextCursor`,
`loose`, `lastSeq` and `updatedAt`. Each Goal group contains `goal` and
`roots`. A page of roots has `items` and `nextCursor`. Its items
carry their ID, title, type, status, resolution and a Project summary when
the root is a bounded Project. The initial page includes up to four roots
per Goal. Active Projects come first. The loose preview includes up to
12 active Projects and, when those fit, up to four more roots. The
`moreProjects` flag indicates when the next item is another active Project.
Project previews include a description excerpt and up to two phases.
The initial response also includes up to three recent Area events in
`changes`.

Use `cursor` to page through the Goal groups. To page through the roots
assigned to one Goal, set `goalId` to its ID and pass that group's cursor.
Use `goalId=loose` to page through loose roots. `limit` is at most 100 for
Goals and 200 for roots, with 12 as the default. `lastSeq` is the latest
task event recorded in the Area. `updatedAt` is the latest Goal update
there, or null when the Area has no Goals.

`PATCH /api/areas/:areaId/overview` takes `taskId` and `goalId`. Set `goalId`
to null to clear the root's placement. The answer has `taskId`, `goalId`,
`version` and `replayed`. A root and its Goal must be in the same Area.
Subtasks inherit their root's placement. Work moved under a different root
inherits that root's Goal. A cross-Area root move clears its old placement.

Agents use `get_area_overview` with `area` and optionally `goal`, `cursor`
and `limit`. `set_goal_placement` takes `area`, `task` and `goal`. Set
`goal` to null to clear the placement.

### Bounded Projects

The first Project page includes `lastSeq`, the task feed position just
before the read. Pass it to the changes route to refresh an open Project.

For a designated Project, the board includes `epics[].projectProgress`
with the same recursive counts as the Project page. The epic's `closed` and
`total` still count direct children.

A Project belongs to an Area and uses a root epic as its record. Its ID is
the epic's task ID. The Area's read and write permissions apply.

- `GET /api/areas/:areaId/projects` returns `{ projects, nextCursor }`.
  Each Project includes `id`, `areaId`, `title`, `status` and `progress`.
- `GET /api/areas/:areaId/projects/:projectId` returns `children` and
  `nextCursor`. The children are immediate tasks under the root or the
  descendant named by `parent`. Each includes `id`, `title`, `type`,
  `status`, `resolution`, `ready`, `awaitingHuman`, `assignee`, `hasChildren`
  and `progress`. Phase progress follows the same rule as Project progress.
  Other children have `progress: null`. Open children come first in ID order.
  Closed children follow in descending order of `closedAt`, with descending
  ID as the tiebreaker. The response can include the closer,
  blocked state and whether a decision is needed. Use `includeClosed=false`
  to hide completed leaves while keeping phases. The default includes all.
- Both reads take `limit` from 1 to 200, with 50 as the default.
  Pass the returned `nextCursor` as `cursor` to continue with the same
  parent. Treat the cursor as opaque. When a page ends with a completed
  child, the cursor keeps its closure time and ID even if the task later
  reopens. A null cursor means the last page.
- The first page without `parent` or `cursor` also returns `project`,
  with its `description` and overall `progress`. Its `goal` contains `id`
  and `title` with its `criterion` when linked to a Goal, or null. This page includes up to 12
  pending human requests as `decisions`, each with `id` and `title`,
  and their full `decisionCount`. A request can include a `question`,
  its `kind` and the title of a task it `blocks`.
  `changes` shows up to 20 recent events recorded in the current Area,
  each with `seq`, `taskId`, `title`, `actor`, `action`, `at` and `choice`.
  `choice` holds the recorded option, label and person, or null.
- `POST /api/areas/:areaId/projects` takes `{ epicId }` to adopt a root epic,
  or `{ title, description }` to create a root epic and Project together.
  The answer is `201` with `{ project }`. Use `Idempotency-Key` to retry a
  creation safely.

Progress has `done`, `total` and `retired`, and may include `inProgress`,
`waiting`, `blocked` and `parked`, each left out when it is zero. It counts
delivery tasks at every depth, including completions outside the board
window. `total` includes completed and outstanding delivery tasks, but not
parked ones: `parked` counts the tasks with status `deferred`, which no other
count includes. `retired` counts delivery tasks closed with a resolution
other than done. `waiting` counts the tasks waiting for a person, by the rule
that puts a task in Waiting for you; a task waiting for a person is not also
counted as `blocked`, even when work above it is held.

Agents use `list_bounded_projects`, `get_bounded_project` and
`create_bounded_project` with `area` as an ID, key or prefix. The list
takes `cursor` and `limit`. `get_bounded_project` takes the Project's ID
as `project` and the same optional `parent`, `cursor` and `limit` as the
HTTP Project page. Its `include_closed` argument corresponds to `includeClosed`.
Pass the returned `nextCursor` as `cursor` with the
same `parent` to read more. Creation takes `epic` alone to adopt an existing
epic, or `title` and `description` for a new Project. Set `include_project`
on `get_task` to read `projectSummary` for a root epic.

The [Project template](agents.md#task-templates) uses three level-two
Markdown headings in order, `## Purpose`, `## Scope` and `## Execution`.
Keep decisions and approved references in the brief. File individual
deliverables as child tasks. If the combined work needs a separate check,
file a child task that depends on the relevant work and close it with evidence.

On MCP, `create_bounded_project` (including promotion) and the initial
`get_bounded_project` response that includes `project` return
`lint.missing`. It lists missing, empty or out-of-order sections.
The format check looks for the headings and at least one letter or
number in each section outside fenced examples and comment blocks.
An empty array reports a format match. It says nothing about accuracy
or readability. Continuation pages omit
the check. On a Project edit, `update_task` reports gaps in its usual
advice. Read the Project back for an explicit result. This advice does
not block writes or change how a Project closes.

For example, a request to create a Project can use this body.

```json
{
  "title": "Launch saved meals",
  "description": "## Purpose\nCooks retype every ingredient each time they make the same meal. They should be able to reopen it in one step.\n\n## Scope\nThe first release covers private meals on the web. Sharing is outside this release.\n\n## Execution\nUse the existing meal editor. A returning cook sees the same ingredients and portions after signing in again."
}
```

A separate check that a saved meal survives a new session belongs on a
child task. The Project's [closure rules](concepts.md#goals-projects-and-phases)
follow the status of its work.

Older clients can still send `acceptance` when creating a Project. The
Project page returns that text as part of the brief. Where present, the
legacy progress field `needsVerification` is false.

### Dropped tasks a task relies on

A task is **dropped** when it closes as `wont-do` or `no-longer-needed`. A
task that is not closed relies on the tasks it links to, apart from one it
replaces (`supersedes`), and on the tasks that wait on it or relate to it.
Every task read answers `reliesOnDropped`: each task it relies on that was
dropped after the task last changed, with its `id`, `title` and
`resolution`, ordered by id. `list_tasks` names it only on a task that has
one. Ntasks works it out at the time of the read, from the links the read
already returns, and leaves out a task the reader cannot reach. Any change
to the task, such as an edit, a claim or a removed link, empties the list,
and so does reopening the dropped task.

A task that names another only in its text relies on it too. When a close
drops a task, or Ntasks closes an epic as no longer needed because every task
under it was dropped, the same write links the dropped task as `related` to
each open task, in any project, whose description, acceptance, notes or
design names its id or one of its former ids as a whole id (not inside a
longer word or a child's id, such as `web-a1.2` for `web-a1`), that it has
no link with yet, and that the same write does not change, since any change
empties the list anyway: at most 20, the most recently changed first. An
epic that write itself edits, such as by removing its `keep-open` label,
takes no such links. The link is the dropped task's own, recorded in
its history with the close, so the tasks that name it are unchanged and list
it in `reliesOnDropped`. Finding them reads one index entry and one row for
each task not closed: about 1,200 rows on a workspace of 1,000 open tasks.

### A project's website and icon

When an owner saves an Area's website, the Worker reads the website's icons
before it answers, and keeps them in the task store, so no page reads the
website again: a light icon, and a dark one when the website declares one. It
reads the page's head for `<link rel="apple-touch-icon">` and
`<link rel="icon">` tags. A tag whose `media` query asks for
`prefers-color-scheme: dark`, without `not`, names a dark icon; every other
tag names a light one. For each scheme it asks them in this order: an SVG,
sharp at any size; an apple-touch-icon or an icon of 32 px or more, largest
first; an icon with no declared size; a smaller one. The light icon's last
candidate is `/favicon.ico`; a dark icon is only one the page declares. For
each it keeps the first one whose own bytes are an SVG, PNG, ICO, JPEG, GIF or
WebP image of at most 100 KB, and serves it with the type the bytes show,
whatever type the website claimed.

The web app draws the dark icon while its own theme is dark, light, dark or
the system's, and the light one when there is none; while its theme is light
it draws only the light icon, since a dark-scheme mark is drawn for a dark
background. An SVG icon that changes its colours with its own
`prefers-color-scheme` query follows the `color-scheme` of the element it is
drawn in, which the app's theme sets, in Chromium.

An SVG can run script, so the Worker keeps one only once it has removed from
it everything that runs or reaches outside it: scripts, `foreignObject`,
embedded documents and media, animations, event-handler attributes, the
document type and its entities, and every link that is not to a part of the
same SVG or to a PNG, JPEG, GIF or WebP `data:` image. An SVG it cannot read
as well-formed XML is not kept. `GET /api/areas/:areaId/icon`
sends every icon with `X-Content-Type-Options: nosniff` and
`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline';
img-src data:; sandbox`, so opening the icon's address runs nothing, and the
web app draws icons only in `<img>`.

Every read is http or https, sends no cookie, follows at most 5 redirects, none
to a local or private address, and the whole search stops after 8 seconds. A
website with no icon the Worker keeps leaves the Area with none, and the web
app shows its letter instead. Saving a new website replaces its icons; saving
the same website again reads them again. A backup leaves the icons out: after
a restore, saving each website again reads its icons.

### Work in hand

A task is **stalled** when it is in progress and held, and its holder has
done nothing on it for a day, or never recorded anything (`isStalled` in
[`packages/domain`](../packages/domain/src/task.ts)). Every task read answers
`stalled`, worked out at the time of the read; `list_tasks` names it only on a
stalled task, and `stalled: true` lists only those. It is shown only: Ntasks
never frees a claim because time passed.

A task in progress has an **activity**, how recently its holder changed or
commented on it, worked out at the time of the read (`activityOf` in
[`packages/domain`](../packages/domain/src/task.ts)), and the Live page groups
tasks by it:

| Activity | The task in progress |
|---|---|
| `active` | Its holder changed or commented on it within the last hour |
| `quiet` | Neither active nor stalled: its holder last did so more than an hour ago, and less than a day ago |
| `stalled` | It is [stalled](#work-in-hand): held, with nothing from its holder for a day or ever |

Every task read answers `activity`, null on a task that is not in progress.
`list_tasks` with `activity` lists only the tasks in progress in those groups,
and its answer's `activities` counts the tasks in progress in each group that
its other filters match, before `activity` narrows them, so asking for some
groups still shows the size of the others. `activities` is answered when
`activity` is given or `status` names `in_progress`. An agent keeps watch on
work in progress with:

```json
{ "activity": ["quiet", "stalled"] }
```

### Editing from an older copy

Every task has a `version` that goes up by one with each change. `get_task`
and every HTTP task read show it, and so does a write's answer. An edit of a
title, description, acceptance criteria, notes or design replaces the whole
text, so an edit made from an older copy can put old words back. To prevent
that, name the version you read: `expected_version` in `update_task`,
`expectedVersion` in `PATCH /api/tasks/:id`.

```json
{ "areaId": "a1111111-0000-4000-8000-00000000000a", "description": "The new text.", "expectedVersion": 7 }
```

When the task is at another version, the edit is refused and changes
nothing. HTTP answers `409` with the version the task is at now:

```json
{
  "error": "version_conflict",
  "detail": "web-a1b2 changed since you read it: your edit was made from version 7, and it is at version 9 now. Nothing was saved.",
  "field": "expectedVersion",
  "version": 9
}
```

Read the task again, keep what changed, and send the edit with the new
version. Any change raises the version, such as a claim or a new priority; a
comment that carries only words does not. An edit that names no version is
made whatever changed. A saved edit sent again with the same
[idempotency key](#retrying-a-write) answers its first result, also when the
task has changed since. `next`, `addLinks` and `removeLinks` take no version.

### Assignments and pause requests

Every task read answers `assignment`: the task's version when its holder
took it, null while nobody holds it. It stays the same through comments and
other changes, and changes when the task is claimed again, even by the same
account under the same name ([concepts](concepts.md#claiming-a-task)). A
holder whose claim history predates assignments reads null.

`claim_task` returns it, and `comment_on_task`, `update_task`, `close_task`
and `claim_task` take it as `assignment`. Once the assignment a write names
has ended, the write is refused with nothing changed, with one exception: a
`comment_on_task` carrying only words, or a `session`, is kept as a comment
attributed to the session it names, and its answer says so with
`outsideHold`. `reconcile_task` action `release` and
`POST /api/tasks/:id/release` take the `assignment` the reader was shown
beside `holder`, and refuse a release that names one that has ended, so
neither frees a later claim. `reconcile_task` requires it, and the web app
always sends it.

A person asks a task's holder to pause with `POST /api/tasks/:id/pause`.
The web app's task reads then answer `pause`, null when there is none, and
`get_task` answers it while there is one:

| Field | Holds |
|---|---|
| `state` | `requested` until the holder replies, then `paused` or `cannot_pause` |
| `code` | Five lowercase letters and digits that name this request |
| `requestedBy`, `requestedAt` | The person who asked, and when |
| `holder`, `assignment` | The hold the request asks of |
| `reply` | Null until the holder replies; then its `state`, `by`, `session` (null when the hold names none), `at` and `note`, the rest of the reply comment |

`get_task` adds `replyWith` while the state is `requested`: the two ways the
holder's reply comment starts, `Paused <code>` and `Cannot pause <code>`, in
any case. Only a comment from the holder, under the assignment asked, that
starts that way records a reply. Any other comment, including one naming
another code, is an ordinary comment. `list_tasks` answers `pause` with the
state alone, and the instructions a reconnecting agent reads mark a held task
with a pending request. A request never frees the task and records nothing
about whether a process stopped. Freeing, closing or claiming the task again
ends it.

A quiet task may be done and not closed, such as one whose pull request
merged; a stalled one has a holder that stopped, to pick up or free.

NoticeOS answered a change, a comment and a close with its task client's own
output; Ntasks answers them with the task or the comment, in the shapes the
reads use.

### A person's decisions

These routes take a person's own decision. Only a person may send one
(`tasks:decide`), signed in to the web app or through a connected app they
allowed `tasks:decide`, in a project they may change; any
other sender gets `403` with `insufficient_scope` and a `detail` saying so,
and nothing changes. Each takes one JSON object and the optional
`Idempotency-Key` header, as the other writes do, is one write, and answers
`{ task }`, the task as the decision left it. The task records the person as
the closer or the author of the comment, and its history records who decided
and when.

| Route | Body | What it does |
|---|---|---|
| `POST /api/tasks/:id/respond` | `areaId`, `response` (at most 4,086 characters), and optionally `proposalVersion` | Answers a task labelled `human` that is not closed and not an approval, in the person's words, recorded as given: a decision closes as `done` with the reason `Responded` and the comment `Response: <response>`, and any other task goes back to ready work: open, unassigned, without the `human` label, with the comment `Answered: <response>`. A reply never picks an option; `choose` does. |
| `POST /api/tasks/:id/choose` | `areaId`, `option` (`a` to `f`), and optionally `note` (at most 2,000 characters) and `proposalVersion` | Picks one of the task's options. The pick records the option, its label, the person and the time, with the comment `Chose (b) <label>.` and the note. A decision then closes with the reason `Chose (b) <label>`, past an open blocker or another holder; any other task goes back to ready work. A second pick is refused; the same person sending the same option again finishes a pick that stopped before its comment or its close. |
| `POST /api/tasks/:id/dismiss` | `areaId`, and optionally `reason` (at most 2,037 characters), `resolution` (any but `done`; `wont-do` when left out), `proposalVersion` and, with `duplicate` only, `duplicateOf` | Declines a task labelled `human`: it closes with the reason `Dismissed` or `Dismissed: <reason>`. A duplicate is linked to the task it duplicates as `related`. |
| `POST /api/gates/:id/steps` | `areaId`, `step` (its place, from 1), at least one of `done` (`true` ticks it, `false` unticks it), `note` (at most 1,024 characters; `null` takes it off) and `stuck` (why the person stopped there, at most 1,024 characters; `null` says they are past it), and optionally `proposalVersion` | Records the person's marks on one step of a request to do steps, in any order: each mark holds the person, the time and, through a [connected app](sign-in.md#connected-apps), the app's client id as `app`. A tick clears the step's `stuck`, and `stuck` clears its tick; `done: true` with `stuck` is refused. `stuck` also comments on each task waiting on the request, naming the step and the reason. When every step is ticked, the request closes as `done` with the person as its closer, and each task waiting on it gets a comment to check the result; each labelled `human` without `you-do` that is neither a decision nor a gate and offers no options goes back to ready work, open, unassigned and without the label. A step's text and command never change. |
| `POST /api/gates/:id/resolve` | `areaId`, and optionally `reason` and `proposalVersion` | Approves an approval: it closes as `done` with the reason, `Approved` when left out, and the tasks waiting on it are free of it. Each of them labelled `human` without `you-do` that is neither a decision nor a gate and offers no options goes back to ready work, open, unassigned and without the label, with a comment to keep within the approval, as after an approval an agent relays. The person's approval becomes the approval's recorded answer, so one an agent relayed before it can no longer be disputed. A request to do steps is refused: it takes ticks, not an approval. |
| `POST /api/gates/:id/decline` | `areaId`, and optionally `proposalVersion` | Closes the approval as `wont-do` and records `answer.option: "decline"` and `permission: none`. Every open task waiting on it gets a comment that the action requires a new approval. A request to do steps and a closed approval are refused with `409`. |
| `POST /api/gates/:id/performed` | `areaId`, and optionally `note` (at most 2,033 characters) and `proposalVersion` | Records that the person achieved the requested outcome themselves, on an approval or a request to do steps: it closes as `done` with the reason `Did it myself` or `Did it myself: <note>`, and its recorded answer reads `option: "done"`, with `permission: none`, so no agent does the action. Each task waiting on it gets a comment that the person did it and to check the result, and each labelled `human` without `you-do` that is neither a decision nor a gate and offers no options goes back to ready work, open, unassigned and without the label. On a request to do steps, existing ticks, notes and stuck marks are preserved, including steps left unticked when the person got the same result another way. A closed request is refused with `409`. |
| `POST /api/tasks/:id/verification` | `version`, `required`, `serviceId` when selecting items | The workspace owner sets or removes [independent checks](#independent-checks). |
| `POST /api/tasks/:id/results` | `version`, `plan`, `number`, `commit`, `result`, `evidence` | The selected service records a result for one required item. |
| `POST /api/tasks/:id/accept` | `areaId`, `met` (the numbers of the criteria that are met, from 1, each once; `[]` when none is), `proposalVersion`, and optionally `reason` (at most 2,048 characters) | Accepts a task as done on the person's call ([Done on a person's call](#done-on-a-persons-call)): it closes as `done` with the reason, `Accepted as done` when left out, and `closeAcceptance` records the person and each criterion, met or waived. Another holder does not refuse it. `proposalVersion` is required, so the criteria recorded are the ones the person read. A number the task has no criterion at is refused with `400` and `field: "met"`; an approval, a request to do steps, a closed task, and a task that waits on an open approval or has children that are not closed are refused with `409`. |
| `POST /api/tasks/:id/release` | `areaId`, and optionally `holder` and `assignment` | Frees a task someone holds, on the person's call: nobody holds it then, a task in progress is open again, and a blocked or deferred one keeps its status. A comment keeps who freed it and where the work stopped: the holder and its helper, its last activity, its work details and its last comment, cut to fit one comment. A task nobody holds, and a closed one, is refused with `409`. `holder` and `assignment` are the hold the person's page showed, which the web app always sends: a task someone else holds now, or the same holder took again since, is refused with `409` and nothing changes. An agent releases its own claim with `update_task`, sending `assignee: ""`. It frees a task someone else holds only with `reconcile_task` action `release` and its evidence. |
| `POST /api/tasks/:id/pause` | `areaId`, and optionally `holder`, `assignment` and `withdraw` | Asks the task's holder to pause, on the person's call: the task answers `pause` with `state: "requested"` and a new `code` ([Assignments and pause requests](#assignments-and-pause-requests)), and a comment tells the holder how to reply. It frees nothing. `withdraw: true` withdraws the request, with a comment that the holder may continue. A closed task, one nobody holds, a second request before the holder replies, and a withdrawal with no request are refused with `409`; so is a hold other than the `holder` and `assignment` sent. |
| `POST /api/tasks/:id/dispute` | `areaId` | Withdraws an approval or an acceptance as done that an agent relayed with `reconcile_task`. On an acceptance, the task opens again with its close kept in its history, and it and each task waiting on it get a comment; a person's own acceptance is refused. On an approval: its record loses its permission and names who disputed it, the approval opens again, and it and each task waiting on it get a comment saying the recorded action must stop until a new approval. Disputing it again changes nothing, and tells the waiting tasks nothing again. Once the person approves it directly, a dispute of it is refused. |

`proposalVersion` names the proposal version the person's page showed, as a
task read returned it. When the task's proposal has changed since, the
answer is refused with `409`, `task_refused` and `field: "proposalVersion"`,
and nothing is written; without it, the answer applies to the proposal as it
stands. An answer, a pick, an approval and a report that the person did the
action each become the task's recorded `answer`
([above](#recording-an-owner-answer)), with `relayed: false`, the person as
`recordedBy`, the proposal version it answered, and the person's words, note
or reason as its quote.

A decision made through a connected app is recorded exactly as one made in
the web app, under the person's name, and also names the app's client id:
`app` in the pick (`choice`), in the recorded `answer`, which is `null` for
one made in the web app or relayed, and in a dispute's record. The task's
history shows each in the change it made.

A decision's close, after a pick or an answer, is refused while the decision
waits on an open approval or has children that are not closed. Each refusal
is `409` with
`task_refused` and a `detail` sentence, such as
`web-a1 offers (a), (b) and (c), not (e).` or
`web-a1 waits on approval web-b2. Approve it first.`

### Review later

A person sets a request aside in their own list until a time with
`POST /api/tasks/:id/review-later`
([Review later](concepts.md#review-later)). It changes no task, its version
or its history, and no other person's reads. Only a person may send it, in
the web app or through a connected app, with `tasks:write` and
`tasks:decide` in an Area they may change, as for the other decisions; any
other sender gets `403`. It takes the optional `Idempotency-Key` header, as
the other writes do; a retry answers before any of the checks below, even
once the request is answered. A retry answers `reviewLater` as it stands
now, so after a restore, which leaves review times out, it answers `null`:
set the time again with a new key.

| Body field | What it holds |
|---|---|
| `areaId` | The task's Area |
| `at` | When the request comes back, an ISO 8601 time after now and at most 366 days ahead, or `null` to bring it back now |
| `proposalVersion` | Optional: the proposal version the person's page showed. Setting a time is refused with `409` and `field: "proposalVersion"` once the proposal has changed from it |

It answers `{ task, reviewLater }`: the task as it stands, and until when it
stays out of the person's list, which is the due date when that comes first,
or null when it is back. Setting a time on a task that waits on nobody is
refused with `409` and `field: "at"`, and a time that is not after now or is
further ahead with `400`. `at: null` is always accepted.

The reads then name the person's times. `GET /api/tasks` answers
`reviewLater`, the requests on the board that are set aside, by task id, each
with the time it comes back. `GET /api/tasks/:id` answers `reviewLater`, that
time or null, and `GET /api/home` leaves those requests out. A request comes
back early when its proposal version or its due date changes, its priority
rises or it is handed back to its agent, and stays back until the person
sets it aside again. Ticking one of a request's steps leaves it set aside. It
drops out of `reviewLater` once it is answered.

### Errors

A refusal from a route carries a `detail` sentence a person can read.

| Error | Answer |
|---|---|
| A parameter, the body or a field is missing, unknown, repeated or out of range | `400` with `{ "error": "invalid_request", "detail": … }`, and `field` naming the body field where a form shows the sentence |
| The sender reaches several workspaces and the request names none | `400` with `workspace_required` |
| The sender lacks the scope the route needs, such as a decision from an agent or a service | `403` with `insufficient_scope` |
| The sender has read-only access to the Area, or a write comes from another site's page | `403` with `forbidden` |
| The workspace, Area or task the request names does not exist, or the sender does not reach it | `404` with `{ "error": "not_found", "detail": … }` |
| An Area's prefix or key is already used in its workspace | `409` with `area_exists` (`project_exists` on the legacy route) |
| The task's state refuses the write, such as a close of a task someone else holds | `409` with `task_refused` |
| The edit names another version of the task than the one it is at | `409` with `version_conflict`, and `version`, the one it is at ([above](#editing-from-an-older-copy)) |
| The `Idempotency-Key` was first used for a different write | `409` with `idempotency_conflict` |
| The task kept changing while the write was made | `503` with `unavailable` |
| The server could not finish checking the credential | `503` with `authentication_unavailable`. The request was denied. Retry after a delay with the same credential. |
| The deployment's D1 database lacks a migration the Worker needs, because its deploy skipped them | `503` with `{ "error": "database_behind", "missing": […], "detail": … }`: `missing` names each migration file it lacks ([Deploy](deploy.md#the-database-lacks-a-migration)) |
| The store changed during a backup | `409` with `store_changed` ([below](#backing-up-the-whole-store)) |
| A load into a store that is not empty, or that does not fit the store | `409` with the reason ([below](#loading-an-empty-store)) |
| A method the path does not take | `405` with an `allow` header naming the ones it takes |

## Reading changes instead of reloading

Every change to a task is an event with a sequence number that orders every
change in the workspace. `GET /api/changes?after=N` returns the events
after `N`, oldest first, and `lastSeq`, the number to ask after next. When
nothing changed it returns no events and the same `lastSeq`.

Each event is the history entry of one change, as `GET /api/tasks/:id/history`
lists it:

| Field | Holds |
|---|---|
| `seq` | The sequence number |
| `taskId`, `projectId` | The task ID and the Area ID |
| `version` | The task's version after the change; a comment leaves it unchanged |
| `kind` | `created`, `updated`, `closed`, `reopened` or `commented` |
| `actor`, `model` | Who made the change, and the model an agent named, or null |
| `at` | When it was made |
| `changes` | The fields the change set, with their new values; a comment's `commentId` and `text`; on a `created` event, every field |

A change to the holder's work details records all of them as they stand
after it, under `work`. The web app's Live board shows each change in a few
words made from these fields, such as "Claude pushed a commit" or "GitHub
merged #42".

This is the cheapest read the API has. A client that shows a board starts
from the board's own `lastSeq`, asks for the changes after it, and reloads
the board only when an event arrives.

## Area Goals

A Goal belongs to one Area and has a numeric success criterion. The
criterion holds `measure`, `population`, `unit`, `comparison` and
`target` together. The comparisons `lt`, `lte`, `gt` and `gte` mean
less than, at most, greater than and at least. For example, a criterion
can require a median under 30 seconds for pilot participants.

A result names the value, population, unit, evidence source and observation
time. The Worker records the signed-in author and the time it received
the result. The population and unit must match the criterion. The latest
observation for that criterion determines whether the Goal is `met` or
`missed`. A new criterion is `unassessed` until it receives an observation.
Closing tasks never changes Goal attainment.

| Route | Request and result |
|---|---|
| `GET /api/areas/:areaId/goals` | Lists Goal summaries as `{ goals, next }`. Pass `limit` and then `after=<next>` to page. |
| `POST /api/areas/:areaId/goals` | Takes `title` and `criterion`. |
| `GET /api/areas/:areaId/goals/:goalId` | Returns `{ goal }`. Include `history=1` to also get `history` and `next`. Pass `before=<next>` for earlier entries. |
| `PATCH /api/areas/:areaId/goals/:goalId` | Takes the current Goal `version` and a new `title`, `criterion` or both. |
| `POST /api/areas/:areaId/goals/:goalId/observations` | Takes the current `version` and `criterionVersion`, numeric `value`, `population`, `unit`, `source` and `observedAt`. |

Writes return `{ goal }` and take the usual `Idempotency-Key` header. Two
writes using the same Goal version cannot both land. A write that names
an earlier version returns `409`. Criterion revisions and evidence are
retained and included in the workspace backup.

Agents use `list_goals`, `get_goal`, `create_goal`, `update_goal` and
`observe_goal`. The tools accept the Area ID, key or prefix. An observation
uses `criterion_version` and `observed_at` in the tool arguments.

## Workspace Rules

A workspace owner saves standing instructions in **Rules**, in their own
browser session. Each draft has one or more Areas and a regular review task
in the first Area. A reviewing agent needs write access to each Area the
draft covers and must claim the task. The review identifies the exact draft
version, verifies the scope the owner recorded, and records the evidence and
how each Area follows the rule. When scope needs clarification, the person
answers a linked decision directly in Ntasks. Any independent setup work has
its own task.

The reviewing agent submits a summary with nonempty `## Why`, `## Purpose`,
`## Scope` and `## Execution` sections in order. Each adaptation gives an
Area ID and the steps, tools, checks and targets that apply there. A
successful review activates that draft and closes the review task in the
same operation. Ntasks enforces rules for closing duplicate tasks. For an
external policy, review makes the instruction available to the tool that
performs the action and verifies its conditions.

Pausing stops the permission immediately. Editing an active rule or
resuming a paused rule opens a draft for review. In the draft’s detail or after a restore pauses a replacement grant,
`previous` shows the most recently approved instruction, summary and
version when the caller can read every Area it covered. Its `areaIds` name
the previous scope. When `previous.applies` is true, the last approved
restriction stays in effect on those Areas during review. Automatic
permissions stop immediately on edit. Resuming a paused rule leaves it
inactive until a successful review. When an owner revises a draft, the
review task keeps earlier answers as related work. An agent claims the
revised draft and checks it again. On the rule detail route, earlier
activation events in the last 50 entries include the approved wording,
scope and brief in `definition` when all those Areas are still readable.

| HTTP route | Arguments and answer |
| --- | --- |
| `GET /api/rules` | Returns `{ rules }` within the caller's accessible Areas. Use the detail route to read history. |
| `GET /api/rules/activity` | Returns `{ events }` newest first, with `ruleId` and `event` for each activity. Use `limit` from 1 to 50, default 30. |
| `GET /api/rules/:id` | Returns `{ rule, canReview }` with its current version, instruction, adaptations and history. `canReview` is true for a draft and an agent with write access in every selected Area. The agent still needs to claim the review task. |
| `POST /api/rules` | An owner sends `instruction`, `areaIds`, `action` and `effect`. A dismissal rule also requires `repository` as `owner/repository`. Returns `201` with `{ rule }`. |
| `PATCH /api/rules/:id` | An owner sends the current `version` and an `operation` of `edit`, `pause`, `resume` or `remove`. An edit also takes `draft` with the creation fields. Returns `{ rule }`. |
| `POST /api/rules/:id/review` | An agent sends `version`, `summary`, `evidence` and `adaptations`, each with `areaId` and `details`. Returns `{ rule }`. |
| `POST /api/rules/check` | Requires read access to the Area. Send `areaId`, `action` and, for `dismiss_stale_review`, `repository` as `owner/repository`. Returns `{ enforcement, outcome, detail, matches }`. Each match has `id`, `version`, `effect`, `summary` and `details`. |
| `POST /api/rules/:id/report` | A service credential with `tasks:write` in an enabled Area reports an individual result for an effective external policy. Send `version`, `areaId`, `outcome` (`confirmed` or `blocked`) and `detail` (1 to 2,048 characters). Returns `204` after recording the report. |

Read back the current state before retrying a write whose result is unclear.
Use the rule's current version on edits. The Rules routes reject
`Idempotency-Key`. `GET /api/tasks/capabilities` has `rules: true` when the
signed-in caller can use Rules. Rules reads return `403` to visitors of a
public workspace.

| MCP tool | Arguments and answer |
| --- | --- |
| `list_rules` | Returns brief rule summaries. Pass `include_catalog: true` to include supported actions and sample instructions. |
| `get_rule` | Pass `rule`. Returns `{ rule, canReview }` as the detail route does. |
| `check_rules` | Pass `area` as an ID, key or prefix, `action` and `repository` when applicable. Returns the same result as the HTTP check. |
| `review_rule` | Pass `rule`, `version`, `summary`, `evidence` and `adaptations`, and optionally `model`. Returns `{ rule }`. |

The check evaluates one Area and reports the effective versions and that
Area's reviewed instructions. Use `enforcement` to find where each policy
applies.

- `ntasks` means Ntasks enforces the policy when a task closes as a duplicate.
- `external` means the tool performing the action enforces the policy using
  its own access and fresh evidence from that system.
- `guidance` means the caller applies each custom instruction when its
  conditions match the proposed action.

Reading the complete rule requires access to every Area it covers. A caller
with access to a subset receives the steps for its Area. For the preset that
allows stale review dismissal, the match `summary` gives the exact permission
and conditions. For `allow`, proceed only when the target, rule version,
all conditions and existing permissions agree. For `ask`, get direct approval
for the specific action. For `deny`, stop. For `none`, follow existing
requirements. A `guidance` outcome lists applicable custom instructions.
Production access and database migrations keep their specific approval
requirements. Release publishing stays with the owner.

Duplicate rules still apply to existing tasks in a disabled Area.
When an active rule requires approval to retire a duplicate, Ntasks refuses
the retirement and gives the approval reason to use. Call
`request_human_approval` on the duplicate task with the exact
reason and wait for direct owner approval. The approval applies to that
duplicate, its original task and the active rule versions.

### Check and report an external action

A review tool with its own GitHub access is preparing to dismiss an outdated
CodeRabbit review on `example/widgets#42`. It sends this check to its Ntasks
server with its service credential.

```http
POST /api/rules/check
Content-Type: application/json
Authorization: Bearer <service token>

{"areaId":"a1111111-0000-4000-8000-00000000000a","action":"dismiss_stale_review","repository":"example/widgets"}
```

The tool gets `enforcement: "external"` and, in this example, `outcome: "allow"`
with `rule-7`, version 2. It reads the preset wording and Area details. Before
dismissing the exact review, it checks the current rule and verifies the review
is outdated, all discussions are resolved, the required checks passed, and
the required reviewer approved that same latest commit. It stops if its own
permissions, provider safeguards or the rule prevent the action. For `ask`,
the owner dismisses the review on GitHub. Put the pull request link in the
request text. The `pr` field on an Ntasks approval authorizes a merge.

After GitHub confirms dismissal, the service records the specific result.

```http
POST /api/rules/rule-7/report
Content-Type: application/json
Authorization: Bearer <service token with tasks:write in the Area>

{"version":2,"areaId":"a1111111-0000-4000-8000-00000000000a","outcome":"confirmed","detail":"GitHub shows CodeRabbit review 918 dismissed on example/widgets#42 for the verified head 9f2ab71d4b321b55413b984b0c6a3e17f64cb7a0."}
```

Include the exact target and the evidence or reason in `detail`. A report
requires an effective version in the given enabled Area, which can include a
restriction retained while its replacement is under review. A `204` records
the service's report about that action under the service credential's name.
If the policy changed while the action ran, keep its evidence on the task
and check the new version before taking any further action. Check the effective policy and the
tool's permissions again for each subsequent action. When the outcome is
unclear, check the external system before retrying or recording completion.

## Backing up the whole store

`GET /api/backup` hands out every row the request's workspace's task store
keeps, page by page: the rows of each table
[the task store](task-store.md#tables) lists, retry records included, so a
backup loads into an empty store. [Restoring a backup](task-store.md#tables)
pauses automatic rule permissions and keeps the review history. It holds
no row of any other workspace. It needs the `tasks:backup` scope, which the
workspace owner's browser session holds, and a service credential of the
workspace holds when its owner made it with `"backup": true`
([Sign-in](sign-in.md#routes)). It reads every project of the workspace,
whatever projects the sender was granted. Any other sender gets `403` with
`insufficient_scope`.

| Request | Answer |
|---|---|
| `GET /api/backup?format=ntasks-backup-v3` | The first page of a complete backup, including planning records |
| `GET /api/backup?format=ntasks-backup-v3&page=<next>` | The page identified by the preceding page's `next` |

Each page is a JSON object:

| Field | Holds |
|---|---|
| `format` | `ntasks-backup-v3` |
| `takenAt` | When the first page was read. Every page holds the store as it stood then. |
| `migrations` | The names of the store's schema migrations. A backup loads only into a store with exactly these. |
| `table` | The table the rows are from. The tables come in the order the task store lists them. |
| `rows` | Rows of that table in primary key order, each with every column |
| `next` | The token that asks for the next page, or null after the last |

Requests without a format or with `ntasks-backup-v1` or `ntasks-backup-v2`
receive `409` with `backup_format_upgrade_required` before any rows are sent.
Update the backup tool before upgrading the Worker. The current tool can
download backups from earlier releases and
[upgrade existing backup files](../tools/migrate/README.md#back-up-and-restore).

A page holds at most 500 rows, or rows holding about 512 KB of values,
whichever comes first, so one request stays well inside the free plan's
10 ms of CPU. A table's last page may be empty.

The pages of one backup fit together only if nothing is written while they
are read: a task written after its table was read would be missing from the
backup, though its history was in it. So every page after the first checks
that the store has changed no row since the first page, and has not
restarted. If it has, the page answers `409` with `store_changed`, and the
backup starts again from the first page. A busy store can refuse several
tries in a row; a backup succeeds when agents are quiet. A `page` the route
did not give gets `400` with `invalid_request`.

A whole backup reads each row once. A store of 100,000 rows costs about 2%
of the 5,000,000 rows the free plan reads in a day.
[`tools/migrate`](../tools/migrate/README.md#back-up-and-restore) writes the
pages to one file and restores the file into an empty store copy.

## Loading an empty store

`POST /api/restore` and the routes under it load rows into the request's
workspace's store while it holds none: an import from Beads, or a backup. The
rows arrive in pages, wait in the store, and are written together when the
load is committed, in one transaction. So a load lands whole or not at all,
and nobody reading the store sees part of one. They need the `tasks:restore`
scope, which the workspace owner's browser session holds, and a service
credential of the workspace holds when its owner made it with
`"restore": true` ([Sign-in](sign-in.md#routes)). Any other sender gets `403`
with `insufficient_scope`. Each takes one JSON object, of at most 1 MB, and no
query.

| Route | Body | Answer |
|---|---|---|
| `POST /api/restore` | `migrations`: the names of the store migrations the rows were made with. Send `format: "ntasks-backup-v3"` for current files. | `{ load }`: the load's id. Refused unless the store holds no row in any table a backup holds, and has exactly these migrations. A load that was waiting is dropped. |
| `POST /api/restore/rows` | `load`, `table` and `rows`: 1 to 500 rows of that table, each an object holding exactly the table's columns, as GET /api/backup gives them | `{ table, page, rows }`: the page's number and its rows |
| `POST /api/restore/commit` | `load` and `counts`: the rows sent for each table | `{ rows, rowsWritten }`: the rows written, and the rows Cloudflare counts as written for them, index entries included |
| `POST /api/restore/abort` | `load` | `{ aborted: true }`: the waiting load and its pages are gone |

The commit writes nothing unless every check passes:

| Refusal | When |
|---|---|
| `409` with `store_not_empty` | The store held a row when the load began, or someone wrote one before the commit |
| `409` with `schema_mismatch` | The rows were made with other migrations than the store has; load them with the version of Ntasks the store runs |
| `409` with `counts_differ` | The pages that arrived do not hold the rows `counts` gives, such as when a page was lost |
| `409` with `load_refused` | A row breaks a rule of the store, such as a check or a link to a task the load does not hold. The load keeps waiting, to be aborted. |
| `409` with `no_such_load` | No load with this id is waiting |
| `500` with `load_failed` | The store could not write the load for a reason other than its rows, named in `detail`. Nothing was written, and the load keeps waiting. |
| `400` with `invalid_request` | A page names another table, holds no row or more than 500, or a row lacks a column, has one the table lacks, or holds a value that is not text, a number or null |

When the workspace applies the Area migration, it abandons a restore that
was still waiting to commit. The old load ID gets `409` with
`no_such_load`. Start again from the original backup file using the current
`tools/migrate load` command, which upgrades an earlier backup locally
before sending rows. A restore that had already committed is migrated
with the rest of the workspace.

The commit runs in one request, within the 30 seconds of CPU time Cloudflare
gives a Durable Object request by default. A commit stopped at that limit
answers `500` with `internal_error` and writes nothing; the load keeps
waiting, to be aborted.

A load does not stop others from writing: the commit finds any row written
since the load began, and refuses. Cloudflare counts each index entry as a
row written, so a load writes about three times as many rows as it holds: a
hub of 40,000 rows, mostly history, comes to about 120,000, more than the
free plan's 100,000 a day. Such a one-time load fits the paid plan.
[`tools/migrate`](../tools/migrate/README.md#load-into-the-deployed-store)'s
`load` command checks the rows in a local copy first, sends the pages,
commits, and reads the store back to verify it.

## Searching tasks

`list_tasks` with `query` and `GET /api/tasks/search` find the tasks that hold
every word given, and only in the Areas the sender can read: a task in another
Area is neither listed nor counted in `total`.

A search looks in a task's id, title, labels, description, acceptance, notes,
design and comments. It ignores case and accents. A word also finds longer
words that start with it: `export` finds `exporter`, and `port` does not find
`export`. A word with punctuation, such as `web-a1b2` or `src/app.ts`, finds
its parts next to each other in that order. Punctuation alone finds nothing,
and no character is an operator.

The best match comes first: the tasks that hold every word in their id and
title, then those that need their labels too, then their description and
acceptance, and last those that need their notes, design or comments. Tasks
that match equally well are listed most urgent first, then oldest first. The
order comes from each task's own text, so it tells nothing about tasks in Areas
the sender cannot read. `list_tasks` with `sort` uses that order instead, and
every other filter narrows a search as it narrows a list.

A search looks in the first 20,000 characters of each text, up to 100 labels
and the newest 200 comments, the first 4,096 characters of each. Only an
imported task holds a longer text or comment, or more labels.

A write is in the next search. The store keeps its search index in the same
transaction as the change ([Word search](task-store.md#word-search)).

## What a read costs

Cloudflare counts every row a query reads, and its free plan allows the task
store 5,000,000 rows read a day ([architecture](architecture.md#the-free-plan-budget)).

A board, a list of tasks, the epics or the project list that the store has
read since the last write comes from its memory and reads no rows. It stays
there until a write changes a task or a deferred task's time comes. The store
keeps at most 32 MB of answers, the oldest going first, and reads an answer
larger than 8 MB afresh each time, since the object has 128 MB in all. When the
store does read, each read reaches its rows through an index and returns a
task's labels, its links to other tasks and its external links in the same
query:

- an MCP call that names a task reads whether the id is a moved task's
  former id first, one statement that reads no row unless it is one; an
  HTTP route reads it only when the task its path names is not found;
- a read of one task, its comments or its history reads a few dozen rows;
  what its parent holds for it is one statement more, which reads the
  parent's pinned comments, the 5 closed children it shows and one index
  entry for each other closed child, never the parent's other comments or
  its open children;
- a list or a board reads about ten rows for each task it returns;
- a [search](#searching-tasks) reads a few rows for each task that holds its
  words, and about ten for each task on the page it returns, in one
  statement. Among 7,200 tasks, a search for words three open tasks hold
  reads about 100 rows, and one for a word in every task about 9,000;
- `list_tasks` reads the external links of the tasks on the page it returns,
  in one statement after the board, and no other task's;
- a board read with `externalLinks=none` reads no external links on the
  board, and then the pull-request links of its open approvals alone, in one
  statement; so its answer's size does not grow with any other link: a project of 200 tasks that are not approvals, with 32
  links of 2,048 characters each, answers a board that the store keeps in
  memory, where the same board with its links passes 8 MB and is read afresh
  each time;
- a label read reads about fifteen rows for each task carrying the label in
  that project, however many tasks the project has;
- a task's custom field values are part of its row, so they cost no row of
  their own, and a filter by them tests the rows the read reaches anyway; it
  adds one statement, which reads the project's fields;
- agent statistics read one row for each task in progress, blocked or closed
  in the last eight weeks, in one statement over every project, however many
  tasks the projects hold;
- the wins feed reads one row for each task not closed and each closed in the
  last five weeks, in two statements over every project, and then the
  children of the epics it finds finished;
- the burn-down reads one index entry for each task not closed and one row
  for each closed in the last eight weeks, in two statements over every
  project, however many tasks closed before then;
- the tasks a sender holds, which the instructions list when an agent
  connects, are one statement in each workspace it reaches, through the
  index of holders: a row for each task held;
- the statements a read runs do not grow with the number of projects or
  tasks: at most six, for a board filtered by a custom field.

[`read-cost.test.ts`](../workers/api/test/api/read-cost.test.ts) seeds a store
of eight projects and about 7,000 tasks and fails when a read goes over its
budget. Run it with `--silent=false` to print each read's statements and rows
read. [`store.test.ts`](../workers/api/test/store.test.ts) checks that a
repeated read reads no rows.
