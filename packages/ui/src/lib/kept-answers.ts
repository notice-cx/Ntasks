/**
 * The answers a closing page had not heard back about, kept in this browser so
 * the next visit sends them again. A closing page can't tell whether the server
 * got an answer, so each keeps its retry key: one that arrived is recorded once.
 *
 * Each answer has a storage entry of its own. Nothing reads a list and writes it
 * back, so two pages closing at once can't drop each other's answers.
 */
import type { InboxAnswer } from '../hooks/useTasks';

/** An answer's entry is this and its retry key. */
const STORAGE_PREFIX = 'ntasks.answer.';

/**
 * How long a kept answer may still be sent: a day less than the seven the server
 * remembers a retry key for (docs/api.md, "Retrying a write"). After that, an
 * answer that had arrived would be recorded a second time.
 */
export const KEEP_ANSWER_MS = 6 * 24 * 60 * 60_000;

export interface KeptAnswer {
  /** Both are required. Older entries named only a person and cannot be safely replayed. */
  origin: string;
  userId: string;
  workspace: { workspaceId: string; name: string };
  answer: InboxAnswer;
  retryKey: string;
  givenAt: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function isKept(row: unknown): row is KeptAnswer {
  return (
    isRecord(row) &&
    typeof row.origin === 'string' &&
    typeof row.userId === 'string' &&
    typeof row.retryKey === 'string' &&
    typeof row.givenAt === 'number' &&
    Number.isFinite(row.givenAt) &&
    isRecord(row.workspace) &&
    typeof row.workspace.workspaceId === 'string' &&
    typeof row.workspace.name === 'string' &&
    isRecord(row.answer) &&
    ['id', 'title', 'project', 'kind'].every(
      (name) => typeof (row.answer as Record<string, unknown>)[name] === 'string',
    )
  );
}

/** An answer as stored, with its place among those its page kept: two can be given in the same millisecond. */
type StoredAnswer = KeptAnswer & { turn: number };

/** Storage can be missing, full or refused. The page still sends what it can as it closes. */
function withStorage<T>(use: (storage: Storage) => T): T | undefined {
  try {
    return use(window.localStorage);
  } catch {
    return undefined;
  }
}

function readAnswer(storage: Storage, key: string): StoredAnswer | null {
  try {
    const row: unknown = JSON.parse(storage.getItem(key) ?? 'null');
    return isKept(row) ? { turn: 0, ...row } : null;
  } catch {
    return null;
  }
}

/** Keeps answers, in the order they were given. */
export function keepAnswers(answers: readonly KeptAnswer[]): void {
  answers.forEach((row, turn) =>
    withStorage((storage) => storage.setItem(STORAGE_PREFIX + row.retryKey, JSON.stringify({ ...row, turn }))),
  );
}

/** Forgets answers whose page is open again and sends them itself. */
export function forgetAnswers(answers: readonly KeptAnswer[]): void {
  for (const { retryKey } of answers) withStorage((storage) => storage.removeItem(STORAGE_PREFIX + retryKey));
}

/** Takes this person's kept answers out of the browser, in the order they were given. */
export function takeAnswers(origin: string | undefined, userId: string | undefined): KeptAnswer[] {
  const theirs = withStorage((storage) =>
    Object.keys(storage)
      .filter((key) => key.startsWith(STORAGE_PREFIX))
      .flatMap((key) => {
        const row = readAnswer(storage, key);
        if (row && row.origin === origin && row.userId === userId && row.retryKey === key.slice(STORAGE_PREFIX.length))
          return [row];
        if (!row || Date.now() - row.givenAt >= KEEP_ANSWER_MS) storage.removeItem(key);
        return [];
      })
      .sort((a, b) => a.givenAt - b.givenAt || a.turn - b.turn),
  );
  forgetAnswers(theirs ?? []);
  return theirs ?? [];
}
