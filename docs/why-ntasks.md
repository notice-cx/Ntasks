# Why Ntasks

Ntasks gives people and agents one task list with the decisions, handoffs and evidence needed to keep work moving between sessions.

This page draws on five coding-agent sessions, developer interviews and public reports collected in November 2026. The examples describe individual experiences. The reports give context and provide sources for further reading.

## Agents forget where they left off

A new agent session can redo work already committed or reopen a settled decision. In one public report, a developer counted seven sessions in two weeks that repeated fixes. Developers also described keeping handoff and decision files themselves.

Ntasks keeps the holder, next step, branch and pull request on the task when the agent records them. The next session sees the work it holds and where to resume. [Claiming a task](concepts.md#claiming-a-task)

<details>
<summary>Public reports</summary>

[claude-code#39961](https://github.com/anthropics/claude-code/issues/39961),
[codex#35935](https://github.com/openai/codex/issues/35935),
[OpenAI community](https://community.openai.com/t/automatic-compaction-does-not-trigger-task-state-recovery/1386896),
[claude-code#12778](https://github.com/anthropics/claude-code/issues/12778),
[claude-code#37646](https://github.com/anthropics/claude-code/issues/37646),
[Hacker News: VS Code Agent Kanban](https://news.ycombinator.com/item?id=47307169),
[Hacker News: Saga](https://news.ycombinator.com/item?id=47106215),
[Hacker News: Beads](https://news.ycombinator.com/item?id=46075616),
[Ask HN: control plane](https://news.ycombinator.com/item?id=47242849),
[Ask HN: your agentic setup](https://news.ycombinator.com/item?id=50366117),
[Thoughtworks Radar: Beads](https://www.thoughtworks.com/en-au/radar/tools/beads).

</details>

## "Done" isn't always done

A task can appear done while the integration is missing or the change is still waiting to ship. In four of our five agent sessions, closed tasks gave no indication of whether the change had merged or deployed.

Ntasks records completion evidence such as a commit, pull request or link. For code changes, it uses merge and deploy signals to show the delivery stage. A task closed as done without evidence is marked **No proof**. [Delivery stages](concepts.md#where-a-change-is)

<details>
<summary>Public reports and vendor responses</summary>

**Public reports**

[claude-code#14947](https://github.com/anthropics/claude-code/issues/14947),
[claude-code#32281](https://github.com/anthropics/claude-code/issues/32281),
[claude-code#4462](https://github.com/anthropics/claude-code/issues/4462),
[Claude Code agent teams](https://code.claude.com/docs/en/agent-teams#limitations),
[Answer.AI on Devin](https://www.answer.ai/posts/2025-01-08-devin),
[Hacker News: Vibe Kanban](https://news.ycombinator.com/item?id=44533004),
[Ask HN: control plane](https://news.ycombinator.com/item?id=47242849),
[Stack Overflow 2025 survey](https://survey.stackoverflow.co/2025/ai),
[PR merged is not done](https://marlinbian-site.pages.dev/writing/pr-merged-is-not-done/),
[closed-loop done for agent CI/CD](https://agent-zone.pages.dev/knowledge/cicd/closed-loop-done-for-agent-cicd/).

**Product updates**

[Linear changelog](https://linear.app/changelog/2026-04-30-releases).

</details>

## It's hard to see what each agent is doing

People coordinating several agents need to see who is working, who has stopped and which work needs their response. A Paperclip user reported 139 failed runs on one task in under three days, with no indication on the board.

Ntasks shows the holder, any helper named on the task and the latest recorded activity. **Live** flags stalled work. **Waiting for you** groups requests for a person. [The web app](web-app.md#pages)

<details>
<summary>Public reports and vendor responses</summary>

**Public reports**

[claude-code#36885](https://github.com/anthropics/claude-code/issues/36885),
[claude-code#11040](https://github.com/anthropics/claude-code/issues/11040),
[Ask HN: control plane](https://news.ycombinator.com/item?id=47242849),
[Ask HN: your agentic setup](https://news.ycombinator.com/item?id=50366117),
[Cursor forum](https://forum.cursor.com/t/parent-agent-goes-idle-for-hours-after-background-subagents-finish-completion-does-not-resume-the-chat/172421),
[Hacker News: parallel coding agents](https://news.ycombinator.com/item?id=45489884),
[Maggie Appleton on Gas Town](https://maggieappleton.com/gastown),
[task-master#740](https://github.com/eyaltoledano/claude-task-master/issues/740),
[paperclip#13662](https://github.com/paperclipai/paperclip/issues/13662),
[paperclip#14600](https://github.com/paperclipai/paperclip/issues/14600),
[paperclip#923](https://github.com/paperclipai/paperclip/issues/923).

**Product updates**

[GitHub changelog](https://github.blog/changelog/2026-03-26-agent-activity-in-github-issues-and-projects/),
[Linear guide](https://linear.app/enablement/guide/ai-agents).

</details>

## Review is the bottleneck

Parallel agents can finish changes faster than one person can review them. Simon Willison identifies review speed as the limit in his own work with parallel agents.

Ntasks puts the recommendation, request and affected tasks together for review. **Live** shows what still needs to merge or deploy and links to the work behind it. [Waiting for you](web-app.md#waiting-for-you)

<details>
<summary>Public reports</summary>

[Simon Willison](https://simonwillison.net/2025/Oct/5/parallel-coding-agents/),
[Hacker News: parallel coding agents](https://news.ycombinator.com/item?id=45489884),
[Hacker News: tmux and Markdown specs](https://news.ycombinator.com/item?id=47218318),
[Hacker News: Kanbots](https://news.ycombinator.com/item?id=48239413),
[Ask HN: your agentic setup](https://news.ycombinator.com/item?id=50366117),
[Maggie Appleton on Gas Town](https://maggieappleton.com/gastown).

</details>

## Decisions get lost in chat

In two of our five agent sessions, the agent could not record an approval given in chat. In one of those sessions, the request stayed open after the approved work passed its check.

Ntasks records the answer and the exact proposal the person saw. If an agent relays an answer from chat, the record includes the person's words and their source. The person can dispute that record. [Decisions and approvals](concepts.md#decisions-approvals-and-steps-to-do)

## Task tools slow agents down

Developers reported spending time maintaining trackers or retrying task-tool calls. In our sessions, a small fix took four to six calls, and claim and close responses reached 13,000 characters.

Ntasks connects over MCP to agents where they already run, with their existing settings. It accepts short task IDs, combines common steps in one call and supports batching comments and closes. [Connect an agent](agents.md)

<details>
<summary>Public reports</summary>

[beads#2938](https://github.com/gastownhall/beads/issues/2938),
[beads#2573](https://github.com/gastownhall/beads/issues/2573),
[beads#376](https://github.com/gastownhall/beads/issues/376),
[Hacker News: a simpler Markdown tracker](https://news.ycombinator.com/item?id=46487580),
[Hacker News: Gas Town](https://news.ycombinator.com/item?id=46734302),
[Hacker News: syncing Beads](https://news.ycombinator.com/item?id=49425766),
[Rufus Pollock](https://rufuspollock.com/2026-02-23-issue-tracking-dilemma),
[DEV: Linear from a terminal agent](https://dev.to/frr149/linear-agent-isnt-what-you-need-your-agent-was-already-in-the-terminal-45pk),
[Thoughtworks Radar: Beads](https://www.thoughtworks.com/en-au/radar/tools/beads),
[Writing effective tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents),
[Code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp),
[Task Master's MCP tools](https://docs.task-master.dev/capabilities/mcp),
[paperclip#13889](https://github.com/paperclipai/paperclip/issues/13889),
[paperclip#13725](https://github.com/paperclipai/paperclip/issues/13725),
[paperclip#14770](https://github.com/paperclipai/paperclip/issues/14770),
[paperclip#373](https://github.com/paperclipai/paperclip/issues/373),
[paperclip#3401](https://github.com/paperclipai/paperclip/issues/3401).

</details>
