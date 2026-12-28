/**
 * The MCP tool that reports where closed tasks' changes are: an agent that
 * merges a pull request or finishes a deploy says so, as POST /api/delivery
 * does for a repository's automation.
 */
import { SIGNAL_STAGES } from '@ntasks/domain';
import { modelArg, type Args } from '../args.ts';
import { SCOPES } from '../auth.ts';
import { movedView, reportDelivery, signalArgs } from '../delivery.ts';
import { SIGNAL_ITEMS } from '../engine/validate.ts';
import { schema, type TaskTool, type ToolContext } from './read-tools.ts';
import { MODEL, WRITE } from './write-tools.ts';

export const REPORT_DELIVERY: TaskTool = Object.freeze({
  name: 'report_delivery',
  description:
    'Say that commits you closed tasks with are now pushed (built), or that pull requests or commits merged or went live. Each closed task whose pull request, commit or merge commit matches moves to that stage, ' +
    'in the Areas you may change. An Area that does not deploy stops at merged. A task never moves back, so sending it again changes nothing. ' +
    'For a change no signal reaches Ntasks for, such as a deploy by hand or a commit a rebase rewrote before its push, name its tasks instead.',
  inputSchema: schema(
    {
      repository: {
        type: 'string',
        description: 'The repository, as owner/name. Needed with pull_requests or commits; tasks alone need none.',
      },
      stage: {
        type: 'string',
        enum: SIGNAL_STAGES,
        description: 'built when you pushed a commit a task closed with as not pushed; merged; or live.',
      },
      pull_requests: {
        type: 'array',
        items: { type: ['string', 'integer'] },
        maxItems: SIGNAL_ITEMS,
        description:
          "Pull requests: each its URL, or its number in repository. A merge's one commit is recorded as the merge commit. With built, one pull request is recorded on each task named that has none, so its merge moves them on.",
      },
      commits: {
        type: 'array',
        items: { type: 'string' },
        maxItems: SIGNAL_ITEMS,
        description:
          "Commits, each 7 to 64 hexadecimal characters. One matches a task's commit or merge commit when either starts with the other.",
      },
      tasks: {
        type: 'array',
        items: { type: 'string' },
        maxItems: SIGNAL_ITEMS,
        description:
          'Closed tasks by id, whose change reached the stage where no pull request or commit signal reached Ntasks. With built, one commit named beside them replaces the one they closed with as not pushed, such as after a rebase.',
      },
      model: MODEL,
    },
    ['stage'],
  ),
  annotations: WRITE,
  scope: SCOPES.write,
  async run(context: ToolContext, args: Args) {
    const signal = signalArgs(args, { pullRequests: 'pull_requests', commits: 'commits', tasks: 'tasks' });
    const moves = await reportDelivery(context, signal, modelArg(args));
    return { moved: movedView(moves) };
  },
});
