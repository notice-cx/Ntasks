# Connect GitHub

The workspace’s GitHub App updates tasks when their changes merge or deploy. You can also approve auto-merge for a linked pull request from Ntasks. A workspace owner connects the app and installs it on the accounts or organizations that own the repositories.

## Connect it

1. In **Settings → GitHub**, choose **Connect GitHub**.
2. On GitHub, choose **Create GitHub App**. Ntasks opens the app’s installation page when GitHub returns you.
3. Choose **All repositories**, then **Install**.

To add an organization, choose **Install on an organization** in the same settings tab and select the organization on GitHub. A GitHub organization owner must install the app there. Check **Installed on** in Ntasks to see which accounts are connected.

Use the same GitHub account you sign in to Ntasks with. Ntasks accepts events from installations made by a workspace owner.

## What moves a task

A task closed with a pull request or commit starts at **Built**, or at **Not pushed** when its closer says the commit is only on their machine. The next stage depends on what GitHub records and how the Area is configured. [Delivery stages](concepts.md#where-a-change-is)

| On GitHub | In Ntasks |
|---|---|
| A commit that was not pushed arrives on a branch other than the default one, or in a pull request from a branch of the same repository | **Built** |
| The pull request merges into the default branch, or its commit is pushed directly there | **Merged** |
| A qualifying deployment of the merge or push passes | **Live** |
| A merge lands in a repository selected under **Merges go live** | **Live** |

Use **Settings → GitHub** and **Settings → Areas** to control which events count.

- **Deploys.** A successful production deployment or a passing check whose name starts with `Workers Builds:` or `Cloudflare Pages` counts on first sight. **Deploys** lists the sources Ntasks has seen. Clear a checkbox to stop counting that source. When a commit has multiple qualifying deploy checks, all must pass before its tasks reach Live. [Multiple deploys](api.md#more-than-one-deploy-on-a-commit)
- **Deploy checks.** To recognize a check with another name, enter its name under **Set up by hand → Deploy checks** and save. Saving requires a secret. Use **Make a secret** when there is no saved secret. Generating a new secret replaces the existing one. Typed names are managed in **Deploy checks**. To stop counting a name, remove it from that field and clear the entry under **Deploys** if one is present. Built-in sources still count when first seen. [Manual configuration](api.md#set-up-by-hand)
- **Changes go live by a deploy.** The first deployment Ntasks sees for an Area’s tasks turns this setting on for that Area. If you turn it off, it stays off until you change it. An Area without deploys usually stops at **Merged**.
- **Merges go live.** For a repository whose default branch is already live, select it in GitHub settings. Its tasks go to Live on merge, including tasks already at Merged, which move using their merge time. A repository appears in this list after a merge there moves a task.

### If the pull request merges before the task closes

A verified merge can close in-progress work when the pull request covers it and its acceptance criteria are already checked. If the task still needs verification, Ntasks records the pull request, merge commit and time on the open task. Close it with evidence for the criteria and the same pull request. A commit supplied at close must match the merge commit, the pull request head or the work commit recorded at merge time. The task can start at Merged, or at Live when a qualifying deployment is recorded. A task marked `keep-open` follows the regular delivery steps once its holder closes it. [Closure rules](concepts.md#closed-by-a-merge)

If a task closes after its pull request merged, the app checks the pull request roughly five seconds after close to catch an earlier merge. Connecting the app also checks work already waiting for a merge. The app checks for missed deployments for a day after it observes a merge. In an Area that deploys, closing the task later gives it another day to check. A task reported merged by its pull request alone, before GitHub's own event, gets its merge commit from GitHub's next event or check, so its deploy still moves it to Live.

## Projects without pull requests

For work pushed straight to the default branch, close each task with its commit. The push moves matching tasks from Not pushed or Built to Merged. A passing deployment of the newest commit can move tasks from the whole push to Live. GitHub provides up to 2,048 commits per push.

If you rebase before pushing, add a `Refs:` line to the commit message, for example `Refs: web-a1b2`. Ntasks can match the task by that line when the commit SHA changes. A task at Not pushed moves by that line only when the push is to the branch the task’s work named, because the line may name the task for other work. It then shows the new SHA. [Update an older app](#update-an-app-connected-earlier) to subscribe to push events.

## When a task stays at a stage

| What you see | What to check |
|---|---|
| **Not pushed** after a push | Ntasks matches the task’s commit, or its id on a `Refs:` line in a push to the branch the task’s work named. If a rebase renamed the commit and the task named no branch, send a `built` signal with the task and its new commit. |
| **Built** after a pull request merged | Ntasks matches the task’s pull request, its commit among those the pull request merged with, or its id on a `Refs:` line of the merge commit. It reads the merged commits through the app, so a webhook set up without the app needs one of the other two. If GitHub did not answer that read, use **Recent Deliveries** in GitHub to redeliver the `pull_request` event. |
| **Built** after a direct push | Ntasks matches tasks closed within 28 days of the push. For a later close, send a `merged` signal for its commit. |
| **Built** while many newer tasks are waiting | Each app check reads about 40 pull requests at most, newest waiting tasks first. Check the task’s pull request and send the result if needed. |
| **Merged** after one of several deploy checks failed | Rerun the failed check in GitHub. A later deployment can also count when GitHub confirms the earlier merge is in the deployed commit’s history. |
| **Merged** after a deploy that passed before close | Check that the Area tracks deploys. Use **Recent Deliveries** in GitHub to redeliver the event or send a delivery signal. |

A delivery signal identifies the pull request or commit. Use the `report_delivery` MCP tool or `POST /api/delivery`. A `live` signal reaches Live when **Changes go live by a deploy** is on. If it is off, the same signal reaches Merged. Repositories selected under **Merges go live** go to Live on either signal. [Delivery API](api.md#delivery)

If GitHub has no event for a manual deployment, choose **Mark as live** on the closed task or use `report_delivery` with the task ID. In an Area without deploys, the action reads **Mark as merged**.

## Approve a pull request in Ntasks

When an agent requests approval for a linked pull request, the request shows which pull request you are approving. Choose **Approve** to enable auto-merge. GitHub merges once its requirements pass, which may happen immediately.

Ntasks posts the answer on the pull request, including **Did it myself** and an answer relayed by an agent. Only **Approve** from the person directly enables auto-merge. The Ntasks request records the outcome or GitHub’s reason for refusing. For up to a day, Ntasks can check the result and retry posting the comment. It only requests a merge when you approve. If the merge is unconfirmed, check the pull request on GitHub. [Approval API](api.md#an-approval-that-gates-a-pull-request)

The app needs **Read and write** access to **Contents** and **Pull requests**. If the app predates those permissions, the approval’s comment points to the pages where you can grant them.

## Update an app connected earlier

1. In [your GitHub Apps](https://github.com/settings/apps), choose **Edit** beside the workspace’s app and open **Permissions & events**.
2. Set **Contents** and **Pull requests** under **Repository permissions** to **Read and write**.
3. Under **Subscribe to events**, select **Push** and choose **Save changes**.
4. On every account or organization with an installation, go to **Settings → Applications → Installed GitHub Apps**. Choose **Review request**, then **Accept new permissions**. For an organization, the page is `https://github.com/organizations/<name>/settings/installations`.

## Check that it works

In an installed repository, close a task with a pull request and merge it. **All tasks → Done** labels it **Merged**. If the Area tracks deployments, the task shows **Live** after the qualifying deploy passes. You can also follow it in **Activity → Live**.

GitHub shows events and Ntasks’s responses under the app’s **Advanced → Recent Deliveries** page. Choose **Redeliver** to send an event again. A response can say why Ntasks skipped it. An empty `moved` list means it matched no tasks to move.

## Disconnect

In **Settings → GitHub**, choose **Disconnect** to stop receiving the app’s updates. To delete the GitHub App as well, open its page on GitHub and choose the delete option under **Advanced**.

## Without the app

To register a webhook on a repository or organization, follow [Set up by hand](api.md#set-up-by-hand). For a deploy GitHub does not report, use the example workflow in the [Delivery API](api.md#delivery). For event details and responses, see [GitHub events](api.md#from-github).
