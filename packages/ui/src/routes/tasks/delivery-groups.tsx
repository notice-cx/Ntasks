/**
 * The closed tasks whose change has not shipped, which the Live board's
 * Waiting to ship column holds: a commit waiting for its push, built work
 * waiting for its merge, and merged work waiting for a deploy in a project
 * whose changes go live by one.
 */
import type { Board } from '../../hooks/useBoard';
import { useDeliveryBoards } from '../../hooks/useTasks';
import { keptByFilters, type BoardFilters } from '../../lib/board-read';
import { boardOrder, boardRows, deliveryWait, type BoardTask, type DeliveryWait } from '../../lib/task-model';

/** The work waiting to ship, and how its reads went. */
export interface DeliveryWaits extends Record<DeliveryWait, BoardTask[]> {
  /** Some project's read has not answered yet. */
  readonly loading: boolean;
  /** The names of the projects whose read failed with nothing read before, whose waiting work is missing. */
  readonly unread: readonly string[];
  /** Reads those projects again. */
  readonly retry: () => void;
}

/** The projects in view's work waiting to ship, read while `enabled`, with the board's filters applied. */
export function useDeliveryWaits(board: Board, filters: BoardFilters, enabled: boolean): DeliveryWaits {
  const keys = board.projects.map((project) => project.key);
  const reads = useDeliveryBoards(keys, enabled);
  const deploys = new Map((board.catalog.data ?? []).map((project) => [project.key, project.deploys === true]));
  const failed = enabled ? reads.filter((read) => read.data === undefined && read.isError) : [];
  const waits: DeliveryWaits = {
    push: [],
    merge: [],
    deploy: [],
    loading: enabled && reads.some((read) => read.isPending && read.fetchStatus === 'fetching'),
    unread: failed.map((read) => board.projects[reads.indexOf(read)]?.name ?? ''),
    retry: () => {
      for (const read of failed) void read.refetch();
    },
  };
  if (!enabled) return waits;
  reads.forEach((read, index) => {
    const key = keys[index];
    if (key === undefined || read.data === undefined) return;
    for (const task of boardRows(key, read.data.tasks, read.data.actors)) {
      const wait = deliveryWait(task, deploys.get(key) ?? false);
      if (wait !== null && keptByFilters(task, filters, 'closed')) waits[wait].push(task);
    }
  });
  waits.push.sort(boardOrder);
  waits.merge.sort(boardOrder);
  waits.deploy.sort(boardOrder);
  return waits;
}
