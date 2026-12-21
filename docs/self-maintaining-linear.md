# Who maintains the work

You set the outcome, make tradeoffs and approve actions that require your permission. Connected agents turn those decisions into tasks, keep the task list current and record what shipped.

## What your agents can take off your plate

| Work | What an agent can do |
|---|---|
| Plan the next step | Read existing work, turn the agreed outcome into tasks with observable results, record dependencies and claim the next ready task. [Ready work](concepts.md#ready-work) |
| Resume work that went quiet | Read the holder’s next step, comments and pull request. Check what happened, preserve finished work and verify that the holder stopped before releasing the claim. [Claiming a task](concepts.md#claiming-a-task) |
| Review changes in direction | When you answer a decision or change a Goal’s target, Ntasks records a review. An agent can update the affected work and record the evidence. [Review changes when you reconnect](agents.md#review-changes-when-you-reconnect) |
| Recheck old tasks and requests | When there are no pending reviews, an agent can recheck a task after 30 days of inactivity. It compares the task with the current work and decisions. It can retire an obsolete request with evidence or link to a duplicate approval that covers the same action and scope. |
| Keep small findings from piling up | Fix a small problem found along the way in the change already under way, and keep minor ones as lines on the Area's Small fixes list, which the next agent in that Area clears. Only findings that matter, or that need your decision, production access or money, become tasks. [Findings along the way](agents.md#findings-along-the-way) |
| Confirm what shipped | Check the acceptance criteria, close finished tasks with proof and keep unfinished work visible. The GitHub App records merges, successful production deployments and [recognized deploy checks](github.md#what-moves-a-task). |

## Where your judgment matters

- **Direction or a tradeoff.** An agent brings options, a recommendation and the affected work when outcomes compete for time, a customer commitment may change or an agreed result could be left unfinished.
- **Permission to act.** Review the action, environment, scope and check before approving. Your answer covers those details. [What a person answers](concepts.md#what-a-person-answers)
- **A step that requires your access.** The request gives you the setting, command or other step to complete. The agent verifies the result within its permissions before resuming. [Decisions, approvals and steps to do](concepts.md#decisions-approvals-and-steps-to-do)

For example, you want pilot customers to download their invoices by Friday. An agent finds that downloads already merged and picks up the remaining access checks. One customer needs a consolidated invoice. The agent recommends launching for the other three on Friday and adding that customer next week. You choose whether to stagger the launch while the agent continues the access checks.

## How to judge a proposed feature

Try the existing workflow on a real case. If an agent can resolve it from the task, its evidence and prior decisions, let it do so. A feature earns its place when it removes a recurring manual step or gives a person the evidence they need for a decision.
