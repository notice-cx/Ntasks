/**
 * The task store's review times (docs/concepts.md#review-later): each
 * person's own time to look at a request again. They are kept beside the
 * tasks, never in them, so setting one changes no task, its version or its
 * history, and nobody else sees it.
 */
import {
  guardRefusalOf,
  TaskRefused,
  type AreaId,
  type Retry,
  type ReviewTime,
  type ReviewTimeEngine,
} from '@ntasks/domain';
import type { Database } from './database.ts';
import * as check from './validate.ts';

/** How long a retry key answers, as for every other write. */
const RECEIPT_MS = 7 * 86_400_000;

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
    time: (Omit<ReviewTime, 'taskId' | 'setAt'> & { readonly taskVersion: number }) | null,
    retryInput?: Retry,
  ): Promise<{ readonly replayed: boolean }> {
    const retry = check.retry(retryInput);
    const now = this.#now();
    const cutoff = new Date(Date.parse(now) - RECEIPT_MS).toISOString();
    if (retry !== undefined && (await this.#replays(retry, cutoff))) return { replayed: true };
    const found = await this.#db
      .prepare('SELECT 1 AS found FROM tasks WHERE id = ?1 AND area_id = ?2')
      .bind(taskId, areaId)
      .first<{ found: number }>();
    if (found === null) throw new TaskRefused('not_found', `no task ${taskId} in project ${areaId}`);
    const change =
      time === null
        ? this.#db.prepare('DELETE FROM review_times WHERE person = ?1 AND task_id = ?2').bind(person, taskId)
        : this.#db
            .prepare(
              `INSERT INTO review_times (person, task_id, at, proposal_version, priority, set_at)
               VALUES (?1, ?2, ?3, ?4, ?5, ?6)
               ON CONFLICT (person, task_id) DO UPDATE SET
                 at = excluded.at, proposal_version = excluded.proposal_version,
                 priority = excluded.priority, set_at = excluded.set_at`,
            )
            .bind(person, taskId, time.at, time.proposalVersion, time.priority, now);
    try {
      await this.#db.batch([
        // The request read is the one standing: a change since would have deleted the time this saves.
        ...(time === null
          ? []
          : [
              this.#db
                .prepare(
                  `INSERT INTO write_guard (ok, refusal)
                   VALUES ((SELECT count(*) FROM tasks WHERE id = ?1 AND version = ?2) = 1, 'version_conflict')`,
                )
                .bind(taskId, time.taskVersion),
            ]),
        // Times already past hold nothing back, so each write clears the person's own.
        this.#db.prepare('DELETE FROM review_times WHERE person = ?1 AND at <= ?2').bind(person, now),
        change,
        ...(retry === undefined
          ? []
          : [
              this.#db
                .prepare('DELETE FROM write_receipts WHERE principal = ?1 AND created_at < ?2')
                .bind(retry.principal, cutoff),
              this.#db
                .prepare(
                  `INSERT INTO write_receipts (principal, operation, idempotency_key, area_id, request_hash, result, created_at)
                   VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`,
                )
                .bind(retry.principal, retry.operation, retry.key, areaId, retry.requestHash, '{}', now),
            ]),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const refusal = guardRefusalOf(message);
      if (refusal !== null) {
        // The same request sent twice at once may have landed first and changed nothing since it was read.
        if (retry !== undefined && (await this.#replays(retry, cutoff))) return { replayed: true };
        throw new TaskRefused(refusal, `${taskId} changed after it was read; read it again.`);
      }
      // The same request sent twice at once: the one that landed first answers both.
      if (retry !== undefined && message.includes('UNIQUE constraint failed: write_receipts')) {
        if (await this.#replays(retry, cutoff)) return { replayed: true };
      }
      throw error;
    }
    return { replayed: false };
  }

  async recordedReviewTime(retryInput: Retry): Promise<boolean> {
    const retry = check.retry(retryInput);
    if (retry === undefined) return false;
    return this.#replays(retry, new Date(Date.parse(this.#now()) - RECEIPT_MS).toISOString());
  }

  /** Whether this key already answered the same request; the same key with another request is refused. */
  async #replays(retry: Retry, cutoff: string): Promise<boolean> {
    const row = await this.#db
      .prepare(
        `SELECT request_hash FROM write_receipts
         WHERE principal = ?1 AND operation = ?2 AND idempotency_key = ?3 AND created_at >= ?4`,
      )
      .bind(retry.principal, retry.operation, retry.key, cutoff)
      .first<{ request_hash: string }>();
    if (row === null) return false;
    if (row.request_hash !== retry.requestHash)
      throw new TaskRefused('retry_conflict', 'This idempotency key was already used for a different request.');
    return true;
  }
}
