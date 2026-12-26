# Connect an agent

Use the [setup command](#set-up-with-one-command) for Claude Code, OpenAI Codex CLI or Gemini CLI. For another MCP client, [register the endpoint by hand](#set-up-by-hand). You’ll sign in through your browser and choose the Areas to share.

Setup registers the `ntasks` MCP server at `/api/mcp` and installs the [Ntasks skill](#the-skill). The skill tells the agent to keep open work in Ntasks and read the current task guide.

## Choose Areas when connecting

Check the agent, account, return address and requested access. Choose what
to share in each workspace, then press **Allow**.

| Choice | What the agent can reach |
| --- | --- |
| Individual Areas | Only those you select, even if you tick every Area listed today. |
| **All current and future Areas** | Every Area in that workspace, including any you create later. This also works in an empty workspace. |

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-access-dark.webp">
  <img src="images/agent-access-light.webp" width="420" alt="Initial OAuth consent for Example Agent. All current and future Areas is unchecked, with separate choices for Example web app and Example docs.">
</picture>

## Give an agent access to more Areas

Ask the agent for its Area access link and which Area it needs. The agent gets the workspace’s `areaAccessUrl` from `list_workspaces`.

1. Open the link with the account that connected the agent. Check the agent, workspace and access level.
2. Select the additional Areas and choose **Allow**. The review lists Areas the agent can still be granted.
3. Ask the agent to check the new access with `list_areas`. It can use the same connection.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-area-review-dark.webp">
  <img src="images/agent-area-review-light.webp" width="420" alt="Review for the same agent. Additional Areas offers Example docs or all current and future Areas in the Example workspace.">
</picture>

Adding Areas carries forward the current access level. Choose **Deny** to close the request without granting new access.

### When to reconnect

To change the access level or connect another workspace, authorize the client again. **A fresh OAuth approval replaces the previous selection** for that client and account. Include every workspace and Area you want to keep. One approval can include [up to ten workspaces](sign-in.md#how-an-ai-agent-connects).

## End an agent's access

In Ntasks, open **Settings → Agents**. It lists the agents you allowed in
every workspace, with what each may do, in which Areas, and when you allowed it.
If you allowed more than 200, it lists the 200 you allowed last and says that you
have more. Older ones appear as you end access.

1. Choose **End access** beside the agent. The date tells apart two agents of
   the same name, such as Claude Code on two computers.
2. Confirm with **End access**. The agent's next call and its next renewal are
   refused. Your other agents keep working.

To use the agent again, sign in from it and [choose its
Areas](#choose-areas-when-connecting). A person sees and ends only the agents
they allowed. [Cutting a caller off](sign-in.md#cutting-a-caller-off) covers
people, services and connected apps.

## Set up with one command

Run this on each machine your agents use:

```sh
curl -fsSL https://raw.githubusercontent.com/notice-cx/Ntasks/main/install.sh | bash
```

Enter the deployment's base address, such as `https://ntasks.example.com`. [The script](../install.sh) lists installed clients, asks which to set up and previews the changes for your confirmation. It then registers `ntasks` for all local repositories and installs the skill for each selected client.

Use the client's sign-in command, then [choose Areas](#choose-areas-when-connecting).

| Agent | It registers the server with | It writes the skill to | Sign-in step it prints |
|---|---|---|---|
| Claude Code | `claude mcp add --transport http --scope user ntasks <endpoint>` | `~/.claude/skills/ntasks/SKILL.md` | `claude mcp login ntasks`, or `/mcp` in a session |
| OpenAI Codex CLI | `codex mcp add ntasks --url <endpoint>` | `~/.agents/skills/ntasks/SKILL.md` | `codex mcp login ntasks` |
| Gemini CLI | `gemini mcp add --transport http --scope user ntasks <endpoint>` | `~/.agents/skills/ntasks/SKILL.md` | `/mcp auth ntasks` in a session |

Codex and Gemini CLI both read skills from `~/.agents/skills`, so they share
one copy.

### Running it again

Run it again at any time:

- A server already registered as `ntasks` at the same endpoint is left as it
  is.
- One registered at another address, or as a local command, is replaced only
  after you agree.
- A skill file that differs from the repository's is replaced.

An address without a scheme uses `https://`. For local development, `http://` is accepted on `localhost` or `127.0.0.1`.

### Running it without prompts

These options answer its questions:

| Option | Environment variable | Effect |
|---|---|---|
| `--url <address>` | `NTASKS_URL` | The Ntasks address |
| `--agents <list>` | `NTASKS_AGENTS` | A comma-separated list of `claude`, `codex` or `gemini` |
| `--yes` | `NTASKS_YES=1` | Makes the changes without asking, including replacing an `ntasks` server registered at another address or as a local command. Without it and without a terminal, the script stops at its first question and changes nothing |
| | `NTASKS_REF` | The branch or tag of this repository the skill is downloaded from. Default `main` |
| | `NTASKS_SKILL_SOURCE` | Another URL or a local file to read the skill from |

```sh
curl -fsSL https://raw.githubusercontent.com/notice-cx/Ntasks/main/install.sh \
  | bash -s -- --url https://ntasks.example.com --agents claude,codex --yes
```

## Set up by hand

Replace `<your address>` with the deployment's address. Each command
registers the server for all your local repositories.

### Claude Code

```sh
claude mcp add --transport http --scope user ntasks https://<your address>/api/mcp
claude mcp login ntasks
```

You can also sign in with `/mcp` in a Claude Code session. Copy [`skills/ntasks`](../skills/ntasks/) to `~/.claude/skills/ntasks`. [MCP](https://code.claude.com/docs/en/mcp) · [Skills](https://code.claude.com/docs/en/skills)

### OpenAI Codex CLI

```sh
codex mcp add ntasks --url https://<your address>/api/mcp
codex mcp login ntasks
```

Codex keeps the server in `~/.codex/config.toml`, which the Codex IDE
extension also reads:

```toml
[mcp_servers.ntasks]
url = "https://<your address>/api/mcp"
```

Codex uses dynamic client registration. Copy [`skills/ntasks`](../skills/ntasks/) to `~/.agents/skills/ntasks`. [MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) · [Skills](https://learn.chatgpt.com/docs/build-skills)

### Gemini CLI

```sh
gemini mcp add --transport http --scope user ntasks https://<your address>/api/mcp
```

Sign in with `/mcp auth ntasks` in a Gemini CLI session. Copy [`skills/ntasks`](../skills/ntasks/) to `~/.agents/skills/ntasks`. [MCP](https://geminicli.com/docs/tools/mcp-server/) · [Skills](https://geminicli.com/docs/cli/skills/)

### Any other MCP client

| Setting | Value |
|---|---|
| Endpoint | `https://<your address>/api/mcp` |
| Transport | Streamable HTTP |
| Sign-in | OAuth 2.1 with PKCE. The client finds the authorization server from `/.well-known/oauth-protected-resource/api/mcp` and registers itself (dynamic client registration, RFC 7591); no client id is needed |

Use the server name `ntasks` so the skill can refer to its tools.

## See your tasks in Orca

[Orca](https://orca.dev/) is a desktop app for running coding agents side by side, each in its own workspace. The [Ntasks plugin for Orca](https://github.com/notice-cx/orca-ntasks) shows your ready tasks and the requests waiting on you in Orca's sidebar.

```sh
orca plugin install notice-cx/orca-ntasks
```

1. Review the access Orca lists, then run the command it prints to approve it.
2. Open **Ntasks** in Orca's right sidebar, enter your Ntasks address and press **Continue**.
3. Press **Open** and [choose the Areas](#choose-areas-when-connecting) the plugin can access.

To start work, open a task, pick the Orca project and press **Start**. Orca creates a workspace and starts your agent with the task's ID. The agent claims and reads the task through its own connection, so [set up that agent](#set-up-with-one-command) first.

## The skill

The [Ntasks skill](../skills/ntasks/SKILL.md) tells the agent what to read at the start of a session and when choosing, starting, finding or finishing work. Clients that support [Agent Skills](https://agentskills.io/specification) load the whole `skills/ntasks` folder. For another client, copy the body of `SKILL.md` after the frontmatter into its instructions. Examples include [`~/.claude/CLAUDE.md`](https://code.claude.com/docs/en/memory), [`~/.codex/AGENTS.md`](https://learn.chatgpt.com/docs/agent-configuration/agents-md) or a repository’s instructions.

### Start a working session

1. Call `list_workspaces` and read `get_task_guide` on the first connection and whenever `guideVersion` changes.
2. Resume tasks you already hold. Use `list_areas` to see accessible Areas and `get_area_overview` to see Goals, Projects and standalone work in one Area.
3. Before taking new work, [check maintenance reviews](#review-changes-when-you-reconnect), then use `list_tasks` with `ready: true`.

The [MCP reference](api.md#the-mcp-endpoint) lists the tools, arguments and access rules.

## Task templates

Before drafting, call `get_task_template` for the matching type, or read the same Markdown in the skill's template folder.

- [Goal](../skills/ntasks/templates/goal.md) describes a measured outcome
  with an agreed target. Use it with `create_goal`.
- [Project](../skills/ntasks/templates/project.md) gives a bounded effort
  three sections, Purpose, Scope and Execution. Use it with
  `create_bounded_project`.
- [Task](../skills/ntasks/templates/task.md) describes an outcome, its
  reason and the proof that it is done. Use this template for an epic
  too, setting `type: "epic"` and linking its children.
- [Bug](../skills/ntasks/templates/bug.md) states the failure, reproduction steps and expected behavior.
- [Decision](../skills/ntasks/templates/decision.md) gives the person a choice, one recommendation and what happens next.
- [Human action](../skills/ntasks/templates/human-action.md) (`human_action`) lists the steps a person completes to unblock a different task. Use `request_human_action` on the task it unblocks.

When a person's steps are the whole job, use one task with the `human` label. If it also needs approval, add `you-do` so that the action stays with the person once the approval is resolved. Ask for a specific result when only the person can access it and the agent needs it. After the person completes the work, verify within the approved scope and record the outcome.

Replace the bracketed prompts and keep the sections that apply. Each file
explains which tool fields to fill. Copy the whole skill folder to keep local
copies of the templates alongside `SKILL.md`.

People start from the same files: [New task](web-app.md#file-a-task) in the
web app offers the Task and Bug templates, and `GET /api/task-templates`
[lists them](api.md#the-http-routes) for other clients.

### Add a template

A template is a Markdown file in `skills/ntasks/templates/`, named in
`workers/api/src/task-templates.ts`. Agents, the web app and the HTTP API use
the new words from the next deployment on. A task keeps the words it was filed
with.

A template that starts a task opens with its metadata between `---` lines:

| Key | Holds |
|---|---|
| `type` | The task's type: `task`, `bug`, `feature`, `epic`, `chore` or `decision` |
| `labels` | A list, such as `[launch, copy]`. Leave it out for none. |
| `areas` | The keys of the Areas the template is for, as a list. Leave it out for every Area. |
| `fields` | Values of the Areas' [custom fields](concepts.md#custom-fields), one per line, indented by two spaces. A template with `fields` names its `areas`. |

```markdown
---
type: chore
labels: [launch]
areas: [web]
fields:
  customer_facing: true
---

# Launch [the feature]

[What people can do now, in one sentence.]

## Acceptance

- [ ] The changelog names the feature.
```

The first heading is the task's title, the list under `## Acceptance` is its
**Done when** list, and the rest is its description. A comment, `<!-- -->`,
instructs the agent that fills the file in, and shows in neither the web app
nor the HTTP API's answer. A file without metadata, such as the Goal
template, is served over MCP only.

## Review changes when you reconnect

Call `list_maintenance_reviews` once to find pending reviews in active Areas
you can write. Each names its `areaId`. Pass `area` to inspect a specific
Area, including one you can only read. It includes answers
and option choices recorded in the web app or relayed with
`reconcile_task`, and current Goal criteria that still need review.
Relayed answers identify the owner, recording agent, source and proposal
version. The inbox starts tracking these changes when the feature is
enabled. Use `get_task` to read the answered task and its linked work. For a
Goal, use `get_goal` with `history: true` to compare the recorded criteria.
Call `get_area_overview` with the Area and Goal ID to find the work pursuing
that Goal. Use `roots.nextCursor` as `cursor` with the same Area and Goal to
read the next page.

The first page also checks closed approvals of any age in active Areas.
For each `approvalConflicts` item, read the task, its history, the original
reply and the linked work. If `reviewReason` still applies, use
`reconcile_task` with the current `proposal_version`, an explanation and
evidence. Use `obsolete` for a spent or withdrawn request, `superseded`
for a replacement, or `declined` with the exact quote and source for a
refusal. Read the result back. Keep the request closed and never repeat the
action. When evidence is missing, create or reuse a linked investigation
and continue with other records. Pass `nextApproval` as `after_approval`
in a separate call until absent, even when a page has no visible conflicts.

The first page can also include `unclassifiedDiscoveries` for a closed task
with two or more open findings that still need a scope decision. Read the
source with `get_task` and look for its `discovered-from` dependents. Move
required work under the source after reopening it. Label separate outcomes
`independent`. The suggestion has no review ID.

For decisions and Goals, call `resolve_maintenance_review` with the evidence. Use `routine` when the
existing plan still applies, or `reviewed` once you have recorded changes and
evidence on work you already hold. For other changes, use `follow_up` before
editing. Ntasks files one unassigned task. Use `claim_task` on the returned
task before doing the review, and coordinate with its holder if another agent
claimed it. Re-read the answer or criterion before applying changes. Close
the follow-up with the evidence. Other sessions that resolve the same review
receive the recorded result. A superseded follow-up stays in the task history
and leaves ready work.

When there are no pending reviews, the first page can suggest one task
that has gone more than 30 days without activity. Use `get_task` on
`recheck.taskId`. Compare the original acceptance criteria with today's
code, design, architecture and recorded decisions. Check who holds the
work before changing it. For example, a task to add a download button
may already be covered by a new export menu. Verify the requested format
and permissions before closing it with proof.

If the need remains but the approach changed, update the brief and cite
the evidence. If the brief is still accurate, record what you verified
in a comment. A recent comment takes the task out of consideration.
Retire obsolete work with evidence. Ask the owner only about an unresolved
tradeoff, permission or action. Age alone never changes a task or sends
a reminder. Connected agents perform the review during their sessions.

## Planning work in an Area

During ordinary work and maintenance, a single `get_task` read can show
`planning.rootEpic`. This is the top-level epic, even when the task sits
several phases deep. Review that root once in the session. For a planning
request in Next, claim it first. Call `get_area_overview` without `goal`
and follow the top-level `nextCursor` to find existing Goals. To page
through work without a Goal, including Projects, use `goal: "loose"`.
That view omits Goals. Check the brief, children, prior decisions and
evidence before acting.

For example, a task to verify a saved meal may belong to a testing phase
under “Launch saved meals”. Pass the launch epic's ID as `epic` to
`create_bounded_project`. Its phases, links, decisions and completed work
stay in place. Read the task again to verify the inherited Project. Leave
recurring maintenance grouped as it is and keep independent tasks in the Area.

Keep the three Markdown headings in the Project description, in order.

- `## Purpose` gives the reason for the work and the user outcome in one
  short paragraph. Area and Goal previews show the first paragraph.
  For example, “Cooks retype every ingredient each time they make the
  same meal. They should be able to reopen it in one step.”
- `## Scope` names the boundaries, decisions and approved references.
- `## Execution` explains the approach and how to recognize success.
  Keep the work list and its status on the tasks.

Read the saved description with `get_bounded_project`. The first page
[checks its structure](api.md#bounded-projects). Review the content
against the approved scope and inspect the rendered result before making
a claim about readability.

Before promoting an epic or revising a legacy brief, match its requirements to existing tasks
and file any missing work. If the combined work needs a separate
check, file a child task for it and link the work it depends on. Give that
task acceptance criteria and record the evidence before closing it.

Reuse a matching Goal from the overview. Create one with `create_goal`
only when the current decision establishes the measure, population and
numeric target. A retired threshold or an earlier measurement cannot set
a new target. Use `set_goal_placement` when the whole root serves the Goal.
Otherwise leave it unassigned. Record the evidence on the work. When a
choice changes what to deliver, group the affected work under one decision
with a recommendation. Organizing work grants no permission to publish it.

## Check standing rules

A workspace owner writes a standing instruction in **Rules**. Saving a draft
creates a review task in an Area. An agent reads the draft with `get_rule`,
claims the linked task when `get_rule` returns `canReview: true`, and
checks the action, Areas and conditions against the owner's instruction. If
the scope needs a choice, link a decision for the owner to answer directly
in Ntasks. File integration setup separately. Submit the reviewed draft
version with `review_rule`. The summary
uses `## Why` for the risk, `## Purpose` for the desired outcome,
`## Scope` for targets and exclusions, then `## Execution` for the steps and
when to stop. Check the content against the original instruction. Record
what you checked. Each Area's adaptation must identify when the rule
applies, which tools it uses and how to check the result. Keep details
from other Areas out of it. A successful review activates the rule and closes
its review task together.

When picking up work, use `list_rules` to see standing Rules and
`check_rules` for `guidance` and each action relevant to the task. Apply
each custom instruction only when its conditions match. Before asking
again or relying on standing permission, check the action, Area and
repository when applicable. Read the effective rule and its version. Follow
stricter approval and access requirements.

Ntasks enforces rules for closing duplicate tasks. The tool performing an
external action uses its own permissions and checks the rule again before
acting. It verifies the exact target and all conditions with current evidence
from the external system. If it cannot verify a condition, it stops. A review
activates the instruction. A separate result from the tool confirms what
happened on a specific action. Leave the work open if the result is unclear.
See [the connected tool example](api.md#check-and-report-an-external-action).

## Working on a task

Read `continuation` when it appears on `get_task`, `claim_task`, a claimed
`create_task`, `update_task` or a single-task `comment_on_task`. The task page
uses the same information.

- Check the active instructions for this Area and answers to directly linked
  decisions in the same Area. Repository rules use the recorded GitHub pull
  request. Changes since the recorded claim are marked `changed`. Check the
  applicable rule again before acting. An external tool enforces its own
  permissions.
- On handoff, compare the previous holder's work and reported test with
  current service results. Follow `nextCheck` when present. A quiet session
  still owns the task until it releases it or an authorized takeover occurs.
- Keep the `assignment` that `claim_task` returns and pass it as
  `assignment` on `comment_on_task`, `update_task` and `close_task`, and on
  `claim_task` when you resume after reconnecting. Once the task was freed or
  claimed again, even under your own name, a write naming the old assignment
  is refused and changes nothing, and a comment keeps only its words. Stop
  and read the task with `get_task`.
- To free a task another holder stopped working on, with `reconcile_task`
  action `release`, pass the `assignment` that `get_task` showed for that
  holder, or `null` when it showed none. A release without it is refused.
- When a task you hold shows `pause` with `state: "requested"`, a person
  asked you to stop. Stop at a safe point, then reply with
  `comment_on_task`, starting the text with `pause.replyWith.paused`
  (`Paused <code>`), or with `pause.replyWith.cannot_pause` and the reason.
  After a reconnect, the instructions list such a task as `pause requested`.
  The claim stays yours until someone frees it.
- If the same command or required item failed on two commits, compare the
  cited revisions before adding a regression test. Two reopens can also
  prompt a review of missed outcomes. These suggestions draw on up to 64
  recent work events on this task. They leave policy unchanged.

Keep existing criteria when adding scope. To reword, replace, remove or tick an
unchecked criterion with `update_task`, send `checks` with the affected
criteria in their original order. Each entry gives the prior `criterion`
text and `evidence` for the result, replacement task or decision. On
`close_task`, send one check per remaining unchecked criterion outside any
[independent checks](api.md#independent-checks). Leave the
task open if a required result is still unverified. Merges and the last
child closing both leave outstanding criteria for the agent to check.
See [proof of work done](api.md#proof-of-work-done).

Name the standard and an observable pass condition before starting.
For a batch, first check that an example missing the required property
fails. Compare distinct IDs with the intended set, including later pages.
Report what was saved, what was checked and how many matched. For example,
“Saved and read back 10 of 10 briefs. None had the three required headings.
I inspected two rendered previews.” A sample supports a claim about the
sample only.

Once connected, an agent works in a few calls. These are examples with
invented ids:

```text
claim_task       { "task": "web-a1b2", "branch": "fix-sign-in", "next": "Write the failing test" }
comment_on_task  { "task": "web-a1b2", "text": "Test written; the redirect drops the return address." }
close_task       { "task": "web-a1b2", "reason": "Fixed the redirect; the test passes.", "pr": "https://github.com/example/web/pull/42" }
```

For each call in a multi-workspace connection, pass the `workspaceId` from `list_workspaces` as `workspace`.

Give each request a task ID, including new requests during a session.
Search with `list_tasks` first. Reuse a task only when it covers that
outcome. Otherwise use `create_task` or `create_tasks` before starting,
delegating or reporting the work. Check every returned ID and `parent`
and resolve individual failures. Standalone work returns `parent: null`.
Several tasks can share a pull request. Something found along the way gets
a task only when [Findings along the way](#findings-along-the-way) says so.

If an open task grows into several pieces of work, use `update_task` with
`promote_to_epic: true` and file or move the pieces under the same ID.
If a filing warning names findings without a scope decision, use
`move_tasks` to put required work under the source or add `independent` with
`update_task`. An open finding that still needs this decision keeps the
source work from closing as done.

Define the outcome in the title and description, with acceptance criteria
for tasks that need them. Update the affected fields together when a
clarification changes what counts as done.
Comments, notes and handovers record context, evidence, decisions and links
to work already filed. Use `next` to resume that work. If another tool asks
for a note, give it the task link.

Before handoff or closure, compare the original request, later changes and
approved references with the tasks and evidence. File anything missing first.
For a UI change, verify the actual flow using representative data and compare
the result with the approved design.

A fact that several tasks of an epic need goes on the epic, pinned, and each
of those tasks then shows it when an agent reads or claims it:

```text
comment_on_task  { "task": "web-a1b2", "text": "Migration 0007 is taken by web-a1b2.3; the next one is 0008.", "pin": true }
```

`get_task` and `claim_task` on a child such as `web-a1b2.4` then answer
`parent`, with the epic's pinned comments and its most recently closed
tasks, each with its close reason and proof.

Agents sharing a sign-in should name their helper with `for` or identify
their `session` when claiming work. A conflicting name or session on an
active claim calls for a handoff. Read the holder’s next step and coordinate
with the holder before changing the assignment.

When two tasks in progress change the same file, the claim says so, and the
agents record which pull request lands first:

```text
claim_task  { "task": "web-a1b2.4", "touches": ["scripts/bundle-baseline.json"] }
link_tasks  { "task": "web-a1b2.4", "to": "web-a1b2.2", "type": "merges-after" }
```

The claim's answer lists `web-a1b2.2` in `overlaps` when its holder recorded
the same file; the link then shows on both tasks.

## Findings along the way

A finding is something an agent notices while working on a task that the
task does not ask for, such as a broken link in a file it is editing. A
finding takes the first of three paths that fits:

1. **Fix it in the current change** when it takes under about 15 minutes,
   belongs in the same repository and needs no production access and no
   owner decision. No task is filed; the close reason names the fix.
2. **Add it to the Area's Small fixes list** when it would be priority 3 or
   4, the agent cannot fix it now, and it needs no production access, owner
   decision or spending. No task is filed.
3. **File it as its own task** in every other case: a bug that matters
   (priority 0 to 2), or anything that needs the owner, production access or
   spending. Give it the current task as `parent` when that task needs it,
   or `discovered_from` and the `independent` label when it can finish
   separately.

The Small fixes list is one open task per Area titled "Clear the small fixes
list", with the `small-fixes` label and priority 3. Each unchecked line of its
acceptance criteria is one fix, with the repository, the path and the task it
was found in:

```text
list_tasks   { "area": "web", "labels": ["small-fixes"] }
update_task  { "task": "web-c3d4", "expected_version": 12, "acceptance": "- [ ] Fix the broken Pricing link in the footer (example/web, src/footer.tsx; found in web-a1b2)\n- [ ] Correct the sign-in page's tab title (example/web, src/sign-in.tsx; found in web-a1b2.4)" }
```

To add a line, an agent reads the list, then sends every line it had with the
new one at the end and `expected_version`, the version it read. If another
agent changed the list in between, the edit is refused, and the agent reads
the list again. When the Area
has no open list, it files one with `create_task`. An agent checks the list
when it starts work in an Area. If the list has lines, the agent finishes its
own task, then claims the list in the same session,
fixes its lines and closes it with a check for each line: the commit that
fixed it, or the ID of the task a larger line became. The next finding after
that starts a new list.

Read `get_task_guide` for the current workflow, including how to write tasks and ask for decisions, approvals or steps. [Writing a task](concepts.md#writing-a-task)
