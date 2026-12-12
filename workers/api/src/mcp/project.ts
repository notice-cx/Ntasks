import { isTaskId } from '@ntasks/domain';
import { listed, projectArg, type Args } from '../args.ts';
import { mayReachArea, reachable } from '../auth.ts';
import { areaOfTask, tasksIn, type Reader } from '../lookup.ts';
import { Refused } from '../refused.ts';

/** How many projects a refusal lists before pointing to list_projects. */
const LISTED = 10;

/** The project of a call that names `taskId`: the one it names, else the id's. */
export async function projectFor(reader: Reader, args: Args, taskId: string): Promise<string> {
  if (args.project !== undefined) return projectArg(args);
  return (await areaOfTask(reader, taskId)).id;
}

// One inferred destination applies to the entire batch, including unrelated
// entries. Validate it before filing anything, even if that parent comes last.
export async function projectForNew(reader: Reader, args: Args, named: readonly string[]): Promise<string> {
  if (args.project !== undefined) return projectArg(args);
  const first = named.find(isTaskId);
  if (first !== undefined) {
    const area = await areaOfTask(reader, first);
    if (Array.isArray(args.tasks)) {
      if (named.some((id) => isTaskId(id) && !id.startsWith(area.prefix + '-')))
        throw new Refused(
          'invalid',
          'invalid arguments: area (the batch names work in different Areas. Split it by Area or specify one destination.)',
        );
      await tasksIn(reader, area, [first]);
    }
    return area.id;
  }
  const { engine, principal } = reader;
  // A disabled project takes no new tasks, so it is never the one a task goes to unnamed.
  const writable = reachable(principal, await engine.listAreas()).filter(
    (project) => project.disabledAt === null && mayReachArea(principal, project.id, 'write'),
  );
  if (writable.length === 1) return writable[0]!.id;
  if (writable.length === 0) {
    throw new Refused(
      'forbidden',
      'refused: you cannot file tasks in any Area of this workspace; list_workspaces shows what you may do in each.',
    );
  }
  const names = writable.slice(0, LISTED).map((project) => `${project.key} (prefix ${project.prefix})`);
  const more = writable.length - names.length;
  throw new Refused(
    'invalid',
    `invalid arguments: area (required: you may file tasks in ${writable.length} Areas; name one by key or prefix: ` +
      `${more > 0 ? `${names.join(', ')} and ${more} more, which list_projects lists` : listed(names)})`,
  );
}
