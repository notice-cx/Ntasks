/**
 * The MCP tools that change tasks. Their names and arguments are the ones
 * NoticeOS's task tools had (scripts/hosted-task-mcp.mts there), with fewer
 * of them required, so agents written for those change Ntasks tasks
 * unchanged; test/api/write-tools.test.ts compares the schemas with
 * NoticeOS's own. Each tool runs one of the writes in task-writes.ts.
 *
 * A call that names a task needs no project: the task id's prefix names it
 * (project.ts). A write that would repeat its effect takes an optional
 * idempotency_key; without one, its own arguments key it (retryRequest), so
 * an interrupted call sent again is answered, not repeated. A dependency or
 * an approval request repeats harmlessly and takes none. A write answers with
 * the task's id, version and what it changed, or with the whole task when
 * asked for detail "full". A created or changed task comes back with what
 * lint finds missing, as advice: nothing is refused for it.
 */
import {
  DEPENDENCY_TYPES,
  EXTERNAL_LINK_KINDS,
  IDEMPOTENCY_KEY,
  lacksProof,
  NEXT_SOURCE_MOST,
  TASK_LIMITS,
  TASK_RESOLUTIONS,
  TEST_LIMITS,
  TEST_RESULTS,
  TOUCHES_LIMITS,
  WORK_LIMITS,
  type ApprovalRequest,
  type DependencyType,
  type NewTaskStep,
  type Area,
  type AreaId,
  type Task,
  type TaskStatus,
} from '@ntasks/domain';
import {
  acceptanceChecksArg,
  assignmentArg,
  addsOrRemoves,
  assigneeArg,
  booleanArg,
  cardArg,
  choiceArg,
  choicesArg,
  closingArgs,
  deferArg,
  detailArg,
  emptyIsNone,
  estimateArg,
  expectedVersionArg,
  externalLinksArg,
  fieldsArg,
  handoffMetadataArg,
  instantArg,
  keyArg,
  labelsArg,
  modelArg,
  nextSourceArg,
  only,
  pinsArg,
  priorityArg,
  projectArg,
  listed,
  refuse,
  setOrTakeOff,
  taskArg,
  testArg,
  textArg,
  trueArg,
  typeArg,
  urlsArg,
  workArgs,
  WRITABLE_TYPES,
  type Args,
  type WorkArgs,
} from '../args.ts';
import { SCOPES } from '../auth.ts';
import {
  askedOf,
  choiceAdvice,
  GATE_REASON_MAX,
  gateReason,
  HANDOFF_FIELDS,
  HANDOFF_KINDS,
  HANDOFF_LABEL,
  HANDOFF_LIMITS,
  TASK_CARD_LIMITS,
  TASK_CHANGE_CLASSES,
  TASK_CHOICE_KEYS,
  TASK_CHOICE_LIMITS,
  TASK_MEASURABILITIES,
  TASK_REVENUE_FAMILIES,
} from '../noticeos-fields.ts';
import { Refused } from '../refused.ts';
import {
  areaAnchors,
  bindRetry,
  canonical,
  closeTask,
  commentOnTask,
  createTask,
  linkTasks,
  lintOf,
  moveTasks,
  namedAfter,
  lintView,
  OPEN_STATUSES,
  proofWarning,
  requestAction,
  requestApproval,
  retryStanding,
  setTaskNext,
  sha256,
  unblockedBy,
  updateTask,
  type NewLink,
  type NewTask,
  type RetryRequest,
  type TaskChange,
} from '../task-writes.ts';
import { reachable } from '../auth.ts';
import { linksSeenBy, namedAreaOf } from '../lookup.ts';
import { commentView, mcpTask, parentView, pauseView, writtenView, type McpTaskField } from '../views.ts';
import { continuation } from '../continuation.ts';
import { overlapsOf } from '../overlaps.ts';
import { gatedPullRequest, githubPullOf, pullRequestUrl, shippedArgs, type ProofNames } from '../delivery.ts';
import { possibleDuplicates } from '../similar.ts';
import { citationWarnings, TASK_TEXT } from './citations.ts';
import { COMMENT_WRITING, WHO_COMMENTS } from './guide.ts';
import { projectFor, projectForNew } from './project.ts';
import { descriptionAdvice, placeAdvice, repeatAdvice, TITLE_MOST, titleAdvice, titleHolds } from './writing.ts';
import { MANY, PROJECT, schema, TASK, TASKS, type TaskTool, type ToolContext } from './read-tools.ts';

export const WRITE = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

/** How many tasks one create_tasks call files: few enough to finish well inside a client's patience. */
const BATCH = 25;
const STATUSES: readonly Exclude<TaskStatus, 'closed'>[] = ['open', 'in_progress', 'blocked', 'deferred'];
/** The link arguments a new task takes. */
const LINKS = Object.freeze([
  'depends_on',
  'blocks',
  'related',
  'discovered_from',
  'duplicates',
  'supersedes',
] as const);
/** The links update_task adds besides related: none holds the task out of ready work. */
const CHANGE_LINKS = Object.freeze(['related', 'duplicates', 'supersedes'] as const);
/** What `pushed` says of the commit a close names. */
const PUSHED =
  'false when the commit is only on your machine. The task then shows as not pushed until GitHub or report_delivery with stage built says it is. Push first when you can.';

/** The names close_task gives the proof of a close as done. */
const PROOF: ProofNames = Object.freeze({ commit: 'commit', pushed: 'pushed', pr: 'pr', link: 'link' });

/** Optional on every write: the change is credited to this model as well as to the agent. */
export const MODEL = Object.freeze({
  type: 'string',
  maxLength: TASK_LIMITS.actor,
  description:
    'Optional: the id of the model you run as, such as claude-opus-5-5 or gpt-6.1-sol. The task records it beside your name, shows it by its name, such as Claude Opus 5.5, and the Agents page groups work by it.',
});
export const IDEMPOTENCY = Object.freeze({
  type: 'string',
  pattern: IDEMPOTENCY_KEY.source,
  description:
    'Optional: a key you choose for this call. Retrying with the same key and arguments never repeats the change. ' +
    'Without a key, an identical call repeats the first answer only while every task that answer wrote is unchanged since; a create also stops repeating after 24 hours.',
});
/** How much of the task a write's reply shows. */
export const DETAIL = Object.freeze({
  type: 'string',
  enum: ['full'],
  description:
    'full returns the whole task, as get_task shows it. Left out, the reply has the task id, its version and what changed.',
});
/** What a holder records about the work in hand, on a claim or a comment.
 * Each is one line, and a newer value replaces the older. */
const WORK = Object.freeze({
  for: {
    type: 'string',
    maxLength: TASK_LIMITS.helper,
    description:
      'The name of the helper agent working under you, such as page-rebuild-2. You stay the holder, and the task shows both, as "claude for page-rebuild-2".',
  },
  session: {
    type: 'string',
    maxLength: WORK_LIMITS.session,
    description: 'A link to, or the id of, the agent session doing the work.',
  },
  worktree: { type: 'string', maxLength: WORK_LIMITS.worktree, description: 'The worktree that holds the work.' },
  branch: { type: 'string', maxLength: WORK_LIMITS.branch, description: 'The branch that holds the work.' },
  pr: { type: 'string', maxLength: WORK_LIMITS.pr, description: "The pull request's URL." },
  commit: {
    type: 'string',
    maxLength: WORK_LIMITS.commit,
    description: 'The commit last tested, such as the one CI ran.',
  },
  next: {
    type: 'string',
    maxLength: WORK_LIMITS.next,
    description:
      'A resume point within existing scope. File new work separately. Each of these replaces the value before it, and closing or releasing the task clears them.',
  },
  touches: {
    type: 'array',
    maxItems: TOUCHES_LIMITS.entries,
    items: { type: 'string', maxLength: TOUCHES_LIMITS.entry },
    description:
      'The files or other things this work changes, such as a path, a folder or a migration number. Replaces the list before it; [] takes it off. ' +
      'The answer lists in overlaps the other tasks in progress whose touches meet these.',
  },
});
/** The assignment the sender saw: a write that names one is refused once it has ended. */
const ASSIGNMENT = Object.freeze({
  type: 'integer',
  minimum: 1,
  description:
    'The assignment your claim returned, or get_task shows, for the hold you are working under. Once the task was freed or taken again, even under your name, a write naming it is refused and changes nothing, and a comment keeps only its words.',
});
/** The version of the task the sender read: an edit that names one is refused when the task is at another. */
const EXPECTED_VERSION = Object.freeze({
  type: 'integer',
  minimum: 1,
  description:
    'The version get_task or your last write showed. If the task has changed since, the edit is refused, changes nothing and names the current version. Send it when you replace title, description, acceptance, notes or design. Left out, the edit is made whatever changed.',
});
/** A test run a comment or a close reports, beside its words. */
const TEST = Object.freeze({
  type: 'object',
  properties: {
    command: {
      type: 'string',
      maxLength: TEST_LIMITS.command,
      description: 'The command that ran, such as pnpm test.',
    },
    result: { type: 'string', enum: TEST_RESULTS },
    passed: { type: 'integer', minimum: 0, maximum: TEST_LIMITS.count, description: 'How many tests passed.' },
    failed: { type: 'integer', minimum: 0, maximum: TEST_LIMITS.count, description: 'How many tests failed.' },
    commit: { type: 'string', maxLength: WORK_LIMITS.commit, description: 'The commit it ran on.' },
  },
  required: ['command', 'result'],
  additionalProperties: false,
  description:
    'The test run this reports: the command, passed or failed, its counts and the commit it ran on. The task page shows it beside the words.',
});
const TASK_IDS = (description: string) => ({
  type: 'array',
  items: { type: 'string' },
  maxItems: TASK_LIMITS.links,
  description,
});
/** The options a person picks from (noticeos-fields.ts holds the rules a call is checked against). */
const CHOICES = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['question', 'options'],
  description:
    'When the task needs a person to pick one option. The Tower shows one button per option; the pick comes back on the task as choice.',
  properties: {
    question: {
      type: 'string',
      maxLength: TASK_CHOICE_LIMITS.question,
      description: 'What the person decides, asked as a question.',
    },
    options: {
      type: 'array',
      minItems: TASK_CHOICE_LIMITS.fewest,
      maxItems: TASK_CHOICE_LIMITS.most,
      items: schema(
        {
          key: {
            type: 'string',
            enum: TASK_CHOICE_KEYS,
            description: 'a for the first option, b for the second, and so on in order.',
          },
          label: {
            type: 'string',
            maxLength: TASK_CHOICE_LIMITS.label,
            description: "One line: the words on the option's button.",
          },
          detail: {
            type: 'string',
            maxLength: TASK_CHOICE_LIMITS.detail,
            description: 'What choosing it means, when the label leaves it out.',
          },
          recommended: { type: 'boolean', description: 'true on exactly one option: the one you recommend.' },
        },
        ['key', 'label'],
      ),
    },
  },
});
const L = TASK_CARD_LIMITS;
/** Why a task is worth doing (noticeos-fields.ts holds the rules a call is checked against). */
const CARD = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['valuePerMonth', 'likelihood', 'reviewMinutes', 'daysToSignal', 'measurability'],
  description:
    'What the work is worth, for work meant to change money. NoticeOS ranks tasks by it; a task without one is listed, not ranked. ' +
    'The server records who wrote it and when.',
  properties: {
    valuePerMonth: {
      type: 'number',
      minimum: L.valuePerMonth.min,
      maximum: L.valuePerMonth.max,
      description: `The change in ledger value it predicts, USD a month, ${L.valuePerMonth.min} to ${L.valuePerMonth.max}; a loss it avoids counts as positive.`,
    },
    likelihood: {
      type: 'number',
      minimum: L.likelihood.min,
      maximum: L.likelihood.max,
      description: `How likely it pays off, ${L.likelihood.min} to ${L.likelihood.max}.`,
    },
    reviewMinutes: {
      type: 'number',
      minimum: L.reviewMinutes.min,
      maximum: L.reviewMinutes.max,
      description: `The operator's minutes to review and decide it, ${L.reviewMinutes.min} to ${L.reviewMinutes.max}; the ranking prices them.`,
    },
    buildMinutes: {
      type: 'number',
      minimum: L.buildMinutes.min,
      maximum: L.buildMinutes.max,
      description: `Your minutes to build it, ${L.buildMinutes.min} to ${L.buildMinutes.max}; shown beside the ranking, not priced.`,
    },
    daysToSignal: {
      type: 'integer',
      minimum: L.daysToSignal.min,
      maximum: L.daysToSignal.max,
      description: `Whole days until the ledger shows whether it worked, ${L.daysToSignal.min} to ${L.daysToSignal.max}.`,
    },
    measurability: {
      type: 'string',
      enum: TASK_MEASURABILITIES,
      description: 'How the change is measured: cohort, holdout, or unmeasured when neither applies.',
    },
    revenueFamily: { type: 'string', enum: TASK_REVENUE_FAMILIES, description: 'The revenue it moves.' },
    durability: {
      type: 'number',
      minimum: L.durability.min,
      maximum: L.durability.max,
      description: `How durable and diversified the gain is, a multiplier from ${L.durability.min} to ${L.durability.max}; 1 when left out.`,
    },
    kill: {
      ...schema(
        {
          state: {
            type: 'string',
            maxLength: L.killState,
            description: 'One line: the state that, still true on date, gives the task up.',
          },
          date: {
            type: 'string',
            pattern: '^\\d{4}-\\d{2}-\\d{2}$',
            description: "YYYY-MM-DD. It is also the task's due date.",
          },
        },
        ['state', 'date'],
      ),
      description: 'When to give up on it.',
    },
    note: { type: 'string', maxLength: L.note, description: 'One line: why the money moves.' },
  },
});
const NOTES = Object.freeze({
  type: 'string',
  maxLength: TASK_LIMITS.notes,
  description: 'Context and evidence in Markdown. File work that needs its own task separately and link its task ID.',
});
const DESIGN = Object.freeze({
  type: 'string',
  maxLength: TASK_LIMITS.design,
  description: 'How it is to be built, in Markdown.',
});
const ESTIMATE = Object.freeze({
  type: 'integer',
  minimum: 0,
  maximum: TASK_LIMITS.estimateMinutes,
  description: 'How long it should take, in whole minutes.',
});
/** Links to pages outside Ntasks. */
const EXTERNAL_LINKS = Object.freeze({
  type: 'array',
  maxItems: TASK_LIMITS.externalLinks,
  description:
    'Pages outside Ntasks this task links to, such as a pull request or a document. A task links to a URL once.',
  items: schema(
    {
      url: {
        type: 'string',
        maxLength: TASK_LIMITS.externalLinkUrl,
        description: 'An http or https URL.',
      },
      title: {
        type: 'string',
        maxLength: TASK_LIMITS.externalLinkTitle,
        description: 'One line: the words shown for the link.',
      },
      kind: { type: 'string', enum: EXTERNAL_LINK_KINDS, description: 'What the page is.' },
    },
    ['url', 'title'],
  ),
});
/** Values of a project's custom fields, by key (list_fields lists them). */
const FIELDS = Object.freeze({
  type: 'object',
  maxProperties: TASK_LIMITS.fields,
  additionalProperties: { type: ['string', 'number', 'boolean', 'array'], items: { type: 'string' } },
  description:
    "Values of the Area's custom fields, by key, as list_fields lists them: text, a number, a date as " +
    'YYYY-MM-DD, an option, a list of options, an http or https URL, or true or false, as the field takes.',
});
const CHANGE_CLASS = Object.freeze({
  type: 'string',
  enum: TASK_CHANGE_CLASSES,
  description: "The kind of change the task makes. NoticeOS's autonomy ladder and likelihood priors are kept by it.",
});

/** The most characters an approval's description holds: what the engine keeps as its request. */
const APPROVAL_DESCRIPTION_MAX = TASK_LIMITS.reason;

const APPROVAL_TITLE = Object.freeze({
  type: 'string',
  maxLength: TITLE_MOST,
  description: 'The action to approve, in plain words starting with a verb, such as "Approve deploying the API".',
});

const APPROVAL_DESCRIPTION = Object.freeze({
  type: 'string',
  maxLength: APPROVAL_DESCRIPTION_MAX,
  description:
    'In Markdown: a first line with the ask and where to answer, such as "You: press Approve on this task to let the agent merge <the pull request\'s link>"; ## Why this needs you; ## What the agent will do, with the exact commands in fenced blocks; ## What it changes, each line a bold label such as **Downtime:** or **Undo:** with its value; ## How we\'ll confirm; ## If you decline.',
});

const APPROVAL_PR = Object.freeze({
  type: 'string',
  maxLength: TASK_LIMITS.externalLinkUrl,
  description:
    "The GitHub pull request the approval gates, such as one you may merge only once approved. When the person presses Approve, Ntasks's GitHub App turns on its auto-merge; every answer is posted on it as a comment, which wakes an agent watching it.",
});

/** A new task's fields, for create_task and each entry of create_tasks. */
const NEW_TASK = Object.freeze({
  title: { type: 'string', maxLength: TASK_LIMITS.title },
  description: { type: 'string', maxLength: TASK_LIMITS.description },
  type: {
    type: 'string',
    enum: WRITABLE_TYPES,
    description: 'decision records a choice; label it human when a person must make it.',
  },
  priority: { type: 'integer', minimum: 0, maximum: 4, description: '0 is most urgent.' },
  labels: { type: 'array', items: { type: 'string' }, maxItems: TASK_LIMITS.labels },
  parent: {
    type: 'string',
    description: 'The task whose outcome requires this work. Include decisions and verification.',
  },
  acceptance: { type: 'string', maxLength: TASK_LIMITS.acceptance, description: 'What proves it done.' },
  notes: NOTES,
  design: DESIGN,
  estimate_minutes: ESTIMATE,
  depends_on: TASK_IDS('Tasks this one waits on: it is not ready until they close.'),
  blocks: TASK_IDS('Tasks that wait on this one.'),
  related: TASK_IDS('Tasks it relates to, without waiting on them; may name another Area in this workspace.'),
  discovered_from: TASK_IDS(
    'Where a finding surfaced. For required work use parent instead. For a separate standalone finding include the independent label.',
  ),
  duplicates: TASK_IDS(
    'Tasks this one duplicates: the same work, filed before. May name another Area in this workspace.',
  ),
  supersedes: TASK_IDS('Tasks this one replaces. May name another Area in this workspace.'),
  external_links: EXTERNAL_LINKS,
  fields: FIELDS,
  approval: {
    type: ['string', 'object'],
    maxLength: GATE_REASON_MAX,
    properties: { title: APPROVAL_TITLE, description: APPROVAL_DESCRIPTION, pr: APPROVAL_PR },
    required: ['title', 'description'],
    additionalProperties: false,
    description:
      "What a person must approve before it proceeds: title, description and pr, as request_human_approval takes them, or one text whose first line is the approval's title. Opens a gate that holds it out of ready work and is part of it, as request_human_approval does.",
  },
  claim: { type: 'boolean', description: 'true files it claimed by you, in progress, as claim_task would.' },
  done: {
    type: 'object',
    additionalProperties: false,
    required: ['evidence'],
    description:
      'Files it closed as done by you, for work already finished. File it open if any acceptance criteria are unchecked.',
    properties: {
      evidence: {
        type: 'string',
        maxLength: TASK_LIMITS.reason,
        description: 'What shipped and how you know: the reason close_task takes.',
      },
      commit: { type: 'string', description: 'The commit that holds the change.' },
      pushed: { type: 'boolean', description: PUSHED },
      pr: { type: 'string', description: "The pull request's URL." },
      link: { type: 'string', description: 'For work no commit shows: a URL that shows it, such as a document.' },
    },
  },
  choices: CHOICES,
  card: CARD,
  change_class: CHANGE_CLASS,
  metadata: {
    type: 'object',
    additionalProperties: false,
    required: HANDOFF_FIELDS,
    description:
      'The complete source identity from a copied NoticeOS handoff. Only these five fields are accepted; they grant no authority.',
    properties: {
      noticeos_source: { type: 'string', const: HANDOFF_LABEL },
      noticeos_asset: { type: 'string', maxLength: HANDOFF_LIMITS.asset, pattern: '^[a-zA-Z0-9][a-zA-Z0-9._-]*$' },
      noticeos_kind: { type: 'string', enum: HANDOFF_KINDS },
      noticeos_rule: { type: 'string', minLength: 1, maxLength: HANDOFF_LIMITS.value },
      noticeos_key: { type: 'string', minLength: 1, maxLength: HANDOFF_LIMITS.value },
    },
  },
});
const CREATE_FIELDS: readonly string[] = Object.freeze(Object.keys(NEW_TASK));

/**
 * The call's arguments as its retry record keeps them: all but the key, and
 * detail, which changes only how much the reply shows. A call without a key
 * of its own is keyed by its workspace, its sender, the tool and those
 * arguments, and that derived key answers the same call again only while
 * every task its answer wrote is unchanged since, and a create's for a day
 * (Retry.derived), so an interrupted call writes once and a repeat after a
 * change runs again.
 */
export async function retryRequest(context: ToolContext, operation: string, args: Args): Promise<RetryRequest> {
  const request: Args = { ...args };
  delete request.idempotency_key;
  delete request.detail;
  const given = keyArg(args);
  if (given !== undefined) return { operation, key: given, request };
  const key = `auto:${await sha256(
    canonical({ workspace: context.workspace.id, sender: context.principal.id, tool: operation, arguments: request }),
  )}`;
  return { operation, key, request, derived: true };
}

/** How specific each kind of link is. A task named in two kinds is linked
 * once, as the most specific; depends_on and blocks both hold a task back. */
const LINK_RANK: Readonly<Record<NewLink['kind'], number>> = Object.freeze({
  depends_on: 0,
  blocks: 0,
  discovered_from: 1,
  supersedes: 2,
  duplicates: 3,
  related: 4,
});

interface NamedLink<K extends NewLink['kind']> {
  readonly kind: K;
  readonly taskId: string;
  /** The argument that names it, such as related[0]. */
  readonly path: string;
}

/** The links a call names, each task once: a task named twice keeps its most
 * specific link, and `warnings` gets a sentence naming the one left out. */
function oncePerTask<K extends NewLink['kind']>(links: readonly NamedLink<K>[], warnings: string[]): NamedLink<K>[] {
  const kept = new Map<string, NamedLink<K>>();
  for (const link of links) {
    const standing = kept.get(link.taskId);
    if (standing === undefined) {
      kept.set(link.taskId, link);
      continue;
    }
    if (standing.kind !== link.kind && LINK_RANK[standing.kind] === 0 && LINK_RANK[link.kind] === 0)
      refuse(
        `invalid arguments: ${standing.path} and ${link.path} (this task cannot both wait on ${link.taskId} and block it)`,
      );
    const [keep, drop] = LINK_RANK[link.kind] < LINK_RANK[standing.kind] ? [link, standing] : [standing, link];
    kept.set(link.taskId, keep);
    warnings.push(
      `${drop.path} names ${link.taskId}, which ${keep.path} names too; it is linked once, as ${keep.kind}`,
    );
  }
  return [...kept.values()];
}

/** A new task's fields, from create_task or one entry of create_tasks.
 * `target` reads each task id it names, a parent or a linked task, by the
 * path that names it; `at` starts each path a refusal or warning names. */
function creation(args: Args, target: (path: string, value: unknown) => string, warnings: string[], at = ''): NewTask {
  const parent = args.parent === undefined ? undefined : target('parent', args.parent);
  const named: NamedLink<NewLink['kind']>[] = [];
  for (const kind of LINKS) {
    const value = args[kind];
    if (value === undefined) continue;
    if (!Array.isArray(value) || value.length > TASK_LIMITS.links)
      refuse(`invalid arguments: ${kind} (a list of at most ${TASK_LIMITS.links} task ids)`);
    value.forEach((id: unknown, index) => {
      const path = `${kind}[${index}]`;
      named.push({ kind, taskId: target(path, id), path: `${at}${path}` });
    });
  }
  if (named.length > TASK_LIMITS.links) refuse(`invalid arguments: at most ${TASK_LIMITS.links} linked tasks`);
  const links = oncePerTask(named, warnings);
  const linkedParent = parent === undefined ? undefined : links.find((link) => link.taskId === parent);
  if (linkedParent !== undefined)
    refuse(
      `invalid arguments: ${linkedParent.path} (${parent} is the parent already; leave it out of the other links)`,
    );
  const fields = {
    title: textArg(args, 'title', TASK_LIMITS.title, true)!,
    description: textArg(args, 'description', TASK_LIMITS.description, false, true),
    type: typeArg(args),
    priority: priorityArg(args),
    labels: labelsArg(args, 'labels'),
    parent,
    metadata: handoffMetadataArg(args),
    acceptance: textArg(args, 'acceptance', TASK_LIMITS.acceptance, false, true),
    notes: textArg(args, 'notes', TASK_LIMITS.notes, false, true),
    design: textArg(args, 'design', TASK_LIMITS.design, false, true),
    estimateMinutes: estimateArg(args, 'estimate_minutes'),
    links: links.length ? links : undefined,
    externalLinks: externalLinksArg(args, 'external_links'),
    fields: fieldsArg(args, 'fields'),
    choices: choicesArg(args),
    card: cardArg(args),
    changeClass: choiceArg(args, 'change_class', TASK_CHANGE_CLASSES),
    approval: newApprovalArg(args),
    claim: booleanArg(args, 'claim') === true ? (true as const) : undefined,
    done: doneArg(args),
  };
  if (fields.claim && fields.done)
    refuse('invalid arguments: claim and done (a task filed done is closed; leave out claim)');
  if (fields.done && fields.approval !== undefined)
    refuse('invalid arguments: done and approval (a task that waits on an approval is not filed closed)');
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as unknown as NewTask;
}

/** A new task's close as done: its evidence, and the commit, pull request or link that proves it. */
function doneArg(args: Args): NewTask['done'] {
  const value = args.done;
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    refuse('invalid arguments: done (an object: evidence, and optionally commit, pr and link)');
  const done = value as Args;
  const unknown = Object.keys(done).filter((name) => !['evidence', 'commit', 'pushed', 'pr', 'link'].includes(name));
  if (unknown.length > 0)
    refuse(`invalid arguments: done (evidence, commit, pushed, pr and link only; not ${unknown.join(', ')})`);
  const named = Object.fromEntries(Object.entries(done).map(([name, entry]) => [`done.${name}`, entry]));
  return {
    reason: textArg(named, 'done.evidence', TASK_LIMITS.reason, true)!,
    ...shippedArgs(named, { commit: 'done.commit', pushed: 'done.pushed', pr: 'done.pr', link: 'done.link' }, 'done'),
  };
}

/** An approval as an answer names it: its id, status, title, what it asks and the pull request it gates. */
function approvalView(gate: Task) {
  const pr = gatedPullRequest(gate);
  return {
    id: gate.id,
    status: gate.status,
    title: gate.title,
    reason: gateReason(gate.description),
    ...(pr === null ? {} : { pr }),
  };
}

/** An approval request as every reply shows it, saying plainly what it does to the task. */
function approvalOf(taskId: string, gate: Task) {
  return {
    approval: approvalView(gate),
    held: true,
    note: `${taskId} waits for the owner’s scoped approval of ${gate.id}. Record an existing answer with reconcile_task; never ask for the same approval again.`,
  };
}

/** One create_tasks entry's own idempotency key: the call's key and the entry's
 * place, so a retried call replays each entry it already made, and for a
 * derived key the generation of the call's filing (batchGeneration). */
async function entryKey(key: string, index: number, generation = 0): Promise<string> {
  const call = generation === 0 ? key : `${key}:${generation}`;
  return `batch.${(await sha256(`noticeos-task-batch-v1:${call}`)).slice(0, 40)}.${index}`;
}

/**
 * The generation of a keyless create_tasks call's entry keys: the first whose
 * records all still answer or were never made. A call whose earlier filing
 * has a task changed since runs again as a new generation, so the whole batch
 * is filed again, never partly replayed; an entry refused before has no
 * record, so every entry is read.
 */
async function batchGeneration(
  context: ToolContext,
  project: Area,
  entries: number,
  entry: (generation: number, index: number) => Promise<RetryRequest>,
): Promise<number> {
  for (let generation = 0; ; generation += 1) {
    let stale = false;
    for (let index = 0; !stale && index < entries; index += 1)
      stale = (await retryStanding(context, project, await entry(generation, index))) === 'stale';
    if (!stale) return generation;
  }
}

/**
 * The retry record of one task of a call that names several in `tasks`:
 * under the call's own key and the task, or for a keyless call under the key
 * the same call naming that task alone would have, so either answers for the other.
 */
async function eachRetry(context: ToolContext, operation: string, args: Args, taskId: string): Promise<RetryRequest> {
  const single: Args = { ...args, task: taskId };
  delete single.tasks;
  const given = keyArg(args);
  if (given === undefined) return retryRequest(context, operation, single);
  delete single.idempotency_key;
  delete single.detail;
  const call = (await sha256(`ntasks-each-task-v1:${operation}:${given}`)).slice(0, 32);
  return { operation, key: `each.${call}.${taskId}`, request: single };
}

/**
 * For a call that names several tasks under a key of its own: binds the key to
 * the whole call (bindRetry), beside the first task named that the sender may
 * change, so the key sent with another request is refused before any task is
 * written. A keyless call needs none: its key is its arguments.
 */
async function bindCall(context: ToolContext, operation: string, args: Args, ids: readonly string[]): Promise<void> {
  if (keyArg(args) === undefined) return;
  const request = await retryRequest(context, operation, args);
  for (const id of ids) {
    try {
      await bindRetry(context, await projectFor(context, args, id), id, request);
      return;
    } catch (error) {
      // A task the sender cannot change is refused as its own result; the key binds beside the next.
      if (!(error instanceof Refused) || (error.kind !== 'not_found' && error.kind !== 'forbidden')) throw error;
    }
  }
}

/** The task ids a call names: `task`, or `tasks`, each once. */
function tasksNamed(args: Args): { readonly one: boolean; readonly ids: readonly string[] } {
  if (args.task !== undefined && args.tasks !== undefined)
    refuse('invalid arguments: task and tasks (name one task with task, or several with tasks)');
  if (args.tasks === undefined) return { one: true, ids: [taskArg(args)] };
  const value = args.tasks;
  if (!Array.isArray(value) || value.length < 1 || value.length > MANY)
    refuse(`invalid arguments: tasks (1–${MANY} task ids)`);
  return {
    one: false,
    ids: [...new Set(value.map((id: unknown, index) => taskArg({ [`tasks[${index}]`]: id }, `tasks[${index}]`)))],
  };
}

/** Runs `work` on each task in turn; a task refused gets its sentence as its result, and the rest still run. */
async function eachTask<T>(
  ids: readonly string[],
  work: (id: string) => Promise<T>,
  key: 'id' | 'task' = 'id',
): Promise<(T | Record<string, string>)[]> {
  const results: (T | Record<string, string>)[] = [];
  for (const id of ids) {
    try {
      results.push(await work(id));
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      results.push({ [key]: id, error: error.message });
    }
  }
  return results;
}

/** A write's answer about a task: with detail "full" the whole task, as
 * get_task shows it; otherwise its id, the fields `named` lists and its
 * version. Either way without links the sender may not see. */
async function written(
  context: ToolContext,
  detail: 'full' | undefined,
  task: Task,
  named: readonly McpTaskField[],
  replayed: boolean,
): Promise<Record<string, unknown>> {
  const seen = detail === 'full' || named.includes('dependencies') ? (await linksSeenBy(context)).task(task) : task;
  const now = context.now();
  return detail === 'full' ? { task: mcpTask(seen, now), replayed } : { ...writtenView(seen, named, now), replayed };
}

/** The fields of the task a claim's answer shows for the helper and work details it names. */
function workShown(work: WorkArgs | undefined): McpTaskField[] {
  return [
    ...(work?.assigneeFor === undefined ? [] : ['for' as const]),
    ...(work?.work === undefined ? [] : ['work' as const]),
  ];
}

/** A new task always shows its placement. A null parent means standalone. */
function filedShown(task: Task): McpTaskField[] {
  return [
    'status',
    'parent',
    ...(task.assignee === null ? [] : ['assignee' as const]),
    ...(task.close === null ? [] : ['resolution' as const]),
    ...(task.delivery === null ? [] : ['delivery' as const]),
  ];
}

/** The fields a close's answer shows: what it closed with, and where the change is when it records that. */
function closeShown(task: Task): McpTaskField[] {
  return ['status', 'resolution', ...(task.delivery === null ? [] : ['delivery' as const])];
}

/**
 * The advice beside lint's missing sections: on the title, the description's
 * commands and first line, and a person's ask. Lettered options to pass as
 * choices give the ask its buttons, so they stand in for the place to act.
 */
function adviceOn(task: Task): readonly string[] {
  const choice = choiceAdvice(task);
  return [
    ...titleAdvice(task.title),
    ...descriptionAdvice(task.description),
    ...repeatAdvice(task.title, task.description),
    ...(choice.length > 0 ? choice : placeAdvice(task)),
  ];
}

const NEW_APPROVAL_FORM =
  'approval: pass title and description in place of one text: the title names the action, and the description holds the rest in Markdown.';

/** Advice on the approval a new task opened, each line naming it as approval, and the object form when its text drew advice. */
function newApprovalAdvice(gate: Task | undefined, task: NewTask): readonly string[] {
  if (gate === undefined) return [];
  const found = adviceOn(gate).map((line) => `approval.${line}`);
  return task.approval?.title === undefined && found.length > 0 ? [...found, NEW_APPROVAL_FORM] : found;
}

/** Lint's answer, when it names a missing section or gives advice. */
function lintIfAny(view: Record<string, readonly string[]> | null): { lint?: Record<string, readonly string[]> } {
  return view !== null && Object.values(view).some((entries) => entries.length > 0) ? { lint: view } : {};
}

/** The project's open tasks, read once for a call that files tasks there, to find possible duplicates. */
async function openTasksOf(context: ToolContext, areaId: AreaId): Promise<readonly Task[]> {
  return context.engine.listBoard(areaId, { statuses: OPEN_STATUSES, withoutExternalLinks: true });
}

/** A new task's possible duplicates among `open`, when it has any. */
function duplicatesIfAny(task: Task, open: readonly Task[], filed: ReadonlySet<string>) {
  const found = possibleDuplicates(task.title, open, filed);
  return found.length > 0 ? { possibleDuplicates: found } : {};
}

/** Reuse the duplicate check's snapshot so the warning includes earlier calls.
 * Only sources touched by a successful create need attention in this reply. */
function discoveryWarnings(filed: readonly Task[], open: readonly Task[]): string[] {
  const bySource = new Map<string, Set<string>>();
  function collect(task: Task, fresh: boolean) {
    if (task.parentId !== null || task.status === 'closed' || task.labels.includes('independent')) return;
    for (const link of task.dependencies) {
      if (link.type !== 'discovered-from') continue;
      if (fresh && !bySource.has(link.taskId)) bySource.set(link.taskId, new Set());
      bySource.get(link.taskId)?.add(task.id);
    }
  }
  for (const task of filed) collect(task, true);
  if (!bySource.size) return [];
  for (const task of open) collect(task, false);
  return [...bySource].map(([source, ids]) => {
    const examples = [...ids].slice(0, 3);
    return (
      `${source} has ${ids.size} open ${ids.size === 1 ? 'finding' : 'findings'} without a parent (${listed(examples)}${ids.size > examples.length ? ', …' : ''}). ` +
      `Use move_tasks with parent ${source} for required work. For a separate outcome, use update_task with add_labels: ["independent"].`
    );
  });
}

/** The sentences for tasks closed as done without proof, naming the argument that takes it. */
function proofWarnings(tasks: readonly Task[], takes: string): string[] {
  return tasks.filter(lacksProof).map((task) => proofWarning(task.id, takes));
}

/** A refusal of one create_tasks entry, naming the argument by its path from the call. */
function inEntry(message: string, index: number): string {
  const rest = message.replace(/^invalid arguments: /u, '');
  if (rest === message || rest.startsWith('tasks[')) return message;
  const first = /^[a-z_]+/u.exec(rest)?.[0];
  return first !== undefined && CREATE_FIELDS.includes(first)
    ? `invalid arguments: tasks[${index}].${rest}`
    : `invalid arguments: tasks[${index}]: ${rest}`;
}

/** The task ids an entry of create_tasks names: a task's id, or #n for the
 * call's task at place n, counting from zero, earlier or later. */
function placeOrId(index: number, count: number): (path: string, value: unknown) => string {
  return (path, value) => {
    const place = typeof value === 'string' ? /^#(\d{1,2})$/u.exec(value) : null;
    if (!place) return taskArg({ [path]: value }, path);
    const named = Number(place[1]);
    if (named === index) refuse(`invalid arguments: ${path} (#${named} is this task itself)`);
    if (named >= count)
      refuse(
        `invalid arguments: ${path} (#${named} names no task of this call: #n counts its ${count} tasks from zero, #0 to #${count - 1})`,
      );
    return value as string;
  };
}

/** The places of the call's tasks a planned entry names with #n. */
function placesNamed(task: NewTask): number[] {
  const named = [task.parent, ...(task.links ?? []).map((link) => link.taskId)];
  return [...new Set(named.filter((id) => id?.startsWith('#')).map((id) => Number(id!.slice(1))))];
}

/**
 * The order to file a call's tasks in: each after the tasks it names with
 * #n, otherwise in the call's order. Tasks that name each other in a loop are
 * refused, each with the loop; a task that names a refused one is refused
 * when its turn comes.
 */
function filingOrder(planned: readonly (NewTask | null)[]): {
  readonly order: number[];
  readonly loops: Map<number, string>;
} {
  const names = planned.map((task) => (task === null ? [] : placesNamed(task)));
  const order: number[] = [];
  const placed = new Set<number>();
  for (let progress = true; progress;) {
    progress = false;
    for (const [index, named] of names.entries()) {
      if (placed.has(index) || !named.every((place) => placed.has(place))) continue;
      order.push(index);
      placed.add(index);
      progress = true;
      break;
    }
  }
  const loops = new Map<number, string>();
  const left = names.map((_, index) => index).filter((index) => !placed.has(index));
  for (const start of left) {
    // The shortest way from this task back to itself, if it lies on a loop.
    const from = new Map<number, number>();
    const queue = [start];
    let back: number | undefined;
    while (queue.length > 0 && back === undefined) {
      const at = queue.shift()!;
      for (const next of names[at]!) {
        if (next === start) back = at;
        else if (!from.has(next) && !placed.has(next)) {
          from.set(next, at);
          queue.push(next);
        }
        if (back !== undefined) break;
      }
    }
    if (back === undefined) continue;
    const path = [start];
    for (let at = back; at !== start; at = from.get(at)!) path.splice(1, 0, at);
    loops.set(
      start,
      `refused: tasks[${start}] names tasks of this call that name it back (${[...path, start].map((place) => `#${place}`).join(' → ')}), ` +
        'so none of them can be filed first; name the earlier task from the later one only.',
    );
  }
  return { order: [...order, ...left], loops };
}

/**
 * The open task a pull request names, for a claim that names no task: the one
 * whose work details or pull-request link name it, in the project the call
 * names or every project the sender reaches. None, or several, is refused.
 */
async function taskOfPullRequest(context: ToolContext, args: Args, pr: string): Promise<string> {
  const { engine, principal } = context;
  const wanted = pullRequestUrl(pr) ?? pr;
  const scope = args.project === undefined ? null : (await namedAreaOf(context, projectArg(args))).id;
  const reached = new Set<string>(reachable(principal, await engine.listAreas()).map((project) => project.id));
  const names = (url: string | undefined) => url !== undefined && pullRequestUrl(url) === wanted;
  const matches = (await engine.listBoard(scope, { statuses: OPEN_STATUSES }))
    .filter((task) => reached.has(task.areaId))
    .filter(
      (task) =>
        names(task.work.pr) || task.externalLinks.some((link) => link.kind === 'pull-request' && names(link.url)),
    )
    .map((task) => task.id);
  if (matches.length === 1) return matches[0]!;
  if (matches.length === 0)
    refuse(
      `refused: no open task names pull request ${wanted} in its work details or pull-request links; name the task with task.`,
      'not_found',
    );
  refuse(
    `refused: pull request ${wanted} names ${matches.length} open tasks, ${listed(matches)}; name one with task.`,
    'state',
  );
}

/**
 * Every open task under `taskId`, deepest first, so each closes before its
 * parent, in a project the sender may change: a project it cannot reach
 * answers as one that does not exist, and shows none of its tasks. It walks
 * the project's open board, one read the store keeps in memory, so a deep
 * tree costs no read per level.
 */
async function openUnder(context: ToolContext, args: Args, taskId: string): Promise<string[]> {
  const project = await namedAreaOf(context, await projectFor(context, args, taskId), 'write');
  const children = new Map<string, string[]>();
  for (const task of await openTasksOf(context, project.id)) {
    if (task.parentId === null) continue;
    children.set(task.parentId, [...(children.get(task.parentId) ?? []), task.id]);
  }
  const under: string[] = [];
  const walk = (parentId: string): void => {
    for (const child of children.get(parentId) ?? []) {
      walk(child);
      under.push(child);
    }
  };
  walk(taskId);
  return under;
}

/** The field of the task update_task's reply shows for each argument it
 * takes; null for long text, which the reply leaves out, and the arguments
 * that name the call. */
const SHOWN_CHANGES: Readonly<Record<string, McpTaskField | null>> = Object.freeze({
  project: null,
  task: null,
  status: 'status',
  promote_to_epic: 'type',
  priority: 'priority',
  title: 'title',
  description: null,
  assignee: 'assignee',
  assignment: 'assignment',
  expected_version: null,
  parent: 'parent',
  defer: 'deferUntil',
  acceptance: null,
  notes: null,
  design: null,
  estimate_minutes: 'estimateMinutes',
  add_labels: 'labels',
  remove_labels: 'labels',
  next: 'nextPlace',
  related: 'dependencies',
  duplicates: 'dependencies',
  supersedes: 'dependencies',
  add_external_links: 'externalLinks',
  remove_external_links: 'externalLinks',
  fields: 'fields',
  choices: 'choices',
  card: 'card',
  change_class: 'changeClass',
});

/** update_task's change to a task's place in Next, which a call sends with no other change. */
const NEXT_CHANGE = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['queued'],
  description:
    'Add the task to Next or take it out, with no other change in the call. ' +
    'until ends its place on a date or time, after which Ntasks takes it out of Next and changes nothing else; ' +
    'source names the plan that sets or ends it. A change naming a source acts only on that source’s own place; ' +
    'one naming none, such as a person’s, replaces or ends any place.',
  properties: {
    queued: { type: 'boolean', description: 'true adds it to Next, false takes it out.' },
    until: {
      type: 'string',
      description:
        'With queued: true, when its place ends, as YYYY-MM-DD or an ISO time after now. Left out, it has no end.',
    },
    source: {
      type: 'string',
      maxLength: NEXT_SOURCE_MOST,
      description:
        'The plan setting or ending the place, on one line, such as "Weekly review 2026-W52". Name each revision of a plan, so a later one’s place is never an earlier one’s.',
    },
    note: {
      type: 'string',
      maxLength: TASK_LIMITS.comment,
      description: 'With queued: true, a comment left on the task.',
    },
  },
});

/** The arguments update_task takes beside next. */
const BESIDE_NEXT = new Set(['workspace', 'area', 'project', 'task', 'next', 'model', 'idempotency_key', 'detail']);

/** update_task with next: adds the task to Next or takes it out (setTaskNext). */
async function nextChange(context: ToolContext, args: Args): Promise<Record<string, unknown>> {
  const others = Object.keys(args).filter((name) => !BESIDE_NEXT.has(name));
  if (others.length > 0)
    refuse(`invalid arguments: next (send it with no other change; this call also names ${others.join(', ')})`);
  const next = args.next;
  if (next === null || typeof next !== 'object' || Array.isArray(next)) refuse('invalid arguments: next (an object)');
  const nextArgs = next as Args;
  only(nextArgs, ['queued', 'until', 'source', 'note']);
  const queued = booleanArg(nextArgs, 'queued');
  if (queued === undefined) refuse('invalid arguments: next.queued (true or false)');
  const until = instantArg(nextArgs, 'until');
  const source = nextSourceArg(nextArgs, 'source');
  const note = textArg(nextArgs, 'note', TASK_LIMITS.comment, false)?.trim();
  if (!queued && (until !== undefined || note !== undefined))
    refuse('invalid arguments: next.until and next.note require queued: true');
  const taskId = taskArg(args);
  const model = modelArg(args);
  const detail = detailArg(args);
  const retry = await retryRequest(context, 'update_task', args);
  const namedArea = await projectFor(context, args, taskId);
  const result = await setTaskNext(
    context,
    namedArea,
    taskId,
    {
      queued,
      reopen: false,
      note,
      ...(until === undefined ? {} : { until }),
      ...(source === undefined ? {} : { source }),
      ...(model === undefined ? {} : { model }),
    },
    retry,
  );
  // As the other updates do, the answer carries the rules and decisions to read before going on.
  return {
    ...(await written(context, detail, result.task, ['labels', 'nextPlace'], result.replayed)),
    ...(await continuation(context, result.task)),
  };
}

/** The project of a new task, as create_task and create_tasks describe it. */
const NEW_PROJECT = Object.freeze({
  ...PROJECT,
  description:
    'Legacy name for area. When both are omitted, the task uses the Area of its parent ' +
    '(or of a task it depends on, blocks or was found from), else to the one Area you may file in.',
});

export const ACCEPTANCE_CHECKS = {
  type: 'array',
  maxItems: TASK_LIMITS.acceptance,
  items: {
    type: 'object',
    additionalProperties: false,
    required: ['criterion', 'evidence'],
    properties: {
      criterion: {
        type: 'string',
        maxLength: TASK_LIMITS.acceptance,
        description: 'Copy the criterion text without its list marker or checkbox. Join wrapped lines with spaces.',
      },
      evidence: {
        type: 'string',
        maxLength: TASK_LIMITS.comment,
        description:
          'Name the check, observed result and coverage, or cite the replacement task or superseding decision.',
      },
    },
  },
};

const UPDATE_TASK: TaskTool = Object.freeze({
  name: 'update_task',
  description:
    "Change a task's fields. Follow the writing guide in get_task_guide when editing task content. " +
    "Editing an owner's request can change its version. Ntasks refuses an answer to an older version. " +
    'A recorded choice stays tied to the version the owner saw and locks the choices. ' +
    "Use close_task to close one and claim_task to take one. The result's lint names sections it still lacks.",
  inputSchema: schema(
    {
      project: PROJECT,
      task: TASK,
      status: { type: 'string', enum: STATUSES },
      promote_to_epic: {
        type: 'boolean',
        enum: [true],
        description: 'Turn an open task into an epic in place, keeping its ID and existing work.',
      },
      priority: { type: 'integer', minimum: 0, maximum: 4 },
      title: { type: 'string', maxLength: TASK_LIMITS.title },
      description: { type: 'string', maxLength: TASK_LIMITS.description },
      assignee: { type: 'string' },
      assignment: ASSIGNMENT,
      expected_version: EXPECTED_VERSION,
      parent: { type: 'string', description: 'A parent task id, or "" for none.' },
      defer: { type: 'string', description: 'YYYY-MM-DD to hide it until then, or "" to clear.' },
      acceptance: { type: 'string', maxLength: TASK_LIMITS.acceptance },
      checks: {
        ...ACCEPTANCE_CHECKS,
        description:
          'Evidence for unchecked criteria removed, reworded, replaced or ticked by this edit, in their old order. Cite proof, a replacement task ID or an approved scope change.',
      },
      notes: NOTES,
      design: DESIGN,
      estimate_minutes: {
        ...ESTIMATE,
        type: ['integer', 'null'],
        description: `${ESTIMATE.description} null takes it off.`,
      },
      add_labels: { type: 'array', items: { type: 'string' } },
      remove_labels: { type: 'array', items: { type: 'string' } },
      next: NEXT_CHANGE,
      related: TASK_IDS('Add nonblocking related tasks in this workspace, including other projects.'),
      duplicates: TASK_IDS(
        'Add tasks this one duplicates: the same work, filed before. May name another Area in this workspace.',
      ),
      supersedes: TASK_IDS('Add tasks this one replaces. May name another Area in this workspace.'),
      add_external_links: {
        ...EXTERNAL_LINKS,
        minItems: 1,
        description: `${EXTERNAL_LINKS.description} A link to a URL the task has already takes the new title and kind.`,
      },
      fields: {
        ...FIELDS,
        additionalProperties: { type: ['string', 'number', 'boolean', 'array', 'null'], items: { type: 'string' } },
        description: `${FIELDS.description} null takes a value off.`,
      },
      remove_external_links: {
        type: 'array',
        minItems: 1,
        maxItems: TASK_LIMITS.externalLinks,
        items: { type: 'string', maxLength: TASK_LIMITS.externalLinkUrl },
        description: 'The URLs of external links to take off.',
      },
      choices: {
        ...CHOICES,
        type: ['object', 'null'],
        description: 'A whole new set of choices, or null to take them off. Refused once a person has chosen.',
      },
      card: {
        ...CARD,
        type: ['object', 'null'],
        description: `A whole new card, or null to take it off. Refused once the task closed as done: its card then stays as it shipped. ${CARD.description}`,
      },
      change_class: {
        ...CHANGE_CLASS,
        type: ['string', 'null'],
        enum: [...TASK_CHANGE_CLASSES, null],
        description: `${CHANGE_CLASS.description} null takes it off.`,
      },
      model: MODEL,
      idempotency_key: IDEMPOTENCY,
      detail: DETAIL,
    },
    ['task'],
  ),
  annotations: WRITE,
  scope: SCOPES.write,
  async run(context, args) {
    if (args.next !== undefined) return nextChange(context, args);
    const named: NamedLink<(typeof CHANGE_LINKS)[number]>[] = [];
    for (const name of CHANGE_LINKS) {
      const value = args[name];
      if (value === undefined) continue;
      if (!Array.isArray(value) || !value.length || value.length > TASK_LIMITS.links)
        refuse(`invalid arguments: ${name} (1–${TASK_LIMITS.links} task ids)`);
      value.forEach((id: unknown, index) => {
        const path = `${name}[${index}]`;
        named.push({ kind: name, taskId: taskArg({ [path]: id }, path), path });
      });
    }
    const warnings: string[] = [];
    const linked: Partial<Record<(typeof CHANGE_LINKS)[number], string[]>> = {};
    for (const link of oncePerTask(named, warnings)) (linked[link.kind] ??= []).push(link.taskId);
    warnings.push(...citationWarnings(args, TASK_TEXT));
    const addExternalLinks = externalLinksArg(args, 'add_external_links', 1);
    const removeExternalLinks = urlsArg(args, 'remove_external_links');
    addsOrRemoves(addExternalLinks, removeExternalLinks, 'add_external_links and remove_external_links');
    const taskId = taskArg(args);
    const fields: TaskChange = {
      status: choiceArg(args, 'status', STATUSES),
      promoteToEpic: trueArg(args, 'promote_to_epic'),
      priority: priorityArg(args),
      title: textArg(args, 'title', TASK_LIMITS.title, false),
      description: textArg(args, 'description', TASK_LIMITS.description, false, true),
      assignee: assigneeArg(args),
      parent: args.parent === '' ? null : args.parent === undefined ? undefined : taskArg(args, 'parent'),
      defer: emptyIsNone(deferArg(args)),
      acceptance: textArg(args, 'acceptance', TASK_LIMITS.acceptance, false, true),
      checks: acceptanceChecksArg(args),
      notes: textArg(args, 'notes', TASK_LIMITS.notes, false, true),
      design: textArg(args, 'design', TASK_LIMITS.design, false, true),
      estimateMinutes: estimateArg(args, 'estimate_minutes', true),
      addLabels: labelsArg(args, 'add_labels', 1),
      removeLabels: labelsArg(args, 'remove_labels', 1),
      ...linked,
      addExternalLinks,
      removeExternalLinks,
      fields: fieldsArg(args, 'fields', true),
      choices: args.choices === null ? null : choicesArg(args),
      card: args.card === null ? null : cardArg(args),
      changeClass: args.change_class === null ? null : choiceArg(args, 'change_class', TASK_CHANGE_CLASSES),
    };
    const change = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as TaskChange;
    if (Object.keys(change).length === 0) refuse('invalid arguments: name at least one field to change');
    const assignment = assignmentArg(args);
    if (assignment !== undefined) Object.assign(change, { assignment });
    const expectedVersion = expectedVersionArg(args, 'expected_version');
    if (expectedVersion !== undefined) Object.assign(change, { expectedVersion });
    setOrTakeOff(args, ['choices', 'card', 'change_class']);
    const model = modelArg(args);
    const detail = detailArg(args);
    const retry = await retryRequest(context, 'update_task', args);
    const namedArea = await projectFor(context, args, taskId);
    const { project, result } = await updateTask(context, namedArea, taskId, change, model, retry);
    const shown = Object.keys(args).flatMap((name) =>
      Object.hasOwn(SHOWN_CHANGES, name) && SHOWN_CHANGES[name] !== null ? [SHOWN_CHANGES[name]!] : [],
    );
    return {
      ...(await written(context, detail, result.task, shown, result.replayed)),
      ...(await continuation(context, result.task)),
      ...lintIfAny(lintView(await lintOf(context, project.id, [result.task]), taskId, adviceOn(result.task))),
      ...(warnings.length > 0 ? { warnings } : {}),
    };
  },
} satisfies TaskTool);

/**
 * An approval's title and description, under `at` (such as "approval."),
 * checked as every approval's are: a title of one line, and a description
 * the approval asks whole. `instead` names what may stand in for the pair.
 */
function titledApproval(args: Args, at: string, instead: string): ApprovalRequest {
  const title = textArg(args, `${at}title`, TITLE_MOST, false);
  const description = textArg(args, `${at}description`, APPROVAL_DESCRIPTION_MAX, false);
  if (title === undefined || description === undefined)
    refuse(
      `invalid arguments: ${at}${title === undefined ? 'title' : 'description'} (required: pass title and description, or ${instead})`,
    );
  if (/[\t\r\n]/u.test(title)) refuse(`invalid arguments: ${at}title (one line, with no tab or line break)`);
  // An approval imported from Beads asks only what follows its first "Reason:"
  // line, and every reader of a request reads it so; a new one asks its whole text.
  if (askedOf(description) !== description.replace(/\r\n?/gu, '\n').trim())
    refuse(
      `invalid arguments: ${at}description (a line that starts "Reason:" makes an approval ask only what follows it, as one imported from Beads does; reword that line)`,
    );
  return { reason: description, title: title.trim() };
}

/** The pull request an approval gates, at `name`: a GitHub pull request's URL, written as pullRequestUrl writes it. */
function gatedPrArg(args: Args, name: string): { readonly pullRequest?: string } {
  if (args[name] === undefined) return {};
  const url = pullRequestUrl(args[name]);
  if (url === null || githubPullOf(url) === null)
    refuse(`invalid arguments: ${name} (a GitHub pull request's URL, such as https://github.com/owner/name/pull/12)`);
  return { pullRequest: url };
}

/** The approval a request_human_approval call asks for: a title with a description, or a reason alone, and the pull request it gates. */
function approvalArgs(args: Args): ApprovalRequest {
  const pr = gatedPrArg(args, 'pr');
  const reason = textArg(args, 'reason', GATE_REASON_MAX, false);
  if (reason === undefined) return { ...titledApproval(args, '', 'reason alone'), ...pr };
  if (args.title !== undefined || args.description !== undefined)
    refuse('invalid arguments: reason (pass title and description, or reason alone)');
  return { reason, ...pr };
}

/** The approval a new task waits on: an object with a title, a description and
 * the pull request it gates, or one text whose first line is the title. */
function newApprovalArg(args: Args): ApprovalRequest | undefined {
  const value = args.approval;
  if (value === undefined || typeof value === 'string') {
    const reason = textArg(args, 'approval', GATE_REASON_MAX, false);
    return reason === undefined ? undefined : { reason };
  }
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    refuse('invalid arguments: approval (an object with title and description, or one text)');
  const unknown = Object.keys(value).filter((name) => !['title', 'description', 'pr'].includes(name));
  if (unknown.length > 0)
    refuse(`invalid arguments: approval (title, description and pr only; not ${unknown.join(', ')})`);
  const named = Object.fromEntries(Object.entries(value).map(([name, entry]) => [`approval.${name}`, entry]));
  return { ...titledApproval(named, 'approval.', 'approval as one text'), ...gatedPrArg(named, 'approval.pr') };
}

const APPROVAL_FORM =
  'Pass title and description in place of reason: the title names the action, and the description holds the rest in Markdown.';

const BEFORE_ASK =
  'Check existing requests, who holds the work, prior answers and completion evidence first. Ask only for the remaining decision, permission or action. ';

const REQUEST_HUMAN_APPROVAL: TaskTool = Object.freeze({
  name: 'request_human_approval',
  description:
    'Ask a person to approve an action before a task proceeds. ' +
    'Before requesting approval for a supported action, call check_rules for that action, its Area and GitHub repository when applicable. Follow stricter requirements. ' +
    BEFORE_ASK +
    'This opens a gate that holds the task out of ready work until the owner approves its scope. The approval is ' +
    'part of the task: lists and counts show the one task, with the approval in its requests, and the reply names ' +
    'the approval by id. An approval several tasks share stays its own item. Pass title and description; ' +
    'reason, one text whose first line becomes the title, still works. The description starts with the ask and where ' +
    'to answer it, such as "You: press Approve on this task to let the agent merge <the pull request\'s link>", in plain ' +
    'words without internal terms. An approval that gates a pull request names it as pr: Approve turns on its ' +
    'auto-merge, and every answer is posted on it as a comment. Record an existing answer with reconcile_task. ' +
    'A repeat on this task must match the request and pr. Across tasks in one Area, reuse the same explicit title, ' +
    'description and pr for the same scope to share one open approval.',
  inputSchema: schema(
    {
      project: PROJECT,
      task: TASK,
      title: APPROVAL_TITLE,
      description: APPROVAL_DESCRIPTION,
      pr: APPROVAL_PR,
      reason: {
        type: 'string',
        maxLength: GATE_REASON_MAX,
        description:
          'In place of title and description: what the person is asked to approve, its first line the title.',
      },
      model: MODEL,
    },
    ['task'],
  ),
  annotations: WRITE,
  scope: SCOPES.write,
  async run(context, args) {
    const taskId = taskArg(args);
    const request = approvalArgs(args);
    const model = modelArg(args);
    const namedArea = await projectFor(context, args, taskId);
    const { gate, created } = await requestApproval(context, namedArea, taskId, request, model);
    const found = adviceOn(gate);
    const advice = request.title === undefined && found.length > 0 ? [...found, APPROVAL_FORM] : found;
    return { task: taskId, ...approvalOf(taskId, gate), created, ...(advice.length === 0 ? {} : { lint: { advice } }) };
  },
} satisfies TaskTool);

/** A request's steps as the call gives them: each one's text, and its command when it has one. */
function stepsArg(args: Args): NewTaskStep[] {
  const value = args.steps;
  if (!Array.isArray(value) || value.length < 1 || value.length > TASK_LIMITS.steps)
    refuse(`invalid arguments: steps (a list of 1 to ${TASK_LIMITS.steps} steps)`);
  return value.map((entry: unknown, index) => {
    const at = `steps[${index}]`;
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry))
      refuse(`invalid arguments: ${at} (an object with text, and command when the step runs one)`);
    const step = entry as Args;
    const unknown = Object.keys(step).filter((key) => key !== 'text' && key !== 'command');
    if (unknown.length > 0) refuse(`invalid arguments: ${at}.${unknown[0]} (a step takes text and command)`);
    const text = textArg({ [`${at}.text`]: step.text }, `${at}.text`, TASK_LIMITS.stepText, true)!;
    const command = textArg({ [`${at}.command`]: step.command }, `${at}.command`, TASK_LIMITS.stepCommand, false);
    return command === undefined ? { text } : { text, command };
  });
}

/** What a reply says about the request that a person do steps a task now waits on. */
function actionOf(taskId: string, gate: Task) {
  return {
    request: { id: gate.id, status: gate.status, title: gate.title, steps: gate.steps?.length ?? 0 },
    held: true,
    note: `${taskId} waits for a person to tick each step of ${gate.id}. Once they have, check the result yourself before continuing; never ask for the same steps again.`,
  };
}

const REQUEST_HUMAN_ACTION: TaskTool = Object.freeze({
  name: 'request_human_action',
  description:
    'Ask a person to do steps that only they can do, such as running a command on their own machine or changing a setting in an admin console, before a task proceeds. ' +
    BEFORE_ASK +
    'This creates a request with its own id when the waiting task has its own deliverable; lists and counts show it as part of that task, in its requests. Put only the actions the person needs to take in their steps. Ask for a specific result only when you need it and only they can access it. ' +
    'The person ticks each step in the web app as they do it, can leave a note on a step or say where they are stuck, ' +
    'and the final tick closes the request and removes it as a blocker. Verify within the approved scope and record the evidence on the waiting task before continuing. ' +
    'Read get_task_template with type human_action to draft the request. ' +
    'Use request_human_approval instead when you will do the action and need permission. The same title, context and steps return the open request on this task.',
  inputSchema: schema(
    {
      project: PROJECT,
      task: TASK,
      title: {
        type: 'string',
        maxLength: TITLE_MOST,
        description:
          'What the person gets done, in plain words starting with a verb, such as "Update the demo to the new release".',
      },
      context: {
        type: 'string',
        maxLength: TASK_LIMITS.description,
        description:
          "Markdown, shown above the steps: a section headed What it changes (what the steps change, any downtime, the person's time, how to undo it) " +
          "and one headed How we'll confirm (the checks you run once every step is ticked). The steps go in steps, never here.",
      },
      steps: {
        type: 'array',
        minItems: 1,
        maxItems: TASK_LIMITS.steps,
        description: 'The steps, in the order to do them. The person ticks each one.',
        items: {
          type: 'object',
          additionalProperties: false,
          properties: {
            text: {
              type: 'string',
              maxLength: TASK_LIMITS.stepText,
              description: 'What to do, in a sentence, such as "On the demo host, update to the merged commit".',
            },
            command: {
              type: 'string',
              maxLength: TASK_LIMITS.stepCommand,
              description:
                'The exact command or query to run, shown as a block to copy. Give it here, never inside text.',
            },
          },
          required: ['text'],
        },
      },
      model: MODEL,
    },
    ['task', 'title', 'context', 'steps'],
  ),
  annotations: WRITE,
  scope: SCOPES.write,
  async run(context, args) {
    const taskId = taskArg(args);
    const title = textArg(args, 'title', TITLE_MOST, true)!.trim();
    if (/[\r\n]/u.test(title)) refuse('invalid arguments: title (one line)');
    const about = textArg(args, 'context', TASK_LIMITS.description, true)!;
    const steps = stepsArg(args);
    const model = modelArg(args);
    const namedArea = await projectFor(context, args, taskId);
    const request = { title, context: about, steps };
    const { gate, created } = await requestAction(context, namedArea, taskId, request, model);
    // A command belongs in its step's command, which the person copies as a block.
    const advice = [
      ...titleAdvice(gate.title),
      ...repeatAdvice(gate.title, gate.description),
      ...steps.flatMap((step, index) =>
        titleHolds(step.text).includes('command')
          ? [
              `steps[${index}].text: it holds a command; give it as that step's command, which shows as a block to copy.`,
            ]
          : [],
      ),
    ];
    return { task: taskId, ...actionOf(taskId, gate), created, ...(advice.length === 0 ? {} : { lint: { advice } }) };
  },
} satisfies TaskTool);

export const WRITE_TOOLS: readonly TaskTool[] = Object.freeze([
  {
    name: 'create_task',
    description:
      "Create one task per distinct outcome, even when several share a pull request. A small finding goes in your current change or on its Area's Small fixes list instead, as Findings along the way in get_task_guide says. Before drafting, read get_task_guide and call get_task_template for the matching Markdown template. " +
      BEFORE_ASK +
      'claim: true files it claimed by you, and done files finished work closed. ' +
      "The answer's possibleDuplicates names open tasks whose titles share most words with it, and lint the sections it still lacks. " +
      'parent is null for standalone work. Resolve warnings about unclassified discoveries before completing their source. create_tasks files many in one call.',
    inputSchema: schema(
      { project: NEW_PROJECT, ...NEW_TASK, model: MODEL, idempotency_key: IDEMPOTENCY, detail: DETAIL },
      ['title'],
    ),
    annotations: WRITE,
    scope: SCOPES.write,
    async run(context, args) {
      const warnings: string[] = [];
      const task = creation(args, (path, value) => taskArg({ [path]: value }, path), warnings);
      warnings.push(...newTaskCitations(args));
      const model = modelArg(args);
      const detail = detailArg(args);
      const retry = await retryRequest(context, 'create_task', args);
      const named = await namedAreaOf(context, await projectForNew(context, args, areaAnchors(task)), 'write');
      const open = await openTasksOf(context, named.id);
      const { project, result } = await createTask(context, named.id, task, model, retry);
      const id = result.task.id;
      const gate = result.reusedApproval ?? result.created[0];
      return {
        ...(await written(context, detail, result.task, filedShown(result.task), result.replayed)),
        ...(result.task.assignee ? await continuation(context, result.task) : {}),
        ...(gate === undefined ? {} : approvalOf(id, gate)),
        ...(task.done === undefined
          ? lintIfAny(
              lintView(await lintOf(context, project.id, [result.task]), id, [
                ...adviceOn(result.task),
                ...newApprovalAdvice(gate, task),
              ]),
            )
          : {}),
        ...duplicatesIfAny(result.task, open, new Set([id])),
        ...withWarnings([
          ...warnings,
          ...discoveryWarnings([result.task], open),
          ...proofWarnings([result.task], 'done'),
        ]),
      };
    },
  },
  {
    name: 'create_tasks',
    description:
      `Create up to ${BATCH} tasks in one Area per call, each with create_task's fields. Read get_task_guide and use get_task_template for the matching templates. ` +
      'Each success includes parent, null for standalone work. Warnings group unclassified findings by source. A parent or link may name another ' +
      'task of the same call by its place, counting from zero: #0 for the first, #1 for the second, earlier or later. ' +
      'The answer has a result per task, in the call’s order: a task refused does not stop the rest, and the same call sent again never files one twice.',
    inputSchema: schema(
      {
        project: NEW_PROJECT,
        tasks: { type: 'array', minItems: 1, maxItems: BATCH, items: schema(NEW_TASK, ['title']) },
        model: MODEL,
        idempotency_key: IDEMPOTENCY,
      },
      ['tasks'],
    ),
    annotations: WRITE,
    scope: SCOPES.write,
    async run(context, args) {
      const entries = args.tasks;
      const model = modelArg(args);
      if (!Array.isArray(entries) || entries.length < 1 || entries.length > BATCH)
        refuse(`invalid arguments: tasks (1–${BATCH})`);
      const warnings: string[] = [];
      const results: Record<string, unknown>[] = [];
      // Each entry is read on its own: one that breaks a rule is refused alone.
      const planned = entries.map((entry: unknown, index): NewTask | null => {
        try {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry))
            refuse(`invalid arguments: tasks[${index}] (a task: an object with a title)`);
          return creation(entry as Args, placeOrId(index, entries.length), warnings, `tasks[${index}].`);
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          results[index] = { index, error: inEntry(error.message, index) };
          return null;
        }
      });
      warnings.push(
        ...entries.flatMap((entry: unknown, index) =>
          entry !== null && typeof entry === 'object' && !Array.isArray(entry)
            ? newTaskCitations(entry as Args, `tasks[${index}].`)
            : [],
        ),
      );
      const { order, loops } = filingOrder(planned);
      const retry = await retryRequest(context, 'create_tasks', args);
      const project = await namedAreaOf(
        context,
        await projectForNew(context, args, planned.flatMap(areaAnchors)),
        'write',
      );
      const entry = async (generation: number, index: number): Promise<RetryRequest> => ({
        operation: 'create_tasks',
        key: await entryKey(retry.key, index, generation),
        request: { project: project.id, task: entries[index] as unknown, model: model ?? null },
        ...(retry.derived === true ? { derived: true } : {}),
      });
      const generation = retry.derived === true ? await batchGeneration(context, project, entries.length, entry) : 0;
      const open = await openTasksOf(context, project.id);
      const filed = new Map<number, { task: Task; replayed: boolean; gate: Task | undefined; done: boolean }>();
      const idOf = (id: string) => (id.startsWith('#') ? filed.get(Number(id.slice(1)))!.task.id : id);
      for (const index of order) {
        const task = planned[index];
        if (task === null || task === undefined) continue;
        const loop = loops.get(index);
        const missing = placesNamed(task).find((place) => !filed.has(place));
        if (loop !== undefined || missing !== undefined) {
          results[index] = {
            index,
            error:
              loop ?? `refused: tasks[${index}] names #${missing}, which was not filed, so it was not filed either.`,
          };
          continue;
        }
        const resolved: NewTask = {
          ...task,
          ...(task.parent === undefined ? {} : { parent: idOf(task.parent) }),
          ...(task.links === undefined
            ? {}
            : { links: task.links.map((link) => ({ kind: link.kind, taskId: idOf(link.taskId) })) }),
        };
        try {
          const { result } = await createTask(context, project.id, resolved, model, await entry(generation, index));
          filed.set(index, {
            task: result.task,
            replayed: result.replayed,
            gate: result.reusedApproval ?? result.created[0],
            done: task.done !== undefined,
          });
        } catch (error) {
          if (!(error instanceof Refused)) throw error;
          results[index] = { index, error: error.message };
        }
      }
      const tasks = [...filed.values()];
      const found = await lintOf(
        context,
        project.id,
        tasks.filter((made) => !made.done).map((made) => made.task),
      );
      const ids = new Set(tasks.map((made) => made.task.id));
      for (const [index, { task, replayed, gate, done }] of filed) {
        results[index] = {
          index,
          ...writtenView(task, filedShown(task), context.now()),
          replayed,
          ...(gate === undefined ? {} : { approval: approvalView(gate), held: true }),
          ...(done
            ? {}
            : lintIfAny(lintView(found, task.id, [...adviceOn(task), ...newApprovalAdvice(gate, planned[index]!)]))),
          ...duplicatesIfAny(task, open, ids),
        };
      }
      const refused = results.some((result) => 'error' in result);
      return {
        results,
        ...(tasks.some((made) => made.gate !== undefined)
          ? {
              note: 'A task with an approval waits for the owner’s scoped approval. Record an existing answer with reconcile_task.',
            }
          : {}),
        ...withWarnings([
          ...warnings,
          ...discoveryWarnings(
            tasks.map((made) => made.task),
            open,
          ),
          ...proofWarnings(
            tasks.filter((made) => made.done).map((made) => made.task),
            'done',
          ),
        ]),
        ...(refused
          ? {
              retry:
                'Send the same call again to finish after an unavailable task; tasks already filed are not filed again. ' +
                'To change a refused task, send it in a new call, naming filed tasks by id.',
            }
          : {}),
      };
    },
  },
  {
    name: 'claim_task',
    description:
      'Assign an open task to yourself and start it. When workers share an account, name your helper (for) or session. A claim cannot replace a different holder, named helper or session. ' +
      'Without task, pr names it: the open task whose work details or pull-request link name that pull request. ' +
      "A task in an epic answers parent as get_task does: the epic's pinned comments and its most recently closed tasks. " +
      'With touches, overlaps lists the other tasks in progress that change the same files: agree with their holders which ' +
      'pull request merges first, and record it with link_tasks type merges-after. It never refuses the claim.',
    inputSchema: schema({
      project: PROJECT,
      task: { ...TASK, description: 'The task id, such as abc-1x2. Leave it out to claim by pr.' },
      model: MODEL,
      ...WORK,
      assignment: {
        ...ASSIGNMENT,
        description:
          'When resuming, such as after reconnecting: the assignment your earlier claim returned. Refused if the task was freed or taken again since, so you never carry on over a newer claim.',
      },
      idempotency_key: IDEMPOTENCY,
      detail: DETAIL,
    }),
    annotations: WRITE,
    scope: SCOPES.write,
    async run(context, args) {
      const model = modelArg(args);
      const work = workArgs(args);
      const detail = detailArg(args);
      const pr = work?.work?.pr;
      if (args.task === undefined && pr === undefined)
        refuse('invalid arguments: task (required, or pr naming the pull request of the open task to claim)');
      const taskId = args.task === undefined ? await taskOfPullRequest(context, args, pr!) : taskArg(args);
      const retry = await retryRequest(context, 'claim_task', args);
      const namedArea = await projectFor(context, args, taskId);
      const assignment = assignmentArg(args);
      const claim: TaskChange = { claim: true, ...work, ...(assignment === undefined ? {} : { assignment }) };
      const { result } = await updateTask(context, namedArea, taskId, claim, model, retry);
      const shown: McpTaskField[] = ['status', 'assignee', 'assignment', ...workShown(work)];
      if (pauseView(result.task) !== null) shown.push('pause');
      const [answer, parent, overlaps] = await Promise.all([
        written(context, detail, result.task, shown, result.replayed),
        result.task.parentId === null ? null : context.engine.parentContext(result.task.areaId, result.task.id),
        overlapsOf(context, result.task),
      ]);
      return {
        ...answer,
        ...(parent === null ? {} : { parent: parentView(parent) }),
        ...(await continuation(context, result.task)),
        ...(overlaps.length === 0 ? {} : { overlaps }),
      };
    },
  },
  UPDATE_TASK,
  {
    name: 'comment_on_task',
    description:
      `Record progress, evidence or a decision. File new work as tasks before linking their IDs. Add a comment to a task, or the same comment to up to ${MANY} with tasks, such as one check that covers them all. ` +
      "pin: true pins it: a comment pinned on an epic shows on each of the epic's tasks when one is read or claimed, " +
      'so pin there the facts its other tasks need. unpin takes pinned comments of the task off, such as ones this corrects. ' +
      'With touches, the answer lists in overlaps the other tasks in progress that change the same files. ' +
      WHO_COMMENTS,
    inputSchema: schema(
      {
        project: PROJECT,
        task: TASK,
        tasks: TASKS('comment on'),
        text: { type: 'string', maxLength: TASK_LIMITS.comment, description: COMMENT_WRITING },
        pin: {
          type: 'boolean',
          description:
            "true pins this comment on its task. Pinned on an epic, it shows with each of the epic's tasks: a fact they need.",
        },
        unpin: {
          type: 'array',
          maxItems: TASK_LIMITS.unpin,
          items: { type: 'string' },
          description:
            'Ids of pinned comments on this task to unpin, such as facts this comment corrects. They stay among its comments.',
        },
        test: TEST,
        model: MODEL,
        ...WORK,
        assignment: ASSIGNMENT,
        idempotency_key: IDEMPOTENCY,
        detail: { ...DETAIL, description: 'full returns the whole comment. Left out, the reply has its id.' },
      },
      ['text'],
    ),
    annotations: WRITE,
    scope: SCOPES.write,
    async run(context, args) {
      const { one, ids } = tasksNamed(args);
      const text = textArg(args, 'text', TASK_LIMITS.comment, true)!;
      const model = modelArg(args);
      const work = workArgs(args);
      const detail = detailArg(args);
      const pins = pinsArg(args);
      const test = testArg(args);
      const assignment = assignmentArg(args);
      if (!one && pins?.unpin !== undefined)
        refuse('invalid arguments: unpin (a comment id names a comment of one task: name it with task)');
      if (!one && assignment !== undefined)
        refuse('invalid arguments: assignment (it names one task’s assignment: name the task with task)');
      const comment = async (taskId: string, retry: RetryRequest) => {
        const namedArea = await projectFor(context, args, taskId);
        const { project, comment, replayed, outsideHold } = await commentOnTask(
          context,
          namedArea,
          taskId,
          text,
          retry,
          work,
          model,
          pins,
          test,
          assignment,
        );
        // Only a comment that records touches is checked against the other work in progress.
        const latest =
          one || work?.work?.touches !== undefined ? await context.engine.getTask(project.id, taskId) : null;
        const touched = work?.work?.touches === undefined ? null : latest;
        const overlaps = touched === null ? [] : await overlapsOf(context, touched);
        const pause = latest === null ? undefined : mcpTask(latest, context.now()).pause;
        return {
          ...(one && latest ? await continuation(context, latest) : {}),
          ...(detail === 'full'
            ? { comment: commentView(comment), replayed }
            : { task: taskId, commentId: comment.id, ...(comment.pinned ? { pinned: true } : {}), replayed }),
          ...(pause === undefined ? {} : { pause }),
          ...(outsideHold
            ? {
                outsideHold:
                  'This comes from outside the current assignment, so it was kept as words alone: it changed no work details and answered no pause request. Read get_task before continuing.',
              }
            : {}),
          ...(overlaps.length === 0 ? {} : { overlaps }),
        };
      };
      if (one) return comment(ids[0]!, await retryRequest(context, 'comment_on_task', args));
      await bindCall(context, 'comment_on_task', args, ids);
      return {
        results: await eachTask(
          ids,
          async (taskId) => ({
            task: taskId,
            ...(await comment(taskId, await eachRetry(context, 'comment_on_task', args, taskId))),
          }),
          'task',
        ),
      };
    },
  },
  {
    name: 'link_tasks',
    description:
      'Set the one link between two tasks, replacing the kind it had, or remove it with remove: true. ' +
      'type names how task links to to: blocks (task waits on to and is not ready until to closes), related, ' +
      "discovered-from (task was found from to's work), duplicates (task is the same work as to, filed later), " +
      "supersedes (task replaces to) or merges-after (task's pull request merges only once to's has; both stay ready). " +
      'Both tasks show the link: task among its dependencies, to among its dependents. ' +
      'A link to or from a person’s decision changes only when the person decides.',
    inputSchema: schema(
      {
        project: PROJECT,
        task: TASK,
        to: {
          type: 'string',
          description: 'The other task id. related, duplicates, supersedes and merges-after may name another Area.',
        },
        type: { type: 'string', enum: DEPENDENCY_TYPES, description: 'How task links to to.' },
        remove: { type: 'boolean', description: 'true removes the link between the two, whichever way it points.' },
        model: MODEL,
      },
      ['task', 'to'],
    ),
    annotations: Object.freeze({ ...WRITE, destructiveHint: true }),
    scope: SCOPES.write,
    async run(context, args) {
      const taskId = taskArg(args);
      const to = taskArg(args, 'to');
      if (taskId === to) refuse('invalid arguments: to (another task than this one)');
      const remove = booleanArg(args, 'remove') === true;
      const type: DependencyType | undefined = choiceArg(args, 'type', DEPENDENCY_TYPES);
      if (remove === (type !== undefined))
        refuse('invalid arguments: type (the kind of link to set), or remove: true to remove it; one of the two');
      const model = modelArg(args);
      const namedArea = await projectFor(context, args, taskId);
      const { replaced } = await linkTasks(context, namedArea, taskId, to, type ?? null, model);
      return type === undefined
        ? { task: taskId, to, removed: true }
        : { task: taskId, to, type, ...(replaced === null ? {} : { replaced }) };
    },
  },
  REQUEST_HUMAN_APPROVAL,
  REQUEST_HUMAN_ACTION,
  {
    name: 'close_task',
    description:
      'Close a task with the reason it is done, citing evidence, and pass commit, pr or link as its proof. ' +
      'Name the small findings you fixed in this change in the reason. Put required findings filed as tasks under their source before completion, and mark separate standalone ones with the independent label. ' +
      'For a task with unchecked acceptance criteria, close it on its own and send evidence for each one in checks. ' +
      `tasks closes several with the same evidence, and with_children closes an epic's open tasks first; one call closes at most ${MANY} tasks in all. ` +
      'The answer lists unblocked: tasks these closes made ready, and closedEpics: the epics that closed themselves because their last open task closed. ' +
      'When nothing shipped, pass the resolution that says why; the reason still cites the evidence. ' +
      'Before retiring a duplicate, call check_rules with action retire_duplicate in its Area. If the close is refused pending approval, use request_human_approval on the task with the exact reason returned and wait for the owner’s direct approval. ' +
      'An approval the task waits on must first be answered or retired. A declined action must not happen.',
    inputSchema: schema(
      {
        project: PROJECT,
        task: TASK,
        tasks: TASKS('close with the same reason'),
        reason: { type: 'string', maxLength: TASK_LIMITS.reason },
        resolution: {
          type: 'string',
          enum: TASK_RESOLUTIONS,
          description:
            'How it ended: done (the default) when the work shipped; wont-do, ' +
            'duplicate, cant-reproduce or already-handled when nothing did.',
        },
        duplicate_of: {
          type: 'string',
          description:
            'With resolution duplicate: the id of the task in this Area it duplicates. The two are linked as related.',
        },
        commit: {
          type: 'string',
          description:
            "With done: the commit that holds the change; left out, the commit your work details name, unless you name only link. The task's delivery starts at built, and report_delivery moves it to merged and live. A decision or an approval ships no code and records no delivery.",
        },
        pushed: { type: 'boolean', description: PUSHED },
        pr: {
          type: 'string',
          description:
            "With done: the pull request's URL; left out, the pr your work details name, unless you name only link. The task's delivery starts at built, as with commit; on a decision or an approval it is kept as the link instead.",
        },
        link: {
          type: 'string',
          description: 'With done, for work no commit or pull request shows: a URL that shows it, such as a document.',
        },
        checks: {
          ...ACCEPTANCE_CHECKS,
          description:
            'With done on one task, give evidence for each unchecked criterion in order. Separate verified matches from saves, samples and unchecked results.',
        },
        with_children: {
          type: 'boolean',
          description: 'true closes every open task under each one named first, with the same reason and proof.',
        },
        test: TEST,
        assignment: ASSIGNMENT,
        model: MODEL,
        idempotency_key: IDEMPOTENCY,
        detail: DETAIL,
      },
      ['reason'],
    ),
    annotations: WRITE,
    scope: SCOPES.write,
    async run(context, args) {
      const { one, ids } = tasksNamed(args);
      const model = modelArg(args);
      const given = closingArgs(args, one ? ids[0]! : '', 'duplicate_of');
      if (given.duplicateOf !== undefined && ids.includes(given.duplicateOf))
        refuse('invalid arguments: duplicate_of (another task than the ones closing)');
      const test = testArg(args);
      const assignment = assignmentArg(args);
      if (assignment !== undefined && (!one || booleanArg(args, 'with_children') === true))
        refuse('invalid arguments: assignment (it names one task’s assignment: close that task on its own)');
      const closing = {
        ...given,
        ...shippedArgs(args, PROOF, given.resolution),
        ...(test === undefined ? {} : { test }),
        ...(assignment === undefined ? {} : { assignment }),
      };
      const withChildren = booleanArg(args, 'with_children') === true;
      if (given.checks !== undefined && (!one || withChildren))
        refuse(
          'invalid arguments: checks requires one task and closes no children. Close each task with its own evidence.',
        );
      const detail = detailArg(args);
      const closed: Task[] = [];
      const epics = new Map<string, Task>();
      const close = async (taskId: string, retry: RetryRequest) => {
        const namedArea = await projectFor(context, args, taskId);
        const { result } = await closeTask(context, namedArea, taskId, closing, model, retry);
        closed.push(result.task);
        for (const epic of result.epics ?? []) if (epic.status === 'closed') epics.set(epic.id, epic);
        return written(context, detail, result.task, closeShown(result.task), result.replayed);
      };
      /** What the closes left: the epics they closed on their own, apart from those the call closes itself, and the tasks now ready. */
      const after = async () => {
        const own = [...epics.values()].filter((epic) => !closed.some((task) => task.id === epic.id));
        const finished = [...closed, ...own];
        return {
          ...(own.length === 0
            ? {}
            : { closedEpics: own.map((epic) => ({ id: epic.id, resolution: epic.close!.resolution })) }),
          unblocked: await unblockedBy(context, finished),
        };
      };
      if (one && !withChildren) {
        return {
          ...(await close(ids[0]!, await retryRequest(context, 'close_task', args))),
          ...(await after()),
          ...withWarnings([...citationWarnings(args, ['reason']), ...proofWarnings(closed, 'close_task')]),
        };
      }
      // An epic's open tasks close before it, deepest first; a task named twice closes once.
      const order: string[] = [];
      const refusedFirst: Record<string, string>[] = [];
      for (const id of ids) {
        if (withChildren) {
          try {
            order.push(...(await openUnder(context, args, id)));
          } catch (error) {
            if (!(error instanceof Refused)) throw error;
            refusedFirst.push({ id, error: error.message });
            continue;
          }
        }
        order.push(id);
      }
      const once = [...new Set(order)].filter((id) => !refusedFirst.some((entry) => entry.id === id));
      // One rule bounds a call, counted before anything is written: the tasks named and every task under them.
      if (once.length > MANY)
        refuse(
          `invalid arguments: ${one ? 'with_children' : 'tasks'} (this call would close ${once.length} tasks, ` +
            `counting the open tasks under them, and one close_task call closes at most ${MANY}; split it into smaller calls)`,
        );
      await bindCall(context, 'close_task', args, ids);
      const results = [
        ...refusedFirst,
        ...(await eachTask(once, async (taskId) => ({
          id: taskId,
          ...(await close(taskId, await eachRetry(context, 'close_task', args, taskId))),
        }))),
      ];
      return {
        results,
        ...(await after()),
        ...withWarnings([...citationWarnings(args, ['reason']), ...proofWarnings(closed, 'close_task')]),
      };
    },
  },
  {
    name: 'move_tasks',
    description:
      `Move tasks to another epic or another Area of this workspace, up to ${TASK_LIMITS.move} in one call counting the tasks under them: ` +
      'every task moves, or none does and the refusal names the task at fault. ' +
      'Moving to another Area gives each task its new prefix. The old ID still works, and moved maps each old ID to its new one. ' +
      'with_children moves the tasks under each one with it, which a task with tasks under it needs to move to another Area. ' +
      'An epic a task leaves or joins closes or reopens as when a task under it closes or reopens.',
    inputSchema: schema(
      {
        project: {
          type: 'string',
          description: 'Legacy name for the destination Area. Defaults to the parent’s Area.',
        },
        task: TASK,
        tasks: {
          type: 'array',
          minItems: 1,
          maxItems: TASK_LIMITS.move,
          items: { type: 'string' },
          description: `Up to ${TASK_LIMITS.move} task ids to move together, in place of task.`,
        },
        parent: {
          type: 'string',
          description: 'The epic they go under, a task id in the destination Area; "" or left out for none.',
        },
        with_children: {
          type: 'boolean',
          description: 'true moves every task under each one named with it, keeping its place under it.',
        },
        model: MODEL,
        idempotency_key: IDEMPOTENCY,
        detail: DETAIL,
      },
      [],
    ),
    annotations: WRITE,
    scope: SCOPES.write,
    async run(context, args) {
      const { ids } = tasksNamed(args);
      if (ids.length > TASK_LIMITS.move) refuse(`invalid arguments: tasks (1–${TASK_LIMITS.move} task ids)`);
      const parent = args.parent === undefined || args.parent === '' ? null : taskArg(args, 'parent');
      if (parent !== null && ids.includes(parent))
        refuse('invalid arguments: parent (another task than the ones moving)');
      const model = modelArg(args);
      const detail = detailArg(args);
      const { result, fieldsKept } = await moveTasks(
        context,
        {
          tasks: ids,
          ...(args.project === undefined ? {} : { project: projectArg(args) }),
          parent,
          withChildren: booleanArg(args, 'with_children') === true,
        },
        model,
        await retryRequest(context, 'move_tasks', context.sent ?? args),
      );
      const named = namedAfter(ids, result);
      const epics = (result.epics ?? []).map((epic) => ({
        id: epic.id,
        status: epic.status,
        ...(epic.close === null ? {} : { resolution: epic.close.resolution }),
      }));
      const links = await linksSeenBy(context);
      const now = context.now();
      return {
        tasks: named.map((task) =>
          detail === 'full' ? mcpTask(links.task(task), now) : writtenView(links.task(task), ['parent'], now),
        ),
        moved: Object.fromEntries(result.moved.map(({ from, to }) => [from, to])),
        ...(Object.keys(fieldsKept).length === 0 ? {} : { fieldsKept }),
        ...(epics.length === 0 ? {} : { epics }),
        replayed: result.replayed,
      };
    },
  },
] satisfies TaskTool[]);

/** The citation warnings of a new task's text, and of the evidence it is filed done with, as `at` names it. */
function newTaskCitations(entry: Args, at = ''): string[] {
  const done = entry.done;
  return [
    ...citationWarnings(entry, TASK_TEXT, at),
    ...(done !== null && typeof done === 'object' && !Array.isArray(done)
      ? citationWarnings(done as Args, ['evidence'], `${at}done.`)
      : []),
  ];
}

/** Warnings, when there are any. */
function withWarnings(warnings: readonly string[]): { warnings?: readonly string[] } {
  return warnings.length > 0 ? { warnings } : {};
}

// ─── Object arguments sent as text ───────────────────────────────────────────

/** A property of a tool's input schema, as far as reading text needs it. */
interface PropertySchema {
  readonly type?: unknown;
  readonly properties?: Readonly<Record<string, PropertySchema>>;
  readonly items?: PropertySchema;
}
const typed = (property: PropertySchema, type: string) =>
  property.type === type || (Array.isArray(property.type) && property.type.includes(type));

/**
 * A tool's arguments with each object-typed one that arrived as a string read
 * as JSON: a client whose copy of the tool list predates an argument has no
 * schema for it and sends it as text. `text` names those read; `unread` those
 * whose text is not an object (or null, where the schema takes null) and whose
 * schema takes no text, which stay strings for their own check to refuse; an
 * argument that also takes text keeps any other text as given. Each entry of
 * an array of objects is read the same way, named by its place.
 */
export function objectsFromText(
  schemaOf: PropertySchema,
  args: Args,
  at = '',
): { readonly args: Args; readonly text: readonly string[]; readonly unread: readonly string[] } {
  const read: Args = { ...args };
  const text: string[] = [];
  const unread: string[] = [];
  for (const [name, property] of Object.entries(schemaOf.properties ?? {})) {
    const value = args[name];
    if (typed(property, 'object') && typeof value === 'string') {
      let parsed: unknown;
      try {
        parsed = JSON.parse(value);
      } catch {
        parsed = undefined;
      }
      if (parsed === null ? typed(property, 'null') : typeof parsed === 'object' && !Array.isArray(parsed)) {
        read[name] = parsed;
        text.push(at + name);
      } else if (!typed(property, 'string')) unread.push(at + name);
    } else if (typed(property, 'array') && property.items && typed(property.items, 'object') && Array.isArray(value)) {
      read[name] = value.map((entry: unknown, index) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
        const inner = objectsFromText(property.items!, entry as Args, `${at}${name}[${index}].`);
        text.push(...inner.text);
        unread.push(...inner.unread);
        return inner.args;
      });
    }
  }
  return { args: read, text, unread };
}

/** What a reply or refusal says when object arguments arrived as text. */
export function staleClientLine(names: readonly string[], guideVersion: string): string {
  return (
    `${listed(names)} arrived as text: your client's copy of the task tools predates this server (guide version ${guideVersion}); ` +
    'reconnect this server to get the current tools'
  );
}
