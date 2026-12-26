# The Ntasks website

The site at [ntasks.notice.cx](https://ntasks.notice.cx): the landing page at
`/`, the sample workspace at `/demo/`, the sign-in project walkthrough at `/how-it-works/`,
the comparison at `/ntasks-vs-paperclip/`, the builder guide at `/build/`,
the Markdown in [`docs/`](../../docs/) rendered as the docs at
`/docs/`, and the Shared Work Protocol in [`spec/`](../../spec/) at
`/spec/`, the last two with search, a sidebar and light and dark themes.
The landing page and docs share the theme preference, Inter text and a
Stack Sans Notch wordmark. The mountain at the top of the landing page has a night
and a day version, and the trail up it is drawn in the page.

| Path | Holds |
|---|---|
| `protocol/` | The Shared Work Protocol: VitePress reads `spec/` in place and serves it at `/spec/` with the docs' theme, and copies `spec/schemas/` to `/spec/v0/schemas/`, the address each schema's `$id` names |
| `index.html`, `how-it-works/`, `ntasks-vs-paperclip/`, `build/`, `404.html`, `partials/`, `src/` | The product and error pages built with Vite, with shared navigation and theme. |
| `demo/index.html`, `src/demo.tsx` | The same React app and invented tasks as the UI development server. The demo plays a sample handoff on the footer links task. Visitors can pause, advance one step at a time or replay it. Reduced motion starts paused. `/demo/?view=decision` opens the sign-in decision. The visitor is a workspace member, so owner settings such as GitHub and Services are unavailable. Hash routing keeps app navigation on the static page. Changes exist in memory until reload |
| `.vitepress/` | The docs: [VitePress](https://vitepress.dev) reads `docs/` in place, with its default theme in those colours and fonts |
| `lib/` | The rules both builds share: how the docs' Markdown renders, the sidebar, the link check |
| `partials/climb.html`, `src/climb.css`, `lib/climb.ts` | The mountain and the trail at the top of the landing page, which the social cards show too: the trail, its stops and the agents’ names, their styles, and the pictures under them ([notes](design/README.md#the-climb)) |
| `src/tokens.css` | The colours and fonts both builds use, taken from www.notice.cx |
| `public/` | Headers, robots rules, intro video, social cards and favicon fallbacks, copied into the build as they are |
| `design/` | The editable video and social card layouts and [image/export notes](design/README.md) |
| `lib/social.ts`, `lib/discovery.ts` | Shared link-preview and favicon metadata, structured data, and the generated `llms.txt` documentation directory |
| `lib/statcounter.ts` | The [Statcounter](https://statcounter.com) counter on every page except the sample workspace, with the project's id and security code. It counts each page a visitor opens, the docs' and spec's in-place page changes included, and its script loads only at ntasks.notice.cx, so a local build or preview counts no visit unless it is opened with JavaScript off |
| `wrangler.jsonc` | The Cloudflare Worker that serves the build. It has no script, only the files |

## Commands

From the repository root:

```sh
pnpm site:build   # build into apps/site/dist/, then check every link
pnpm site:dev     # serve the docs at http://localhost:5173/docs/ while you edit docs/
pnpm --filter @ntasks/site run dev:spec   # serve the spec at http://localhost:5173/spec/ while you edit spec/
```

`pnpm --filter @ntasks/site run dev:landing` serves the landing page while you
edit it. This command and the site build first build the workspace UI package.
Restart the command after editing the UI. Run `pnpm screenshots handoff handoff-phone focus focus-phone
project project-phone live live-phone goal goal-phone` to update the walkthrough
from the same sample workspace.

To see the built site as Cloudflare serves it, run
`pnpm --filter @ntasks/site run preview` after a build: it starts
`wrangler dev` on the files in `dist/`, locally, with no Cloudflare account.

## How docs/ renders

The pages stay readable on GitHub, so the site adapts them as it renders:

- **The sidebar** is [`docs/index.md`](../../docs/index.md): each `##`
  heading is a group, and each linked page under it an entry, in order. A
  page `docs/index.md` does not list still builds, under **More**. List a new
  page there.
- **Headings** get the ids GitHub gives them, so a link such as
  `sign-in.md#the-setup-page` reaches the same heading on both.
- **A relative link that leaves `docs/`**, such as `../SECURITY.md` or
  `../workers/api/src/`, opens that file or folder on GitHub, on `main`.
- **A `<picture>` with a `prefers-color-scheme: dark` source** becomes two
  images, and the site shows the one for its own theme switch.
- **A `mermaid` code block** is drawn as a diagram in the page's theme.

`pnpm site:build` fails on a link to a page, heading, image or repository
file that does not exist. CI runs it on every pull request.

## Publishing

A Workers Builds connection on the `ntasks-site` Worker publishes the site on
every push to `main`. It is separate from the app's connection, which reads
the `wrangler.jsonc` at the repository root. Its settings, in the Cloudflare
dashboard under the Worker's **Settings → Build**:

| Setting | Value |
|---|---|
| Git repository | `notice-cx/Ntasks`, branch `main` |
| Root directory | `apps/site` |
| Build command | `pnpm install --frozen-lockfile && pnpm build:site` |
| Deploy command | `npx wrangler deploy` |
| Build watch paths, include | `*` |
| Build watch paths, exclude | none |

The site reads files outside its root directory (`docs/`, `spec/`, the React app in `packages/ui/`, the logo
and icons in `apps/web/public/brand/` that `vite.config.ts` copies, and
`pnpm-lock.yaml`), and watch paths naming them, such as `apps/site/*`,
started no build, so the connection builds every push.

Each build shows on its commit as the check `Workers Builds: ntasks-site`. A
failing check means the site still serves the previous build. Every commit
now carries this check beside the app's deploy check, so a site build that is
still running or has failed holds that merge's app tasks at Merged; what
releases them is in
[More than one deploy on a commit](../../docs/api.md#more-than-one-deploy-on-a-commit).

When that check fails, publish by hand: run these two commands from the
repository root of a clean checkout of `main`'s latest commit. After the
deploy, if `main` has moved past that commit, publish again from the new
one, so a hand publish never leaves an older build over a newer automatic
one. The owner approved this hand publish for a failed build; any other
publish, and any other command that reaches Cloudflare, still needs approval
each time
([AGENTS.md](../../AGENTS.md#never-without-the-owners-explicit-approval)):

```sh
pnpm site:build
pnpm --filter @ntasks/site exec wrangler deploy
```

The first deploy creates the Worker `ntasks-site` and, from the `routes`
entry in `wrangler.jsonc`, the custom domain `ntasks.notice.cx`: Cloudflare
adds its DNS record and certificate in the `notice.cx` zone, which must be on
the same Cloudflare account. The site is served only there, never at a
`workers.dev` address.
