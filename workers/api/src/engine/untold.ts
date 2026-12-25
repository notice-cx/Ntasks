/**
 * Answers to approvals that gate a pull request, from the write that lands
 * one until GitHub was told of it (approval-github.ts). An approval has one
 * at most: its newest answer takes the place of one GitHub was not told of.
 */
import type { ApprovalAnswer, AreaId } from '@ntasks/domain';
import type { AutoMerge } from '../access/github-api.ts';
import type { Database, Statement } from './database.ts';

const PREFIX = 'untoldAnswer:';

export interface UntoldAnswer extends ApprovalAnswer {
  /** Tells this answer from a later one on the same approval. */
  readonly id: string;
  readonly areaId: AreaId;
  /** The approval's id when it was answered. */
  readonly gateId: string;
  /** When it was answered, as UTC ISO 8601 text. */
  readonly at: string;
  /** How many attempts at telling GitHub ended without its answer. */
  readonly tries?: number;
  /** When the next attempt is due, in milliseconds since the epoch. */
  readonly notBefore?: number;
  /** What became of auto-merge, once GitHub answered. */
  readonly merge?: AutoMerge;
  /** The first paragraph of the comment GitHub was asked to post, and so may have. */
  readonly commenting?: string;
}

const keyOf = (gateId: string) => `${PREFIX}${gateId}`;

/** The statement that keeps `answer` in the batch that records it. */
export function keepUntold(
  db: Database,
  areaId: AreaId,
  gateId: string,
  at: string,
  answer: ApprovalAnswer,
): Statement {
  return db.keep(keyOf(gateId), { ...answer, id: crypto.randomUUID(), areaId, gateId, at } satisfies UntoldAnswer);
}

/** The answers GitHub was not told of, oldest first. */
export function untoldAnswers(storage: DurableObjectStorage): UntoldAnswer[] {
  return [...storage.kv.list<UntoldAnswer>({ prefix: PREFIX })]
    .map(([, answer]) => answer)
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** The answer to `gateId` GitHub was not told of, or undefined. */
export function untoldAnswer(storage: DurableObjectStorage, gateId: string): UntoldAnswer | undefined {
  return storage.kv.get<UntoldAnswer>(keyOf(gateId));
}

/** Adds what an attempt came to, or with null drops the answer, unless a later answer took its place. */
export function updateUntold(
  storage: DurableObjectStorage,
  answer: UntoldAnswer,
  progress: Partial<UntoldAnswer> | null,
): void {
  const kept = untoldAnswer(storage, answer.gateId);
  if (kept?.id !== answer.id) return;
  if (progress === null) storage.kv.delete(keyOf(answer.gateId));
  else storage.kv.put(keyOf(answer.gateId), { ...kept, ...progress });
}
