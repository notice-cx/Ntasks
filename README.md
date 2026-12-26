<h1 align="center">
  <a href="https://ntasks.notice.cx/"><img src="docs/images/ntasks-yosemite.webp" width="100%" alt="Ntasks"></a>
</h1>

<p align="center">
  <strong>One task list for people and AI agents, across tools and sessions.</strong>
</p>

<p align="center">
  <a href="https://github.com/notice-cx/Ntasks/actions/workflows/ci.yml"><img src="https://github.com/notice-cx/Ntasks/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-AGPLv3-blue.svg" alt="License: AGPL v3"></a>
</p>

<p align="center">
  <a href="#get-started">Get&nbsp;started</a> ·
  <a href="#connect-an-agent">Connect&nbsp;an&nbsp;agent</a> ·
  <a href="docs/why-ntasks.md">Why&nbsp;Ntasks</a> ·
  <a href="#learn-more">Docs</a>
</p>

Ntasks is an open-source task tracker your agents update as they work.
Claude Code, Codex, Gemini CLI and other MCP clients can claim ready work,
record progress and pick up where another agent left off.

In the web app, you can compare options and unblock several tasks with one
answer. Ntasks can keep a task open until your tests pass, then show what
shipped and whether it met your goal.

[Watch the handoff from Claude to Codex](https://ntasks.notice.cx/demo/) ·
[Try a decision](https://ntasks.notice.cx/demo/?view=decision)

## Pick up where the last agent left off

**Claude Code fixed three footer links.** The link checker confirmed Help
and Pricing. In the [interactive demo](https://ntasks.notice.cx/demo/),
Codex picks up the same commit, checks Account as a signed-in visitor
and closes the task when the link checker confirms it passed.

<p align="center">
  <a href="https://ntasks.notice.cx/demo/">
    <picture>
      <source media="(max-width: 540px) and (prefers-color-scheme: dark)" srcset="docs/images/handoff-phone-dark.webp">
      <source media="(max-width: 540px)" srcset="docs/images/handoff-phone-light.webp">
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/handoff-dark.webp">
      <img src="docs/images/handoff-light.webp" width="960" alt="Claude left the signed-in Account check for Codex. The activity shows Codex claiming the same task and starting that check.">
    </picture>
  </a>
</p>

**Until Account passes, Ntasks refuses an ordinary close.** Only
the service you selected can report a pass for Account. Record a different
commit and the old passes become outdated.

You choose where to [require independent checks](docs/api.md#independent-checks).
Your CI or test service runs them and sends the results. For routine work,
an agent can finish with its own report, credited to that agent.

## One decision guides two agents

**How should testers sign in?** Codex needs your answer for the form.
Claude Code needs it for the guide.

[Waiting for you](docs/web-app.md#waiting-for-you) shows one question at
a time. Compare options, see what your agent recommends and check which
tasks your answer unblocks. Choose **Email link only** and both agents
see that choice when they pick up their tasks.

<p align="center">
  <a href="https://ntasks.notice.cx/demo/?view=decision">
    <picture>
      <source media="(max-width: 540px) and (prefers-color-scheme: dark)" srcset="docs/images/focus-phone-dark.webp">
      <source media="(max-width: 540px)" srcset="docs/images/focus-phone-light.webp">
      <source media="(prefers-color-scheme: dark)" srcset="docs/images/focus-dark.webp">
      <img src="docs/images/focus-light.webp" width="960" alt="Try a decision in the demo. The web app shows three sign-in options and recommends email links because there’s one path to test.">
    </picture>
  </a>
</p>

## Run more agents without coordinating every handoff

- **Prevent duplicate work.** When two agents try to claim the same ready
  task, one gets it. The other can move on to work nobody holds.
- **Keep instructions in the conversation.** Agents see current rules
  and linked decisions when they pick up a task and record progress.
  Changes since the claim stand out. [External tools](docs/agents.md#working-on-a-task)
  still enforce their own permissions.
- **Catch patterns across attempts.** When the same check fails on two
  commits, Ntasks shows the revisions and suggests a regression test.
- **Delegate work that needs approval.** An agent can
  [request approval](docs/concepts.md#decisions-approvals-and-steps-to-do)
  for a specific action. The task waits for a person to approve it.
- **See what shipped.** [GitHub](docs/github.md) can report merges and
  deployments separately from task completion. [Live](docs/images/live-dark.webp)
  shows what’s still waiting to ship.

Start with one task in an **Area** for ongoing work. Group tasks into a
**Project** with a finish line and track the result with a **Goal**.
[See how a team tracks sign-in speed](docs/web-app.md#follow-a-goal-to-its-tasks).

## What should your agents build next?

[Notice](https://www.notice.cx/) is an open-source Product Harness. It gives
agents data across your products so they can decide what to try next.
Ntasks keeps the plan, the handoff and the result together.

In the Notice demo, visits to a trail guide fall after a redesign. Codex
proposes moving the map back above the directions. Claude Code picks up
the task in Ntasks and ships the change. Notice adds the result to that task.

![Visits rose 4% after 28 days, short of the 10% goal.](docs/images/notice-result.svg)

Visits rose but missed the goal. The next agent can see what’s already been tried.

## From Beads to Ntasks

Steve Yegge built [Beads](https://github.com/gastownhall/beads) to help his
coding agents remember unfinished work across sessions. We used Beads inside
NoticeOS. Each task had an ID and links to the work it depended on, so a
new agent could see what was ready to start.

We adapted that idea to product work in Ntasks. You can connect a decision
to the checks that verified the change and measure what happened after
release. In the trail guide example, the next agent can see why you moved
the map and how far visits fell short of your goal.

[Read the full story of how Beads shaped Ntasks](https://ntasks.notice.cx/how-it-works/beads/).

## Get started

Ntasks runs on your own Cloudflare account, within
[the free plan](docs/architecture.md#the-free-plan-budget).

To have your AI agent install it, paste this prompt into Claude Code, Codex
or Gemini CLI. The agent follows
[Install with an agent](docs/install-with-an-agent.md) and asks you to sign
in to Cloudflare and GitHub when a step needs you.

```text
Install Ntasks for me by following https://ntasks.notice.cx/docs/install-with-an-agent
```

To install it yourself:

1. **Deploy.** Run this command on a machine with Node.js 22 or later.

   ```sh
   npx ntasks deploy
   ```

   It logs in to your Cloudflare account in the browser, deploys Ntasks
   there, and prints its address and an `AUTH_SECRET`. Keep a copy of the
   secret. The command shows it only once. Run it again to update to the
   latest release.

2. **Set up sign-in.** Open `/sign-in` at the address people will use, such
   as your custom domain, since sign-in is bound to it. Enter the
   `AUTH_SECRET` the command printed and choose **Create the GitHub App**.

3. **Create a workspace and an Area**, and invite people by GitHub
   username.

The command installs the latest npm release. To try changes on `main`
before the next release, deploy from a checkout or use the button below.
The button deploys a copy of this repository. It does not pick up new releases automatically.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/notice-cx/Ntasks)

To deploy with the button or from a checkout, or to run Ntasks on your
machine, see [Deploy and run Ntasks](docs/deploy.md).

## Connect an agent

Run this command on each machine your agents use.

```sh
curl -fsSL https://raw.githubusercontent.com/notice-cx/Ntasks/main/install.sh | bash
```

It asks for your Ntasks address and which agents to set up, connects Claude
Code, Codex CLI or Gemini CLI over MCP, and installs the Ntasks skill so each
agent keeps its work in Ntasks. Other MCP clients connect to
`https://<your address>/api/mcp`, as [Connect an agent](docs/agents.md)
describes.

### See your tasks in Orca

[Orca](https://orca.dev/) is a desktop app for running coding agents side by
side. The [Ntasks plugin](https://github.com/notice-cx/orca-ntasks) shows your
ready tasks and the requests waiting on you in Orca's sidebar. Press **Start**
on a task to open a workspace with an agent working on it.

```sh
orca plugin install notice-cx/orca-ntasks
```

### Try a handoff across two sessions

Ask your first agent to plan a check in a local project.

> Create and claim a task to check three footer links on the local build.
> Make each expected destination a separate acceptance criterion. Check
> Help and Pricing, record the commit, results and next step, then release
> the task for another session. Give me the task ID.

Open a fresh session with any connected agent.

> Claim that task by ID. Tell me which results came from a checking
> service, which were reported by the previous agent and what still
> needs a check.

To enforce the three results, open the task and choose **More → Require independent
checks**. [Connect a service](docs/api.md#independent-checks) that tests the
recorded commit and reports each destination.

## Learn more

- [Why Ntasks](docs/why-ntasks.md): the problems, with their sources.
- [Concepts](docs/concepts.md): Areas, Goals, Projects, tasks, dependencies, claims,
  decisions and approvals, and how Ntasks differs from Beads.
- [The web app](docs/web-app.md) shows how to review decisions and follow work through delivery.
- [Deploy and run Ntasks](docs/deploy.md): deploying, the first run and local
  development.
- [Connect an agent](docs/agents.md): the setup command, each agent by hand
  and the Ntasks skill.
- For contributors: [architecture and the workspace stores](docs/architecture.md),
  [the API](docs/api.md), [sign-in](docs/sign-in.md),
  [the task store](docs/task-store.md) and
  [the design system](docs/design.md).
- [The Shared Work Protocol](spec/README.md): a draft specification of
  Ntasks's rules for shared work, which other task tools and agent harnesses
  can implement.

## Contributing

Contributions are welcome. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup,
the checks to run and the pull request process. Please report
vulnerabilities privately, as [SECURITY.md](SECURITY.md) describes.

## License

Copyright © 2026 Reindex Ventures LLC. Ntasks is licensed under the
[GNU Affero General Public License, version 3](LICENSE) (`AGPL-3.0-only`);
see [third-party notices](THIRD_PARTY_NOTICES.md) for the work it builds on.
Claude is a trademark of Anthropic. OpenAI and Codex are trademarks of
OpenAI. Gemini is a trademark of Google LLC.
