import {
  isProjectId,
  TASK_LIMITS,
  type AreaId,
  type NewProjectInput,
  type ProjectId,
  type ProjectPage,
  type ProjectQuery,
} from '@ntasks/domain';
import { refuse, taskArg, textArg, type Args } from './args.ts';
import type { AreaAccess } from './auth.ts';
import { areaOf, formerIdsOf, type Reader } from './lookup.ts';
import { Refused } from './refused.ts';
import { actorOf, fromEngine, retryOf, type RetryRequest } from './task-writes.ts';

export const PROJECT_PAGE_SIZE = 50;

export function missingProject(): never {
  throw new Refused('not_found', 'This Project is unavailable.');
}

export async function areaForProjects(
  context: Reader,
  name: string,
  access: AreaAccess = 'read',
  byName = false,
): Promise<AreaId> {
  return (await areaOf(context, name, byName ? 'name' : 'id', access)).id;
}

export async function projectReference(
  context: Reader,
  namedArea: string,
  projectId: ProjectId,
  byName = false,
): Promise<{ areaId: AreaId; projectId: ProjectId }> {
  const former = (await formerIdsOf(context, [projectId])).get(projectId);
  if (former === undefined) return { areaId: await areaForProjects(context, namedArea, 'read', byName), projectId };
  const current = await areaOf(context, former.areaId, 'id');
  const namesCurrent =
    current.id === namedArea || (byName && (current.key === namedArea || current.prefix === namedArea));
  if (!namesCurrent) {
    const previous =
      (await context.engine.listAreas()).find(({ id }) => id === namedArea) ??
      (byName ? await areaOf(context, namedArea, 'name') : null);
    if (previous === null || previous.prefix !== projectId.split('-', 1)[0]) missingProject();
  }
  if (!isProjectId(former.taskId)) missingProject();
  return { areaId: current.id, projectId: former.taskId };
}

export async function readBoundedProject(
  context: Reader,
  { areaId, projectId }: { areaId: AreaId; projectId: ProjectId },
  page: ProjectQuery,
): Promise<ProjectPage> {
  return (await context.engine.boundedProject(areaId, projectId, page)) ?? missingProject();
}

export function newProjectOf(args: Args): NewProjectInput {
  if (args.epicId !== undefined) {
    if (args.title !== undefined || args.description !== undefined || args.acceptance !== undefined)
      return refuse('Give an epicId on its own to promote it, or a title and description for a new Project.');
    return { epicId: taskArg(args, 'epicId') };
  }
  const title = textArg(args, 'title', TASK_LIMITS.title, true)!;
  const description = textArg(args, 'description', TASK_LIMITS.description, false, true);
  const acceptance = textArg(args, 'acceptance', TASK_LIMITS.acceptance, false, true);
  return {
    title,
    ...(description === undefined ? {} : { description }),
    ...(acceptance === undefined ? {} : { acceptance }),
  };
}

export async function createBoundedProject(
  context: Reader,
  areaId: AreaId,
  input: NewProjectInput,
  model?: string,
  retryRequest?: RetryRequest,
) {
  const retry = await retryOf(context.principal, retryRequest);
  const named = 'epicId' in input ? input.epicId : undefined;
  const former = named === undefined ? undefined : (await formerIdsOf(context, [named])).get(named);
  const ready = former === undefined ? input : { epicId: former.taskId };
  const result = await context.engine
    .createBoundedProject(areaId, ready, actorOf(context.principal, model), retry)
    .catch((error: unknown) => {
      throw fromEngine(error, { keyed: retry !== undefined });
    });
  if (!isProjectId(result.task.id)) missingProject();
  const currentArea = result.task.areaId === areaId ? areaId : await areaForProjects(context, result.task.areaId);
  const project = (await context.engine.boundedProjectSummary(currentArea, result.task.id)) ?? missingProject();
  return { project, description: result.task.description, replayed: result.replayed };
}
