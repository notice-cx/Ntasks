/**
 * An epic groups related work (STATE-22, spec/protocol.md). Once every task
 * under it is closed and its own criteria are met, the server can close it
 * in the same write and reopen it when one of them is open again.
 */
import { hasOutstandingAcceptance } from './criteria.ts';
import type { TaskResolution, TaskStatus, TaskType } from './task.ts';

/** The actor Ntasks records the changes it makes on its own under, such as an epic it closes. */
export const NTASKS_ACTOR = 'service:Ntasks';

/** The label that keeps a task as it is when its work ends: in progress after its pull request merges, or an epic open after its last task closes. */
export const KEEP_OPEN = 'keep-open';

/** The closes that leave nothing to do and nothing shipped. */
const NOTHING_NEEDED: readonly TaskResolution[] = ['wont-do', 'no-longer-needed'];

/** An epic's close when its tasks closed as these: no-longer-needed when each closed as wont-do or no-longer-needed, else done. */
export function epicResolution(children: readonly TaskResolution[]): TaskResolution {
  return children.length > 0 && children.every((resolution) => NOTHING_NEEDED.includes(resolution))
    ? 'no-longer-needed'
    : 'done';
}

/** A task under an epic, as a write leaves it. */
export interface EpicChild {
  readonly closed: boolean;
  readonly resolution: TaskResolution | null;
}

/** The epic's own fields that decide whether it closes or reopens on its own. */
export interface EpicFacts {
  readonly type: TaskType;
  readonly status: TaskStatus;
  readonly labels: readonly string[];
  readonly closedBy: string | null;
  readonly acceptance: string;
  /** A registered Project's outcome is descriptive. Verification is a child task. */
  readonly project?: boolean;
}

/**
 * What a write does to the task its children are under: closes it, with the
 * resolution its children give, when it is an open epic not labelled
 * keep-open with no outstanding acceptance and at least one task under it,
 * all closed. A registered Project follows its tasks even after a manual close.
 */
export function epicChange(
  epic: EpicFacts,
  children: readonly EpicChild[],
): { readonly close: TaskResolution } | 'reopen' | null {
  if (epic.type !== 'epic') return null;
  const open = children.some((child) => !child.closed);
  if (epic.status === 'closed') return (epic.project || epic.closedBy === NTASKS_ACTOR) && open ? 'reopen' : null;
  if (
    children.length === 0 ||
    open ||
    epic.labels.includes(KEEP_OPEN) ||
    (!epic.project && hasOutstandingAcceptance(epic.acceptance))
  )
    return null;
  return { close: epicResolution(children.map((child) => child.resolution ?? 'done')) };
}

/** What made an epic close on its own: its last open child closed or moved out, a closed task moved in, or its keep-open label came off. */
export type EpicCause =
  | { readonly kind: 'closed' | 'moved-in' | 'moved-out'; readonly child: string }
  | { readonly kind: 'unkept' }
  | { readonly kind: 'project' };

/** The reason an epic's own close records: what closed or moved last, the label that came off or a Project whose work is already complete. */
export function epicCloseReason(cause: EpicCause): string {
  if (cause.kind === 'project') return 'All tasks in this Project are closed.';
  if (cause.kind === 'unkept') return `Every task under this epic is closed, and its ${KEEP_OPEN} label came off.`;
  if (cause.kind === 'moved-in')
    return `Every task under this epic is closed now that ${cause.child}, already closed, moved into it.`;
  return cause.kind === 'moved-out'
    ? `Every task under this epic is closed now that ${cause.child}, the last one open, moved out of it.`
    : `Every task under this epic is closed; ${cause.child} closed last.`;
}

/** Whether Ntasks closed this task on its own, as it closes an epic whose last task closed. */
export function closedByNtasks(task: {
  readonly type: TaskType;
  readonly close: { readonly by: string | null } | null;
}) {
  return task.type === 'epic' && task.close?.by === NTASKS_ACTOR;
}
