/**
 * Review later (docs/concepts.md#review-later): a person sets a request aside
 * until a time of their choosing. Only their own reads change: the board and
 * the task page name the request's time in `reviewLater` until it comes back,
 * the home page leaves it out meanwhile, and the web app keeps it in their
 * Later list. The task, its version and history, and everyone else's reads
 * stay as they were.
 */
import { reviewLaterUntil, TaskRefused, waitsOnPerson, type ReviewTime, type Task } from '@ntasks/domain';
import type { Principal } from './auth.ts';
import { areaOf, taskOf, type Reader } from './lookup.ts';
import { Refused } from './refused.ts';
import { fromEngine, retryOf, type RetryRequest } from './task-writes.ts';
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

/** How many times a set-aside is read and saved again when the task changed between the two. */
const ATTEMPTS = 3;

/**
 * Sets the sender's time to review a request again, or with null takes it
 * off. Refused for a sender who is not a person, for a task that waits on
 * nobody, for a time that is not after now or is more than
 * REVIEW_LATER_DAYS ahead, and, when `shown` names the proposal version the
 * person's page showed, once the proposal has changed from it. Answers until
 * when the request now stays out of the sender's list: the time, or its due
 * time when that comes first. A retry with the same key answers with the
 * request as it stands now and changes nothing, before any of these checks.
 */
export async function setReviewLater(
  reader: Reader,
  areaId: string,
  taskId: string,
  at: string | null,
  now: string,
  { shown, retry: retryRequest }: { readonly shown?: string; readonly retry?: RetryRequest } = {},
): Promise<{ readonly task: Task; readonly reviewLater: string | null; readonly replayed: boolean }> {
  const person = reviewerOf(reader.principal);
  if (person === null)
    throw new Refused('forbidden', 'Only a person can set a request aside for later, for themselves.');
  // The access every decision needs, which capabilities advertise Later under: a sender who may only read an Area
  // cannot hide its requests even from their own lists.
  const area = await areaOf(reader, areaId, 'id', 'write', true);
  const retry = await retryOf(reader.principal, retryRequest);
  const keyed = { keyed: retry !== undefined };
  const replay = async () => {
    const task = await taskOf(reader, area, taskId);
    return { task, reviewLater: (await reviewLaterOf(reader, [task], now))[task.id] ?? null, replayed: true };
  };
  if (retry !== undefined) {
    let recorded: boolean;
    try {
      recorded = await reader.engine.recordedReviewTime(retry);
    } catch (error) {
      throw fromEngine(error, keyed);
    }
    if (recorded) return replay();
  }
  for (let attempt = 1; ; attempt += 1) {
    const task = await taskOf(reader, area, taskId);
    const time = at === null ? null : await timeFor(task, at, now, shown);
    try {
      const { replayed } = await reader.engine.setReviewTime(area.id, task.id, person, time, retry);
      if (replayed) return replay();
      return {
        task,
        reviewLater: time === null ? null : reviewLaterUntil(time, task, time.proposalVersion, now),
        replayed,
      };
    } catch (error) {
      // Another write changed the task between the read and the save: read it again and check it again.
      if (error instanceof TaskRefused && error.refusal === 'version_conflict' && attempt < ATTEMPTS) continue;
      throw fromEngine(error, keyed);
    }
  }
}

/** The review time to save for a request as read, or the refusal of it. */
async function timeFor(task: Task, at: string, now: string, shown: string | undefined) {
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
  const proposalVersion = await proposalVersionOf(task);
  if (shown !== undefined && shown !== proposalVersion)
    throw new Refused(
      'state',
      'refused: proposalVersion: The request changed after you saw it; show it again.',
      'The request changed after you saw it; show it again.',
      'proposalVersion',
    );
  return { at: new Date(ms).toISOString(), proposalVersion, priority: task.priority, taskVersion: task.version };
}
