# Connect an agent

An AI agent works with Ntasks through the MCP endpoint, `/api/mcp`. Setting
an agent up takes two steps, and [the setup command](#set-up-with-one-command)
does both:

1. **Register the server** with the agent's MCP client. On first use the
   client signs in with OAuth: Ntasks opens in your browser, and you allow the
   agent and choose the Areas it may reach
   ([How an AI agent connects](sign-in.md#how-an-ai-agent-connects)).
2. **Install the Ntasks skill**,
   [`skills/ntasks/SKILL.md`](../skills/ntasks/SKILL.md). It gives the agent
   standing rules: Ntasks is the only list of open work, work the agent finds
   becomes a task, and `get_task_guide` holds the rest.

The MCP server sends a writing checklist when an agent connects. Any
connected agent can call `get_task_guide` for the full workflow and writing
guide, and `get_task_template` for Markdown to start a Goal, Project, epic,
task, bug, decision or request for a person to do steps. The skill tells the agent to
file work it finds in any session.

Start with `list_workspaces`. Read `get_task_guide` on the first connection and
when `guideVersion` changes. Resume work you hold. Before picking new work,
[check maintenance](#review-changes-when-you-reconnect), then call
`list_tasks` with `ready: true`. Use `list_areas` to discover the Areas your sign-in can reach. `get_area_overview` shows measured Goals, Projects and standalone work in one Area. The [API reference](api.md#the-mcp-endpoint) documents the tools, arguments and access rules.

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

Suppose you shared **Example web app** and now need the agent to update
**Example docs**. Ask the agent for its Area access link. A connected agent
can share the workspace’s `areaAccessUrl` from `list_workspaces` and explain
which Area it needs and why.

1. Open the link with the account that connected the agent. Check the agent,
   workspace and access level.
2. Select **Example docs** and press **Allow**. The review lists only Areas
   the agent lacks. **Example web app** stays connected.
3. The agent can call `list_areas` immediately using the same connection.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-area-review-dark.webp">
  <img src="images/agent-area-review-light.webp" width="420" alt="Review for the same agent. Additional Areas offers Example docs or all current and future Areas in the Example workspace.">
</picture>

Opening the link or pressing **Deny** leaves access unchanged. Adding Areas
keeps the existing read or write level and preserves access in other workspaces.

### When to reconnect

To change the access level or connect another workspace, authorize the
client again. **A fresh OAuth approval replaces the previous selection**
for that client and account. You can select [up to ten workspaces](sign-in.md#how-an-ai-agent-connects)
in one approval. Include every workspace and Area you want to keep.
The agent loses access to any you leave out.

## Set up with one command

Run this on each machine your agents use:

```sh
curl -fsSL https://raw.githubusercontent.com/notice-cx/Ntasks/main/install.sh | bash
```

[`install.sh`](../install.sh):

1. asks for your Ntasks address;
2. lists the supported agents it finds on the machine and asks which to set
   up;
3. shows what it will change, and asks before changing anything;
4. for each agent, registers an MCP server named `ntasks` at
   `<address>/api/mcp` for all your local repositories, and writes the skill file.

It needs no `sudo`.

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

The address is the deployment's origin, such as `https://ntasks.example.com`.
An address without a scheme gets `https://`; `http://` is accepted only for
`localhost` and `127.0.0.1`.

### Running it without prompts

These options answer its questions:

| Option | Environment variable | Effect |
|---|---|---|
| `--url <address>` | `NTASKS_URL` | The Ntasks address |
| `--agents <list>` | `NTASKS_AGENTS` | The agents to set up, separated by commas: `claude`, `codex`, `gemini` |
| `--yes` | `NTASKS_YES=1` | Makes the changes without asking, including replacing an `ntasks` server registered at another address or as a local command. Without it and without a terminal, the script stops at its first question and changes nothing |
| | `NTASKS_REF` | The branch or tag of this repository the skill is downloaded from. Default `main` |
| | `NTASKS_SKILL_SOURCE` | Another URL or a local file to read the skill from |

```sh
curl -fsSL https://raw.githubusercontent.com/notice-cx/Ntasks/main/install.sh \
  | bash -s -- --url https://ntasks.example.com --agents claude,codex --yes
```

The script supports an agent only when its MCP command and its user skills
folder are documented by its maker. Other agents connect by hand, below.

## Set up by hand

Replace `<your address>` with the deployment's address. Each command
registers the server for all your local repositories.

### Claude Code

```sh
claude mcp add --transport http --scope user ntasks https://<your address>/api/mcp
claude mcp login ntasks
```

`claude mcp login` signs in from the shell; `/mcp` in a Claude Code session
does the same. Copy [`skills/ntasks`](../skills/ntasks/) to
`~/.claude/skills/ntasks`. Sources: [MCP](https://code.claude.com/docs/en/mcp),
[skills](https://code.claude.com/docs/en/skills).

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

Codex registers itself with Ntasks through dynamic client registration, so it
needs no client id. Copy [`skills/ntasks`](../skills/ntasks/) to
`~/.agents/skills/ntasks`. Sources:
[MCP](https://learn.chatgpt.com/docs/extend/mcp?surface=cli),
[skills](https://learn.chatgpt.com/docs/build-skills).

### Gemini CLI

```sh
gemini mcp add --transport http --scope user ntasks https://<your address>/api/mcp
```

Sign in with `/mcp auth ntasks` in a Gemini CLI session. Copy
[`skills/ntasks`](../skills/ntasks/) to `~/.agents/skills/ntasks`. Sources:
[MCP](https://geminicli.com/docs/tools/mcp-server/),
[skills](https://geminicli.com/docs/cli/skills/).

### Any other MCP client

| Setting | Value |
|---|---|
| Endpoint | `https://<your address>/api/mcp` |
| Transport | Streamable HTTP |
| Sign-in | OAuth 2.1 with PKCE. The client finds the authorization server from `/.well-known/oauth-protected-resource/api/mcp` and registers itself (dynamic client registration, RFC 7591); no client id is needed |

Name the server `ntasks`: the skill refers to its tools by that name.

## The skill

[`skills/ntasks/SKILL.md`](../skills/ntasks/SKILL.md) is the one copy of the
standing rules, in the [Agent Skills](https://agentskills.io/specification)
format. Its description tells the agent to load it at the start of every
session and whenever it chooses, starts, finds or finishes work.

- **An agent that reads skills:** copy the `skills/ntasks` folder into its
  skills folder.
- **An agent that does not:** paste the file's body, everything after the
  frontmatter, into its instructions file: `~/.claude/CLAUDE.md` for Claude
  Code in every project ([memory](https://code.claude.com/docs/en/memory)),
  `~/.codex/AGENTS.md` for Codex
  ([AGENTS.md](https://learn.chatgpt.com/docs/agent-configuration/agents-md)),
  or a repository's `CLAUDE.md` or `AGENTS.md`.

The skill points to `get_task_guide` instead of repeating it, so the guide
stays the one copy of the workflow. When the guide changes, `list_workspaces`
returns a new `guideVersion`, and the skill tells the agent to read the guide
again.

## Task templates

Before drafting, call `get_task_template` with the matching type. Browse
the same Markdown files here:

- [Goal](../skills/ntasks/templates/goal.md) describes a measured outcome
  with an agreed target. Use it with `create_goal`.
- [Project](../skills/ntasks/templates/project.md) gives a bounded effort
  three sections, Purpose, Scope and Execution. Use it with
  `create_bounded_project`.
- [Task](../skills/ntasks/templates/task.md) describes an outcome, its
  reason and the proof that it is done. Use this template for an epic
  too, setting `type: "epic"` and linking its children.
- [Bug](../skills/ntasks/templates/bug.md): the failure, reproduction steps
  and expected behavior.
- [Decision](../skills/ntasks/templates/decision.md): a person's choice,
  one recommendation and what happens next.
- [Human action](../skills/ntasks/templates/human-action.md) (`human_action`):
  steps a person ticks off to unblock a separate deliverable. Pass them to
  `request_human_action` on the task with that deliverable. The last tick
  closes the request. When the person's steps are the whole job, keep one
  task with the `human` label. If it also waits on an approval, add `you-do`
  so resolving the approval keeps the separate action with the person.
  The person completes their action and marks
  it done. The agent verifies within the approved scope and records the
  outcome on the task, such as the deployed commit and the checks that
  passed. Ask for a specific result when only the person can access it and
  the agent needs it. For example, a request to export errors from a private
  dashboard can unblock a separate task to fix the affected pages.

Replace the bracketed prompts and keep the sections that apply. Each file
explains which tool fields to fill. Copy the whole skill folder to keep local
copies of the templates alongside `SKILL.md`.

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

Keep existing criteria when adding scope. To reword, replace, remove or tick an
unchecked criterion with `update_task`, send `checks` with the affected
criteria in their original order. Each entry gives the prior `criterion`
text and `evidence` for the result, replacement task or decision. On
`close_task`, send one check per remaining unchecked criterion. Leave the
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

An agent that reaches more than one workspace also passes `workspace`, a
`workspaceId` from `list_workspaces`, in each call.

Give each independent outcome a task ID, including new requests during
a session. Search with `list_tasks` first. Reuse a task only when it covers
that outcome. Otherwise use `create_task` or `create_tasks` before starting,
delegating or reporting the work. Check every returned ID and `parent`
and resolve individual failures. Standalone work returns `parent: null`.
Several tasks can share a pull request.

- When a finding is required to finish the current task, file it with that
  task as `parent`. Omit `discovered_from` for that same task.
- When a finding can finish separately, file it without a parent, set
  `discovered_from` to the source task and add the `independent` label.
- Use `related` for other connections and `depends_on` only when work
  actually has to wait.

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

`get_task_guide` gives the agent the rest: filing work, linking tasks,
asking a person for a decision, an approval or steps to do, and the rules for
[writing a task](concepts.md#writing-a-task). [The MCP endpoint](api.md#the-mcp-endpoint)
lists every tool.
