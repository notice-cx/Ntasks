/**
 * The answers a closing page had not heard back about, kept in this browser so
 * the next visit sends them again. A closing page can't tell whether the server
 * got an answer, so each keeps its retry key: one that arrived is recorded once.
 */
import type { InboxAnswer } from '../hooks/useTasks';

const STORAGE_KEY = 'ntasks.answers';

/**
 * How long a kept answer may still be sent: a day less than the seven the server
 * remembers a retry key for (docs/api.md, "Retrying a write"). After that, an
 * answer that had arrived would be recorded a second time.
 */
export const KEEP_ANSWER_MS = 6 * 24 * 60 * 60_000;

export interface KeptAnswer {
  /** Who gave it, as the account names them. Nobody else's sign-in sends it. */
  person: string;
  workspace: { workspaceId: string; name: string };
  answer: InboxAnswer;
  retryKey: string;
  givenAt: number;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

function isKept(row: unknown): row is KeptAnswer {
  return (
    isRecord(row) &&
    typeof row.person === 'string' &&
    typeof row.retryKey === 'string' &&
    typeof row.givenAt === 'number' &&
    isRecord(row.workspace) &&
    typeof row.workspace.workspaceId === 'string' &&
    typeof row.workspace.name === 'string' &&
    isRecord(row.answer) &&
    ['id', 'title', 'project', 'kind'].every(
      (name) => typeof (row.answer as Record<string, unknown>)[name] === 'string',
    )
  );
}

function read(): KeptAnswer[] {
  try {
    const rows: unknown = JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '[]');
    return Array.isArray(rows) ? rows.filter(isKept) : [];
  } catch {
    return [];
  }
}

function write(rows: readonly KeptAnswer[]): void {
  try {
    if (rows.length === 0) window.localStorage.removeItem(STORAGE_KEY);
    else window.localStorage.setItem(STORAGE_KEY, JSON.stringify(rows));
  } catch {
    // Storage can be missing or full. The page still sends what it can as it closes.
  }
}

/** Keeps answers, in the order they were given, after those another page kept. */
export function keepAnswers(answers: readonly KeptAnswer[]): void {
  if (answers.length > 0) write([...read(), ...answers]);
}

/** Forgets answers whose page is open again and sends them itself. */
export function forgetAnswers(answers: readonly KeptAnswer[]): void {
  const keys = new Set(answers.map((row) => row.retryKey));
  if (keys.size > 0) write(read().filter((row) => !keys.has(row.retryKey)));
}

/** Takes this person's kept answers out of the browser, in the order they were given. */
export function takeAnswers(person: string): KeptAnswer[] {
  const rows = read();
  const theirs = rows.filter((row) => row.person === person);
  if (theirs.length > 0) write(rows.filter((row) => row.person !== person));
  return theirs;
}
