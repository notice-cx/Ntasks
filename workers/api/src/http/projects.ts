import { isProjectId, isTaskId, TASK_LIMITS, type ProjectListQuery } from '@ntasks/domain';
import type { RouteContext } from '../api.ts';
import { only } from '../args.ts';
import {
  areaForProjects,
  createBoundedProject,
  missingProject,
  newProjectOf,
  PROJECT_PAGE_SIZE,
  projectReference,
  readBoundedProject,
} from '../bounded-projects.ts';
import { formerIdsOf } from '../lookup.ts';
import { invalidRequest, json, queryOf, wholeOf, writtenJson } from './respond.ts';
import { writeOf } from './writes.ts';

function pageOf(query: Readonly<Record<string, string>>): ProjectListQuery {
  if (query.cursor !== undefined && !isTaskId(query.cursor)) invalidRequest('cursor must come from a Project page');
  return {
    limit: wholeOf(query, 'limit', 1, TASK_LIMITS.page, PROJECT_PAGE_SIZE),
    ...(query.cursor === undefined ? {} : { cursor: query.cursor }),
  };
}

export async function projectListRoute(context: RouteContext, url: URL, area: string): Promise<Response> {
  const page = pageOf(queryOf(url, ['cursor', 'limit']));
  return json(await context.engine.listBoundedProjects(await areaForProjects(context, area), page));
}

export async function projectPageRoute(
  context: RouteContext,
  url: URL,
  area: string,
  project: string,
): Promise<Response> {
  if (!isProjectId(project)) missingProject();
  const query = queryOf(url, ['parent', 'cursor', 'limit', 'includeClosed']);
  const page = pageOf(query);
  if (query.parent !== undefined && !isTaskId(query.parent)) invalidRequest('parent must be a task ID');
  const { includeClosed } = query;
  if (includeClosed !== undefined && includeClosed !== 'true' && includeClosed !== 'false')
    invalidRequest('includeClosed must be true or false');
  const reference = await projectReference(context, area, project);
  const namedParent = query.parent;
  const parent =
    namedParent === undefined
      ? undefined
      : ((await formerIdsOf(context, [namedParent])).get(namedParent)?.taskId ?? namedParent);
  return json(
    await readBoundedProject(context, reference, {
      ...page,
      ...(parent === undefined ? {} : { parent }),
      ...(includeClosed === undefined ? {} : { includeClosed: includeClosed === 'true' }),
    }),
  );
}

export async function createBoundedProjectRoute(
  context: RouteContext,
  url: URL,
  request: Request,
  area: string,
): Promise<Response> {
  const { body, retry } = await writeOf(request, url, 'create_bounded_project', { area });
  only(body, ['epicId', 'title', 'description', 'acceptance']);
  const areaId = await areaForProjects(context, area, 'write');
  const { project, replayed } = await createBoundedProject(context, areaId, newProjectOf(body), undefined, retry(body));
  return writtenJson({ project }, replayed, 201);
}
