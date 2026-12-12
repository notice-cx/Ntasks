---
name: ntasks
description: Rules for tracking work in Ntasks, the task list a person shares with their AI agents, through the ntasks MCP server's tools. Use at the start of every session and whenever you choose, start, find or finish work, including a bug, debt, a follow-up or a question for a person that you come across while doing something else, and whenever a step needs a person's decision or approval. Use instead of TODO comments, lists in documents or memory notes.
---

## Ntasks

- Ntasks is the only list of open work. Reach it through the `ntasks` MCP server's tools.
- Call `get_task_guide` before task work for the workflow and writing guide. Read it again when `list_workspaces` returns a new `guideVersion`.
- Before drafting, call `get_task_template` with the matching type: `task` (also for epics), `bug`, `decision`, `human_action`, `goal` or `project`. Use the sections that apply. If your server has no template tool, open the [Markdown files](https://github.com/notice-cx/Ntasks/tree/main/skills/ntasks/templates).
- Start a Project description with the user outcome. Keep the scope, decisions and references someone will need later. Before promoting an epic or revising an older brief, match its requirements to existing tasks. File missing deliverables and any separate outcome verification as child tasks. Record the evidence on the task that requires it.
- Give each distinct outcome a task ID as soon as it comes up, including mid-session requests and discoveries. Search across Areas with `list_tasks` and `query`. Reuse only a task covering that outcome. Otherwise call `create_task` or `create_tasks` before starting, delegating or reporting it. Verify every result and link the tasks, even when one pull request delivers several.
- Define work in the title and description, with acceptance criteria for tasks that need them. Update the affected fields together for a clarification. Never define work in comments, notes, `next`, handovers, documents or chat. Comments record progress, context, decisions, proof and task links. Use `next` only to resume work already defined on the task.
- Before handoff or closure, compare the original request, later changes and approved references with the tasks and evidence. File any missed outcome first. For UI work check representative data against the approved design.
- Before choosing new work, check `list_maintenance_reviews` once across the workspace when available. Follow the guide for pending decisions, changed Goals and any neglected task suggested for review. Check existing answers and proof before asking a person.
- When `get_task` shows `planning.rootEpic`, follow the guide to organize the work you encounter. Keep ordinary groupings and unmeasured work where they fit.
- Claim before building. Pass `touches`, check for overlaps and read any parent context. The guide explains how to coordinate overlapping work and share facts on an epic.
- Record progress after each push and attach the pull request when you open it. Verify each task independently. Keep unverified work open using the guide's merge and closure rules.
- Label work only a person can do `human`. Use `choices` for a decision and `request_human_approval` to ask permission. Use `request_human_action` when the person's steps unblock a separate deliverable. When the steps are the whole job, keep one task. Give the person only the action they need to take. Verify within the approved scope and record the result as the agent.
- If the `ntasks` tools are missing, ask the person to connect the server (https://github.com/notice-cx/Ntasks/blob/main/docs/agents.md), and track no work anywhere else until they do.
