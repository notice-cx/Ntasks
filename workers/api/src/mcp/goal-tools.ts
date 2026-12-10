import { GOAL_COMPARISONS } from '@ntasks/domain';
import { SCOPES } from '../auth.ts';
import { booleanArg, integerArg, keyArg, textArg, type Args } from '../args.ts';
import {
  createGoalInput,
  goalArea,
  goalArg,
  goalView,
  goalWrite,
  observeGoalInput,
  updateGoalInput,
} from '../goals.ts';
import { actorOf, retryOf } from '../task-writes.ts';
import { READ, schema, type TaskTool, type ToolContext } from './read-tools.ts';
import { WRITE } from './write-tools.ts';

const TEXT = { type: 'string' };
const NUMBER = { type: 'number' };
const VERSION = { type: 'integer', minimum: 1 };
const LIMIT = { type: 'integer', minimum: 1, maximum: 100 };
const AREA = { type: 'string', description: 'The Area ID, key or task prefix.' };
const GOAL = { type: 'string', description: 'The Goal ID from list_goals.' };
const CRITERION = schema(
  {
    measure: TEXT,
    population: TEXT,
    unit: TEXT,
    comparison: { type: 'string', enum: GOAL_COMPARISONS },
    target: NUMBER,
  },
  ['measure', 'population', 'unit', 'comparison', 'target'],
);
const WRITE_ARGUMENTS = { idempotency_key: TEXT };

function namedArea(args: Args): string {
  return textArg(args, 'area', 128, true)!;
}

async function goalRetry(context: ToolContext, operation: string, args: Args) {
  const key = keyArg(args);
  if (key === undefined) return undefined;
  const { idempotency_key: _key, ...request } = args;
  return retryOf(context.principal, { operation, key, request });
}

export const GOAL_TOOLS: readonly TaskTool[] = [
  {
    name: 'list_goals',
    description: 'List Goal summaries in one Area. Each summary shows its current success criterion and latest result.',
    scope: SCOPES.read,
    annotations: READ,
    inputSchema: schema({ area: AREA, limit: LIMIT, after: GOAL }, ['area']),
    async run(context, args) {
      const area = await goalArea(context, namedArea(args), 'name');
      return context.engine.listGoals(area.id, {
        limit: integerArg(args, 'limit', 1, 100, 30),
        after: args.after === undefined ? undefined : goalArg(args.after),
      });
    },
  },
  {
    name: 'get_goal',
    description:
      'Read a Goal. Ask for history to see earlier criteria and sourced results. Continue with the returned before version.',
    scope: SCOPES.read,
    annotations: READ,
    inputSchema: schema({ area: AREA, goal: GOAL, history: { type: 'boolean' }, before: VERSION, limit: LIMIT }, [
      'area',
      'goal',
    ]),
    async run(context, args) {
      const area = await goalArea(context, namedArea(args), 'name');
      const history = booleanArg(args, 'history') || args.before !== undefined || args.limit !== undefined;
      return goalView(
        context,
        area,
        goalArg(args.goal),
        history
          ? {
              limit: integerArg(args, 'limit', 1, 100, 30),
              before: args.before === undefined ? undefined : integerArg(args, 'before', 1, Number.MAX_SAFE_INTEGER, 1),
            }
          : undefined,
      );
    },
  },
  {
    name: 'create_goal',
    description:
      'Record an agreed numeric success criterion in an Area. A new Goal has no assessment until you record evidence.',
    scope: SCOPES.write,
    annotations: WRITE,
    inputSchema: schema({ area: AREA, title: TEXT, criterion: CRITERION, ...WRITE_ARGUMENTS }, [
      'area',
      'title',
      'criterion',
    ]),
    async run(context, args) {
      const area = await goalArea(context, namedArea(args), 'name', 'write');
      const input = createGoalInput(args);
      const key = await goalRetry(context, 'create_goal', args);
      return goalWrite(() => context.engine.createGoal(area.id, input, actorOf(context.principal, undefined), key));
    },
  },
  {
    name: 'update_goal',
    description:
      'Edit a Goal title or record an agreed criterion revision. A revised criterion waits for fresh evidence and retains earlier results.',
    scope: SCOPES.write,
    annotations: WRITE,
    inputSchema: schema(
      { area: AREA, goal: GOAL, version: VERSION, title: TEXT, criterion: CRITERION, ...WRITE_ARGUMENTS },
      ['area', 'goal', 'version'],
    ),
    async run(context, args) {
      const area = await goalArea(context, namedArea(args), 'name', 'write');
      const goal = goalArg(args.goal);
      const input = updateGoalInput(args);
      const key = await goalRetry(context, 'update_goal', args);
      return goalWrite(() =>
        context.engine.updateGoal(area.id, goal, input, actorOf(context.principal, undefined), key),
      );
    },
  },
  {
    name: 'observe_goal',
    description:
      'Record a sourced numeric result for the current Goal criterion. Use the criterion’s population and unit.',
    scope: SCOPES.write,
    annotations: WRITE,
    inputSchema: schema(
      {
        area: AREA,
        goal: GOAL,
        version: VERSION,
        criterion_version: VERSION,
        value: NUMBER,
        population: TEXT,
        unit: TEXT,
        source: TEXT,
        observed_at: TEXT,
        ...WRITE_ARGUMENTS,
      },
      ['area', 'goal', 'version', 'criterion_version', 'value', 'population', 'unit', 'source', 'observed_at'],
    ),
    async run(context, args) {
      const area = await goalArea(context, namedArea(args), 'name', 'write');
      const goal = goalArg(args.goal);
      const input = observeGoalInput({
        ...args,
        criterionVersion: args.criterion_version,
        observedAt: args.observed_at,
      });
      const key = await goalRetry(context, 'observe_goal', args);
      return goalWrite(() =>
        context.engine.observeGoal(area.id, goal, input, actorOf(context.principal, undefined), key),
      );
    },
  },
];
