/**
 * Next: the tasks people want agents to pick up first. A task is in Next
 * while it carries NEXT_LABEL. A place in Next can also name when it ends
 * and the plan that set it; Ntasks keeps those in the task's metadata, takes
 * the task out of Next once the end passes, and keeps the record until then.
 */
import type { JsonObject } from './task.ts';

/** The label a task carries while it is in Next. */
export const NEXT_LABEL = 'ntasks:next';

/** The task metadata key a place in Next with an end or a source is kept under. Only Ntasks writes it. */
export const NEXT_METADATA = 'ntasks_next';

/** The most characters a place's source keeps. */
export const NEXT_SOURCE_MOST = 200;

/** Whether this is work for an agent, regardless of its current status. */
export function canQueueNext({ type, labels }: { type: string; labels: readonly string[] }): boolean {
  return type !== 'epic' && type !== 'gate' && type !== 'decision' && !labels.includes('human');
}

/**
 * A task's place in Next, as its metadata keeps it. A task in Next without
 * one was added with no end and no source, such as by a person or by adding
 * the label, and stays until someone takes it out, claims it or closes it.
 */
export interface NextPlacement {
  /** When the place ends, as an ISO time; null when it has no end. */
  readonly until: string | null;
  /** The plan or tool that set the place, as its sender named it; null when it named none. */
  readonly source: string | null;
  /** Who set it, and when. */
  readonly by: string;
  readonly at: string;
}

const text = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** The place in Next a task's metadata records, or null when it records none. */
export function nextPlacementOf(task: { readonly metadata: JsonObject }): NextPlacement | null {
  const stored = task.metadata[NEXT_METADATA];
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return null;
  const { until, source, by, at } = stored as JsonObject;
  if (!text(by) || !text(at) || (until !== null && !text(until)) || (source !== null && !text(source))) return null;
  return { until, source, by, at };
}

/** The comment Ntasks leaves when it takes a task out of Next because its place ended. */
export function nextEndedComment(placement: Pick<NextPlacement, 'until' | 'source'>): string {
  const from = placement.source === null ? '' : `, set by ${placement.source},`;
  return `Out of Next: its place there${from} ended at ${placement.until}. Its priority, links and any claim are unchanged.`;
}
