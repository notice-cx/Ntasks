# The web app

The pages people use, and animated walkthroughs of its main features, drawn
from the web app's invented example data. Regenerate the pictures with
`pnpm screenshots` and the walkthroughs with `pnpm screenshots walkthroughs`
([tools/screenshots](../tools/screenshots/README.md)).

## Pages

**Home.** Review the decisions and approvals waiting for you, see work across
your Areas, and open the records behind recent agent actions. A question shows
the agent’s recommendation when one was recorded and the work your answer can
release. An approval shows the pull request whose auto-merge it enables
when one is linked, and a separate open dependency when one is recorded.
An Area can contain a Goal, a Project or standalone work. A Goal
shows its measured result and target. A Project shows completed work by phase.

**All tasks.** Answer requests under Waiting for you. Queued tasks appear
under Next, and the rest are grouped by status. Registered Projects link to
their overview and show how many delivery tasks are done.
The Sort menu orders each group by priority, creation, last change,
close or title, either way, and the address keeps the order.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/board-dark.webp">
  <img src="images/board-light.webp" width="800" alt="All tasks shows Waiting for you above the task status groups. The sign-in Project appears in Open with two of five tasks done.">
</picture>

**Next.** Use the list button on a task row to add or remove it. In the task
page's Facts panel, choose **Add to Next** to leave a note for the agent in
the task's activity. **Reopen and add to Next** is in the same place for
closed work. A queued task keeps its status and leaves Next when work starts
or the task closes. Agents see ready Next tasks first when they choose work.

**Areas.** Select an Area in the sidebar to open its Overview. It groups
Projects and standalone work by Goal. With no Goal set, active Projects
appear first. On the Area overview, open a Project preview to see its unfinished
work. The Goal page shows the start of each active Project brief. Open a Project to read its full brief, see progress by phase,
review decisions and what they block, and follow recent changes.
Within each Project, phase, epic or task, open work comes first. Completed
tasks appear in a separate group below it, most recent first. The group
shows up to five closed items, including retired work with its resolution.
When there are more, choose **Show all** to see the entire group or
**Show less** to return to five.
A Project closes with its last task unless explicitly kept open. If a
release needs a final check, add that check as a task in the Project.
Open **Closed work** to find closed Projects. Reopening a task brings its
Project back to active work.
**Waiting for you** groups requests for your response. On phones, the
link near the top jumps to them.
The Area's **Tasks** tab opens its queue, where you can also see blocked work
and open the **Epics** view. The workspace's **All tasks** shortcut opens all Areas.

Choose **Plan with an agent** on the Overview and describe the outcome.
**Add to Next** queues a planning task for a connected agent’s next
working session. Open the task to follow its progress. From a Goal,
**Ask an agent to review this Goal** queues a check of the current
criterion, its evidence and the work that contributes to it.

### Follow a Goal to its tasks

In the invented **Example web app** Area, the Goal is to bring the median
sign-in time below 30 seconds for returning testers. The pilot measured
34 seconds and recorded the baseline as evidence. Open **Ship the new
sign-in page** from the Goal to see the work that contributes to it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/goal-dark.webp">
  <img src="images/goal-light.webp" width="800" alt="The sign-in Goal shows a 34-second pilot result against a target below 30 seconds, an evidence link, and the sign-in Project.">
</picture>

The brief describes how returning visitors should reach their account
and which sign-in flows the rollout covers. Open **Check the sign-in form
with a screen reader** to see the verification task, its acceptance
criteria and the agent’s progress. The two completed items appear below
the three open tasks. Expand **Prepare pilot accounts** to see the work
in that phase.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/project-dark.webp">
  <img src="images/project-light.webp" width="800" alt="The Project brief appears above three open tasks, a completed task and a completed phase.">
</picture>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/project-task-dark.webp">
  <img src="images/project-task-light.webp" width="800" alt="The screen-reader task shows its place under the sign-in Project, its acceptance criteria, and the agent working on it.">
</picture>

Run `pnpm --filter @notice-cx/ntasks-ui exec vite --mode fixture` and open
`/areas/web` to follow the example in the app. Regenerate the pictures with
`pnpm screenshots goal project project-task`.

**Epics.** The task list labels an ordinary epic as Epic. Its task page
also shows the Epic label. The epic's **Tasks** section shows its direct
children with their statuses and counts older closes in the progress bar.
Open a child epic to see its own tasks. Completed tasks start folded.
An epic closes with its last child when its own criteria have been verified
([Epics](concepts.md#epics)). Links to the Epics tab on an
Area-filtered Tasks board still open that grouped list.

**Task page.** A blocked task shows what it needs first. Open an approval
with **Review request** or follow a dependency to its task. Expand **Related
work and links** for all connections. On phones, expand **Details** to
edit a blocked task’s fields.
On task and epic detail pages, the breadcrumb bar takes the status tint
and Facts names the status. Done is green and other closures use a neutral tint.
The breadcrumb ends with the task ID, copy button and task name. A closed
task's delivery stage, pull request and short commit SHA also appear in the
bar, with their own line on narrow screens.
**From the parent task** shows comments pinned on the parent for its subtasks.
A pinned comment is marked Pinned among its own task's comments.
Detailed comments show their TL;DR or a short preview. Select **Show full
comment** to read the full text.
An open task that relies on a dropped task, one closed as won't do or no
longer needed since the task last changed ([Dependencies](concepts.md#dependencies)),
shows a line for each under its title, such as "Check: Remove the old landing
page, which this relies on, closed as no longer needed", with the dropped
task linked; its board row shows "Relies on dropped" and the dropped task's
id. Any change to the task clears both.

**Add subtask** in a task’s More menu opens the composer with its parent and Area filled in.
**Move to…** picks an Area and an open parent task, or **No parent task**, and moves the task there with its descendants. A task
moved to another Area takes a new id that starts with that Area's
prefix, and the address with its old id opens its page under the new id.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/task-dark.webp">
  <img src="images/task-light.webp" width="800" alt="The page of the bug web-b2r6: its description with headings, lists and a code block, a Done when checklist, activity and a comment box, beside a panel of its status, priority, assignee, type, Area, parent task and labels.">
</picture>

**Waiting for you.** Each request shows the action, what depends on it
and other known blockers. Open a request to review it in Focus.
Phone task lists use the same review links. A decision shows
the recommendation and the tasks that can start after an answer. Select an
option and choose **Answer**. The confirmation links to work that is now ready.
Use **Previous request** and **Next request** to review other requests within
the same filters.
Open the decision again to see whether an agent has reviewed your answer.
A completed review shows who checked it, their reason and a link to any
follow-up in the same Area.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/focus-dark.webp">
  <img src="images/focus-light.webp" width="800" alt="The sign-in decision has three options, one recommended, with a Note field, Not now, Answer and links to adjacent requests.">
</picture>

**Live.** Open it under Activity to see **Delivery**. Its columns show work
in progress, work waiting to ship and delivered changes. A task
moves to Waiting to ship when its holder records a pull request. The column
also shows closed work waiting for a merge or a deploy. When a task
moves to the next column, its card travels there, and for a moment it shows
who changed it and how, such as "Claude pushed a commit" or "GitHub merged
#42". A card leads with its Area's icon and ends with the icon of who
holds it, whose name and model show on hover. Cards use a subtle status tint.
In progress cards have a stronger blue tint while Active, a softer one while
Quiet, and a faint one with a dashed outline once Stalled. A column
shows its latest cards and **Show N more** for the rest; the Delivered column
covers the last **24 hours** or **7 days**. **Merged** confirms a merge.
**Live** requires a deployment record. Open the linked pull request or
the task for the evidence. The board summarizes activity
when work is in progress. While the page is open it checks for
changes every 5 seconds. **Agent activity** shows the tasks in progress grouped as
Active, Quiet and Stalled, each under its epic with the epic's progress bar.
A stalled task's page shows where its work stopped and **Free it**, which
hands it back for another agent to claim, keeping that record as a comment.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/live-dark.webp">
  <img src="images/live-light.webp" width="800" alt="The Live board shows a quiet and a stalled task in In progress, two tasks waiting for a merge in Waiting to ship, and two in Delivered. The Delivered column has 24 hours and 7 days buttons.">
</picture>

**Recent activity.** See the last seven days of deliveries, decisions,
finished Projects and epics, and approvals. Dated results link to the work
and its evidence. Expand **Workload** to see how
many tasks were open, created or closed each day over eight weeks. Filter
by Area to update the totals, chart and dated activity together. A finished Project opens its overview. **Show the 7 days
before** reads an earlier week, up to eight weeks. Old Productivity links
open Recent activity with the same filter.

**Rules.** Open **Rules** from the sidebar or choose **Set a rule** in
**Waiting for you**. A workspace owner can write an instruction or start
with **Choose a common rule**. The hand means **Ask me first**, the lock
means **I’ll handle it** and the bot means **Agents can act**. Select that
line to change the permission or Areas.

A rule started from a filtered list uses that Area. Otherwise, a restriction
starts with all currently enabled Areas, up to 200. When there are more,
choose the Areas to include. New Areas never join a rule automatically.
A rule for outdated CodeRabbit reviews needs a GitHub repository. Choose
where it applies if the workspace has multiple Areas and the list had no
filter.

**Send for review** saves a draft and opens a task in the first selected
Area. An agent uses that task to
verify the scope, record the evidence and tailor the rule to each Area.
Requests for a decision or approval appear in **Waiting for you**.

The rule keeps the owner's wording beside the reviewed brief and Area
details. Shared rules show who checks the rule and the latest report for
its current version in recent activity. Open the rule for its own history.
Review activates the instruction. Ntasks applies duplicate task
rules when a task closes. For rules about GitHub, production or other
external systems, the tool performing the action checks the rule and the
current conditions. That tool uses its own permissions and verifies the
result. Choose **Ask me first** when the action needs additional conditions.

**Pause rule** stops the rule immediately. A paused rule needs review
before it can resume. Editing a rule suspends automatic permission.
An existing restriction still applies in its original Areas while an
agent reviews the replacement.
**Remove** ends the rule and keeps its history. **Rule activity**, available
from Rules and Recent activity, shows recent rule versions, state changes
and results reported for specific actions.

**Phone.**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/phone-dark.webp">
  <img src="images/phone-light.webp" width="320" alt="Home on a phone shows the leading request, a Review request button, and the Goal and Project in the Example web app Area.">
</picture>

**Sign-in and agent approval.** Pages the Worker serves itself.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/sign-in-dark.webp">
  <img src="images/sign-in-light.webp" width="380" alt="The sign-in page: the Ntasks logo, Sign in to Ntasks and a Sign in with GitHub button.">
</picture>
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/agent-access-dark.webp">
  <img src="images/agent-access-light.webp" width="380" alt="The agent approval page shows the agent, requested access, account, return address and Area checklist, with Deny and Allow buttons.">
</picture>

## Walkthroughs

### Answer a decision

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/walkthrough-decide-dark.webp">
  <img src="images/walkthrough-decide-light.webp" width="800" alt="The cursor picks the recommended option of a decision in Waiting for you, the decision leaves the list, and the task that waited on it moves from Blocked to Open with its Claim button.">
</picture>

Pick an option and answer. The work your decision held becomes ready for an
agent to claim.

### Finish a task waiting for you

Open the task and tick the items under **Done when** as you complete them.
Select **Mark done** to close the task and clear it from **Waiting for you**.
If any items are unchecked, review them before closing. Use **Reply to
agent** in the task’s **More** menu to add a reply and return the task to the
agents’ queue.

### See who works on what

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/walkthrough-live-work-dark.webp">
  <img src="images/walkthrough-live-work-light.webp" width="800" alt="A held task's row shows the helper its agent works for and its last activity; the cursor opens it, and the page shows the assignee, last activity, next step, branch and pull request.">
</picture>

Each task shows the agent that holds it, the helper doing the work, its
branch, its pull request, its next step and when it last moved.

### Know what shipped

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/live-dark.webp">
  <img src="images/live-light.webp" width="800" alt="Work in progress, work waiting to ship and live changes in three columns.">
</picture>

Work closed with a commit or a pull request shows whether its change is
built, merged or live, moved on by the merge and deploy signals your
repository sends ([Delivery](api.md#delivery)). Work closed with no proof
says so.

**Done, my call** in the Close menu closes a task as done on your own
judgement. Its form lists each line of Done when as a box: you tick the
criteria that are met, and the rest are recorded as waived, with your reason.
The task then shows who accepted it and what they waived. Only a person can
close a task this way; an agent that records your acceptance from a chat is
shown as having relayed it, and you can dispute it.

### Approve exactly what you saw

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/walkthrough-approve-dark.webp">
  <img src="images/walkthrough-approve-light.webp" width="800" alt="An approval names its action, environment, scope and verification; the cursor approves it and the task shows Done, Approved; then an approval Claude recorded for a person shows the person's words and a Dispute button.">
</picture>

An approval covers the action, environment and scope you read, and nothing
beyond it. An answer an agent relays from a chat shows your words, and you
can dispute it.

An approval that names a pull request says so beside Approve: Approve turns
on that pull request's auto-merge, and your answer is posted on the pull
request, where the agent that asked sees it
([Connect GitHub](github.md#approve-a-pull-request-in-ntasks)).

**Decline** closes an approval and tells the waiting tasks that the action
requires a new approval.

**Did it myself**, beside Approve, is for an action you already did. It
takes a note, and closes the approval as done by you, not approved: no agent
does the action. Each task that waited on it gets a comment to check the
result. Tasks waiting only for the answer go back to agents. A separate
owner action marked with both `human` and `you-do` stays with you.

### Tick off your steps

When an agent needs something only you can do, such as running a command on
your own machine, it asks for your steps. Each step is a box to tick, with its
command as a block to copy. Tick them in any order, leave a note when the
agent asked for a value, or press **Stuck here** and say why. Ticking the last
step hands the waiting task back to the agent, which checks the result before
it continues.

If you got the same result another way, press **Did it myself** on the task
page or in Waiting for you. Add an optional note about what you did. The
request closes as done by you, keeps the steps as you left them, and tells
the waiting agent to check the result before continuing.

### Set it up in one step

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/walkthrough-setup-dark.webp">
  <img src="images/walkthrough-setup-light.webp" width="800" alt="On a new deployment's setup page, the cursor types the AUTH_SECRET, which shows masked, and presses Create the GitHub App.">
</picture>

A new deployment asks for one secret. Its first page creates the GitHub app
people sign in with.
