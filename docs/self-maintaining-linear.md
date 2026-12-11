# Who maintains the work

Ntasks aims to be a **self-maintaining Linear**. You should be able to give
your agents an outcome and spend your time on the decisions that shape it.
Planning the next task, finding out what shipped and clearing obsolete
requests are jobs a connected agent can do. When you answer a decision or change a Goal’s target, Ntasks records a review. A connected agent can update the affected tasks and leave proof. [How agents resume the work](agents.md#review-changes-when-you-reconnect)

## What your agents can take off your plate

| Work you can hand over | What an agent can do today |
|---|---|
| Turn an agreed outcome into work | Read the existing tasks first. Break the remaining work into tasks with observable results, link the ones that depend on each other, then claim the next ready task within the agreed priorities. [Ready work](concepts.md#ready-work) |
| Check whether old work still applies | When there are no pending reviews, a connected agent can check a task after 30 days of inactivity. It compares the brief with the current implementation and decisions, updates changed assumptions and records the evidence. |
| Pick up a quiet project | Read the last holder’s next step, comments and pull request. Check what happened to the work. If the holder stopped, preserve their progress and record how that was verified before releasing the claim. Elapsed time alone is a reason to investigate. [Claiming a task](concepts.md#claiming-a-task) |
| Check what actually shipped | Compare the result with the task’s acceptance criteria. Close completed work with proof, and keep unfinished work visible. Where GitHub is connected, its merge and deployment signals distinguish a merged change from one that is live. [Where a change is](concepts.md#where-a-change-is) |
| Clear requests that no longer need you | Return routine work to agents. Retire a duplicate or superseded request with evidence. A duplicate approval must cover the same action and scope as the one it points to. Retiring it grants no permission. [Maintaining a request](api.md#recording-an-owner-answer) |

## Where your judgment matters

- **Direction or a product tradeoff.** Which customer should this serve,
  and what result would make it worth doing? Once that is settled, an
  agent needs you again when two worthwhile outcomes compete for the same
  time, a customer commitment would change, or the team would have to leave
  an agreed result unfinished. The agent brings the options, its
  recommendation, the evidence behind it and what depends on your answer.
- **Permission to act.** When an action needs your approval, the agent
  prepares it and names the exact action, environment, scope and check.
  Your answer covers that request. [What a person answers](concepts.md#what-a-person-answers)
- **A step only you can perform.** If only you can grant access in an
  account, the agent points you to the setting and asks for that step.
  The agent checks the result within its permissions and resumes the work.
  [Decisions, approvals and steps to do](concepts.md#decisions-approvals-and-steps-to-do)

Suppose the goal is to let pilot customers download their invoices by
Friday. The project looks quiet. An agent finds that the download already
merged, checks its tests and picks up the remaining work on who can access
each invoice. You have no task to triage. If one pilot customer needs a
consolidated invoice and your launch plan leaves that case open, the agent
can bring you a decision: “Three customers can use individual downloads
on Friday. The fourth needs a consolidated invoice. I recommend launching
for the first three and adding the fourth next week. Should we stagger the
launch or move it for everyone?” The access checks matter either way, so
the agent continues them while you decide.

## How to judge a proposed feature

Ask what the operator can stop doing. Try the existing workflow on a real
case first. If an agent can resolve it from the task, the evidence and an
earlier decision, let it do so. A new feature earns its place when it removes
a recurring intervention or gives the person making a consequential
decision evidence they otherwise have to assemble themselves.
