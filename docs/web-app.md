# The web app

Open **Home** to see what needs your attention. Use **All tasks** to find work, **Live** to check delivery and **Rules** to set standing instructions.

## Pages

| To do this | Open |
|---|---|
| Review the next request, browse your Areas or check agents’ recent results | **Home** |
| Answer decisions, approve actions or complete steps an agent needs from you | [**Waiting for you**](#waiting-for-you) |
| See all work in an Area and how it contributes to a Goal | [The Area’s **Overview**](#areas-goals-and-projects) |
| Search, filter, sort or queue tasks | [**All tasks**](#all-tasks) |
| Check a task’s status, dependencies or evidence | [The task’s page](#task-details) |
| See who is working, what is waiting to ship and what arrived | [**Activity → Live**](#work-in-progress-and-delivery) |
| Find past decisions, approvals and deliveries | [**Activity → Recent activity**](#recent-activity) |
| Define what agents may do on their own | [**Rules**](#rules) |

On Home, **Across your areas** shows the current result and target for each Area’s Goal, with progress for its Projects. **Handled by agents** links recent outcomes to the underlying work and evidence.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/hero-dark.webp">
  <img src="images/hero-light.webp" width="800" alt="Home shows a rollout approval, the sign-in Goal at 34 seconds against a target under 30, and a Project with two of five tasks done.">
</picture>

## Waiting for you

Open **Review decision** or **Review request** to see one request at a time. Read the recommendation, the evidence and what your response unlocks. **Previous request** and **Next request** keep the filters you started with.

| What the request asks for | What to do |
|---|---|
| **Decision** | Select an option and choose **Answer**, or enter a response for a question without options. The confirmation links to tasks that are now ready. |
| **Approval** | Check the exact action, environment, scope and verification. Choose **Approve** or **Decline**. If the approval links a pull request, **Approve** enables its auto-merge. [Pull request approvals](github.md#approve-a-pull-request-in-ntasks) |
| **Action you already took** | Choose **Did it myself** and record what you did. The agent checks the result before continuing. This records the action as done by you. |
| **Steps only you can do** | Tick each step as you complete it. Leave a note if the agent requests a value, or use **Stuck here** to explain the problem. The agent checks the result after the last step. |
| **Task to finish** | Open the task, check its **Done when** items and choose **Mark done**. To return it to the agents’ queue with a reply, use **More → Reply to agent**. |

To come back to a request at another time, choose **Later** beside **Not now** and pick this evening, tomorrow morning, next week or a time of your own. Only your list changes: the request waits under **Later**, after **Waiting for you**, until that time, or until its due date, a change to what it asks or to its due date, or a higher priority brings it back sooner. Choose **Review now** there to bring it back early. [Review later](concepts.md#review-later)

If the page can’t refresh while you answer, the request and everything typed in it stay, and **Couldn't refresh this page** shows at the top until a refresh works. When an Area has not loaded at all, the note says **Couldn't load every Area**. Choose **Retry** to try again. A step you tick shows as done once the server has it, and a request you answered does not come back. When your session has ended, choose **Sign in**, which opens a new tab. The page refreshes when you return to it.

An approval or request to do steps that is part of a task shows as that task: its row names the task, and the task's page shows the request, with its answers, above what else holds the task up ([Part of its task](concepts.md#part-of-its-task)). A declined action requires a new approval. Reopen an answered request to see the record. An answer relayed from chat shows your words and offers **Dispute**. A completed decision review shows who checked the answer, why and any follow-up work.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/focus-dark.webp">
  <img src="images/focus-light.webp" width="800" alt="The sign-in decision in Focus shows three options, one recommended, with a note field, an Answer button and links to adjacent requests.">
</picture>

## Areas, Goals and Projects

Select an Area in the sidebar to open its **Overview**. It groups Projects and standalone work by Goal. If the Area has no Goal, active Projects come first. Open a Project for its full brief, phase progress, requests and recent changes. **Closed work** lists completed Projects.

Use **Plan with an agent** to describe an outcome and queue a planning task. From a Goal, **Ask an agent to review this Goal** queues a check of its criterion, evidence and current work. In both cases, **Add to Next** puts the request in the queue for a connected agent.

### Follow a Goal to its tasks

In the **Example web app** Area, the sign-in Goal is a median time under 30 seconds for returning testers. The pilot measured 34 seconds and recorded the baseline. From the Goal, open **Ship the new sign-in page** to see the work toward the target.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/goal-dark.webp">
  <img src="images/goal-light.webp" width="800" alt="The sign-in Goal shows a 34-second pilot result against a target below 30 seconds, an evidence link and the sign-in Project.">
</picture>

The Project opens on its brief, with work grouped by phase and open tasks first. Open **Check the sign-in form with a screen reader** to see the acceptance criteria and current progress. **Task progress** splits the open tasks into in progress, waiting for you, blocked and remaining. Tasks waiting for you are listed under **Waiting for you** rather than in the task list. Parked tasks are listed after the open tasks and do not count toward the progress. A Project closes when its last task closes unless it was explicitly kept open, and a parked task still keeps it open. If a release needs a final check, add that check to the Project.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/project-dark.webp">
  <img src="images/project-light.webp" width="800" alt="The sign-in Project shows the work brief, open tasks and completed work.">
</picture>

## All tasks

**All tasks** searches across Areas. The **Tasks** tab in an Area starts with that Area selected. Search looks in titles, descriptions, notes, comments and the rest of a task’s text, and lists the best match first in each group, with two exceptions: **Waiting for you** lists the requests you answer before other tasks that wait for you, and **Later** lists what comes back soonest first. Use **Filter** to narrow the work and **Sort** to order each group except **Later**. The address keeps the current filters and order, so you can share that view. The Area’s **Epics** tab groups subtasks under their parent tasks.

If the page can’t refresh while a box is open under a row, such as an answer you are typing, that row and everything typed in it stay. A note says what could not be read, and the counts leave the row out until a refresh works. Choose **Retry** to try again. When your session has ended, choose **Sign in**, which opens a new tab.

To prioritize a task, choose **Add to Next** on its row or task page. The task page lets you leave the agent a note. Use **Reopen and add to Next** to bring back closed work. Tasks leave Next when work starts or they close. A plan connected to Ntasks can put a task in Next until a time; the task page then shows **In Next** with that time, and the plan that set it when the plan named itself, and the task leaves Next when the time passes. Agents see ready tasks in Next first. [Ready work](concepts.md#ready-work)

### File a task

Choose **New task**, or press `C`. Give the task a title and an Area, then choose **File task**. **More** holds its type, parent, labels, description and **Done when** list.

Choose a **Template** to start from words written for that kind of work, such as **Bug** with its steps to reproduce. It fills in the type, labels, custom fields, description and **Done when** list, and you can change each of them. Replace the prompts in square brackets with your own words. A line you leave as the template wrote it, with its prompt still in it, is not filed, and neither is one of its headings with nothing under it. **Preview** shows the description as it will be filed. The text you wrote stays when you choose another template. [Task templates](agents.md#task-templates) explains how to add your own.

## Task details

- **Open a task from a link.** `/tasks/<id>` opens the task, after you sign in if you need to. If the task is in another of your workspaces, the page says so: choose **Open in** that workspace. **Copy link** names the workspace, as `/tasks/<id>?workspace=<workspace id>`, so the link opens that task even when the workspace you have open has another task with the same id. A link without it opens the task in the open workspace first. Add `#request` to open the task at the options or steps waiting for you.
- **See what blocks a task.** Follow the dependency or choose **Review request**. Expand **Related work and links** for the other connections. A warning about a dropped dependency links to the dropped task and its resolution.
- **See what’s next.** Look below the title for the next step or an outstanding check. Expand the check count to see results and evidence. Workspace owners can choose **More → Require independent checks** on eligible tasks to set the service and items to verify.
- **Update the task.** On phones, open **Details**. Select a value to change it or **Add field** to set a missing value, such as a due date or assignee.
- **Edit the text.** Point at the description, **Done when**, **Design** or **Notes** and choose its pencil, or use **More**. If someone changes the text while you edit it, the form keeps your words and shows the lines that changed. Add those lines to your text, or choose **Replace with mine** to save it as it is.
- **Keep typing when the page can’t refresh.** The page and everything typed in it stay, and **Couldn't refresh this task** shows at the top until a refresh works. Choose **Retry** to try again. When your session has ended, choose **Sign in**, which opens a new tab.
- **Review the history.** Expand **Work details** for the branch, pull request and last activity a holder recorded. **From the parent task** shows comments pinned for subtasks. In a long **Activity** list, expand earlier updates to see the full history.
- **Change the task’s place.** Use **More → Add subtask** to start a child. **More → Move to…** moves the task and its descendants to an Area and parent. A move across Areas assigns new task IDs and redirects the old links.
- **Review completion.** Open the commit, pull request or evidence link recorded on a closed task. **Close → Done, my call** lets you confirm the criteria that are met and record your reason for waiving any that remain. [Done on a person’s call](concepts.md#done-on-a-persons-call)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/task-dark.webp">
  <img src="images/task-light.webp" width="800" alt="A bug report shows its description, checklist, activity, status, priority and estimate. Add field opens the other available fields.">
</picture>

## Work in progress and delivery

Open **Activity → Live**. **Delivery** shows work in progress, changes waiting to ship and delivered changes. Choose **24 hours** or **7 days** for the Delivered column. Open a task’s pull request or evidence to check what happened. **Not pushed**, at the top of Waiting to ship, lists finished work whose commit is still only on the machine that made it. **Merged** confirms the merge. **Live** reflects a recorded deployment or a repository configured to go live on merge. [Delivery stages](concepts.md#where-a-change-is)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/live-dark.webp">
  <img src="images/live-light.webp" width="800" alt="Live shows tasks in In progress, Waiting to ship and Delivered, with 24-hour and 7-day filters for deliveries.">
</picture>

**Agent activity** groups current work as **Active**, **Quiet** or **Stalled**. Open a stalled task to check where work stopped. If its holder has stopped, **Free it** records the handoff and makes it available for another agent. [Claiming a task](concepts.md#claiming-a-task)

To interrupt work in progress, open the task and choose **More → Ask to pause**. The task shows **Pause requested** until the holder replies, then **Paused** or **Can’t pause** with who replied, when, and what they said. No reply means the work may still be running: Ntasks can’t stop an agent, so stop it in the app running it, whose session the task’s **Work details** show. **Free it** then hands the work on, and **Withdraw request** lets the holder continue.

## Recent activity

Open **Activity → Recent activity** to see whether the open tasks are going down, and what got done. **Open tasks**, at the top, charts the tasks open at the end of each day of the last eight weeks. Under the line, each day's bars show what moved it: new tasks not closed that day above the middle, older tasks closed below it. Tasks created and closed the same day, such as work an agent files as it starts, are drawn hollow above the new ones: they were never open at the end of a day, so they leave the line where it was. Each side of the bars is scaled to its own days. A day far busier than the rest is cut at the edge with a slanted gap, which the key calls **Taller than shown**, so it does not flatten the other days. Under the dates, chips show today's numbers; point at or tap a day's bars to see that day's, uncut.

Below the chart, **Last 7 days** counts the pull requests merged, any commits merged without a pull request, the approvals given and steps done, the decisions answered, and the Projects and epics finished. Under each day's heading, a row of chips sums the day up, such as 18 done with 12 same day, 6 left open, and 4 pull requests with 3 live. Point at, focus or tap a chip to read what it counts in full. Filter by Area to narrow the chart and the activity together, or choose **Show the 7 days before** to go back a week.

## Rules

Open **Rules** from the sidebar or choose **Set a rule** in **Waiting for you**. A workspace owner can write a rule or start with **Choose a common rule**. Open the permission and Area controls to review what the rule covers.

A rule started from an Area’s filtered list defaults to that Area. A workspace-wide restriction defaults to the current enabled Areas when there are 200 or fewer. Select up to 200 Areas when the list is larger. Update a rule’s Area selection when it needs to cover newly added Areas.

Choose **Ask me first** when an action needs approval or **I’ll handle it** when only you should act. Release is owner-only. A rule for dismissing outdated CodeRabbit reviews also needs a GitHub repository and offers **Agents can act**.

Choose **Send for review** to give a connected agent the task of checking the rule and its scope. A completed review activates the instruction. Ntasks enforces duplicate-task rules when a task closes as a duplicate. For GitHub, production or another external system, the tool taking the action checks the rule and current conditions with its own access.

**Pause rule** stops an active rule immediately. Resuming requires review. Editing a rule suspends automatic permission while the agent reviews the change. Existing restrictions still apply in their original Areas during that review. **Remove** ends the rule and keeps its history. Open **Rule activity** in Rules or Recent activity for changes and action reports.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/rules-dark.webp">
  <img src="images/rules-light.webp" width="800" alt="Rules shows the workspace’s instructions and the permission and Areas for each.">
</picture>
