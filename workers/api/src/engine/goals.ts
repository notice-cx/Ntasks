import {
  GOAL_COMPARISONS,
  goalAttainment,
  goalIdOf,
  guardRefusalOf,
  TaskRefused,
  type Actor,
  type AreaId,
  type CreateGoalInput,
  type Goal,
  type GoalCriterion,
  type GoalHistoryEntry,
  type GoalHistoryPage,
  type GoalId,
  type GoalListPage,
  type GoalObservation,
  type GoalWriteResult,
  type ObserveGoalInput,
  type Retry,
  type UpdateGoalInput,
} from '@ntasks/domain';
import type { Database, Statement } from './database.ts';
import { criterionReview } from './maintenance.ts';

const DAY_MS = 24 * 60 * 60 * 1000;
const STALE_GOAL = `((operation = 'create_goal' AND created_at < ?4) OR
  json_extract(result, '$.version') IS NOT (SELECT version FROM goals WHERE id = json_extract(write_receipts.result, '$.id')))`;

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length < 1 || value.length > max)
    throw new TaskRefused('invalid', `${field} must contain 1 to ${max} characters`);
  return value.trim();
}

function number(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value))
    throw new TaskRefused('invalid', `${field} must be a number`);
  return value;
}

function cleanCriterion(input: GoalCriterion): GoalCriterion {
  if (!GOAL_COMPARISONS.includes(input.comparison))
    throw new TaskRefused('invalid', 'comparison must be lt, lte, gt or gte');
  return {
    measure: text(input.measure, 'measure', 128),
    population: text(input.population, 'population', 512),
    unit: text(input.unit, 'unit', 64),
    comparison: input.comparison,
    target: number(input.target, 'target'),
  };
}

const GOAL_SQL = `SELECT g.id, g.area_id, g.title, g.version, g.criterion_version, g.created_at, g.updated_at,
  c.measure, c.population, c.unit, c.comparison, c.target,
  (SELECT json_object('version', o.version, 'criterionVersion', o.criterion_version,
    'value', o.value, 'population', c.population, 'unit', c.unit, 'source', o.source,
    'observedAt', o.observed_at, 'actor', o.actor, 'recordedAt', o.recorded_at)
    FROM goal_observations o
    WHERE o.goal_id = g.id AND o.criterion_version = g.criterion_version
    ORDER BY o.observed_at DESC, o.version DESC LIMIT 1) AS observation
  FROM goals g JOIN goal_criteria c ON c.goal_id = g.id AND c.criterion_version = g.criterion_version`;

interface GoalRow extends GoalCriterion {
  readonly id: GoalId;
  readonly area_id: AreaId;
  readonly title: string;
  readonly version: number;
  readonly criterion_version: number;
  readonly created_at: string;
  readonly updated_at: string;
  readonly observation: string | null;
}

function goalOf(row: GoalRow): Goal {
  const criterion = {
    measure: row.measure,
    population: row.population,
    unit: row.unit,
    comparison: row.comparison,
    target: row.target,
  };
  const latestObservation = row.observation === null ? null : (JSON.parse(row.observation) as GoalObservation);
  return {
    id: row.id,
    areaId: row.area_id,
    title: row.title,
    version: row.version,
    criterionVersion: row.criterion_version,
    criterion,
    latestObservation,
    attainment: goalAttainment(criterion, latestObservation),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const CHANGED = 'This Goal changed. Read it again before making an edit or recording a result.';
const MISSING = 'This Area has no Goal with that ID.';

export class Goals {
  constructor(
    readonly db: Database,
    readonly now: () => string,
  ) {}

  async list(areaId: AreaId, { limit, after }: { limit: number; after?: GoalId }): Promise<GoalListPage> {
    const { results } = await this.db
      .prepare(`${GOAL_SQL} WHERE g.area_id = ?1 AND g.id > ?2 ORDER BY g.id LIMIT ?3`)
      .bind(areaId, after ?? '', limit + 1)
      .all<GoalRow>();
    const goals = results.slice(0, limit).map(goalOf);
    return { goals, next: results.length > limit ? goals.at(-1)!.id : null };
  }

  async get(areaId: AreaId, id: GoalId): Promise<Goal | null> {
    const row = await this.db.prepare(`${GOAL_SQL} WHERE g.area_id = ? AND g.id = ?`).bind(areaId, id).first<GoalRow>();
    return row === null ? null : goalOf(row);
  }

  /** Loads the Goal IDs picked by the caller from its scoped Area query. */
  async selected(ids: readonly GoalId[]): Promise<ReadonlyMap<GoalId, Goal>> {
    if (ids.length === 0) return new Map();
    const { results } = await this.db
      .prepare(`${GOAL_SQL} WHERE g.id IN (SELECT value FROM json_each(?1))`)
      .bind(JSON.stringify(ids))
      .all<GoalRow>();
    return new Map(results.map((row) => [row.id, goalOf(row)]));
  }

  async history(
    areaId: AreaId,
    goalId: GoalId,
    { limit, before }: { limit: number; before?: number },
  ): Promise<GoalHistoryPage> {
    const { results } = await this.db
      .prepare(
        `SELECT version, entry FROM (
        SELECT c.version, json_object('kind', 'criterion', 'version', c.version, 'criterionVersion', c.criterion_version,
          'actor', c.actor, 'recordedAt', c.recorded_at, 'criterion',
          json_object('measure', c.measure, 'population', c.population, 'unit', c.unit, 'comparison', c.comparison, 'target', c.target)) AS entry
        FROM goal_criteria c JOIN goals g ON g.id = c.goal_id
        WHERE g.id = ?1 AND g.area_id = ?2 AND c.version < ?3
        UNION ALL
        SELECT o.version, json_object('kind', 'observation', 'version', o.version, 'observation',
          json_object('version', o.version, 'criterionVersion', o.criterion_version, 'value', o.value,
          'population', c.population, 'unit', c.unit, 'source', o.source, 'observedAt', o.observed_at,
          'actor', o.actor, 'recordedAt', o.recorded_at)) AS entry
        FROM goal_observations o JOIN goals g ON g.id = o.goal_id
        JOIN goal_criteria c ON c.goal_id = o.goal_id AND c.criterion_version = o.criterion_version
        WHERE g.id = ?1 AND g.area_id = ?2 AND o.version < ?3
      ) ORDER BY version DESC LIMIT ?4`,
      )
      .bind(goalId, areaId, before ?? Number.MAX_SAFE_INTEGER, limit + 1)
      .all<{ version: number; entry: string }>();
    const page = results.slice(0, limit);
    return {
      history: page.map((row) => JSON.parse(row.entry) as GoalHistoryEntry),
      next: results.length > limit ? page.at(-1)!.version : null,
    };
  }

  #criterion(goal: Goal, actor: Actor): Statement {
    const { id, criterion, criterionVersion, version, updatedAt } = goal;
    return this.db
      .prepare(
        `INSERT INTO goal_criteria (goal_id, criterion_version, version, measure, population, unit, comparison, target, actor, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        criterionVersion,
        version,
        criterion.measure,
        criterion.population,
        criterion.unit,
        criterion.comparison,
        criterion.target,
        actor.name,
        updatedAt,
      );
  }

  #cutoff(days = 7): string {
    return new Date(Date.parse(this.now()) - days * DAY_MS).toISOString();
  }

  async #replay(areaId: AreaId, retry: Retry | undefined): Promise<GoalWriteResult | null> {
    if (retry === undefined) return null;
    const receipt = await this.db
      .prepare(
        `SELECT area_id, request_hash, result, ${STALE_GOAL} AS stale FROM write_receipts
       WHERE principal = ?1 AND operation = ?2 AND idempotency_key = ?3 AND created_at >= ?5`,
      )
      .bind(retry.principal, retry.operation, retry.key, this.#cutoff(1), this.#cutoff())
      .first<{
        area_id: string;
        request_hash: string;
        result: string;
        stale: number;
      }>();
    if (receipt === null) return null;
    if (receipt.area_id !== areaId || receipt.request_hash !== retry.requestHash)
      throw new TaskRefused('retry_conflict', 'This retry key already belongs to a different Goal change.');
    if (retry.derived && receipt.stale) return null;
    return { goal: JSON.parse(receipt.result) as Goal, replayed: true };
  }

  async #write(goal: Goal, steps: Statement[], retry: Retry | undefined): Promise<GoalWriteResult> {
    if (retry !== undefined) {
      // Check the previous version before this batch advances the Goal.
      if (retry.derived)
        steps.unshift(
          this.db
            .prepare(
              `DELETE FROM write_receipts WHERE principal = ?1 AND operation = ?2 AND idempotency_key = ?3 AND ${STALE_GOAL}`,
            )
            .bind(retry.principal, retry.operation, retry.key, this.#cutoff(1)),
        );
      steps.push(
        this.db
          .prepare('DELETE FROM write_receipts WHERE principal = ? AND created_at < ?')
          .bind(retry.principal, this.#cutoff()),
        this.db
          .prepare(
            `INSERT INTO write_receipts (principal, operation, idempotency_key, area_id, request_hash, result, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            retry.principal,
            retry.operation,
            retry.key,
            goal.areaId,
            retry.requestHash,
            JSON.stringify(goal),
            this.now(),
          ),
      );
    }
    await this.db.batch(steps);
    return { goal, replayed: false };
  }

  async #perform(
    areaId: AreaId,
    retry: Retry | undefined,
    write: () => Promise<GoalWriteResult>,
  ): Promise<GoalWriteResult> {
    const recorded = await this.#replay(areaId, retry);
    if (recorded !== null) return recorded;
    try {
      return await write();
    } catch (error) {
      const replay = await this.#replay(areaId, retry);
      if (replay !== null) return replay;
      const refusal = error instanceof Error ? guardRefusalOf(error.message) : null;
      if (refusal === 'version_conflict') throw new TaskRefused(refusal, CHANGED);
      if (refusal === 'not_found') throw new TaskRefused(refusal, 'This Area does not exist.');
      throw error;
    }
  }

  async create(areaId: AreaId, input: CreateGoalInput, actor: Actor, retry?: Retry): Promise<GoalWriteResult> {
    return this.#perform(areaId, retry, async () => {
      const at = this.now();
      const goal: Goal = {
        id: goalIdOf(crypto.randomUUID())!,
        areaId,
        title: text(input.title, 'title', 128),
        version: 1,
        criterionVersion: 1,
        criterion: cleanCriterion(input.criterion),
        latestObservation: null,
        attainment: 'unassessed',
        createdAt: at,
        updatedAt: at,
      };
      return this.#write(
        goal,
        [
          this.db
            .prepare(
              `INSERT INTO goals (id, area_id, title, version, criterion_version, created_at, updated_at)
         SELECT ?1, ?2, ?3, 1, 1, ?4, ?4 WHERE EXISTS (SELECT 1 FROM areas WHERE id = ?2)`,
            )
            .bind(goal.id, areaId, goal.title, at),
          this.db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'not_found')"),
          this.#criterion(goal, actor),
        ],
        retry,
      );
    });
  }

  async #standing(areaId: AreaId, id: GoalId, version: number): Promise<Goal> {
    const goal = await this.get(areaId, id);
    if (goal === null) throw new TaskRefused('not_found', MISSING);
    if (goal.version !== version) throw new TaskRefused('version_conflict', CHANGED);
    return goal;
  }

  #advance(goal: Goal): Statement[] {
    return [
      this.db
        .prepare(
          'UPDATE goals SET title = ?1, version = ?2, criterion_version = ?3, updated_at = ?4 WHERE id = ?5 AND area_id = ?6 AND version = ?2 - 1',
        )
        .bind(goal.title, goal.version, goal.criterionVersion, goal.updatedAt, goal.id, goal.areaId),
      this.db.prepare("INSERT INTO write_guard (ok, refusal) VALUES (changes() = 1, 'version_conflict')"),
    ];
  }

  async update(
    areaId: AreaId,
    id: GoalId,
    input: UpdateGoalInput,
    actor: Actor,
    retry?: Retry,
  ): Promise<GoalWriteResult> {
    return this.#perform(areaId, retry, async () => {
      const current = await this.#standing(areaId, id, input.version);
      const title = input.title === undefined ? current.title : text(input.title, 'title', 128);
      const criterion = input.criterion === undefined ? current.criterion : cleanCriterion(input.criterion);
      const revised = JSON.stringify(criterion) !== JSON.stringify(current.criterion);
      const goal: Goal = {
        ...current,
        title,
        criterion,
        version: current.version + 1,
        updatedAt: this.now(),
        ...(revised
          ? { criterionVersion: current.criterionVersion + 1, latestObservation: null, attainment: 'unassessed' }
          : {}),
      };
      return this.#write(
        goal,
        [
          ...this.#advance(goal),
          ...(revised ? [this.#criterion(goal, actor), ...criterionReview(this.db, goal, actor)] : []),
        ],
        retry,
      );
    });
  }

  async observe(
    areaId: AreaId,
    id: GoalId,
    input: ObserveGoalInput,
    actor: Actor,
    retry?: Retry,
  ): Promise<GoalWriteResult> {
    return this.#perform(areaId, retry, async () => {
      const current = await this.#standing(areaId, id, input.version);
      if (input.criterionVersion !== current.criterionVersion) throw new TaskRefused('version_conflict', CHANGED);
      const { population, unit } = current.criterion;
      if (text(input.population, 'population', 512) !== population || text(input.unit, 'unit', 64) !== unit)
        throw new TaskRefused('invalid', 'The result must use the population and unit in the current criterion.');
      const measured = Date.parse(input.observedAt);
      if (!Number.isFinite(measured)) throw new TaskRefused('invalid', 'observedAt must be a date and time');
      const observedAt = new Date(measured).toISOString();
      if (observedAt.length !== 24) throw new TaskRefused('invalid', 'observedAt must have a four-digit UTC year');
      const observation: GoalObservation = {
        version: current.version + 1,
        criterionVersion: current.criterionVersion,
        value: number(input.value, 'value'),
        population,
        unit,
        source: text(input.source, 'source', 2048),
        observedAt,
        actor: actor.name,
        recordedAt: this.now(),
      };
      const latestObservation =
        current.latestObservation !== null && current.latestObservation.observedAt > observation.observedAt
          ? current.latestObservation
          : observation;
      const goal: Goal = {
        ...current,
        version: observation.version,
        updatedAt: observation.recordedAt,
        latestObservation,
        attainment: goalAttainment(current.criterion, latestObservation),
      };
      return this.#write(
        goal,
        [
          ...this.#advance(goal),
          this.db
            .prepare(
              `INSERT INTO goal_observations (goal_id, version, criterion_version, value, source, observed_at, actor, recorded_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
            )
            .bind(
              id,
              observation.version,
              observation.criterionVersion,
              observation.value,
              observation.source,
              observation.observedAt,
              observation.actor,
              observation.recordedAt,
            ),
        ],
        retry,
      );
    });
  }
}
