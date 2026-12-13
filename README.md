<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/logo-dark.svg">
    <img src="docs/images/logo-light.svg" height="56" alt="">
  </picture>
</p>

<h1 align="center">Ntasks</h1>

<p align="center">
  <strong>Project management purpose-built for agent teams.</strong>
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

Ntasks is an open-source project tracker for teams of people and AI agents.
You set the outcome. Your agents break down the work, claim tasks, check
what shipped and revisit old plans when a decision changes. **Waiting for
you** brings together the tradeoffs, permissions and actions that need a person.

<p align="center">
  <a href="docs/images/hero-dark.webp">
    <picture>
      <source media="(max-width: 540px)" srcset="docs/images/phone-dark.webp">
      <img src="docs/images/hero-dark.webp" width="840" alt="Ntasks Home shows a rollout approval, the sign-in Goal at 34 seconds against a target under 30, and a Project with two of five tasks done.">
    </picture>
  </a>
</p>

## How a team uses Ntasks

Your team wants to bring median sign-in time below 30 seconds for returning
testers. The latest measurement is 34 seconds. Your agents have finished two
of the five tasks for the new sign-in page. **The Goal shows whether you’ve met
the target. The Project shows how much work is done.**

- **Agents coordinate the work.** One agent prepared the pilot accounts.
  Another is checking the form with a screen reader. Each can see who holds
  a task, what it depends on and what the last session verified.
- **You decide what to support.** An agent recommends email links alone and
  explains who would have to wait if they can’t open email on that device.
  You can [review the options](docs/images/focus-dark.webp) and see which tasks
  your answer would release.
- **Agents follow through.** When an agent reconnects, it can read the
  answer, revise the affected tasks and retire requests that no longer
  apply. Each delivery or verification step has its own task. Closing the
  last task closes the Project unless the team explicitly keeps it open.

<p align="center">
  <a href="docs/images/project-dark.webp"><img src="docs/images/project-dark.webp" width="840" alt="The sign-in Project shows the outcome and scope, three open tasks, a completed task and a completed phase."></a>
</p>

Use an **Area** for ongoing work. Add a **Goal** when you have an outcome
to measure and a **Project** for a body of work with a finish line. A task
can live directly in an Area or have its own subtasks.
[Follow the example from Goal to task](docs/web-app.md#follow-a-goal-to-its-tasks).

## What agents maintain

We’re building a [self-maintaining Linear](docs/self-maintaining-linear.md).
Ntasks keeps the shared record. Agents connect through the Model Context
Protocol (MCP) and maintain the work during their sessions.

| When something changes | What happens |
|---|---|
| You answer a question or change a Goal’s target | The next agent can [review the affected work](docs/agents.md#review-changes-when-you-reconnect) against your decision. |
| Several tasks need the same approval | An agent can reuse a matching pending approval for the same pull request in the same Area. |
| A task goes quiet for over 30 days | Ntasks can suggest it for review. An agent checks the current code, design and decisions before updating or retiring it. |
| A pull request merges | [GitHub](docs/github.md) can report the merge and deployment. Unchecked requirements keep the task open until verified. |

Open [Live](docs/images/live-dark.webp) to see who is working, what has
stalled and what is waiting to ship. **Recent activity** links each dated result to its
evidence. Expand **Workload** for the eight-week trend in open tasks.
[Explore the web app](docs/web-app.md#pages).

## Get started

Ntasks runs on your own Cloudflare account, within
[the free plan](docs/architecture.md#the-free-plan-budget).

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

The button below deploys a copy of this repository. It does not pick up new releases automatically.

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

Try the first handoff with your connected agent.

> Check the open work in this Area. Claim a task that’s ready, verify the
> result and link the evidence. If a decision blocks the work, show me
> the options, your recommendation and what my answer would unblock.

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
