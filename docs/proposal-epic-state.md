# Proposal: epic state and Waiting for you

This page proposes changes to Ntasks. Nothing on it is built:
[Concepts](concepts.md) and [The web app](web-app.md) describe what Ntasks
does today. It was written in December 2026, and the statements about today's
behavior were checked against the code then.

## Summary

The proposal has three parts. Each can be built without the other two.

1. **An epic states what it is for.** Before its tasks are filed, an epic
   says why it exists, what shows it done, what it leaves out and the date by
   which a person decides whether to go on. All four use fields a task
   already has.
2. **Ntasks works out one state for each epic.** Not started, Moving, Waiting
   for you, Stopped, Parked, Shipping, Done or Dropped. The server works it
   out from recorded facts, and people and agents read the same answer. An
   epic that stops asks a person one question: continue, park or drop.
3. **Waiting for you shows what each answer releases.** Requests that hold
   work back come first and name the tasks they hold. Requests that hold
   nothing back are listed apart. Several can be answered together, and a
   person can approve the same action again until a date.

| A person or an agent asks | Today | Proposed |
|---|---|---|
| Is work on this epic continuing? | "N of M done", and Moving or Not moving from the last 7 days | A state, with the time since the last work on it |
| Which epics were left unfinished? | Not moving, with no count of days | Stopped, with the days, and one question to a person |
| What does my answer release? | Used to order the list, not shown | Named on each request |
| What is the state of this project? (an agent) | No read answers it | `list_tasks` returns each epic's state |

## The problem

An **epic** is a task whose work is done by its children
([Epics](concepts.md#epics)). A **request** on this page is any task that
waits on a person: a decision, an approval, a request to do steps, or another
task labelled `human`
([Decisions, approvals and steps to do](concepts.md#decisions-approvals-and-steps-to-do)).

### An epic's card does not show whether work continues

- A project's Overview shows each open epic as "N of M done" with a bar. M
  rises with every task filed under the epic, and the card reads the same
  whether the last task closed today or two months ago.
- The web app works an epic's state out in the browser
  ([`epics.ts`](../packages/ui/src/lib/epics.ts)): Waiting for you, Moving,
  Not moving, Every task done or No tasks. An epic is Moving when a task in it
  closed in the last 7 days or one is in progress. A task in progress counts
  however long ago its holder last worked on it, so an epic whose only
  claimed task stalled weeks ago reads Moving.
- That state is never stored and no read returns it. `get_task` of an epic
  returns its open children, and `list_tasks` returns no counts for an epic,
  so an agent asked for the state of a project reads every epic and counts.
- **Stalled** marks only a task in progress. An open task nobody has claimed
  looks the same after three months as on the day it was filed, apart from
  its age.
- An epic nobody works on any more stays open until someone closes or parks
  it. Nothing asks for that decision.

### The list of requests grows faster than a person answers it

- Steve Yegge, who wrote Beads and Gas Town,
  [reported in December 2026](https://x.com/Steve_Yegge/status/2127977854944288923)
  that several hundred of his work items waited on him or on other
  administrators, and that he closes about 20 a day. He sorted them into steps
  only a person can do at a keyboard, choices of taste, and go-aheads someone
  must answer for.
- Asking more often does not make the answers better. Anthropic reported that
  Claude Code users accept
  [93% of permission prompts](https://anthropic.com/engineering/claude-code-auto-mode)
  (March 2026), and later that in a study of 1,053 testers people caught
  13.6% of dangerous commands, about 17% early in a session and about 5%
  after 50 or more prompts
  ([August 2026](https://claude.com/blog/auto-mode-default-in-claude-code)).
- In Ntasks, Waiting for you is one list. It is ordered first by the most
  urgent work an answer releases
  ([`task-model.ts`](../packages/ui/src/lib/task-model.ts)), but a row does
  not show which tasks those are, so a request that holds five tasks and one
  that holds none look alike.
- Each request is answered alone, and an approval covers the action,
  environment and scope the person read and nothing beyond it. An agent that
  needs the same action again the next week files a new approval.

## An epic states what it is for

An epic's definition has four parts. None needs a new field.

| Part | What it says | Where it is kept |
|---|---|---|
| Why | The outcome and who it is for, in one or two sentences | The first paragraph of `description` |
| Done when | Three to six results a reader can check | `acceptance` |
| Not in it | What the epic leaves out | A section of `description` |
| Decide by | The date by which a person decides whether to go on | `dueAt` |

What changes:

- `get_task_template` takes `epic` and returns a template with the four
  parts. Today it takes `task`, `bug`, `decision` and `human_action`
  ([Task templates](agents.md#task-templates)).
- `create_task` and `update_task` take `due_at`. Today the HTTP routes set
  `dueAt`, and the MCP tools set it only through a card's kill date.
- The `lint` that `create_task` and `update_task` already return names a
  missing Done when or Decide by on an epic. It is advice: no write is
  refused for it.
- The epic's card shows Decide by and how many lines Done when has, and
  "Not set" for one the epic lacks.
- The task guide asks an agent to define the epic before it files the epic's
  tasks, and to file a task that work turns up with a **discovered from**
  link ([Dependencies](concepts.md#dependencies)).

An epic still closes in the write that closes its last open child. Nothing
checks the lines of Done when at that close; a list of criteria with stable
ids ([OQ-24](../spec/open-questions.md#oq-24)) would let a server do so, and
this proposal does not depend on it.

### Planned and added work

A task under an epic is **planned** when it was filed before any task in the
epic was claimed, and **added** when it was filed after. The card counts them
apart, such as "Planned: 40 of 50 done" and "Added later: 6 of 9 done", so
the count of planned work stops rising once work starts, and how much the
epic grew is a number of its own.

## One state for each epic

The first row that applies gives the state. An epic's state counts the tasks
under it at any depth, as the Overview's progress does today; an epic under
it has a state of its own.

| State | Rule | The card also shows |
|---|---|---|
| Dropped | The epic closed as `wont-do` or `no-longer-needed` | The date and the reason |
| Shipping | It closed as `done`, and a change of one of its tasks has not reached its last delivery stage ([Where a change is](concepts.md#where-a-change-is)) | How many changes are not merged or not live |
| Done | It closed as `done` | The date |
| Parked | It is open and deferred to a later date | The date |
| Not started | No task in it was ever claimed or closed | Its age |
| Waiting for you | A task in it waits on a person, and no other task in it is ready or in progress | How long the oldest request has waited |
| Moving | Work happened in it in the last 14 days | The time since |
| Stopped | Work started, and none of the rows above applies | The days since work last happened |

A task is **ready** when someone can start it now
([Ready work](concepts.md#ready-work)). **Work happened** in an epic when a
task under it was claimed, was changed or commented on by its holder, was
closed, or had a person's answer recorded. Filing a task, an edit by someone
who does not hold the task, a move and a label change do not count, so an
import or an edit of many tasks at once leaves every state as it was.

Stopped replaces Not moving, and the 14 days replace the 7-day window. Every
task done and No tasks go: an open epic with no open task reads Moving or
Stopped by when work last happened, and one with no task reads Not started.
An epic closed as a duplicate, as already handled or as not reproducible
shows that resolution, as a closed task does today.

### Where it is worked out

- The Worker works the state out, as it does readiness. Rule 5 of
  [Rules every change keeps](architecture.md#rules-every-change-keeps) would
  read: the server decides readiness, epic completion and epic state.
- `get_task` of an epic and each epic in `list_tasks` carry the state, the
  time work last happened, the planned and added counts and how many requests
  wait. `list_tasks` takes `epic_state`, so one call lists a project's
  stopped epics. The board read the web app uses returns the same, and the
  web app stops working the state out itself.
- The state is worked out when it is read. Nothing is written because time
  passed, as with Stalled ([Claiming a task](concepts.md#claiming-a-task)).
- Two facts would be stored on an epic: when a task under it was first
  claimed, and when work last happened under it. The write that records the
  work sets them, in the same transaction, on each epic above the task. That
  is one more row written for each epic above the task, against the
  [free plan's](architecture.md#the-free-plan-budget) 100,000 a day, and a
  migration of the task store.

A card on the Overview would read:

```text
Stopped · 31 days                                          web-k3m9
Ship the first release of the mobile app
Last work 9 November · Decide by 15 December
Planned: 40 of 50 done · Added later: 6 of 9 done · 1 waiting for you
```

The Overview and the Epics tab group epics by state, in this order: Waiting
for you, Stopped, Moving, Not started, Parked, then Shipping.

## A stopped epic asks one question

An open epic that is not Parked is listed in Waiting for you, as one row,
when it is Stopped or its Decide by date has passed. The row shows the
state, the days, the open tasks and the requests under it. It is not a task
filed by Ntasks: the epic itself is what the person answers.

| Answer | What it does |
|---|---|
| Continue | Takes a new Decide by date, and can add the epic's ready tasks to Next ([Next](concepts.md#next)). The question returns after another 14 days without work, or when the new date passes |
| Park | Takes a date and defers the epic to it. Every task under it leaves ready work until then; today a deferred task holds only the tasks directly under it. When the date passes, the state is worked out again |
| Drop | Takes a reason. Closes the epic and every open task under it as `no-longer-needed`, deepest first, as `close_task` with `with_children` does today for at most 50 tasks a call. A request under it is retired, which grants nothing. An open task elsewhere that relied on one of them lists it under `reliesOnDropped` |

- Only a person answers, in the web app, or an agent records the answer a
  person gave it elsewhere, under the rules of
  [Who can answer](concepts.md#who-can-answer).
- The requests under a stopped epic fold under its row, so a stopped epic
  with six unanswered requests is one row, not seven. Continue returns them
  to the list. Drop retires them.
- Time alone never parks, drops or closes an epic. It changes what is shown
  and what is asked.

Shape Up applies a stricter form of this at the end of a fixed period:
"by default the project doesn't get an extension"
([Shape Up, chapter 8](https://basecamp.com/shapeup/2.2-chapter-08)). This
proposal asks the person and changes nothing until they answer.

## Waiting for you

### Each request names what it releases

A request's row names the open tasks it alone holds back, such as:

```text
Choose the store accounts for the mobile app            web-k3m9.12
Releases 5 tasks · most urgent: Submit the first build
```

The web app already works this list out to order the rows. The Worker would
work it out, with the same rule, and return it on each request as `releases`,
so Focus and an agent's `list_tasks` show the same.

### Requests that hold nothing back are listed apart

Waiting for you gets two groups: the requests that release one or more tasks,
in today's order, with the stopped epics; then, under **Holds nothing back**,
the requests that release none, oldest first. The count in the sidebar is the
first group's, and the second group's heading carries its own.

### Several requests are answered together

A person can select several rows and answer once: Approve or Decline for
approvals, and Park or Drop, with one date or one reason, for the other
requests. Each request records its own answer,
with its own proposal version, so each approval still covers only its own
request ([AUTH-6](../spec/protocol.md#auth-6)). A decision takes one choice
of its own and is not answered this way.

### An approval can cover the same action until a date

When a person approves in the web app, **Approve until…** keeps the approval
open as a **standing approval** for the same action, environment and scope,
until a date at most 90 days ahead.

- An agent about to do the same action calls `request_human_approval` with
  `same_as`, naming the standing approval. Ntasks checks that it is open and
  not past its date, records the **use** on the agent's task and on the
  standing approval, and does not hold the task. Past its date, or withdrawn,
  the call files an ordinary approval.
- Ntasks does not compare the two texts. The agent states that its action is
  the same, as an agent that relays an answer states what the person said.
- The standing approval's page lists each use with its task, agent and time,
  and how many were disputed. A person can **Dispute** a use, which tells
  that task to stop and withdraws the standing approval, or **Withdraw** it.
- Only a person's direct answer creates one. An agent cannot create or
  extend one, and a relayed answer cannot. An approval that gates a pull
  request names that pull request and cannot become one.

This changes [AUTH-6](../spec/protocol.md#auth-6), which today permits
exactly the request an approval answered. The protocol and its appendix of
tests would change with it.

### A request shows the proof beside the answer

The row of an approval shows the latest test run recorded on the task it
holds, which `comment_on_task` and `close_task` take as `test` (the command,
passed or failed, the counts and the commit), and the task's pull request.

## What this proposal leaves out

- **A level above epics.** Epics already nest, and the state counts every
  level under an epic.
- **Sprints and cycles.** Agents' work is not planned by the week. Decide by
  gives an epic its one date.
- **A written status update with a health colour.** A state on this page says
  what happened, not whether a date will be met. Linear tried to derive
  project progress from issue counts and velocity, and wrote in
  [August 2022](https://linear.app/blog/how-we-built-project-updates) that
  numbers alone could not predict it and that the team's own words were
  needed. This proposal makes no prediction.
- **A release as an object.** A closed task's delivery already says whether
  its change is built, merged or live.
- **Closing or parking by time.** A person answers the question.
- **A reason on a blocked task.** A separate open question
  ([OQ-5](../spec/open-questions.md#oq-5)).

## What other tools do

| Tool | What it does | What this proposal takes |
|---|---|---|
| [Frostbyte](https://getfrostbyte.dev/docs/dashboard) | Works project health out from fixed rules, with no AI: a task in progress untouched for 14 days or more is stalled, and a project with open work and no task updated in 14 days is Stagnant | Fixed rules over recorded facts, and the 14 days |
| [Shape Up](https://basecamp.com/shapeup/2.2-chapter-08) | Unfinished work gets no more time unless someone decides to give it | The question at a date |
| [BMAD](https://docs.bmad-method.org/reference/ticket-tree/) | An epic's file has a Done when section of three to six checks | Done when on the epic |
| [Retasc](https://retasc.com/) | Ranks an issue by the most urgent work it unblocks | Naming that work on the request |

## Decisions for the owner

1. **The days.** 14 for Moving and for the question, as proposed, or 7, the
   window the board uses today.
2. **The sidebar count.** Only the requests that release work, with stopped
   epics, as proposed, or every request, as today.
3. **Standing approvals.** Build them, with direct answers only and the
   90-day limit, or keep AUTH-6 as it is.
4. **The words.** Stopped in place of Not moving, and Shipping for a closed
   epic whose changes are not all live.

## The parts, smallest first

1. Epic state on the server, in the reads and on the Overview.
2. The question a stopped epic asks, with its requests folded under it.
3. What each request releases, the two groups and answering several.
4. The epic template, `due_at` on the MCP tools, and planned and added work.
5. Standing approvals, which change the protocol.

Parts 1 and 4 add columns to the task store, so each needs the owner's
approval before its migration merges. Each addition to the HTTP API adds one
file to `workers/api/api-versions/`
([Adding a version](api.md#adding-a-version)).
