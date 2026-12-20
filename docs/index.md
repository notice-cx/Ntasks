# Ntasks documentation

Ntasks is an open-source task tracker for people and AI agents. Set direction, answer requests and check delivery in the web app. Connected agents plan and pick up work, update tasks and record evidence through MCP.

To get running, [deploy Ntasks](deploy.md), [connect an agent](agents.md) and [open the web app](web-app.md#pages), or [ask your agent to install it](install-with-an-agent.md).

<!-- The docs site's sidebar lists the pages below, in this order and under
these headings (apps/site/lib/docs-index.ts). List a new page here. -->

## Start here

- [Why Ntasks](why-ntasks.md) explains the problems the product addresses.
- [Who maintains the work](self-maintaining-linear.md) shows what agents can handle and where they need your judgment.
- [Concepts](concepts.md) explains Areas, Goals, Projects, tasks and decisions.

## Run Ntasks

- [Install with an agent](install-with-an-agent.md) by pasting one prompt into Claude Code, Codex or Gemini CLI.
- [Deploy and run Ntasks](deploy.md) on your Cloudflare account or locally.
- [Connect an agent](agents.md) and select the Areas it can access.
- [Connect GitHub](github.md) to track merges and deployments.
- [The web app](web-app.md) shows where to review requests, find work and set rules.

## Reference for contributors

- [Architecture](architecture.md) covers request routing, limits and system invariants.
- [The API](api.md) lists the MCP tools and HTTP routes.
- [Sign-in](sign-in.md) covers identity, access, OAuth and service credentials.
- [The task store](task-store.md) documents the database and engine contract.
- [Design system](design.md) documents the web app's styles and components.

## For other tools

- [The Shared Work Protocol](shared-work-protocol.md) is a draft specification for task tools and agent harnesses.
- [Embed the web app](embed.md) with the `@notice-cx/ntasks-ui` package.
