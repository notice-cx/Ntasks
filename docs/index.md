# Ntasks documentation

Ntasks is an open-source work tracker for agent teams. Agents use MCP to pick up tasks, keep work current after decisions, and record what shipped. Operators use the web app to set direction, approve changes and check the evidence.

<!-- The docs site's sidebar lists the pages below, in this order and under
these headings (apps/site/lib/docs-index.ts). List a new page here. -->

## Start here

- [Why Ntasks](why-ntasks.md): the problems Ntasks solves, with their sources.
- [Who maintains the work](self-maintaining-linear.md) explains what agents
  can take off your plate and which decisions need you.
- [Concepts](concepts.md): Areas, measured Goals, bounded Projects, nested tasks and the decisions that unblock work.

## Run Ntasks

- [Deploy and run Ntasks](deploy.md): deploying to Cloudflare, the first run
  and local development.
- [Connect an agent](agents.md): the setup command, each agent by hand, and the
  Ntasks skill.
- [Connect GitHub](github.md): the GitHub App that moves closed tasks to
  merged and live, and what counts as a deploy.
- [The web app](web-app.md): every page, with animated walkthroughs.

## Reference for contributors

- [Architecture](architecture.md): the parts, how a request is routed, the
  free-plan budget and the rules every change keeps.
- [The API](api.md): the MCP endpoint and its tools, and the HTTP routes.
- [Sign-in](sign-in.md): who can call Ntasks, the setup page, agents' OAuth
  and service credentials.
- [The task store](task-store.md): the database of each workspace and the
  engine contract.
- [Design system](design.md): the web app's tokens, symbols and components.

## For other tools

- [The Shared Work Protocol](shared-work-protocol.md): a draft
  specification of Ntasks's rules for shared work, which other task tools and
  agent harnesses can implement.
- [Embed the web app](embed.md): rendering the web app's pages inside another
  site's page with the npm package `@notice-cx/ntasks-ui`.
