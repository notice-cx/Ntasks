import { TASK_LIMITS } from '@ntasks/domain';
import { integerArg, modelArg, taskArg, textArg } from '../args.ts';
import { OVERVIEW_PAGE_SIZE, overviewOf, overviewQuery, placeUnderGoal } from '../area-overview.ts';
import { SCOPES } from '../auth.ts';
import { goalArea, goalArg } from '../goals.ts';
import { READ, schema, TASK, type TaskTool } from './read-tools.ts';
import { retryRequest, WRITE } from './write-tools.ts';

const AREA = { type: 'string', description: 'The Area ID, key or prefix.' };

export const AREA_OVERVIEW_TOOLS: readonly TaskTool[] = [
  {
    name: 'get_area_overview',
    description: 'Read Goal groups and loose root work in an Area. Give goal or loose to page only that group.',
    inputSchema: {
      ...schema(
        {
          area: AREA,
          goal: { type: 'string', description: 'A Goal ID or loose.' },
          cursor: { type: 'string', description: 'A cursor from the previous page of this overview or group.' },
          limit: {
            type: 'integer',
            minimum: 1,
            maximum: TASK_LIMITS.page,
            description: 'Up to 100 Goals or 200 items with goal supplied.',
          },
        },
        ['area'],
      ),
      if: { required: ['goal'] },
      else: { properties: { limit: { maximum: 100 } } },
    },
    annotations: READ,
    scope: SCOPES.read,
    async run(context, args) {
      const area = await goalArea(context, textArg(args, 'area', 255, true)!, 'name');
      const query = overviewQuery(
        integerArg(args, 'limit', 1, args.goal === undefined ? 100 : TASK_LIMITS.page, OVERVIEW_PAGE_SIZE),
        textArg(args, 'cursor', 255, false),
        textArg(args, 'goal', 255, false),
      );
      return overviewOf(context, area.id, query);
    },
  },
  {
    name: 'set_goal_placement',
    description:
      'Choose the primary Goal for a root task or bounded Project in this Area. Give goal null to clear it. Subtasks inherit the Goal of their root.',
    inputSchema: schema(
      {
        area: AREA,
        task: TASK,
        goal: { type: ['string', 'null'], description: 'The new Goal ID, or null to clear it.' },
        model: { type: 'string' },
        idempotency_key: { type: 'string' },
      },
      ['area', 'task', 'goal'],
    ),
    annotations: WRITE,
    scope: SCOPES.write,
    async run(context, args) {
      const area = await goalArea(context, textArg(args, 'area', 255, true)!, 'name', 'write');
      return placeUnderGoal(
        context,
        area.id,
        taskArg(args),
        args.goal === null ? null : goalArg(args.goal),
        modelArg(args),
        await retryRequest(context, 'set_goal_placement', args),
      );
    },
  },
];
