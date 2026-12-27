/**
 * Reads the task store answers from memory. A board, the epics and the
 * Area list stay true until a write changes a task or a deferred task's
 * time comes, so between those they are read from the database once and then
 * served from memory, at no rows read. Every write goes through this engine,
 * which is what lets it know when to forget.
 */
import type { TaskEngine } from '@ntasks/domain';

/** How much the cache may hold. An object has 128 MB in all, which its
 * requests need too. */
export interface CacheLimits {
  /** The most answers it keeps; the oldest goes first. */
  readonly entries: number;
  /** The most bytes of answers it keeps, as their JSON measures them. */
  readonly bytes: number;
  /** An answer larger than this is served but not kept. */
  readonly entryBytes: number;
}

export const CACHE_LIMITS: CacheLimits = Object.freeze({ entries: 64, bytes: 32 * 2 ** 20, entryBytes: 8 * 2 ** 20 });

/** One generation of answers; a write starts a new one. */
interface Generation {
  readonly answers: Map<string, Promise<unknown>>;
  readonly sizes: Map<string, number>;
  bytes: number;
}

/** About how many bytes an answer holds in memory: two per character of its JSON. */
function sizeOf(value: unknown): number {
  return JSON.stringify(value).length * 2;
}

export function cachedReads(engine: TaskEngine, now: () => string, limits: CacheLimits = CACHE_LIMITS): TaskEngine {
  const fresh = (): Generation => ({ answers: new Map(), sizes: new Map(), bytes: 0 });
  let generation = fresh();
  /** When ready work next changes without a write; null when no deferral is ahead. */
  let until: Promise<string | null> | null = null;

  const forget = () => {
    generation = fresh();
    until = null;
  };

  /** Drops the oldest answers until the kept ones fit. */
  function trim(kept: Generation) {
    for (const key of kept.answers.keys()) {
      if (kept.answers.size <= limits.entries && kept.bytes <= limits.bytes) break;
      kept.answers.delete(key);
      kept.bytes -= kept.sizes.get(key) ?? 0;
      kept.sizes.delete(key);
    }
  }

  /** Reads when the answers read from now on expire. When that read fails, the cache forgets them all, so it
   * keeps none past a time it could not read and the next call reads that time again. */
  function arm(): Promise<string | null> {
    const armed = engine.nextDeferralAfter(now());
    until = armed;
    armed.catch(() => {
      if (until === armed) forget();
    });
    return armed;
  }

  async function cached<T>(key: string, read: () => Promise<T>): Promise<T> {
    const expires = await (until ?? arm());
    if (expires !== null && now() >= expires) forget();
    // An answer read now holds until the next deferral after now. A forget, here or by a write meanwhile, left
    // none armed, and the next call would arm one from its own later time, past a deferral that falls between.
    if (until === null) void arm();
    // A write meanwhile starts a new generation; this answer then belongs to none.
    const current = generation;
    const found = current.answers.get(key);
    if (found) return found as Promise<T>;
    // Frozen, so no caller can reorder a list another caller is served.
    const answer = read().then((value) => (Array.isArray(value) ? Object.freeze(value) : value));
    current.answers.set(key, answer);
    void answer.then(
      (value) => {
        // Already dropped to make room; it no longer counts.
        if (current.answers.get(key) !== answer) return;
        const size = sizeOf(value);
        if (size > limits.entryBytes) {
          current.answers.delete(key);
          return;
        }
        current.sizes.set(key, size);
        current.bytes += size;
        trim(current);
      },
      () => current.answers.delete(key),
    );
    trim(current);
    return answer;
  }

  /** A write, after which every cached answer is forgotten, whether it landed or was refused. */
  function writes<A extends unknown[], R>(write: (...args: A) => Promise<R>) {
    return async (...args: A): Promise<R> => {
      try {
        return await write(...args);
      } finally {
        forget();
      }
    };
  }

  const createArea = writes(engine.createArea);
  const listAreas = () => cached('areas', () => engine.listAreas());
  return Object.freeze({
    ...engine,
    createRule: writes(engine.createRule),
    changeRule: writes(engine.changeRule),
    reviewRule: writes(engine.reviewRule),
    listAreas,
    // Each reader's Home leaves out the requests they set aside, so each reader has an answer of their own.
    home: (areaIds, reader) =>
      cached(JSON.stringify(['home', areaIds, reader ?? null]), () => engine.home(areaIds, reader)),
    setReviewTime: writes(engine.setReviewTime),
    areaOverview: (areaId, query) =>
      cached(JSON.stringify(['area-overview', areaId, query]), () => engine.areaOverview(areaId, query)),
    setGoalPlacement: writes(engine.setGoalPlacement),
    createGoal: writes(engine.createGoal),
    updateGoal: writes(engine.updateGoal),
    observeGoal: writes(engine.observeGoal),
    resolveMaintenance: writes(engine.resolveMaintenance),
    formerIds: (taskIds) => cached(JSON.stringify(['former-ids', taskIds]), () => engine.formerIds(taskIds)),
    listUnder: (areaId, taskIds, limit) =>
      cached(JSON.stringify(['under', areaId, taskIds, limit]), () => engine.listUnder(areaId, taskIds, limit)),
    listBoard: (areaId, query) =>
      cached(JSON.stringify(['board', areaId, query]), () => engine.listBoard(areaId, query)),
    readyTaskPage: (scope, query) =>
      cached(JSON.stringify(['ready-task-page', scope, query]), () => engine.readyTaskPage(scope, query)),
    searchTasks: (scope, query) =>
      cached(JSON.stringify(['search', scope, query]), () => engine.searchTasks(scope, query)),
    listEpics: (areaId) => cached(JSON.stringify(['epics', areaId]), () => engine.listEpics(areaId)),
    decisionImpact: (areaId, taskId, query) =>
      cached(JSON.stringify(['decision-impact', areaId, taskId, query]), () =>
        engine.decisionImpact(areaId, taskId, query),
      ),
    projectProgress: (areaId, epicId) =>
      cached(JSON.stringify(['project-progress', areaId, epicId]), () => engine.projectProgress(areaId, epicId)),
    listBoundedProjects: (areaId, query) =>
      cached(JSON.stringify(['bounded-projects', areaId, query]), () => engine.listBoundedProjects(areaId, query)),
    boundedProject: (areaId, projectId, query) =>
      cached(JSON.stringify(['bounded-project', areaId, projectId, query]), () =>
        engine.boundedProject(areaId, projectId, query),
      ),
    boundedProjectSummary: (areaId, projectId) =>
      cached(JSON.stringify(['bounded-project-summary', areaId, projectId]), () =>
        engine.boundedProjectSummary(areaId, projectId),
      ),
    createBoundedProject: writes(engine.createBoundedProject),
    listLabelled: (areaId, query) =>
      cached(JSON.stringify(['labelled', areaId, query]), () => engine.listLabelled(areaId, query)),
    listExternalLinks: (taskIds, kind) =>
      cached(JSON.stringify(['external-links', taskIds, kind ?? null]), () => engine.listExternalLinks(taskIds, kind)),
    listFields: (areaId) => cached(JSON.stringify(['fields', areaId]), () => engine.listFields(areaId)),
    listWork: (areaIds, closedSince) =>
      cached(JSON.stringify(['work', areaIds, closedSince]), () => engine.listWork(areaIds, closedSince)),
    listWins: (areaIds, from, to, closedSince, resultDays) =>
      cached(JSON.stringify(['wins', areaIds, from, to, closedSince, resultDays]), () =>
        engine.listWins(areaIds, from, to, closedSince, resultDays),
      ),
    listBurndown: (areaIds, from) =>
      cached(JSON.stringify(['burndown', areaIds, from]), () => engine.listBurndown(areaIds, from)),
    latestChange: () => cached('latest-change', () => engine.latestChange()),
    createArea,
    updateArea: writes(engine.updateArea),
    reportDelivery: writes(engine.reportDelivery),
    setRepository: writes(engine.setRepository),
    createTask: writes(engine.createTask),
    writeTask: writes(engine.writeTask),
    moveTasks: writes(engine.moveTasks),
    addComment: writes(engine.addComment),
    defineField: writes(engine.defineField),
    retireField: writes(engine.retireField),
    // recordUnchanged writes only a retry record, which no cached read shows.
  } satisfies TaskEngine);
}
