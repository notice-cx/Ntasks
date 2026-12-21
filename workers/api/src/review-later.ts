/**
 * Review later (docs/concepts.md#review-later): a person sets a request aside
 * until a time of their choosing. Only their own reads change: the board and
 * the home page name the request's time in `reviewLater` until it comes
 * back, and the web app keeps it in their Later list meanwhile. The task, its
 * version and history, and everyone else's reads stay as they were.
 */
import { reviewLaterUntil, waitsOnPerson, type AreaId, type ReviewTime, type Task } from '@ntasks/domain';
import type { Principal } from './auth.ts';
import { areaOf, taskOf, type Reader } from './lookup.ts';
import { Refused } from './refused.ts';
import { proposalVersionOf } from './views.ts';

/** The furthest ahead a request can be set aside, in days. */
export const REVIEW_LATER_DAYS = 366;

/** The person whose review times a sender reads and sets: only a person, in their browser or a connected app. */
export function reviewerOf(principal: Principal): string | null {
  return principal.kind === 'person' ? principal.id : null;
}

/**
 * Until when each of these tasks stays out of the sender's list, by task id:
 * the requests waiting on a person that the sender set aside and that have not
 * come back. Empty for a sender who is not a person.
 */
export async function reviewLaterOf(
  reader: Reader,
  tasks: readonly Task[],
  now: string,
): Promise<Record<string, string>> {
  const person = reviewerOf(reader.principal);
  const asks = tasks.filter(waitsOnPerson);
  if (person === null || asks.length === 0) return {};
  const times = await reader.engine.reviewTimes(
    person,
    asks.map((task) => task.id),
  );
  return laterFrom(times, asks, now);
}

/** As reviewLaterOf, for the requests the home page lists, which name their Area by key. */
export async function reviewLaterOfAsks(
  reader: Reader,
  asks: readonly { readonly taskId: string; readonly areaKey: string }[],
  areaIdOf: ReadonlyMap<string, AreaId>,
  now: string,
): Promise<Record<string, string>> {
  const person = reviewerOf(reader.principal);
  if (person === null || asks.length === 0) return {};
  const times = await reader.engine.reviewTimes(
    person,
    asks.map((ask) => ask.taskId),
  );
  if (times.length === 0) return {};
  const set = new Set(times.map((time) => time.taskId));
  const tasks = await Promise.all(
    asks.flatMap((ask) => {
      const areaId = areaIdOf.get(ask.areaKey);
      return set.has(ask.taskId) && areaId !== undefined ? [reader.engine.getTask(areaId, ask.taskId)] : [];
    }),
  );
  return laterFrom(
    times,
    tasks.filter((task): task is Task => task !== null && waitsOnPerson(task)),
    now,
  );
}

async function laterFrom(
  times: readonly ReviewTime[],
  asks: readonly Task[],
  now: string,
): Promise<Record<string, string>> {
  const byId = new Map(asks.map((task) => [task.id, task]));
  const later: Record<string, string> = {};
  for (const time of times) {
    const task = byId.get(time.taskId);
    if (task === undefined) continue;
    const until = reviewLaterUntil(time, task, await proposalVersionOf(task), now);
    if (until !== null) later[task.id] = until;
  }
  return later;
}

/**
 * Sets the sender's time to review a request again, or with null takes it
 * off. Refused for a sender who is not a person, for a task that waits on
 * nobody, and for a time that is not after now or is more than
 * REVIEW_LATER_DAYS ahead. Answers until when the request now stays out of
 * the sender's list: the time, or its due time when that comes first.
 */
export async function setReviewLater(
  reader: Reader,
  areaId: string,
  taskId: string,
  at: string | null,
  now: string,
): Promise<{ readonly task: Task; readonly reviewLater: string | null }> {
  const person = reviewerOf(reader.principal);
  if (person === null)
    throw new Refused('forbidden', 'Only a person can set a request aside for later, for themselves.');
  const area = await areaOf(reader, areaId, 'id', 'read', true);
  const task = await taskOf(reader, area, taskId);
  if (at === null) {
    await reader.engine.setReviewTime(area.id, task.id, person, null);
    return { task, reviewLater: null };
  }
  if (!waitsOnPerson(task))
    throw new Refused('state', `${task.id} waits on nobody, so there is no request to review later.`, undefined, 'at');
  const ms = Date.parse(at);
  if (!(ms > Date.parse(now)) || ms - Date.parse(now) > REVIEW_LATER_DAYS * 86_400_000)
    throw new Refused(
      'invalid',
      `at must be a time after now and at most ${REVIEW_LATER_DAYS} days ahead`,
      undefined,
      'at',
    );
  const time = {
    at: new Date(ms).toISOString(),
    proposalVersion: await proposalVersionOf(task),
    priority: task.priority,
  };
  await reader.engine.setReviewTime(area.id, task.id, person, time);
  return { task, reviewLater: reviewLaterUntil(time, task, time.proposalVersion, now) };
}
