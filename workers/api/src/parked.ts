/**
 * Parked work coming back (STATE-2, spec/protocol.md): a task parked until a
 * date, with status `deferred` and a defer date, returns to `open` once that
 * date passes, as Ntasks's own recorded change. The task store's alarm runs
 * it (store/index.ts). A task parked with no date stays parked until someone
 * opens it again.
 */
import { NTASKS_ACTOR, TaskRefused } from '@ntasks/domain';
import type { StoreEngine } from './engine/index.ts';

/** The most parked tasks one run returns. The rest wait for the next run, which the store sets at once. */
export const PARK_RETURNS = 50;

export interface ParkReturns {
  readonly returned: readonly string[];
  /** Tasks whose return was refused, such as by a write that landed first. The store tries them again later. */
  readonly refused: readonly string[];
}

/** Returns to open the parked tasks whose date is at or before `at`, earliest date first. */
export async function returnParked(
  engine: Pick<StoreEngine, 'dueParks' | 'writeTask'>,
  at: string,
  limit = PARK_RETURNS,
): Promise<ParkReturns> {
  const returned: string[] = [];
  const refused: string[] = [];
  for (const park of await engine.dueParks(at, limit)) {
    try {
      await engine.writeTask(
        park.areaId,
        park.id,
        {
          expectedVersion: park.version,
          set: { status: 'open' },
          comment: `Back from parked: the date it was parked until, ${park.deferUntil.slice(0, 10)}, has passed.`,
        },
        { name: NTASKS_ACTOR },
      );
      returned.push(park.id);
    } catch (error) {
      if (!(error instanceof TaskRefused)) throw error;
      refused.push(park.id);
    }
  }
  return { returned, refused };
}
