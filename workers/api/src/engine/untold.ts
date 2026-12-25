/**
 * Answers to approvals that gate a pull request, kept with the write that
 * lands one until GitHub was told of it (store/untold.ts). An approval has one
 * at most: its newest answer takes the place of one GitHub was not told of.
 */
import type { ApprovalAnswer, AreaId } from '@ntasks/domain';
import type { Database, Statement } from './database.ts';

/** What every kept answer's key starts with; the approval's id follows. */
export const UNTOLD_PREFIX = 'untoldAnswer:';

/** An answer as the write that lands it keeps it. */
export interface KeptAnswer extends ApprovalAnswer {
  /** Tells this answer from a later one on the same approval. */
  readonly id: string;
  readonly areaId: AreaId;
  /** The approval's id when it was answered. */
  readonly gateId: string;
  /** When it was answered, as UTC ISO 8601 text. */
  readonly at: string;
}

/** The statement that keeps `answer` in the batch that records it. */
export function keepUntold(
  db: Database,
  areaId: AreaId,
  gateId: string,
  at: string,
  answer: ApprovalAnswer,
): Statement {
  return db.keep(`${UNTOLD_PREFIX}${gateId}`, {
    ...answer,
    id: crypto.randomUUID(),
    areaId,
    gateId,
    at,
  } satisfies KeptAnswer);
}
