# Deploy and run Ntasks

Use Node.js 22 or later and a Cloudflare account to deploy the packaged release. After deployment, set up sign-in and create your first Area. For development, you can also [run Ntasks locally](#run-it-locally).

## Deploy your own

```sh
npx ntasks deploy
```

The [`ntasks` package](../tools/cli/README.md) contains the Worker, web app and D1 migrations. The command signs in to Cloudflare through Wrangler unless you already signed in or set `CLOUDFLARE_API_TOKEN`.

On the first run it creates or reuses a D1 database named `ntasks`, applies migrations and deploys the Worker. **Save the address and `AUTH_SECRET`** that the command prints. It displays the secret on this run only. Use it on the [sign-in setup page](#set-up-sign-in).

If your account already uses the name `ntasks`, check the target with `--dry-run`. Choose a separate Worker and database with `--name` when the existing database belongs to another application.

| Option | What it does |
|---|---|
| `--dry-run` | Prints the plan and changes nothing in the account. |
| `--name <name>` | Names the Worker and its D1 database, when `ntasks` is taken. |
| `--account <id or name>` | Chooses the Cloudflare account when your login reaches several. |

The command stops if your login reaches several accounts and you have not selected one. It also stops when the selected Worker does not match an Ntasks deployment. Existing deployments have the `TASK_STORE` Durable Object and `DB` D1 bindings. A Worker with no deployed version can resume setup if the account has a D1 database of the same name.

### Update

Run the deploy command again. It finds the Worker by name, keeps its bound database and secrets, applies new D1 migrations, then deploys the release and prints the before and after versions. Each workspace applies its own task store migrations at startup. To select a release, use `npx ntasks@<version> deploy`.

If you have an installed copy, `npx` uses that version. When the registry reports a newer release, the command shows both versions and asks before deploying the older copy. Use `npx ntasks@latest deploy` to select the newest release. If the registry is unavailable, the command reports that the check was skipped and proceeds. The release tag on the deployed Worker provides its version for the next run.

To switch a deployment made with the button or from a checkout, pass its Worker name with `--name` if it differs from `ntasks`. The first run may show the current release as unknown. Disconnect the old repository under **Workers & Pages → Worker → Settings → Builds** to stop deployments from that repository.

#### Area storage upgrade and rollback

Update scheduled backup jobs to the current backup tool before updating the
Worker. The tool can back up the earlier Worker and will request the complete
backup format from the new Worker. An earlier backup client gets an upgrade
message before any export pages are sent.

The release containing workspace migration `0015_areas` keeps the IDs,
keys, prefixes, settings, tasks and history of the containers it now
calls Areas. D1 migration `0005_area_grants.sql` keeps the same access
and revocations. Its compatibility views point to the same grant rows,
so you can update directly from an earlier release while its Worker is
still serving requests.

Each workspace applies its storage migration the first time its new
Durable Object starts. A restore that was still uploading pages must restart
from its original backup file. Completed restores and backups keep their data.
Once any workspace has applied `0015_areas`, use
the release containing that migration or a later release that supports
the workspace's current schema. A Cloudflare Worker rollback replaces
code and leaves stored data at its current schema. If you need to recover
task data, use a workspace backup and the local restore-and-upgrade
procedure before loading it into an empty workspace. Workspace backups
and D1 identity records are separate. [Cloudflare rollback
behavior](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/)
· [Back up and restore](../tools/migrate/README.md#back-up-and-restore)

### Deploy with the button

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/notice-cx/Ntasks)

The button copies this repository into your GitHub or GitLab account and
deploys that copy to your Cloudflare account. The copy has no link back to
this repository, so new releases reach it only when you bring them into it
yourself.

- **It asks for one secret,** `AUTH_SECRET`: a random value of at least 32
  characters. Make one with `openssl rand -base64 32`, and keep a copy for the
  setup page below.
- **On Cloudflare's deploy page,** the build command is `pnpm run build` and
  the deploy command is `pnpm run deploy`; set them if the page shows others.
  The build command builds the web app. The deploy command applies the D1
  migrations to the database, then deploys the Worker.
- **Each push** to your copy's `main` branch runs both again.

### Deploy from a checkout

For an existing deployment, use the checkout configured for that Worker and
its D1 database. Run `pnpm run build`, then `pnpm run deploy`, which applies
D1 migrations before deploying the Worker.

To set up a new deployment from a checkout of this repository, run these
from its root after `pnpm install`:

```sh
pnpm run build
pnpm --filter @ntasks/api exec wrangler login
pnpm --filter @ntasks/api exec wrangler secret put AUTH_SECRET
pnpm --filter @ntasks/api exec wrangler deploy
pnpm --filter @ntasks/api exec wrangler d1 migrations apply DB --remote
```

These deploy a Worker named `ntasks` with a D1 database named `ntasks`.

- **Names already taken.** If your Cloudflare account already has a Worker or
  a D1 database by that name that is not this deployment, change `name` and
  `database_name` in `wrangler.jsonc` first: `wrangler secret put` would set
  the secret on the existing Worker, and the deploy would bind the existing
  database. A `database_id` left in `wrangler.jsonc` by an earlier deployment
  wins over the name, so remove it too when you want a separate database.
- **What each command creates.** `wrangler secret put` asks for the secret
  and offers to create the Worker when it does not exist yet. The first
  `wrangler deploy` creates the D1 database, or connects to one of that name,
  creates the Durable Object that holds the tasks, and writes the database's
  id into `wrangler.jsonc` as `database_id`; the migrations step then finds
  the database by that id.
- **Before you commit.** The repository's `wrangler.jsonc` leaves the id out
  so it works in any account, so remove that `database_id` line before you
  commit anything in the file.
- **Deploying on each push.** Commit any `name` and `database_name` you
  changed, without the `database_id`, to the branch you deploy from. Then
  connect the Worker to the repository in the Cloudflare dashboard under
  Workers & Pages, the Worker, Settings, Builds, with the build and deploy
  commands above.

To update a deployment made from a checkout, bring the checkout to the latest
`main` and run `pnpm install`, `pnpm run build` and `pnpm run deploy` from its
root. `pnpm run deploy` applies any new D1 migrations, then deploys the
Worker. A deployment connected to Builds updates on each push instead.

### The database lacks a migration

A deploy that runs `wrangler deploy` alone, such as a Workers Builds
connection whose deploy command is left at its default, deploys the Worker
without applying the D1 migrations its code needs. While the database lacks
one, `GET /healthz` answers `503` with `database_behind` and `missing`, the
migration files the database lacks, and so does any request that fails, such
as Settings' read of GitHub; Settings shows the same sentence. Apply the
missing migrations from a checkout:

```bash
pnpm --filter @ntasks/api exec wrangler d1 migrations apply DB --remote
```

Then set the deploy command to `pnpm run deploy`, which applies them before
it deploys the Worker, in the Cloudflare dashboard under Workers & Pages, the
Worker, Settings, Builds. `npx ntasks deploy` applies them as well.

### Set up sign-in

1. Open `/sign-in` on the address people will use, such as `https://ntasks.example.com/sign-in`. The deploy command and Cloudflare's **Workers & Pages** dashboard show the Worker's address. The address you use during setup becomes the sign-in address.
2. Enter the `AUTH_SECRET` from deployment and choose **Create the GitHub App**.
3. When GitHub shows the app it will create under your account, create it.
4. When GitHub returns you to Ntasks, authorize the app. You sign in as the deployment admin.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="images/setup-dark.webp">
  <img src="images/setup-light.webp" width="560" alt="The first sign-in screen has an AUTH_SECRET field and a Create the GitHub App button.">
</picture>

If Chrome blocks the GitHub callback on a custom domain, check the domain in [Google Safe Browsing](https://transparencyreport.google.com/safe-browsing/search). For a hand-registered OAuth app or a change of address, see [Sign-in settings](sign-in.md#settings).

## First run

After [setting up sign-in](#set-up-sign-in), use the web app to create the space where people and agents will work.

1. Choose **New workspace**. The deployment admin who creates the workspace becomes its owner. Rename it later in **Settings → Workspace**.
2. In **Settings → Areas**, choose **New Area**. Give it a name and a prefix of letters and digits. For example, `web` creates task IDs like `web-a1b2`.
3. To invite a person, use **Settings → Members** and enter their GitHub username. They join when they first sign in.
4. [Connect an agent](agents.md) and choose the Areas it can access. Then open [Home](web-app.md#pages) to review work or open an Area to start planning.

If you belong to several workspaces, switch using the workspace name at the top of the sidebar. A deployment admin can also create a workspace from that menu.

## Run it locally

You need Node.js at the version in [`.node-version`](../.node-version) and pnpm
at the version in `package.json`'s `packageManager` field;
[CONTRIBUTING.md](../CONTRIBUTING.md#set-up) shows how to install them. No
Cloudflare account is needed: local runs and tests use a local database.

```sh
pnpm install
pnpm --filter @ntasks/api exec wrangler d1 migrations apply DB --local
pnpm dev
```

The second command creates the local D1 tables. Run it again after pulling a change that adds a D1 migration.

Set `AUTH_SECRET` in `.dev.vars` for sign-in. See [Sign-in settings](sign-in.md#settings). `pnpm dev` builds the web app and starts the Worker at [http://localhost:8787](http://localhost:8787). The health check at `/healthz` answers `{"ok":true}` when the database is ready. To work with the UI and invented tasks, use the [package's fixture mode](../packages/ui/README.md#invented-tasks).

To check a change the way CI does:

```sh
pnpm lint
pnpm format:check
pnpm typecheck
pnpm test
pnpm build
```
