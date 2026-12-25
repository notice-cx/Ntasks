/**
 * The answers to approvals GitHub was not told of, which the engine keeps with
 * the write that lands each (engine/untold.ts), and how far telling it came
 * (approval-github.ts).
 */
import type { AutoMerge } from '../access/github-api.ts';
import { UNTOLD_PREFIX, type KeptAnswer } from '../engine/untold.ts';

export interface UntoldAnswer extends KeptAnswer {
  /** How many attempts at telling GitHub ended without its answer. */
  readonly tries?: number;
  /** When the next attempt is due, in milliseconds since the epoch. */
  readonly notBefore?: number;
  /** What became of auto-merge, once GitHub answered. */
  readonly merge?: AutoMerge;
  /** The first paragraph of the comment GitHub was asked to post, and so may have. */
  readonly commenting?: string;
}

const keyOf = (gateId: string) => `${UNTOLD_PREFIX}${gateId}`;

/** The answers GitHub was not told of, oldest first. */
export function untoldAnswers(storage: DurableObjectStorage): UntoldAnswer[] {
  return [...storage.kv.list<UntoldAnswer>({ prefix: UNTOLD_PREFIX })]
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
