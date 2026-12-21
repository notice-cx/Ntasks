/**
 * The task store's review times (docs/concepts.md#review-later): each
 * person's own time to look at a request again. They are kept beside the
 * tasks, never in them, so setting one changes no task, its version or its
 * history, and nobody else sees it.
 */
import { TaskRefused, type AreaId, type ReviewTime, type ReviewTimeEngine } from '@ntasks/domain';
import type { Database } from './database.ts';

interface Row {
  task_id: string;
  at: string;
  proposal_version: string;
  priority: number;
  set_at: string;
}

export class ReviewTimes implements ReviewTimeEngine {
  readonly #db: Database;
  readonly #now: () => string;

  constructor(db: Database, now: () => string) {
    this.#db = db;
    this.#now = now;
  }

  async reviewTimes(person: string, taskIds: readonly string[]): Promise<readonly ReviewTime[]> {
    if (taskIds.length === 0) return [];
    const { results } = await this.#db
      .prepare(
        `SELECT task_id, at, proposal_version, priority, set_at FROM review_times
         WHERE person = ?1 AND task_id IN (SELECT value FROM json_each(?2))
         ORDER BY task_id`,
      )
      .bind(person, JSON.stringify(taskIds))
      .all<Row>();
    return results.map((row) => ({
      taskId: row.task_id,
      at: row.at,
      proposalVersion: row.proposal_version,
      priority: row.priority,
      setAt: row.set_at,
    }));
  }

  async setReviewTime(
    areaId: AreaId,
    taskId: string,
    person: string,
    time: Omit<ReviewTime, 'taskId' | 'setAt'> | null,
  ): Promise<void> {
    const found = await this.#db
      .prepare('SELECT 1 AS found FROM tasks WHERE id = ?1 AND area_id = ?2')
      .bind(taskId, areaId)
      .first<{ found: number }>();
    if (found === null) throw new TaskRefused('not_found', `no task ${taskId} in project ${areaId}`);
    if (time === null) {
      await this.#db.prepare('DELETE FROM review_times WHERE person = ?1 AND task_id = ?2').bind(person, taskId).run();
      return;
    }
    await this.#db
      .prepare(
        `INSERT INTO review_times (person, task_id, at, proposal_version, priority, set_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (person, task_id) DO UPDATE SET
           at = excluded.at, proposal_version = excluded.proposal_version,
           priority = excluded.priority, set_at = excluded.set_at`,
      )
      .bind(person, taskId, time.at, time.proposalVersion, time.priority, this.#now())
      .run();
  }
}
