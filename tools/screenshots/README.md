# @ntasks/screenshots

Captures the pictures in the repository's README, site and docs in light and
dark. Run it from the repository root after a change to a page the pictures show.

```sh
pnpm screenshots          # every picture
pnpm screenshots design   # only the named picture, in both themes
```

The script writes a `-light.webp` and a `-dark.webp` to `docs/images/` for each name.

| Name | Shows |
|---|---|
| `hero` | Home's leading request and Area summaries in a frame |
| `goal` | The sign-in Goal, its latest measurement and the linked Project |
| `project` | The sign-in Project, its open work and its completed task and phase |
| `task` | The broken reset-link task, with a formatted description, a checklist and activity |
| `focus` | Focus on the sign-in question, with three options and links to adjacent requests |
| `focus-phone` | The same sign-in decision at 390 pixels wide for the README |
| `live` | The Live board, with work in progress, work waiting to ship and delivered changes |
| `rules` | The Rules page, with the rule editor and a reviewed rule with its latest report |
| `phone` | Home's leading request and Areas at 390 pixels wide |
| `setup` | The setup form with the AUTH_SECRET field and Create the GitHub App button |
| `agent-access` | Initial consent for an example agent and its Area choices |
| `agent-area-review` | The same agent requesting access to an additional Area |
| `design` | The full design gallery at `/design` |

The UI package's Vite fixture serves the app with invented tasks. The script
draws the setup and consent pages from the Worker's HTML renderers. Both use
fonts from the local fixture server. Phone pictures are captured at twice
their display resolution and the other pictures at 1.5 times their resolution.

## Phone fit

```sh
pnpm screenshots fit
```

Checks the fixture views at widths of 320 and 390 pixels on an emulated
touch screen. The check covers Home, the board's views, Focus, Live,
Recent activity, Rules, Settings, the sign-in Goal and Project, and each
task the board links to. A page fails when:

- a rounded panel uses a decorative edge accent
- the page is wider than the screen, including after the script extends
  decision labels and task IDs to realistic lengths
- a text field, text area or select uses text under 16 px, causing Safari
  to zoom in when it receives focus

The script prints each failure and exits with 1 when a page fails. Run it
after a change to a page's layout.

## Requirements

- Google Chrome or Chromium. The script looks in the usual places on macOS
  and Linux. Set `CHROME_PATH` to use another installation.
- Port 5197 free for the local fixture server.

The script uses the Chrome DevTools Protocol over Node's WebSocket. CI runs
the protocol client and wait tests with a stand-in socket. Captures and
phone fit checks run locally.
