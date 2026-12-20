# Install Ntasks with an agent

An AI coding agent, such as Claude Code, Codex CLI or Gemini CLI, can install Ntasks by following this page. Paste this prompt into the agent:

```text
Install Ntasks for me by following https://ntasks.notice.cx/docs/install-with-an-agent
```

The rest of this page is written for that agent. The agent runs the commands. The person signs in to Cloudflare and GitHub in their browser when a step asks for it.

## Choose where Ntasks runs

Ask the person which they want:

- **Their Cloudflare account.** Ntasks runs within [the free plan](architecture.md#the-free-plan-budget), and people and agents on other machines reach it at its address. Continue with [Check Node.js](#check-nodejs).
- **This machine only, to try it.** It needs no Cloudflare account. Continue with [Run it on this machine](#run-it-on-this-machine).

## Check Node.js

```sh
node --version
```

The deploy command needs Node.js 22 or later. When it is missing or older, ask the person before you install it.

## Deploy

Preview the deployment first:

```sh
npx ntasks deploy --dry-run
```

It opens Cloudflare's login in the browser, unless wrangler is logged in already or `CLOUDFLARE_API_TOKEN` is set. Ask the person to log in. The plan it prints names the account, the Worker, the D1 database and the migrations.

- When the login reaches several accounts, the command stops. Ask the person which account to use and add `--account <id or name>`.
- When the plan says the Worker or database named `ntasks` belongs to another application, ask the person for another name and add `--name <name>`.

Then deploy, with the same options:

```sh
npx ntasks deploy
```

It prints the deployment's address and an `AUTH_SECRET`. Show both to the person and ask them to keep the secret in their password manager: the command prints it on this run only. Keep the secret out of files in any repository.

## Set up sign-in

These steps happen in the person's browser. Ask the person to:

1. Open `/sign-in` at the address people will use, such as `https://ntasks.example.com/sign-in`. Sign-in is bound to the address used here, so a custom domain is added before this step.
2. Enter the `AUTH_SECRET` and choose **Create the GitHub App**, then create the app on GitHub and authorize it.
3. Choose **New workspace**, then add an Area in **Settings → Areas** with **New Area**.

Wait until the person says they are signed in. [Set up sign-in](deploy.md#set-up-sign-in) and [First run](deploy.md#first-run) describe each step.

## Connect the agent

Run the setup command with the deployment's address and your own client, `claude`, `codex` or `gemini`. Add any other clients the person uses on this machine, separated by commas.

```sh
curl -fsSL https://raw.githubusercontent.com/notice-cx/Ntasks/main/install.sh | bash -s -- --url https://ntasks.example.com --agents claude --yes
```

It registers the `ntasks` MCP server for every repository on this machine, installs the Ntasks skill and prints the client's sign-in step, such as `claude mcp login ntasks`. Ask the person to run that step, or `/mcp` in a Claude Code session. Their browser opens, and they approve the agent and [choose the Areas](agents.md#choose-areas-when-connecting) it can reach.

## Check the install

```sh
curl -fsS https://ntasks.example.com/healthz
```

The health check answers `{"ok":true}`. In a new session, the agent's `list_workspaces` tool from the `ntasks` MCP server returns the person's workspace. Give the person the web app's address. [Connect an agent](agents.md) covers other clients and machines.

## Run it on this machine

A local run needs git, Node.js 24.21.0 or later (the version in [`.node-version`](../.node-version), which `package.json`'s `engines` field names too) and pnpm at the version in `package.json`'s `packageManager` field. [CONTRIBUTING.md](../CONTRIBUTING.md#set-up) shows how to install them. Ask the person before you install one or change a global setting such as `corepack enable`.

```sh
git clone https://github.com/notice-cx/Ntasks.git
cd Ntasks
pnpm install
pnpm --filter @ntasks/api exec wrangler d1 migrations apply DB --local
```

Make the local `AUTH_SECRET` in `.dev.vars` at the repository root, beside `wrangler.jsonc`. Git ignores the file, and `.dev.vars.example` lists the names it holds.

```sh
printf 'AUTH_SECRET=%s\n' "$(openssl rand -base64 32)" > .dev.vars
```

Start Ntasks and keep it running:

```sh
pnpm dev
```

It serves Ntasks at `http://localhost:8787`. When port 8787 is taken, build the web app and start the Worker on another port instead:

```sh
pnpm --filter "@ntasks/web..." run build
pnpm --filter @ntasks/api run dev --port 8797
```

`/healthz` answers `{"ok":true}` when the local database is ready. Sign-in is bound to the address the setup runs at, and `localhost` and `127.0.0.1` count as different addresses, so use `http://localhost:<port>` for every step. Give the person the `AUTH_SECRET` from `.dev.vars`, ask them to [set up sign-in](#set-up-sign-in) at `http://localhost:<port>/sign-in`, then [connect the agent](#connect-the-agent) with `--url http://localhost:<port>`.
