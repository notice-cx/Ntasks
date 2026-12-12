# Connect GitHub

Connect GitHub once, and each task your agents close with a pull request or
a commit moves on by itself: to **Merged** when the pull request merges or
the commit is pushed to the default branch, and to **Live** when its deploy
passes. No agent reports either step, so a task
moves on even after the agent that did the work has stopped. An approval
that names a pull request turns on its auto-merge when you approve it
([below](#approve-a-pull-request-in-ntasks)).

A workspace's owner connects it on the web app's **Settings** page. It takes
one button and an install on each GitHub account or organization whose
repositories your agents work in.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/walkthrough-shipped-dark.webp">
  <img src="images/walkthrough-shipped-light.webp" width="800" alt="Live lists work waiting for merge and for deploy, then the Done view shows tasks marked Built, Merged and Live, and one marked No proof.">
</picture>

The site's [Built to live diagram](https://ntasks.notice.cx/#built-to-live)
shows a task going through the three stages.

## Connect it

1. In **Settings**, under **GitHub**, press **Connect GitHub**.
2. On GitHub, press **Create GitHub App**. GitHub makes an app for the
   workspace and returns you to Ntasks, which opens the app's install page
   for your own GitHub account.
3. Choose **All repositories** and press **Install**.

For each organization, press **Install on an organization** in Settings, pick
the organization, and press **Install**. Installing on an organization takes
an owner of it on GitHub.

Settings then lists each account and organization under **Installed on**.
You copy no secret, add no webhook and type no name.

Install the app while signed in to GitHub with the account you sign in to
Ntasks with. Ntasks reads events only from installations a workspace owner
made, because anyone can install a public GitHub App.

## What moves a task

A task starts at **Built** when an agent closes it as done with its pull
request ([Where a change is](concepts.md#where-a-change-is)). GitHub's events
move it from there:

| On GitHub | The task moves to |
|---|---|
| Its pull request merges into the repository's default branch | Merged |
| Its commit is pushed straight to the default branch | Merged |
| A deploy of the merge or the push passes | Live |

- **A deploy** is a passing check whose name starts with `Workers Builds:` or
  `Cloudflare Pages`, the checks Cloudflare's builds report, or a successful
  deployment to the production environment. Each one counts from the first
  time it is seen, and Settings then lists it under **Deploys**, with a box
  that switches it off for later events.
- **More than one deploy on a commit.** A merge that changes both an app
  and its website carries a deploy check for each, such as
  `Workers Builds: app` and `Workers Builds: site`. Its tasks move to Live
  once all of them passed; while one still runs, they stay at Merged
  ([API](api.md#more-than-one-deploy-on-a-commit)).
- **A check with another name** counts once it is typed under **Deploy
  checks**, in **Set up by hand** under GitHub in Settings, and saved. Saving
  needs a secret: press **Make a secret** only when none is saved, since a
  new one replaces it. With the app connected, nothing is added on GitHub. A
  typed name isn't added to **Deploys**. To stop it counting, remove it, save,
  and switch off its entry under **Deploys** if it has one. A name that is
  also a deploy by the rules above still counts the first time it is seen
  ([API](api.md#set-up-by-hand)).
- **An Area that deploys.** The first deploy seen for an Area’s tasks
  turns on **Changes go live by a deploy** for that Area, in Settings,
  Areas. An Area with no deploy, such as a library, stops at Merged. An
  owner who turns the setting off keeps it off.
- **A repository with no deploy in an Area that deploys.** An Area that
  takes work from a website and from a tool that runs from its default
  branch keeps the tool's tasks at Merged. Tick the tool's repository under
  **Merges go live**, in Settings, GitHub: a merge there then moves its
  tasks straight to Live, and ticking it moves the tasks already at Merged
  to Live, at the time they merged. A repository shows there once a merge
  in it moved a task.
- **A pull request merged before its task closed.** Its merge event came too
  early to move the task, so Ntasks asks GitHub about 5 seconds after the
  close, and moves the task to Merged then. Installing the app does the same
  for tasks already waiting for a merge, such as those closed before GitHub
  was connected.
- **A merge whose event never came.** A task still in progress whose work
  names a pull request follows the same [rules for a verified merge](concepts.md#closed-by-a-merge)
  when Ntasks asks GitHub and finds it merged. Ntasks asks when the app is
  installed and on each of its other checks.
- **Acceptance is still outstanding.** A verified merge can leave the task
  open and record the pull request, merge commit and time. Closing with
  evidence for the criteria and the same pull request then starts at Merged.
  A commit named at close must match the merge commit, the pull request
  head or the work commit recorded at merge time. A deployment webhook
  can record a matching deployment while the task is open. The GitHub
  App checks for missed deployments for a day after it observes a merge.
  In an Area that deploys, closing the task later gives it another day to
  check. If the deployment counts for the Area, the
  verified close can start at Live. A task labelled
  `keep-open` follows the ordinary delivery path after its holder closes it.

## Projects without pull requests

Where you and your agents commit straight to the default branch and push it
yourself, a task moves through the same stages:

1. **Built** when an agent closes it with its commit. The Live page says
   Push not recorded.
2. **Merged** when you push: GitHub sends the push, and every task closed
   with one of its commits moves on. The Live page says Deploy not recorded.
3. **Live** when the deploy of the push passes, such as Cloudflare's
   `Workers Builds:` check on its newest commit. That check ships every
   commit of the push, so it moves all of their tasks.

A rebase before the push gives a commit a new name, so its task's commit no
longer matches. Name the task on a `Refs:` line at the end of the commit
message, `Refs: web-a1b2`, and the push moves it all the same. Only a
`Refs:` line counts; a task id anywhere else in the message moves nothing.
GitHub lists up to 2,048 commits of one push, and Ntasks reads every one.

An app connected before Ntasks read pushes receives none until you
[update it](#update-an-app-connected-earlier).

## When a task stays at a stage

- **Closed with only a commit from a pull request's branch.** GitHub's
  events name the pull request and its merge commit, so a task closed with a
  commit from its branch matches neither. Close tasks with their pull
  request, or name them on a `Refs:` line of the merge's commit message.
- **Closed more than a day after its commit was pushed.** Ntasks keeps a
  push's commits for a day, so a task closed with one of them within that day
  moves to Merged at its close, and a task closed later stays at Built. Send
  a `merged` signal for its commit (below) to move it.
- **A deploy on its commit failed.** The task stays at Merged, whatever the
  commit's other deploys did, until that check passes on a rerun (press
  **Re-run** on it in GitHub) or a later merge's deploy ships it.
- **One deploy shipped several merges.** A deployment event names the
  commit it built. The GitHub App can also compare it with earlier merges
  in the same repository. If GitHub confirms an earlier commit is in the
  deployed commit's history, Ntasks can record the same deployment for it,
  including while acceptance is outstanding.
- **The deploy passed before the task closed.** The GitHub App checks
  recently merged or closed work for a deploy of the merge commit.
  For a direct push it checks for the push that brought in the commit
  within the day. If the task stays at Merged, redeliver the deploy's
  event from **Recent Deliveries** ([below](#check-that-it-works)) or
  send a delivery signal as described below. The event turns on **Changes go live by a deploy** for
  an Area no deploy has turned it on for; where an owner turned it off,
  turn it on again in Settings, Areas first.
- **Many tasks waiting at once.** Each check reads up to about 40 pull
  requests, starting from the newest waiting task, within the free plan's
  limit on requests. While many newer tasks wait, an older one can stay at
  Built.

In each case, a signal that names the pull request or commit moves the task:
`report_delivery` from an agent, or `POST /api/delivery`
([Delivery](api.md#delivery)). A `live` signal moves a task to Live only in
an Area with **Changes go live by a deploy** turned on, in Settings,
Areas. In any other Area it stops at Merged. A task whose repository
is ticked under **Merges go live** moves to Live on either signal. A change
that went live with no deploy GitHub reports is moved with **Mark as live**
on its task page, or `report_delivery` naming the task by id. For an Area without deploys the action reads **Mark as merged**.

## Approve a pull request in Ntasks

An agent that may merge a pull request only once you approve it, such as
one that changes the database, names the pull request when it asks for
your approval. The approval shows it, and **Approve** then turns on the
pull request's auto-merge through the app, so GitHub merges it once its
checks pass; one GitHub can merge already merges at once. The agent leaves
auto-merge off and waits.

Every answer is also posted on the pull request as one comment: Approve,
**Did it myself**, and an answer an agent relays for you, such as a
decline. The comment names the answer, who gave it and the approval, so the
agent that asked learns it from the pull request. Only your own Approve
turns on auto-merge. What GitHub did, or why it refused, shows as a comment
on the approval in Ntasks. The [API](api.md#an-approval-that-gates-a-pull-request)
gives the full rules.

The app needs **Read and write** access to **Contents** and **Pull
requests** for this. An app connected before Ntasks asked for them reads
only; until you [update it](#update-an-app-connected-earlier), the comment
on each approval names the missing permission and the two links that grant
it.

## Update an app connected earlier

An app made with Connect GitHub asks for everything above. One connected
earlier lacks some of it; give it all in one visit:

1. On GitHub, open your apps at <https://github.com/settings/apps>, press
   **Edit** beside the workspace's app, and open **Permissions & events**.
2. Under **Repository permissions**, set **Contents** and **Pull requests**
   to **Read and write**.
3. Under **Subscribe to events**, tick **Push**, and press **Save changes**.
4. On each account or organization the app is installed on, open the
   installation (**Settings**, **Applications**, **Installed GitHub Apps**;
   for an organization,
   `https://github.com/organizations/<name>/settings/installations`), press
   **Review request**, then **Accept new permissions**.

## Check that it works

Close a task with a pull request and merge the pull request. The task leaves
**Waiting for merge** in Waiting for you, and the Done view marks it Merged.
After its deploy passes, it shows Live.

GitHub keeps each event the app sent, with Ntasks's answer, on the app's
page on GitHub, under **Advanced**, **Recent Deliveries**, where
**Redeliver** sends one again. An event Ntasks set aside names why, such as
a check that is not a deploy; one that matched no task answers with an empty
`moved` list.

## Disconnect

In Settings, under GitHub, press **Disconnect**. Ntasks forgets the app and
its installations and refuses its events from then on. The app stays on
GitHub until you delete it there, on the app's page under **Advanced**.

## Without the app

- A webhook added to a repository or an organization by hand:
  [Set up by hand](api.md#set-up-by-hand), under Settings, GitHub.
- A workflow that sends the signals itself, for a deploy GitHub doesn't
  report: [Delivery](api.md#delivery) has one.

The [API](api.md#from-github) gives the full rules: the events the app
receives, how each delivery is checked, and every answer.
