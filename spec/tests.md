# Appendix A. Each rule and the Ntasks test that proves it

Part of [the protocol](protocol.md). Draft, v0, 2026-11-10.

Each row names a test in the Ntasks repository that exercises the rule
today, by its file and its name. These tests run inside Ntasks against its
own engine; the [conformance suite](conformance/README.md) checks the same
rules against any server from outside, Ntasks included. [`test/appendix.test.ts`](test/appendix.test.ts)
fails when a test named here no longer exists, or when a rule of the
protocol appears in neither table.

## Rules with a test

| Rule | Ntasks test |
|---|---|
| STATE-1 | `workers/api/test/schema.test.ts` › "refuses a status the model does not have" |
| STATE-1 | `workers/api/test/schema.test.ts` › "refuses a closed task that does not record its close" |
| STATE-2 | `workers/api/test/engine/ready.test.ts` › "keeps an existing task open when a new link makes it wait" |
| STATE-2 | `workers/api/test/parked-return.test.ts` › "returns to open once the date passes, in its history and the change feed, ready and waiting for its person" |
| STATE-2 | `workers/api/test/parked-return.test.ts` › "waits for a date still ahead, and leaves a task parked with no date parked" |
| STATE-2 | `workers/api/test/parked-return.test.ts` › "comes back after a restart that found it overdue with no alarm set" |
| STATE-3 | `workers/api/test/engine/ready.test.ts` › "holds a task until every task blocking it is closed" |
| STATE-3 | `workers/api/test/engine/ready.test.ts` › "holds every descendant of a blocked parent, at any depth, and only while the parent is open" |
| STATE-3 | `workers/api/test/engine/ready.test.ts` › "holds a task labelled human only by its own links, not by a waiting parent, and holds the tasks under it" |
| STATE-3 | `workers/api/test/engine/ready.test.ts` › "holds a task deferred to a later time, and the children of a parent deferred to one" |
| STATE-3 | `workers/api/test/engine/ready.test.ts` › "opens a gate the task waits on, which no agent sees as work, until a person closes it" |
| STATE-4 | `workers/api/test/api/write-tools.test.ts` › "refuses a task someone else holds, a closed one and one that is not open" |
| STATE-4 | `workers/api/test/api/write-tools.test.ts` › "refuses deferred and legacy unassigned in-progress claims without writing" |
| STATE-5 | `workers/api/test/engine/writes.test.ts` › "lets a person give a held task to someone else, or release it" |
| STATE-4, STATE-5 | `workers/api/test/api/write-tools.test.ts` › "refuses in-progress status without a holder and makes a released claim ready again" |
| STATE-4, STATE-5 | `workers/api/test/api/http-writes.test.ts` › "requires a holder for in-progress status and opens the task when its holder releases it" |
| STATE-6 | `workers/api/test/api/write-tools.test.ts` › "refuses what the task state forbids: a new choice set, a shipped card, a human label, a held hand-over" |
| STATE-7 | `workers/api/test/api/write-tools.test.ts` › "refuses a task held by someone else, one waiting on an approval or on open children, and a person’s decision" |
| STATE-7 | `workers/api/test/api/write-tools.test.ts` › "closes a duplicate, linking it to the task it duplicates" |
| STATE-7 | `workers/api/test/api/write-tools.test.ts` › "requires current evidence for every unchecked criterion before closing as done" |
| STATE-7 | `workers/api/test/api/verification.test.ts` › "keeps two links through a handoff and closes only the checked revision" |
| STATE-7 | `workers/api/test/api/verification.test.ts` › "separates ordinary reports, mixed requirements and a direct human waiver" |
| STATE-7 | `workers/api/test/api/http-writes.test.ts` › "refuses each kind of delivery proof when the close is not done" |
| STATE-8 | `workers/api/test/engine/writes.test.ts` › "reopens a closed task with no close left on it, and keeps the earlier close in history (rule 6)" |
| STATE-8 | `workers/api/test/api/delivery.test.ts` › "is cleared by a reopen and kept in history, and a close without a commit or pull request has none" |
| STATE-9 | `workers/api/test/engine/ready.test.ts` › "lists open epics with their children, eligible to close once every child is" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "names the linked tasks dropped after a task last changed, in every read, until it changes again" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "counts a dropped task that waited on this one, and leaves out one it replaces, work found from it and closed tasks" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "counts an open task whose text names the dropped task, in any project, by linking the two as related" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "counts a task named by the id it had before a move, and an epic Ntasks drops once its last task is dropped" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "leaves out a task the dropping write changes, whose change clears its list anyway" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "leaves removed a link the dropping close removes from a task that names it" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "links an epic Ntasks drops to a task the dropping write only comments on" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "leaves out a child epic that closes with the parent epic it names" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "links at most NAMED_LINKS of the open tasks that name a dropped task, newest change first" |
| STATE-23 | `workers/api/test/engine/ready.test.ts` › "takes a task off the list once the dropped task reopens" |
| STATE-23 | `workers/api/test/api/read-tools.test.ts` › "names the linked tasks dropped since a task last changed, on the task and only on its list row" |
| STATE-23 | `workers/api/test/api/link-privacy.test.ts` › "are left out of the dropped tasks a task relies on" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "closes as done in the same write, by Ntasks, naming the task that closed last, and clears its holder’s work" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "closes as %s when the tasks under it closed as %j" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "closes a nested epic, then the epic above it when that was its last open task" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "keeps an epic and its parent open until the epic’s own criteria are verified" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "closes an epic in the write that takes its keep-open label off" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "decides again when another task under the epic closes between its read and its batch" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "decides again when the epic’s criteria change between its read and its batch" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "closes the epics above the 70 tasks one write closes together" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "closes an epic, naming the closed task that moved into it" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "leaves an ordinary epic open while a task under it is parked" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "closes the epic above when a close by a person replaces its own close of an epic under it" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "with no task under it, even once its only task moves out" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "labelled keep-open" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "reopens, with the epic above it, when a task under it reopens" |
| STATE-22 | `workers/api/test/engine/epics.test.ts` › "takes a close by an agent in place of its own, which a reopened task then leaves closed" |
| STATE-22 | `workers/api/test/access/github-webhook.test.ts` › "closes the epic above the task a merge closes when that was its last open task" |
| STATE-24 | `workers/api/test/engine/moves.test.ts` › "gives the task an id with its prefix and takes its comments, history, labels, links and field values along" |
| STATE-24 | `workers/api/test/engine/moves.test.ts` › "moves the tasks under it along, each taking the next child id of its new parent" |
| STATE-24 | `workers/api/test/engine/moves.test.ts` › "keeps every former id naming the task as it moves again, and never gives one to a new task" |
| STATE-24 | `workers/api/test/engine/moves.test.ts` › "keeps the id in the same project, and records the new parent" |
| STATE-24 | `workers/api/test/engine/moves.test.ts` › "when a task leaves its project without a task under it" |
| STATE-24 | `workers/api/test/api/moves.test.ts` › "moves a task to another project, and its old id names it in get_task, update_task and link_tasks" |
| STATE-24 | `workers/api/test/api/moves.test.ts` › "refuses a project of another workspace, a disabled project, a parent in another project and too many tasks, moving nothing" |
| STATE-24 | `workers/api/test/api/moves.test.ts` › "keeps field values the new project does not define, and names them" |
| STATE-24 | `workers/api/test/api/moves.test.ts` › "moves the tasks, and the old id’s task routes answer for the moved task in its new project" |
| STATE-24 | `workers/api/test/engine/moves.test.ts` › "shows in the changes of the project the task left and of the one it joined, and once in its history" |
| STATE-24 | `workers/api/test/api/moves.test.ts` › "takes an open approval along with the task waiting on it, which still waits until it is answered" |
| STATE-24 | `workers/api/test/api/moves.test.ts` › "keeps an approval that another task still waits on where it is, and the moved task still waits on it" |
| STATE-22 | `workers/api/test/engine/moves.test.ts` › "closes the epic left with no open task, and the epic a closed task joins when that leaves none open" |
| STATE-26 | `workers/api/test/api/takeover.test.ts` › "gives each claim its own assignment, which ordinary activity leaves as it is" |
| STATE-26 | `workers/api/test/api/takeover.test.ts` › "refuses an old release or handoff, keeping the new claim, its evidence and its next step" |
| STATE-26 | `workers/api/test/api/takeover.test.ts` › "keeps a late report from the earlier session from becoming the new claim’s evidence" |
| STATE-26 | `workers/api/test/api/takeover.test.ts` › "lets a current request through after unrelated activity, safely repeated, and a reconnect resume" |
| STATE-26 | `workers/api/test/api/takeover.test.ts` › "opens a task held before assignments were shown with the claim its history records" |
| STATE-27 | `workers/api/test/api/takeover.test.ts` › "lets a person ask the holder to pause, which the holder finds through the task tools" |
| STATE-27 | `workers/api/test/api/takeover.test.ts` › "records only the holder’s reply naming the request: paused and cannot pause read apart" |
| STATE-27 | `workers/api/test/api/takeover.test.ts` › "refuses a second request while one waits, and lets the person withdraw it" |
| STATE-27 | `workers/api/test/api/takeover.test.ts` › "never lets a late reply from an earlier assignment answer a newer request" |
| STATE-27 | `workers/api/test/api/takeover.test.ts` › "refuses a request for a hold other than the one the page showed, and from anyone but a person" |
| STATE-27 | `workers/api/test/api/takeover.test.ts` › "ends with the hold: a release or close drops it, and the history keeps the request and reply" |
| STATE-25 | `workers/api/test/api/write-tools.test.ts` › "opens an approval that gates a pull request, which its reads name and its proposal covers" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "turns on auto-merge when a person approves, and posts one comment naming them and the approval" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "merges at once a pull request GitHub can merge already, and leaves a merge queue to choose its own method" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "posts %s on the pull request, naming the owner and the agent, and turns on no auto-merge" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "posts a person’s report that they did it themselves, and turns on no auto-merge" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "records on the approval that GitHub refused for lack of permission, with the links that give it" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "posts one comment without merging a later revision after a store restart" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "repeats no change GitHub made when its answers were lost" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "respects a maintainer switching auto-merge off after GitHub lost the reply" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "stops before any new GitHub action after one day, even if GitHub recovers" |
| STATE-25 | `workers/api/test/access/github-app.test.ts` › "asks nothing of GitHub for an approval that gates no pull request" |
| STATE-10 | `workers/api/test/api/write-tools.test.ts` › "opens an approval once, returning the open one when asked the same again" |
| STATE-10 | `workers/api/test/api/write-tools.test.ts` › "opens an approval with the title and Markdown description it is given" |
| STATE-10 | `workers/api/test/api/http-decisions.test.ts` › "hands back a waiting task labelled human, as an approval an agent relays does, and leaves a decision as it is" |
| STATE-10 | `workers/api/test/api/owner-answers.test.ts` › "refuses any relayed answer on a closed approval but the owner’s report, so a person’s approval stays as given" |
| STATE-10 | `workers/api/test/api/http-decisions.test.ts` › "closes the approval as done by the person, read as done and not approved, and tells the waiting task no agent does it" |
| STATE-10 | `workers/api/test/api/http-decisions.test.ts` › "closes without a note, and refuses a task that is not an approval and a closed approval, writing nothing" |
| STATE-11 | `workers/api/test/api/http-decisions.test.ts` › "closes a decision on the pick, past an open blocker and another holder" |
| STATE-11 | `workers/api/test/api/http-decisions.test.ts` › "hands a task that is not a decision back to ready work with the answer as a comment" |
| STATE-11 | `workers/api/test/api/http-decisions.test.ts` › "refuses a second pick, and finishes an interrupted one for the same person and option" |
| STATE-12 | `workers/api/test/api/delivery.test.ts` › "goes from built to merged with its merge commit, then live, and a repeated signal moves nothing" |
| STATE-12 | `workers/api/test/api/delivery.test.ts` › "matches a commit the task closed with when the signal names a longer one" |
| STATE-12 | `workers/api/test/api/delivery.test.ts` › "completes a merge reported without its merge commit once a later merge names one" |
| STATE-12 | `workers/api/test/api/delivery.test.ts` › "stops a task of a project that does not deploy at merged" |
| STATE-12 | `workers/api/test/api/delivery.test.ts` › "starts at committed, moves on by each later signal, and never back" |
| STATE-12 | `workers/api/test/access/github-webhook.test.ts` › "records the pull request that shows a pushed commit, whose squash merge then moves the task" |
| STATE-12 | `workers/api/test/api/delivery.test.ts` › "moves a merged pull request there to live in a project that deploys, and one in another repository still waits for its deploy" |
| STATE-12 | `workers/api/test/api/delivery.test.ts` › "starts no delivery for a decision, and keeps a pull request it names as its link" |
| STATE-12 | `workers/api/test/api/delivery.test.ts` › "starts no delivery when it names only a link, whatever its work details name" |
| STATE-12 | `workers/api/test/access/github-webhook.test.ts` › "moves nothing when GitHub sends the same delivery again" |
| STATE-12 | `workers/api/test/access/github-webhook.test.ts` › "never moves a task back a stage" |
| STATE-12 | `workers/api/test/schema.test.ts` › "keeps a delivery on a task closed as done with a commit or pull request, and nowhere else" |
| STATE-13 | `workers/api/test/api/write-tools.test.ts` › "clears the helper and work details when the task closes or is released, and its history keeps them" |
| STATE-13 | `workers/api/test/api/write-tools.test.ts` › "updates the work from its holder’s comments, which move its last activity, and from nobody else’s" |
| STATE-13 | `workers/api/test/schema.test.ts` › "keeps a helper and work details only on a task someone holds that is not closed" |
| STATE-14 | `workers/api/test/api/http-decisions.test.ts` › "completes an equivalent outcome without changing ticks, notes or stuck marks, and tells waiting work to check it" |
| STATE-14 | `workers/api/test/api/write-tools.test.ts` › "opens a request the task waits on, with each step and its command stored apart, once" |
| STATE-14 | `workers/api/test/api/http-decisions.test.ts` › "records each tick with the person and the time, in any order, and frees the waiting task on the last" |
| STATE-14 | `workers/api/test/api/http-decisions.test.ts` › "marks where the person is stuck and why, tells the waiting task, and clears the mark on a tick" |
| STATE-14 | `workers/api/test/api/http-decisions.test.ts` › "refuses an approval of the request, a step it does not have and a closed request, writing nothing" |
| STATE-14 | `workers/api/test/engine/writes.test.ts` › "changes only the marks on its steps, never their text or commands, and only on a request" |
| STATE-14 | `workers/api/test/api/owner-answers.test.ts` › "closes on the owner’s report that they did the steps, and hands the waiting task back to agents" |
| STATE-15 | `workers/api/test/api/http-decisions.test.ts` › "closes the task as done by the person, whoever holds it, each criterion met or waived, with their reason" |
| STATE-15 | `workers/api/test/api/http-decisions.test.ts` › "closes with its own reason when the person gives none, and with no criteria on a task that has none" |
| STATE-15 | `workers/api/test/api/http-decisions.test.ts` › "refuses a criterion the task lacks, an unread or stale proposal, a closed task, a request and a task waiting on one, writing nothing" |
| STATE-15 | `workers/api/test/api/http-decisions.test.ts` › "is cleared by a reopen, whose history keeps it" |
| STATE-16 | `workers/api/test/api/read-tools.test.ts` › "names a held task stalled once its holder has done nothing on it for a day, or ever, and lists only those with stalled" |
| STATE-17 | `workers/api/test/api/write-tools.test.ts` › "pins a comment, and unpins earlier pinned comments of the same task, leaving its version" |
| STATE-17 | `workers/api/test/api/read-tools.test.ts` › "shows a task its epic's pinned comments and what its closed siblings left, newest first and capped" |
| STATE-17 | `workers/api/test/api/write-tools.test.ts` › "answers a claim on a task in an epic with the epic's pinned comments and its closed tasks' closes" |
| STATE-18 | `workers/api/test/access/github-webhook.test.ts` › "closes the task whose work names the pull request as done by the merge, with its proof, at merged" |
| STATE-18 | `workers/api/test/access/github-webhook.test.ts` › "remembers each GitHub delivery while acceptance keeps a task open" |
| STATE-18 | `workers/api/test/access/github-webhook.test.ts` › "leaves in progress a task labelled keep-open, an epic and a task with open tasks under it, saying why" |
| STATE-18 | `workers/api/test/access/github-webhook.test.ts` › "leaves in progress a task that waits on an open approval or a request to do steps" |
| STATE-18 | `workers/api/test/access/github-webhook.test.ts` › "closes nothing when the pull request that merged is one no task names" |
| STATE-18 | `workers/api/test/access/github-webhook.test.ts` › "leaves in progress a task whose pull request merged when GitHub names no merge commit" |
| STATE-18 | `workers/api/test/access/github-webhook.test.ts` › "closes a task once when GitHub sends the same merge again" |
| STATE-18 | `workers/api/test/access/github-webhook.test.ts` › "never closes a task in progress on a merge a sender reports through POST /api/delivery" |
| STATE-17 | `workers/api/test/schema.test.ts` › "lets a pinned comment be unpinned, and never pins an unpinned one again" |
| STATE-19 | `workers/api/test/api/write-tools.test.ts` › "lists the other work in progress that touches the same files, never refusing the claim" |
| STATE-20 | `workers/api/test/api/read-tools.test.ts` › "groups tasks in progress as active within the hour, quiet until a day and stalled after, and lists the groups asked for" |
| STATE-20 | `packages/domain/test/activity.test.ts` › "gives every activity case of the protocol its activity" |
| STATE-21 | `workers/api/test/api/read-tools.test.ts` › "groups tasks in progress as active within the hour, quiet until a day and stalled after, and lists the groups asked for" |
| AUTH-1 | `workers/api/test/api/http-decisions.test.ts` › "only a person signed in to the web app, whatever an agent or a service was granted" |
| AUTH-2 | `workers/api/test/access/approval.test.ts` › "keeps an agent named after the owner apart from the owner" |
| AUTH-2 | `workers/api/test/access/approval.test.ts` › "marks an owner whose own name starts like an agent’s, so the two never meet" |
| AUTH-3 | `workers/api/test/api/owner-answers.test.ts` › "keeps the record NoticeOS reads: who relayed it, the owner’s words, the question, the scope and the source" |
| AUTH-3 | `workers/api/test/api/owner-answers.test.ts` › "refuses an answer to a proposal that changed after the owner saw it, writing nothing" |
| AUTH-3 | `workers/api/test/api/owner-answers.test.ts` › "records a service’s answer only as relayed by the service, which cannot answer as a person" |
| AUTH-3 | `workers/api/test/api/http-decisions.test.ts` › "records an answer with the version its page showed, and refuses one whose proposal changed since, writing nothing" |
| AUTH-4 | `workers/api/test/api/owner-answers.test.ts` › "records the option the agent names and the quote as given, whatever the quote says" |
| AUTH-4 | `workers/api/test/api/http-decisions.test.ts` › "records a reply as given, never reading it as a pick of an option" |
| AUTH-4 | `workers/api/test/api/owner-answers.test.ts` › "refuses an answer that names no decision on a production approval, leaving it and its waiting task as they were" |
| AUTH-5 | `workers/api/test/api/owner-answers.test.ts` › "reopens a relayed approval on the owner’s dispute, withdraws it, tells the waiting task, and refuses the old relay" |
| AUTH-5 | `workers/api/test/api/owner-answers.test.ts` › "refuses a dispute of a person’s direct approval, even after an agent relays that the owner did the action" |
| AUTH-6 | `workers/api/test/api/owner-answers.test.ts` › "declines one approval as wont-do, tells the task waiting on it, and keeps its other approval blocking" |
| AUTH-6 | `workers/api/test/api/owner-answers.test.ts` › "refuses the owner’s report on an approval whose request changed after it was approved" |
| AUTH-7 | `workers/api/test/api/owner-answers.test.ts` › "closes completed and obsolete requests with evidence and returns routine work to agents" |
| AUTH-7 | `workers/api/test/api/owner-answers.test.ts` › "closes an open approval on the owner’s own completed action, granting no future action" |
| AUTH-8 | `workers/api/test/api/write-tools.test.ts` › "refuses what the task state forbids: a new choice set, a shipped card, a human label, a held hand-over" |
| AUTH-8 | `workers/api/test/api/http-writes.test.ts` › "refuses a claim with other changes, a close by status, an assignee with spaces around it, and a human label taken off" |
| AUTH-9 | `workers/api/test/api/owner-answers.test.ts` › "releases an assignment only with checked inactivity, keeps its progress, and loses to a new holder" |
| AUTH-9 | `workers/api/test/api/owner-answers.test.ts` › "releases a dormant assignment and keeps blocked and deferred work as it was" |
| AUTH-9 | `workers/api/test/api/takeover.test.ts` › "frees a stopped holder’s task for another agent only when its release names the current assignment" |
| AUTH-9 | `workers/api/test/api/http-decisions.test.ts` › "frees a task on the person’s call, keeping who held it and where the work stopped in a comment" |
| AUTH-9 | `workers/api/test/api/http-decisions.test.ts` › "keeps a blocked task’s status, and refuses a task nobody holds and a closed one, writing nothing" |
| AUTH-9 | `workers/api/test/api/http-decisions.test.ts` › "refuses a free naming the holder the page showed once another agent holds the task, writing nothing" |
| AUTH-10 | `workers/api/test/api/write-tools.test.ts` › "refuses a project the sender may only read, and one it cannot reach as if it did not exist" |
| AUTH-10 | `workers/api/test/api/http-writes.test.ts` › "refuses fields that break their rules, a project it cannot reach and one it may only read" |
| AUTH-11 | `workers/api/test/api/http-decisions.test.ts` › "only a person signed in to the web app, whatever an agent or a service was granted" |
| AUTH-11 | `workers/api/test/api/owner-answers.test.ts` › "closes the task as done, accepted by the owner and relayed by the agent, each criterion met or waived" |
| AUTH-11 | `workers/api/test/api/owner-answers.test.ts` › "refuses one from a sender that acts for no person, such as a service, writing nothing" |
| AUTH-11 | `workers/api/test/api/owner-answers.test.ts` › "opens the task again on the owner’s dispute, tells the waiting task, and refuses the disputed source" |
| AUTH-11 | `workers/api/test/api/http-decisions.test.ts` › "needs an approval or an acceptance an agent recorded" |
| INV-1 | `workers/api/test/api/write-tools.test.ts` › "lets exactly one of two agents claiming at once take the task (rule 1)" |
| INV-1 | `workers/api/test/engine/writes.test.ts` › "lets exactly one of two agents that read the same version claim the task, and records nothing for the other" |
| INV-2 | `workers/api/test/api/read-tools.test.ts` › "names a held task stalled once its holder has done nothing on it for a day, or ever, and lists only those with stalled" |
| INV-3 | `workers/api/test/engine/writes.test.ts` › "answers a repeated write with the same result, without a second change" |
| INV-3 | `workers/api/test/engine/writes.test.ts` › "refuses a key reused for a different request, or in another project" |
| INV-3 | `workers/api/test/api/write-tools.test.ts` › "answers a retry with the same claim, and refuses the key for a different claim" |
| INV-3 | `workers/api/test/api/http-writes.test.ts` › "answers a retried change once, and refuses its key for the same change to another task" |
| INV-3 | `workers/api/test/api/moves.test.ts` › "answers the same move sent again with its key, naming the old ids, without moving again" |
| INV-3 | `workers/api/test/engine/moves.test.ts` › "answers an earlier write repeated with its key after its task moved, with the task where it is now" |
| INV-4 | `workers/api/test/engine/moves.test.ts` › "plans again when a task it leaves in place changes before its batch, moving nothing until then" |
| INV-4 | `workers/api/test/engine/writes.test.ts` › "refuses a write based on an older version (rule 2)" |
| INV-4 | `workers/api/test/api/write-tools.test.ts` › "reads the task again when another write changed it first (rule 2), and gives up after a few tries" |
| INV-4 | `workers/api/test/api/http-writes.test.ts` › "returns HTTP 503 when every attempt loses to a concurrent write" |
| INV-4 | `workers/api/test/api/http-writes.test.ts` › "refuses an edit made from an older copy of the task, naming the current version and changing nothing" |
| INV-4 | `workers/api/test/api/write-tools.test.ts` › "refuses an edit made from an older copy of the task, naming the current version and changing nothing" |
| INV-4 | `workers/api/test/schema.test.ts` › "refuses an update that does not raise the version by one" |
| INV-5 | `workers/api/test/schema.test.ts` › "writes nothing, history included, when the version has moved on" |
| INV-5 | `workers/api/test/engine/writes.test.ts` › "answers again once a refused write is retried with its key, as a new attempt" |
| INV-5 | `workers/api/test/engine/moves.test.ts` › "when a parent is in another project, a task would go under itself, or a task changed since it was read" |
| INV-6 | `workers/api/test/schema.test.ts` › "never deletes a task" |
| INV-6 | `workers/api/test/schema.test.ts` › "never edits or deletes history" |
| INV-6 | `workers/api/test/schema.test.ts` › "never edits or deletes a comment" |
| INV-6 | `workers/api/test/schema.test.ts` › "lets a pinned comment be unpinned, and never pins an unpinned one again" |
| INV-6 | `workers/api/test/schema.test.ts` › "keeps a task in its project" |
| INV-6 | `workers/api/test/schema.test.ts` › "refuses a new id without the new project’s prefix, a new id in the same project, and a new creation time" |
| INV-6 | `workers/api/test/schema.test.ts` › "never removes a former id, nor points it at a task it did not move to, and moves history and comments only with their task" |
| INV-7 | `workers/api/test/api/write-tools.test.ts` › "shows proof none on a %s done without evidence and warns its closer" |
| INV-7 | `workers/api/test/api/write-tools.test.ts` › "counts a link, a commit or pull request, or the ones its holder recorded, as proof, and exempts decisions and epics" |
| INV-7 | `workers/api/test/api/http-decisions.test.ts` › "closes the task as done by the person, whoever holds it, each criterion met or waived, with their reason" |
| INV-7 | `workers/api/test/api/http-decisions.test.ts` › "closes the approval as done by the person, read as done and not approved, and tells the waiting task no agent does it" |
| INV-8 | `workers/api/test/engine/ready.test.ts` › "holds a task until every task blocking it is closed" |
| INV-9 | `workers/api/test/engine/writes.test.ts` › "reopens a closed task with no close left on it, and keeps the earlier close in history (rule 6)" |
| INV-10 | `workers/api/test/api/read-tools.test.ts` › "list held tasks before the writing checklist, most recently active first, with the branch and next step" |
| INV-10 | `workers/api/test/api/read-tools.test.ts` › "show the writing checklist, template tool and as many held tasks as fit within the budget" |
| INV-11 | `workers/api/test/api/write-tools.test.ts` › "sets the one link between two tasks, changing blocks to related in one call, and removes it" |
| INV-11 | `workers/api/test/engine/ready.test.ts` › "refuses a blocks link that would close a loop, directly or through other tasks" |
| INV-11 | `workers/api/test/engine/ready.test.ts` › "refuses a parent that would make a task its own ancestor" |
| INV-11 | `workers/api/test/api/write-tools.test.ts` › "records which pull request merges first, on both tasks, holding neither out of ready work" |
| INV-12 | `workers/api/test/api/http.test.ts` › "reads its changes, newest first" |
| INV-12 | `workers/api/test/api/http.test.ts` › "names the closer and the claimer with the models they named" |
| INV-12 | `workers/api/test/api/read-tools.test.ts` › "keeps the actor, model and timestamp for each historical change" |
| INV-13 | `packages/domain/test/actors.test.ts` › "gives every actor in spec/naming.json its kind and display name: $actor" |
| INV-13 | `packages/domain/test/actors.test.ts` › "keys an agent and a person of the same name apart, and every spelling of one agent together" |
| INV-13 | `packages/domain/test/actors.test.ts` › "gives every model in spec/naming.json its id and display name: $model" |
| EXT-1 | `workers/api/test/engine/tasks.test.ts` › "merges metadata, removing a key set to null" |
| EXT-2 | `workers/api/test/engine/fields.test.ts` › "refuses a key the project has used, retired or not, and a definition that breaks a rule" |
| EXT-2 | `workers/api/test/engine/fields.test.ts` › "takes no new values, keeps the values tasks carry and their history, and lets a value be taken off" |
| EXT-2 | `workers/api/test/engine/fields.test.ts` › "refuses a value of the wrong type with a sentence naming the field and its type" |
| EXT-3 | `workers/api/test/api/read-tools.test.ts` › "names the argument a misnamed one most likely means" |
| EXT-3 | `workers/api/test/api/http.test.ts` › "refuses a parameter it does not take, a repeated one, and a missing or unknown project" |
| EXT-4 | `workers/api/test/schema.test.ts` › "refuses a type the model does not have" |
| EXT-4 | `workers/api/test/schema.test.ts` › "refuses a resolution the model does not have" |
| EXT-4 | `workers/api/test/schema.test.ts` › "refuses a history event kind the model does not have" |
| EXT-5 | `workers/api/test/engine/epics.test.ts` › "keeps an epic open when a discovery arrives as its last child closes" |
| EXT-5 | `workers/api/test/api/write-tools.test.ts` › "keeps an expanding audit accountable across batches and distinguishes independent discoveries" |
| EXT-5 | `workers/api/test/api/http-decisions.test.ts` › "suggests a closed source with multiple unresolved findings within writable active Areas" |
| EXT-6 | `workers/api/test/api/http-writes.test.ts` › "promotes an existing task through HTTP and MCP and keeps its work in place" |
| VER-3 | `workers/api/test/api/write-tools.test.ts` › "offers NoticeOS's task tools with every argument they took, requiring none they did not" |
| MCP-1 | `workers/api/test/api/read-tools.test.ts` › "show the writing checklist, template tool and as many held tasks as fit within the budget" |
| MCP-2 | `workers/api/test/api/write-tools.test.ts` › "answers the same new task sent again without a key with its first result, while it is unchanged and for a day" |
| MCP-2 | `workers/api/test/api/write-tools.test.ts` › "runs the same write sent again without a key once the task has changed since its answer" |
| MCP-3 | `workers/api/test/api/read-tools.test.ts` › "refuses a call that names no workspace from a sender who reaches several, listing them" |
| HTTP-1 | `workers/api/test/api/http.test.ts` › "refuses a parameter it does not take, a repeated one, and a missing or unknown project" |

## Rules with no test, or part of one

Each of these is a gap in Ntasks's own tests today. The conformance suite
checks most of them from outside; `pnpm --filter @ntasks/spec run
conformance -- --list` lists its checks by rule.

| Rule | What no test covers |
|---|---|
| VER-1, VER-2 | Rules of this document, which the schema test checks for the `$id`s |
