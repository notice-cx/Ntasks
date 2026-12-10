import { TASK_LIMITS } from '@ntasks/domain';
import { SCOPES } from '../auth.ts';
import { integerArg, modelArg, taskArg, textArg } from '../args.ts';
import { areaForProjects, createBoundedProject, newProjectOf, PROJECT_PAGE_SIZE } from '../bounded-projects.ts';
import { READ, schema, TASK, type TaskTool } from './read-tools.ts';
import { retryRequest, WRITE } from './write-tools.ts';

const AREA = { type: 'string', description: 'The Area ID, key or prefix.' };

export const BOUNDED_PROJECT_TOOLS: readonly TaskTool[] = [
  {
    name: 'list_bounded_projects',
    description: 'Read bounded Projects in an Area with their progress. Use nextCursor to read the next page.',
    inputSchema: schema(
      {
        area: AREA,
        cursor: { type: 'string', description: 'The nextCursor from the preceding Project page.' },
        limit: { type: 'integer', minimum: 1, maximum: TASK_LIMITS.page },
      },
      ['area'],
    ),
    annotations: READ,
    scope: SCOPES.read,
    async run(context, args) {
      const area = await areaForProjects(context, textArg(args, 'area', 255, true)!, 'read', true);
      const limit = integerArg(args, 'limit', 1, TASK_LIMITS.page, PROJECT_PAGE_SIZE);
      const cursor = args.cursor === undefined ? undefined : taskArg(args, 'cursor');
      return context.engine.listBoundedProjects(area, { limit, ...(cursor === undefined ? {} : { cursor }) });
    },
  },
  {
    name: 'create_bounded_project',
    description:
      'Create a Project in an Area you can write. Give an existing root epic to keep its tasks and history, or give a title to create a new Project.',
    inputSchema: schema(
      {
        area: AREA,
        epic: TASK,
        title: { type: 'string', maxLength: TASK_LIMITS.title },
        description: { type: 'string', maxLength: TASK_LIMITS.description },
        model: { type: 'string' },
        idempotency_key: { type: 'string' },
      },
      ['area'],
    ),
    annotations: WRITE,
    scope: SCOPES.write,
    async run(context, args) {
      const area = await areaForProjects(context, textArg(args, 'area', 255, true)!, 'write', true);
      const input = newProjectOf({ ...args, epicId: args.epic });
      return createBoundedProject(
        context,
        area,
        input,
        modelArg(args),
        await retryRequest(context, 'create_bounded_project', args),
      );
    },
  },
];
