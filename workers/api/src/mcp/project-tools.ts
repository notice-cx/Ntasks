import { isProjectId, missingProjectSections, TASK_LIMITS } from '@ntasks/domain';
import { SCOPES } from '../auth.ts';
import { booleanArg, integerArg, modelArg, taskArg, textArg } from '../args.ts';
import {
  areaForProjects,
  createBoundedProject,
  missingProject,
  newProjectOf,
  PROJECT_PAGE_SIZE,
  projectReference,
  readBoundedProject,
} from '../bounded-projects.ts';
import { READ, schema, TASK, type TaskTool } from './read-tools.ts';
import { retryRequest, WRITE } from './write-tools.ts';

const AREA = { type: 'string', description: 'The Area ID, key or prefix.' };
const CURSOR = { type: 'string', description: 'The nextCursor from the preceding Project page.' };
const LIMIT = { type: 'integer', minimum: 1, maximum: TASK_LIMITS.page };

export const BOUNDED_PROJECT_TOOLS: readonly TaskTool[] = [
  {
    name: 'list_bounded_projects',
    description: 'Read bounded Projects in an Area with their progress. Use nextCursor to read the next page.',
    inputSchema: schema(
      {
        area: AREA,
        cursor: CURSOR,
        limit: LIMIT,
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
    name: 'get_bounded_project',
    description:
      'Read a Project with its progress, Goal, pending decisions, recent changes and a page of direct children. Open work comes first, then closed work by newest closure. ' +
      'The first page reports missing, empty or out-of-order brief sections in lint.missing. Set parent to a child phase or task to read its children. Continue that page with nextCursor.',
    inputSchema: schema(
      {
        area: AREA,
        project: { ...TASK, description: 'The Project ID from list_bounded_projects.' },
        parent: { ...TASK, description: 'A phase or task in this Project whose direct children to read.' },
        include_closed: { type: 'boolean', description: 'Set to false to hide closed leaf tasks. Defaults to true.' },
        cursor: CURSOR,
        limit: LIMIT,
      },
      ['area', 'project'],
    ),
    annotations: READ,
    scope: SCOPES.read,
    async run(context, args) {
      const namedArea = textArg(args, 'area', 255, true)!;
      const project = taskArg(args, 'project');
      if (!isProjectId(project)) missingProject();
      const limit = integerArg(args, 'limit', 1, TASK_LIMITS.page, PROJECT_PAGE_SIZE);
      const cursor = textArg(args, 'cursor', 512, false);
      const parent = args.parent === undefined ? undefined : taskArg(args, 'parent');
      const includeClosed = booleanArg(args, 'include_closed');
      const reference = await projectReference(context, namedArea, project, true);
      const page = await readBoundedProject(context, reference, {
        limit,
        ...(cursor === undefined ? {} : { cursor }),
        ...(parent === undefined ? {} : { parent }),
        ...(includeClosed === undefined ? {} : { includeClosed }),
      });
      return page.project === undefined
        ? page
        : { ...page, lint: { missing: missingProjectSections(page.project.description) } };
    },
  },
  {
    name: 'create_bounded_project',
    description:
      'Use get_task_template with type project. Pass an existing epic alone to keep its tasks and history, or give a title and a short Markdown description. ' +
      'Use ## Purpose, ## Scope and ## Execution in that order. Open Purpose with why the work matters and what changes for the user. lint.missing reports sections that are missing, empty or out of order. ' +
      'File deliverables and any separate verification as child tasks, with evidence on the task that requires it.',
    inputSchema: schema(
      {
        area: AREA,
        epic: TASK,
        title: { type: 'string', maxLength: TASK_LIMITS.title },
        description: { type: 'string', maxLength: TASK_LIMITS.description },
        acceptance: { type: 'string', maxLength: TASK_LIMITS.acceptance, deprecated: true },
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
      const { project, description, replayed } = await createBoundedProject(
        context,
        area,
        input,
        modelArg(args),
        await retryRequest(context, 'create_bounded_project', args),
      );
      return { project, replayed, lint: { missing: missingProjectSections(description) } };
    },
  },
];
