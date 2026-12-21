/**
 * Review later: a person's own time to look at a request again
 * (docs/concepts.md#review-later). Until that time the request waits in that
 * person's Later list; everyone else's lists, and the task itself, stay as
 * they were. It comes back at its time, or sooner when it is due first, its
 * proposal changes or its priority rises, and it never comes back once the
 * request is answered.
 */
import type { Retry } from './engine.ts';
import type { AreaId } from './task.ts';

/** A person's time to review one request again, with the request as they set it aside. */
export interface ReviewTime {
  readonly taskId: string;
  /** When it comes back, as UTC ISO 8601 text. */
  readonly at: string;
  /** The request's proposal version when it was set aside. */
  readonly proposalVersion: string;
  /** Its priority then; a more urgent one brings it back. */
  readonly priority: number;
  readonly setAt: string;
}

/**
 * Until when a set-aside request stays out of its person's list: its time, or
 * its due time when that comes first. Null once it is back: the time passed,
 * or its proposal changed or its priority rose since it was set aside.
 */
export function reviewLaterUntil(
  time: Pick<ReviewTime, 'at' | 'proposalVersion' | 'priority'>,
  task: { readonly priority: number; readonly dueAt: string | null },
  proposalVersion: string,
  now: string,
): string | null {
  if (proposalVersion !== time.proposalVersion || task.priority < time.priority) return null;
  const until = task.dueAt !== null && Date.parse(task.dueAt) < Date.parse(time.at) ? task.dueAt : time.at;
  return Date.parse(until) > Date.parse(now) ? new Date(Date.parse(until)).toISOString() : null;
}

/** The task store's personal review times. They change no task, its history or its version. */
export interface ReviewTimeEngine {
  /** The person's review times on these tasks; a task with none has no entry. */
  reviewTimes(person: string, taskIds: readonly string[]): Promise<readonly ReviewTime[]>;
  /** Sets the person's review time on a task in the Area, replacing any; null takes it off. A time names the
   * task's version it was read from, and is refused as `version_conflict` once the task has changed since, so it
   * is never kept for a request other than the one read. A retry with the same key and request changes nothing
   * and answers `replayed: true`; the same key with another request is refused with `retry_conflict`. */
  setReviewTime(
    areaId: AreaId,
    taskId: string,
    person: string,
    time: (Omit<ReviewTime, 'taskId' | 'setAt'> & { readonly taskVersion: number }) | null,
    retry?: Retry,
  ): Promise<{ readonly replayed: boolean }>;
  /** Whether an earlier setReviewTime with this retry identity landed in the last seven days; refused as
   * `retry_conflict` when the key was used for another request. The API reads it before checking that the request
   * still waits on someone and the time is still ahead, so a retry answers instead of being refused. */
  recordedReviewTime(retry: Retry): Promise<boolean>;
}
