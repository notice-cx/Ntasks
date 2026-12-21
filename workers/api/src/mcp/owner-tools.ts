/**
 * reconcile_task, which records an owner answer an agent relays or maintains
 * a human request with evidence, and get_agent_stats, which counts agents'
 * work with NoticeOS's name, schema and result (scripts/hosted-task-mcp.mts
 * there). owner-answers.ts and agent-stats.ts hold their rules.
 */
import { TASK_LIMITS } from '@ntasks/domain';
import {
  acceptanceChecksArg,
  assignmentArg,
  choiceArg,
  criteriaMetArg,
  detailArg,
  modelArg,
  projectArg,
  refuse,
  taskArg,
  textArg,
  type Args,
} from '../args.ts';
import { agentStats } from '../agent-stats.ts';
import { SCOPES } from '../auth.ts';
import { TASK_CHOICE_KEYS } from '../noticeos-fields.ts';
import { MAINTENANCE_ACTIONS, reconcileTask, seen, type TaskMaintenance } from '../owner-answers.ts';
import { mcpTask, PROPOSAL_VERSION, writtenView } from '../views.ts';
import { projectFor } from './project.ts';
import { PROJECT, READ, schema, TASK, type TaskTool, type ToolContext } from './read-tools.ts';
import { ACCEPTANCE_CHECKS, DETAIL, IDEMPOTENCY, MODEL, retryRequest, WRITE } from './write-tools.ts';

/** An object with the keys whose value is undefined left out, in the order given. */
function defined<T extends object>(row: T): T {
  return Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)) as T;
}

/** The disposition reconcile_task's arguments describe. */
function maintenanceOf(args: Args): TaskMaintenance {
  const action = choiceArg(args, 'action', MAINTENANCE_ACTIONS);
  if (action === undefined) refuse('refused: action is required for reconciliation.');
  const version = args.proposal_version;
  if (typeof version !== 'string' || !PROPOSAL_VERSION.test(version))
    refuse('invalid arguments: proposal_version (the proposalVersion get_task returned: 32 hexadecimal characters)');
  // Built in one order: a recorded disposition keeps this object as its identity.
  return defined({
    taskId: taskArg(args),
    action,
    proposalVersion: version,
    description: textArg(args, 'description', TASK_LIMITS.description, false),
    acceptance: textArg(args, 'acceptance', TASK_LIMITS.acceptance, false),
    checks: acceptanceChecksArg(args),
    explanation: textArg(args, 'explanation', 800, false),
    evidence: textArg(args, 'evidence', 800, false),
    model: modelArg(args),
    option: choiceArg(args, 'option', TASK_CHOICE_KEYS),
    met: args.met === undefined ? undefined : criteriaMetArg(args, 'met'),
    quote: textArg(args, 'quote', 1000, false),
    source: textArg(args, 'source', 512, false),
    duplicateOf: args.duplicate_of === undefined ? undefined : taskArg(args, 'duplicate_of'),
    holder: textArg(args, 'holder', TASK_LIMITS.actor, false),
    inactive: args.inactive as boolean | undefined,
    // A hold whose claim history predates assignments has none, which get_task shows as null.
    assignment: args.assignment === null ? null : assignmentArg(args),
    activityCheck: textArg(args, 'activity_check', 800, false),
    progress: textArg(args, 'progress', 1000, false),
  });
}

export const RECONCILE_TASK: TaskTool = Object.freeze({
  name: 'reconcile_task',
  description:
    'Record an answer the owner gave you in conversation, or maintain a human request with evidence. Read get_task first. ' +
    'For a change to existing agent work, use revise with proposal_version, quote, source, the updated description and complete acceptance including the new unchecked outcome. This grants no permission. ' +
    'An answer: action answer, proposal_version (the proposalVersion get_task returned for the proposal you showed the owner), quote (their exact words), source (where they said it) and, on a task with choices, the option they chose. ' +
    'On an approval, name the owner’s decision as the action: approved when they approved its request, declined when they refused it, owner_performed when they did it themselves. answer is refused on an approval. When they said anything else, such as to wait, record nothing and leave the approval open. ' +
    'Nothing reads the quote: name the option or decision yourself. It is recorded as relayed by you; the owner can dispute a relayed approval, which reopens it. A refusal names the argument at fault. ' +
    'When the owner calls a task done although some of its criteria are unmet: action accepted, with met, the criteria they found met; it closes as done, accepted by them over the rest, and they can dispute it. Only the owner waives a criterion. ' +
    'Maintenance, with explanation and evidence: obsolete, superseded or duplicate (with duplicate_of) retires a request, and completed one that other work did, unless it is an approval, a request to do steps or a decision; routine takes off the human label; release frees an assignment whose holder stopped. ' +
    'For a closed approval with reviewReason, correct in place using obsolete, superseded or declined with explanation and evidence. A decline also needs the exact quote and source. Never reopen it to correct history. ' +
    'Before retiring a duplicate, call check_rules with action retire_duplicate in its Area. If the retirement is refused pending approval, use request_human_approval on the task with the exact reason returned and wait for the owner’s direct approval. ' +
    'Retirement grants no permission; production reads/writes, spending, messages, destructive actions and material commitments still require explicit action-specific approval.',
  inputSchema: schema(
    {
      project: PROJECT,
      task: TASK,
      action: { type: 'string', enum: MAINTENANCE_ACTIONS },
      description: {
        type: 'string',
        maxLength: TASK_LIMITS.description,
        description: 'For revise, the complete revised brief.',
      },
      acceptance: {
        type: 'string',
        maxLength: TASK_LIMITS.acceptance,
        description: 'For revise, all criteria including the new unchecked outcome. Preserve verified criteria.',
      },
      checks: {
        ...ACCEPTANCE_CHECKS,
        description:
          'For revise, account for each changed or removed unchecked criterion in its original order. Omit for additions only.',
      },
      proposal_version: {
        type: 'string',
        pattern: PROPOSAL_VERSION.source,
        description:
          'The proposalVersion get_task returned for the proposal the owner saw. A version older than the task’s current one is refused: show the owner the task again.',
      },
      option: {
        type: 'string',
        enum: TASK_CHOICE_KEYS,
        description:
          'For answer on a task with choices: the option the owner chose. Leave it out when their answer chose none. An approval takes none.',
      },
      met: {
        type: 'array',
        items: { type: 'integer', minimum: 1 },
        description:
          'For accepted: the numbers of the criteria the owner found met, counting each line or list item of acceptance from 1; [] when none is. The rest are recorded as waived.',
      },
      quote: {
        type: 'string',
        maxLength: 1000,
        description:
          'For revise, answer, approved, declined, owner_performed or accepted: the owner’s exact words, recorded as given.',
      },
      source: {
        type: 'string',
        maxLength: 512,
        description:
          'For revise, answer, approved, declined, owner_performed or accepted: where the owner said it, such as a conversation URL, claude-code:session/<session id> or comment:<id>.',
      },
      explanation: {
        type: 'string',
        maxLength: 800,
        description: 'Plain-language reason for this disposition. Required for maintenance.',
      },
      evidence: {
        type: 'string',
        maxLength: 800,
        description:
          'Concrete commit, task, test or source reference proving the reason; code alone never proves approval. Required for maintenance.',
      },
      duplicate_of: {
        type: 'string',
        description: 'For duplicate: open task retaining complete scope. Duplicate gates must match the full request.',
      },
      holder: { type: 'string', description: 'For release: exact current assignee.' },
      assignment: {
        type: ['integer', 'null'],
        minimum: 1,
        description:
          'Required for release: the assignment get_task showed for the holder you checked, null when it showed none. A release without it is refused, and so is one whose task was claimed again since, even under the same name.',
      },
      inactive: {
        type: 'boolean',
        description:
          'For release: true only after checking the holder is no longer working; age alone is insufficient.',
      },
      activity_check: {
        type: 'string',
        maxLength: 800,
        description: 'For release: activity evidence and how it was checked.',
      },
      progress: {
        type: 'string',
        maxLength: 1000,
        description: 'For release: preserved progress, commits and remaining implementation.',
      },
      model: MODEL,
      idempotency_key: IDEMPOTENCY,
      detail: DETAIL,
    },
    ['task', 'action', 'proposal_version'],
  ),
  annotations: WRITE,
  scope: SCOPES.write,
  async run(context: ToolContext, args: Args) {
    const operation = maintenanceOf(args);
    const detail = detailArg(args);
    const retry = await retryRequest(context, 'reconcile_task', args);
    const projectId = await projectFor(context, args, operation.taskId);
    const { result } = await reconcileTask(context, projectId, operation, retry);
    const task = await seen(context, result.task);
    return detail === 'full'
      ? { task: mcpTask(task, context.now()), replayed: result.replayed }
      : {
          ...writtenView(
            task,
            [
              'status',
              'assignee',
              'resolution',
              'awaitingHuman',
              'answer',
              ...(task.close?.acceptance ? (['closeAcceptance'] as const) : []),
            ],
            context.now(),
          ),
          replayed: result.replayed,
        };
  },
});

export const GET_AGENT_STATS: TaskTool = Object.freeze({
  name: 'get_agent_stats',
  description:
    'Agent work statistics grouped by model, in name order: current and blocked counts, closes in 7 days and the 7 before, changes merged or live in 7 days and the 7 before, and eight weeks of velocity, with the closes of tasks created the same day apart. No ranking or awards: race and trophies are always empty. Unknown models share Other. Returns aggregates without task details. Omit area for the whole workspace. The broken field identifies Areas that could not be read.',
  inputSchema: schema({
    project: { ...PROJECT, description: 'Legacy name for area. Omit both for workspace totals.' },
  }),
  annotations: READ,
  scope: SCOPES.read,
  async run(context: ToolContext, args: Args) {
    return agentStats(context, args.project === undefined ? undefined : projectArg(args));
  },
});
