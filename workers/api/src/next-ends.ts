/**
 * A place in Next ending (docs/concepts.md#next): a task added to Next until
 * a time leaves Next once that time passes, as Ntasks's own recorded change,
 * whether or not the task was ready then. Only the label and its record go;
 * the task's status, priority, links, evidence and claim stay as they were.
 * The task store's alarm runs it (store/index.ts), beside the return of
 * parked work (parked.ts).
 */
import { NEXT_LABEL, nextEndedComment, NTASKS_ACTOR, TaskRefused } from '@ntasks/domain';
import type { StoreEngine } from './engine/index.ts';

/** The most places one run ends. The rest wait for the next run, which the store sets at once. */
export const NEXT_ENDS = 50;

export interface NextEnds {
  readonly ended: readonly string[];
  /** Tasks whose end was refused, such as by a write that landed first. The store tries them again later. */
  readonly refused: readonly string[];
}

/** Takes out of Next the tasks whose place there ended at or before `at`, earliest end first. */
export async function endNextPlaces(
  engine: Pick<StoreEngine, 'dueNextEnds' | 'writeTask'>,
  at: string,
  limit = NEXT_ENDS,
): Promise<NextEnds> {
  const ended: string[] = [];
  const refused: string[] = [];
  for (const place of await engine.dueNextEnds(at, limit)) {
    try {
      await engine.writeTask(
        place.areaId,
        place.id,
        { expectedVersion: place.version, removeLabels: [NEXT_LABEL], comment: nextEndedComment(place) },
        { name: NTASKS_ACTOR },
      );
      ended.push(place.id);
    } catch (error) {
      if (!(error instanceof TaskRefused)) throw error;
      refused.push(place.id);
    }
  }
  return { ended, refused };
}
