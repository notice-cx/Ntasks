# The task store

Each workspace has a task store in a Cloudflare Durable Object with its own SQLite database. The store holds Areas, tasks and their history, enforces database rules and runs the task engine.

- [Tables](#tables) lists the schema.
- [Rules the database enforces](#rules-the-database-enforces) documents the invariants.
- [The engine contract](#the-engine-contract) covers reads, writes and refusals.

See [Concepts](concepts.md) for the task model or [Architecture](architecture.md) for request routing.

A workspace's store is the object named `workspace:` followed by the
workspace's id (`workspaceStore` in
[`store/index.ts`](../workers/api/src/store/index.ts)), created by the first
request that reaches it. Every store has the same schema and engine, and
neither knows of workspaces: the Worker picks the store, and hands it the
sender with its scopes and Areas in that workspace. A store answers an
HTTP request with `serve` and an MCP tool call with `callTool`, both over
Durable Object RPC. Two workspaces may each hold an Area with the same id
or prefix, since no query reads across stores.

| Part | Where |
|---|---|
| Schema | [`workers/api/src/store/migrations/`](../workers/api/src/store/migrations/) |
| The store object, its read cache and its SQLite access | [`workers/api/src/store/`](../workers/api/src/store/) |
| Vocabulary and record shapes | [`packages/domain/src/task.ts`](../packages/domain/src/task.ts) |
| Engine contract | [`packages/domain/src/engine.ts`](../packages/domain/src/engine.ts) |
| The engine | [`workers/api/src/engine/`](../workers/api/src/engine/) |
| Lint rules, from Beads | [`packages/domain/src/lint.ts`](../packages/domain/src/lint.ts) |
| The tables' rows, as an import writes and reads them | [`packages/domain/src/store-rows.ts`](../packages/domain/src/store-rows.ts) |
| Loading an import from Beads or a backup | [`workers/api/src/store/import.ts`](../workers/api/src/store/import.ts) |
| A backup's pages, and its format | [`workers/api/src/store/backup.ts`](../workers/api/src/store/backup.ts), [`packages/domain/src/backup.ts`](../packages/domain/src/backup.ts) |
| A load into the empty store, page by page | [`workers/api/src/store/load.ts`](../workers/api/src/store/load.ts), [`packages/domain/src/load.ts`](../packages/domain/src/load.ts) |
| Tests of the schema's rules | [`workers/api/test/schema.test.ts`](../workers/api/test/schema.test.ts) |
| Tests of the engine | [`workers/api/test/engine/`](../workers/api/test/engine/) |

## Tables

| Table | Holds |
|---|---|
| `areas` | Each Area's id, key, name and task id prefix, whether its changes go live by a deploy (`deploys`), when an owner disabled it (`disabled_at`, null while it takes new tasks), and its website (`website_url`) |
| `goals` | An Area's Goals, with titles, current versions and the current criterion reference |
| `goal_criteria` | Each Goal criterion revision, with its measure, population, unit, comparison, target, author and time |
| `goal_observations` | Sourced, append-only observations, with the criterion revision each result applies to |
| `area_icons` | The icons read from each Area's website, one for each colour scheme it declares one for, `light` or `dark`: the address it came from, its image type, its bytes and when it was read. A new website replaces them, and a backup leaves them out ([API](api.md#a-projects-website-and-icon)) |
| `tasks` | One row per task: its fields, its current close and delivery, its version |
| `task_labels` | A task's labels, one row each |
| `task_edges` | Links between tasks: `blocks`, `related`, `discovered-from`, `duplicates`, `supersedes` and `merges-after` |
| `task_external_links` | Links from a task to pages outside Ntasks: a URL, a title and optionally a kind, `pull-request`, `document` or `other` |
| `custom_fields` | The custom fields each Area defines: key, name, type, options, and when it was retired |
| `task_comments` | Comments, in the order they were added, each marked when it is pinned, with the test run it reported in `test` |
| `task_events` | Every change to every task, in order, each with the helper agent (`actor_for`) and agent session (`session`) it was made through |
| `rules` | One row per workspace rule, with its version, status, action, Area IDs, definition and linked review task |
| `rule_events` | Drafts, reviews, pauses, removals and the results external services report for individual actions, in order, with the rule version, actor and details |
| `maintenance_reviews` | References to direct decision answers and Goal criterion revisions, with each review’s outcome, reviewer and follow-up task when one was filed |
| `task_aliases` | Each former id of a task that moved to another Area, and the task's id now |
| `repositories` | Each repository whose changes moved a task, as owner/name in lowercase, and whether a merge there is the change going live (`merges_live`), which an owner sets in Settings |
| `write_receipts` | Retry records: a write's idempotency key, its request and its answer |
| `pushed_commits` | Each commit a push brought onto a repository's default branch in the last 28 days, with the repository, the push's newest commit and its time, so a task closed with that commit after the push moves to merged at its close, and a deploy of the newest commit moves the tasks of the others to live. Older rows are removed as each push is recorded, and a backup leaves them out |
| `review_times` | Each person's time to review a request again ([Review later](concepts.md#review-later)): the person's id, the task, the time, and the request's proposal version and priority when they set it aside. The triggers `review_times_return` and `review_times_return_on_handback` delete a time once a change to the request's proposal, status or due date, a higher priority, or its `human` label taken off brings it back. A backup leaves them out |
| `task_search` | The index [word search](#word-search) reads: one entry for each task. It is made from the tables above, so a backup leaves it out |
| `store_loads`, `store_load_pages` | A load into the empty store that waits to be committed, and its pages of rows. They hold nothing once a load ends, and a backup leaves them out. |

The `parent_id` column holds a task's parent. Sign-in, workspaces
and access grants have their own tables, in D1 ([Sign-in](sign-in.md#tables)).

[Workspace Rules](api.md#workspace-rules) have IDs such as `rule-7`.
The review task uses the first selected Area's prefix. Creating the draft
and opening the task share a transaction, as do activation and closing
the review task. Revisions keep the original instruction and reviewed
definition in the event history. Reading a past event requires access to
the rule's current Areas and to the Areas on that event.
The `effective_rules` view serves policy checks and duplicate task closures.
It retains the last approved restriction on its original Areas while a
replacement is under review. It excludes paused rules and superseded grants.
The service that performs an external action keeps its own access and
verifies the target, conditions and result there. A report records that
specific result in the rule's activity.

A task's text is in four Markdown columns of `tasks`: `description`,
`acceptance`, `notes` and `design`. The database sets no length limit on
them, so a task imported from Beads fits; a new write through the API takes
at most 8,192 characters in each (`TASK_LIMITS` in
[`task.ts`](../packages/domain/src/task.ts)). `estimate_minutes` holds the
task's estimate in whole minutes, or null when nobody estimated it.

A task's work in hand is two columns of `tasks`: `assignee_for`, the helper
agent its holder works through, and `work`, the details its holder recorded
(`session`, `worktree`, `branch`, `pr`, `commit` and `next`, and `touches`,
a list of the files or other things the work changes) as one JSON
object, so a new detail needs no new column (`WORK_DETAILS` and
`WORK_LIMITS` in [`task.ts`](../packages/domain/src/task.ts)). The engine
clears both in the write that releases the task, gives it to someone else or
closes it. A task's last activity is not stored: a read takes the latest
`task_events` row its assignee made, which the `task_events_by_actor` index
`(task_id, actor, at)` answers from one entry, so every write and comment
the holder makes moves it without a write of its own.

Each `task_events` row records the helper and session the change was made
through: for a change by the task's holder, the task's `assignee_for` and
`work.session`, which a close or a release clears from the task and the
history keeps. The partial indexes `task_events_by_helper` and
`task_events_by_session`, on `(task_id, actor_for)` and `(task_id, session)`,
hold only the changes that name one, and answer `list_tasks` with
`changed_for` or `changed_in` from a task's own entries; `changed_by` reads
`task_events_by_actor`. A close's test run is `close_test` on `tasks`, as
JSON, only on a closed task.

A link in `task_edges` reads from `task_id` to `depends_on_id`: `web-2`
`duplicates` `web-1` means web-2 is the same work as web-1, filed again, and
`web-3` `supersedes` `web-1` means web-3 replaces it, and `web-4`
`merges-after` `web-1` means web-4's pull request lands only once web-1's
has. Only `blocks` holds a
task out of ready work. A task links to another task once, whatever the type.

A task that moves to another Area takes an id with that Area's
prefix, and its old id becomes a row of `task_aliases` naming the new one. A
trigger records it in the statement that changes the task's id, and moves
the task's labels, links in both directions, external links, comments and
history to the new id in the same statement; each history event keeps the
`area_id` the task was in when it was recorded, so a read of a task's
history reads its events by task, not by Area. A task that moves again
keeps each former id, each naming its id now. The tasks that name a moved
task as their parent or the task they duplicate are the engine's to change,
each with a new version and a history event, so the batch defers foreign
keys until it commits. The move's own event is written twice, once in each
Area's `area_id`, so each Area's changes show it, the one in the
Area it left with the task's `formerId` there; a read of the task's
history keeps the one the Area it joined recorded. New events name the
destination `areaId` in their changes. The engine also reads older events
that recorded it as `projectId`. The existing HTTP and MCP history
responses still use `projectId`. A retry record answers for its task
wherever the task moved since.

A task's external links are http or https URLs, kept as the URL standard
writes them, so one page has one URL and a task links to it once. The
database allows URLs of at most 2,048 characters; a new write through the API
also takes at most 32 links on a task and 512 characters in a title.

A task's delivery ([concepts](concepts.md#where-a-change-is)) is nine
columns of `tasks`: `delivery_stage` (`built`, `merged` or `live`),
`delivery_commit`, `delivery_pull_request`, `delivery_merge_commit`,
`delivery_repository` (the repository the change reached, which the store's
check of GitHub reads a commit's deploy checks through), and `built_at`,
`merged_at` and `live_at`, and `unpushed_commit`. While a commit is not
pushed, `unpushed_commit` holds it and the other eight are empty, which the
engine reads as the stage `committed`; the signal that moves the task on
clears it and fills them. A signal names pull requests and
commits, and reaches the tasks carrying them through one index on each of the
four columns that hold one, never through an Area's history: a commit matches by prefix, so it
reads the range of the index that shares its first 7 characters.
`tasks_by_area_stage` reaches an Area's tasks at a stage, whenever they
closed. A close as done may also name a link, a URL that shows work no commit
or pull request shows, in `close_link`; like the rest of the close, only a
task closed as done has one, and a reopen clears it.

A request that a person do steps is a gate with its steps in the `steps`
column of `tasks`: one JSON array, in order, each step holding its `text`, its
`command` or null, and what the person recorded on it, `done`, `note` and
`stuck`, each null or the person, the time and any connected app (`TaskStep` in
[`task.ts`](../packages/domain/src/task.ts)). The database takes steps only on
a gate, and at least one. An approval and every other task has none. A tick
rewrites the whole array in one write, so the task's history holds the steps
as they stood after each mark. The engine refuses a write that changes a
step's text or command, or the number of steps.

The open tasks one holder holds are read through `tasks_by_assignee`, one
entry for each task held, with each task's last activity from
`task_events_by_actor`: the list an agent reads when it connects.

A task's values of its Area's custom fields are the `field_values` column
of `tasks`: one JSON object by field key, holding text, a number, true or false,
or a list of options. Being part of the task's row, they cost a read no row of
its own, and a filter by them tests rows the read reaches through its index
anyway. A field's type and options are in `custom_fields`, and the engine
checks each value against them in the write that sets it. A retired field
takes no new value: the batch that sets a value fails as `version_conflict`
when its field was retired after the write checked it, and the write is
checked again. The database does not refuse a value of a retired field
itself, so an import can load a retired field with the values tasks had.

Restoring a backup pauses automatic permissions, including drafts that
could grant one. The restore records the pause and preserves the linked task
and review history. A workspace owner must send the rule for review again.
Restrictions and approval requirements survive the restore, including the
last approved restriction while a replacement permission is paused.

A backup holds every row of one workspace's store, in the tables above but the search index and the two a load waits in, in
their order, as stored ([API](api.md#backing-up-the-whole-store)). An import
or a backup loads into an empty store in one transaction: through
`importRows`, with the statements an import uses, or through
[a load](api.md#loading-an-empty-store), whose pages wait in
`store_load_pages` until the commit inserts them all with one statement per
table. Either way the store checks foreign keys when the transaction ends,
since a backup lists tasks by id and a parent's id can sort after its
child's. While a row waits for a task loaded after it, SQLite looks up each
new task's id in every column that names a task. Each of those columns has an
index, `tasks_by_duplicate_of` among them, so a commit reads a few rows for
each row it writes rather than the whole table for each task.

### Word search

`task_search` is an [FTS5](https://www.sqlite.org/fts5.html) table with one
entry for each task, holding the words of its id, title, labels, description,
acceptance, notes, design and comments, and no copy of the text. The
`task_search_text` view says what an entry holds. The `task_search_follows`
trigger writes a task's entry when a history event records a new task, a change
to that text, a comment, a close or a reopen, in the transaction that makes the
change.

Cloudflare counts an entry as one row written, whatever the length of its
text. Each of those writes that one row more, and a claim, a hand-over or a
new priority writes none.

An entry's `scope` column holds its task's Area and whether the task is open
or the day it closed, so a search reads no entry of an Area or a day it leaves
out. That only narrows what is read: the query checks each match's Area,
status and other filters on the task's own row.

The order of the matches never uses FTS5's scores, `bm25()` and `rank`. They
weigh a word by how many entries of the whole index hold it, so their order
would tell a sender which words stand in tasks of Areas they cannot read. A
search asks instead which of a task's own texts hold every word
([Searching tasks](api.md#searching-tasks)).

An entry takes a limited part of a task: the first 20,000 characters of each
text, 100 labels and the newest 200 comments, the first 4,096 characters of
each. Every write to the task builds the entry, so without a limit a very long
discussion would pass the 8 MB Cloudflare allows one value, and the task would
take no more comments and could not be closed.

An import or a load writes each task's entry once, after its rows. A
migration that rebuilds `tasks` gives its rows new row ids, which name the
entries, so it must also empty and fill the index.

## Rules the database enforces

These hold whatever code writes to the database. Each has a test in
`schema.test.ts`.

- The CHECK lists of statuses, types, link types, resolutions, history
  event kinds, external link kinds and custom field types match the lists in
  `packages/domain/src/task.ts`.
- A task is closed exactly when it records when and how it closed, and close
  details are empty while it is not closed.
- Only a task closed as done with a commit or a pull request has a delivery,
  and a task without a stage fills none of the other seven `delivery` and time
  columns. A commit that is not pushed is on a task closed as done that has no
  stage and no person's acceptance. A commit is 7 to 64
  lowercase hexadecimal characters; a merged task records when it merged,
  and only a live one when it went live.
- A task's helper and work details are empty while nobody holds it, and once
  it is closed.
- Every update of a task raises its `version` by exactly one.
- A new task's id starts with its Area's prefix and a hyphen, including on restore.
  A task keeps its creation time. It keeps its id and its Area too, except
  in a move to another Area, where it takes an id that starts with that
  Area's prefix and is no task's former id.
- A move records the task's old id in `task_aliases`. A former id is never
  removed, never becomes a new task's id, and changes only the task id it
  names, to the id that task moved to.
- Tasks, their history and their comments are never deleted, and history and
  comments are never edited. The one change a comment takes is being
  unpinned, and a comment once unpinned is never pinned again; beyond that,
  a comment and a history event follow their task's move to its new id.
- An Area prefix has no hyphen, and a task never depends on itself.
- A custom field keeps its Area, key, type and options, stays retired once
  retired, and is never deleted. A choice field has options and no other
  field does. A task's `field_values` is a JSON object.

### The write guard

The store runs a batch of statements as one transaction, but a conditional
update that matches no row does not fail it. The `write_guard` view turns that case
into a failure. Right after a statement that must change exactly one row, the
engine inserts into the view whether it did:

```sql
UPDATE tasks SET title = ?, version = version + 1, updated_at = ?
  WHERE id = ? AND version = ?;
INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict');
INSERT INTO task_events (...) VALUES (...);
```

When the update matched no row, the insert fails with
`ntasks refused: version_conflict`, the store rolls back the whole batch, and
`guardRefusalOf()` in the domain package reads the refusal from the error.
The guard reports `not_found`, `version_conflict` and `cycle`.

## The engine contract

`TaskEngine` in `engine.ts` has three kinds of methods:

- **Reads:** `getTask`, `getTasks`, `findTasks`, `formerIds`, `listUnder`,
  `listBoard`, `readyTaskPage`, `searchTasks`,
  `listEpics`, `listLabelled`, `listExternalLinks`, `listFields`, `listWork`,
  `listComments`, `parentContext`, `listHistory`, `listChanges`, `lint` and
  `recordedWrite`. `listBoard` takes filters by custom field values. `parentContext` reads, in one statement, a task's parent, the
  parent's newest pinned comments through `task_comments_pinned`, and its most
  recently closed other children through `tasks_closed_by_parent`, with the
  totals of each.
  `listWork` reads, for the Areas named, the tasks in progress or blocked
  and those closed from a time, with only the columns agent statistics count:
  one statement, through the `(area_id, status)` and
  `(area_id, closed_at)` indexes.
  `listBoard` reads a whole board, in one Area or in every Area, in
  one round trip. A caller that returns a page of it, as `list_tasks` does,
  reads the board with `withoutExternalLinks: true`, then the page's external
  links with `listExternalLinks`.
  `searchTasks` finds the tasks that hold every word of a search, best match
  first, through the [search index](#word-search), and reads in full only the
  page asked for. `listBoard` and `readyTaskPage` answer a query with `words`
  through it.
  `formerIds` reads which of some ids are moved tasks' former ids, through
  the table's key, and `listUnder` every task under some tasks, at any depth,
  through `tasks_by_parent`.
  `recordedWrite` returns what an earlier write with an idempotency key
  answered, so the API can answer a retry before it checks a rule that the
  write's own effect would break, such as a close's rule that the task is
  open.
- **Writes:** `createTask`, `writeTask`, `moveTasks`, `addComment` and
  `recordUnchanged`.
  Each is one batch. `createTask` can open an approval the new task waits on.
  `writeTask` takes everything one change does at once: field changes
  (the holder's helper and work details among them), labels, links,
  metadata, a close or a reopen, an approval request and a comment, which
  its result returns, and in `others` changes to at most 500 other tasks of the Area
  (`TASK_LIMITS.others`), such as the comment and hand-back a decision on an
  approval gives the tasks waiting on it. Each of those names the version it
  read, as the write does, and the whole batch fails as `version_conflict`
  when one of them moved since; one that only comments leaves its task's
  version as `addComment` does, and so does a write whose comment comes with
  a helper and work details that change nothing.
  To close as done with unchecked acceptance criteria, the API matches the
  evidence to the task's current criteria and passes it as the write's
  comment. The comment and close use the same version and commit together.
  A verified GitHub merge that leaves a task waiting for acceptance records
  its pull request, merge commit and time in task history. GitHub deployment
  events and the GitHub App's checks use that record to match the repository
  and merge commit while the task is open. A confirmed deployment records
  its time in the same history. The merge write and its history entry
  commit together. Both records are part of a task backup.
  `moveTasks` puts up to 50 tasks (`TASK_LIMITS.move`), each named with the
  version it read and the task it goes under, into one Area in one batch.
  A task from another Area takes its new parent's next child id, which
  counts the child ids former ids hold, or a new key, and moves only with
  every task under it among the tasks placed. `recordedMove` answers a
  retried move as `recordedWrite` answers a retried write.
  `recordUnchanged` writes only the retry record of a change that
  found nothing to change, so its key answers a retry and cannot be reused
  for another change; the task's version and history stay as they were.
  A retry identity marked `derived` (a key the API derived from an MCP
  call's arguments) also records the version the write left each task it
  wrote at, and marks a record of new tasks. Its record answers only while
  every one of those tasks stands at that version, and a record of new tasks
  also only for 24 hours; after that the same request is a new write, and
  its batch replaces the stale record. The record carries this rule, so
  `recordedWrite` reads it as the write does. A key a caller chose keeps
  rule 3 unchanged.
- **Areas:** `listAreas`, `createArea`, which
  `POST /api/areas` ([API](api.md#writes)) calls, `updateArea`,
  which renames an Area, sets whether it deploys and whether it is
  disabled, and replaces its website with the icon read from it in one
  batch, and `areaIcon`, which reads that icon; an import writes its
  Areas' rows itself.
- **Delivery:** `reportDelivery` moves the closed tasks of the Areas named
  whose pull request, commit or merge commit a signal matches, each move with
  its history, in one batch ([API](api.md#delivery)). A close as done that
  carries `commit` or `pullRequest` starts a task's delivery, and a reopen
  clears it. `listBoard` with `stages` reads closed tasks at those stages.
  A verified GitHub merge that leaves a task open for acceptance records
  the pull request and merge commit in a comment. The delivery columns are
  filled when the task later closes with delivery proof.
- **Custom fields:** `defineField` and `retireField`, each one batch, which
  writes a retry record when the call carries a retry identity (every MCP
  call, keyed by its `idempotency_key` or else by its arguments, and an HTTP
  write with an `Idempotency-Key` header); without one, a repeated definition
  is refused rather than replayed. A key the Area has
  used, retired or not, is refused as
  `invalid`, and so is a field past the Area's 64.

The engine checks the task model's rules. It does not check who may act: the
API layer signs the sender in and passes the engine an `Actor`.

### Refusals

A refused write throws `TaskRefused`, whose `refusal` names why. Nothing of a
refused write is stored.

| Refusal | When |
|---|---|
| `not_found` | The Area, the task or a task the write names does not exist |
| `version_conflict` | The task changed after the caller read it (rule 2) |
| `cycle` | A `blocks` link or a parent would make tasks wait on each other in a loop |
| `held` | A claim on a task someone else holds (rule 1) |
| `retry_conflict` | An idempotency key reused for a different request or Area (rule 3) |
| `invalid` | An input breaks the model or `TASK_LIMITS`; the message names the field |

### Ready work

Ready work follows Beads' rule. A task that is not closed is blocked when it
has a `blocks` link onto a task that is not closed, or when its parent is
blocked, down any depth. A task is ready when it is open, not blocked, not a
gate, and neither it nor its parent is deferred past now. Ntasks adds one
exception: a task labelled `human` that is not an epic is held only by its own
`blocks` links, not by a blocked parent, while the tasks under it stay
blocked. `READY` in
[`reads.ts`](../workers/api/src/engine/reads.ts) is that rule, and both the
ready filter and every task's `ready` flag use it.

### Where each NoticeOS operation goes

NoticeOS sent these operations to Beads, some of them as several `bd`
commands in a row (`scripts/hosted-task-command.mts` in NoticeOS). Each is one
engine call. Its checks of who may decide, such as matching an owner's answer
to the proposal version they saw, stay in the API layer:
[`task-writes.ts`](../workers/api/src/task-writes.ts) holds the checks
of the writes the API offers, and
[`owner-answers.ts`](../workers/api/src/owner-answers.ts) those of a person's
decisions and of the owner answers agents record.

| NoticeOS operation | Engine call |
|---|---|
| `list` | `listBoard` with statuses or `closedSince` and `withoutExternalLinks: true`, then `listExternalLinks` for the page it returns |
| `active-board`, `closed-board` | One `listBoard` with the open statuses and `closedSince` |
| `ready` | `listBoard` with `ready: true` |
| `show` | `getTask` |
| `find` | `findTasks` |
| `history` | `listHistory` |
| `comments` | `listComments` |
| `epics` | `listEpics` |
| `snapshot` | `listChanges` |
| `lint` | `lint` |
| `create` | `createTask`, with `requestApproval` when the new task asks for an approval |
| `update`, `depend`, `undepend`, `relate`, `hand-back` | `writeTask` with `set`, labels, `addLinks` or `removeLinks` |
| `comment` | `addComment` |
| `close`, `dismiss` | `writeTask` with `close` |
| `attribute` | Nothing separate: the close records the closer, model and resolution itself |
| `gate` | `writeTask` with `requestApproval`, after the API looks for an open approval asking the same |
| `resolve-gate` | `writeTask` with `close` on the gate |
| `dispute` | One `writeTask`: the withdrawn record in metadata, the comment and `reopen` on the gate, and in `others` a comment on each task waiting on it |
| `respond`, `choose`, `record-choice` | One `writeTask`: the choice, the comment, and the close or hand-back |
| `maintain`, `record-maintenance` | One `writeTask`: the maintenance record in metadata, the comment, the close or hand-back, and in `others` the comments, links and hand-backs of the tasks waiting on it |
| Agent statistics | `listWork`, where NoticeOS read two boards of each Area |

### Where NoticeOS's task metadata goes

Beads had no fields for some facts, so NoticeOS kept them in task metadata.
In Ntasks they are columns, written in the same batch as the change they
describe.

| NoticeOS metadata | Ntasks |
|---|---|
| `noticeos_filed_by`, `noticeos_filed_model` | `tasks.filed_by`, `tasks.filed_model` |
| `noticeos_claimed_model` | `tasks.assignee_model` |
| `noticeos_closed_by`, `noticeos_closed_model`, `noticeos_closed_at` | `tasks.closed_by`, `tasks.closed_model`, `tasks.closed_at` |
| `noticeos_resolution`, `noticeos_duplicate_of` | `tasks.resolution`, `tasks.duplicate_of` |
| `noticeos_choices`, `noticeos_choice` | `tasks.choices`, `tasks.choice` |
| `noticeos_related_tasks` | `task_edges` rows of type `related` |
| `noticeos_operation_id` | `write_receipts` |
| Every other key, such as `noticeos_card` | `tasks.metadata`, stored and returned as given |

## Beads behaviour in and out of scope

| In scope | Out of scope |
|---|---|
| Tasks as a graph with `blocks`, `related`, `discovered-from`, `duplicates` and `supersedes` links | The `waits-for` and `conditional-blocks` link types |
| Parents and children, with child ids such as `web-a1b2.3` | Prefixes with hyphens, and ids whose key has hyphens |
| Ready work, worked out on the server | Claims that expire as leases, and heartbeats |
| Epics that can close once their children have | Formulas, molecules and wisps |
| Approvals (gates a person answers) and decisions | Dolt branches, merges and sync |
| Labels, comments, metadata and the full history of every task | |
| Notes, design and estimated minutes | |

An import from Beads refuses a task that uses something out of scope and
names it, rather than dropping it. [`tools/migrate`](../tools/migrate/README.md)
is that import, with the export before it and a verifier after.
