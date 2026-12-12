import { MAINTENANCE_OUTCOMES, TASK_LIMITS, TaskRefused } from '@ntasks/domain';
import { choiceArg, integerArg, refuse, taskArg, textArg } from '../args.ts';
import { mayReachArea, SCOPES } from '../auth.ts';
import { goalArea } from '../goals.ts';
import { Refused } from '../refused.ts';
import { actorOf } from '../task-writes.ts';
import { READ, schema, type TaskTool } from './read-tools.ts';

const AREA = { type: 'string', description: 'The Area ID, key or prefix from list_areas.' };
const REVIEW = { type: 'integer', minimum: 1, description: 'A review ID from list_maintenance_reviews.' };

export const MAINTENANCE_TOOLS: readonly TaskTool[] = [
  {
    name: 'list_maintenance_reviews',
    description:
      'Find pending owner answers, Goal revisions and conflicting closed approvals across active Areas you can write. Read approvalConflicts with get_task and reconcile supported corrections without reopening. Follow nextApproval separately. Read unclassifiedDiscoveries with get_task to review open findings from one closed task. A recheck can suggest one neglected task. Suggestions have no review ID.',
    inputSchema: schema({
      area: { ...AREA, description: 'An Area ID, key or prefix. Omit for active Areas you can write.' },
      after_approval: {
        type: 'string',
        description:
          'Pass nextApproval from the same scope for more approval conflicts only, even after an empty page. Omit after.',
      },
      after: {
        type: 'integer',
        minimum: 0,
        description: 'The previous page’s next value from the same scope, or leave out for the oldest.',
      },
      limit: { type: 'integer', minimum: 1, maximum: TASK_LIMITS.page },
    }),
    annotations: READ,
    scope: SCOPES.read,
    async run(context, args) {
      const named = textArg(args, 'area', 128, false);
      const after = integerArg(args, 'after', 0, Number.MAX_SAFE_INTEGER, 0);
      const limit = integerArg(args, 'limit', 1, TASK_LIMITS.page, 10);
      const afterApproval = args.after_approval === undefined ? undefined : taskArg(args, 'after_approval');
      if (afterApproval !== undefined && args.after !== undefined) refuse('Pass after or after_approval separately.');
      const page = { after, limit, afterApproval };
      const { principal } = context;
      if (named !== undefined) {
        const area = await goalArea(context, named, 'name');
        const includeDiscoveryReview =
          principal.scopes.includes(SCOPES.write) && mayReachArea(principal, area.id, 'write');
        return context.engine.maintenanceInbox(area.id, { ...page, includeDiscoveryReview });
      }
      if (!principal.scopes.includes(SCOPES.write)) return { reviews: [], next: null };
      const access = principal.areas;
      const scope =
        access === 'all'
          ? (await context.engine.listAreas()).map(({ id }) => id)
          : [...access].flatMap(([id, grant]) => (grant === 'write' ? [id] : []));
      return context.engine.maintenanceInbox(scope, { ...page, includeDiscoveryReview: true });
    },
  },
  {
    name: 'resolve_maintenance_review',
    description:
      'Record a completed or routine review. With follow_up, leave one unassigned task for a later session. A repeated call returns the recorded result.',
    inputSchema: schema(
      {
        area: AREA,
        review: REVIEW,
        outcome: { type: 'string', enum: MAINTENANCE_OUTCOMES },
        reason: { type: 'string', description: 'Evidence for the review, or the remaining work for the next agent.' },
      },
      ['area', 'review', 'outcome', 'reason'],
    ),
    annotations: { readOnlyHint: false, idempotentHint: true, destructiveHint: false, openWorldHint: false },
    scope: SCOPES.write,
    async run(context, args) {
      const area = await goalArea(context, textArg(args, 'area', 128, true)!, 'name', 'write');
      const id = integerArg(args, 'review', 1, Number.MAX_SAFE_INTEGER, 0);
      const outcome = choiceArg(args, 'outcome', MAINTENANCE_OUTCOMES);
      if (outcome === undefined) refuse('invalid arguments: outcome (required)');
      const reason = textArg(args, 'reason', TASK_LIMITS.reason, true)!;
      try {
        return await context.engine.resolveMaintenance(
          area.id,
          id,
          { outcome, reason },
          actorOf(context.principal, undefined),
        );
      } catch (error) {
        if (!(error instanceof TaskRefused)) throw error;
        if (error.refusal === 'not_found') throw new Refused('not_found', `refused: ${error.message}`);
        if (error.refusal === 'version_conflict' || error.refusal === 'invalid')
          throw new Refused('state', `refused: ${error.message}`);
        throw error;
      }
    },
  },
];
