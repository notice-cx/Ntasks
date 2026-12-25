/**
 * A person's answer to a decision is sent after an Undo window. An answer has
 * no inverse the API can run, so Undo cancels an answer not yet sent rather
 * than reversing one. Answers go one at a time, in the order they were given.
 * Answers given in one action share a `group`, which Undo cancels whole.
 *
 * Leaving the page sends at once what it still can, and keeps every answer the
 * server has not confirmed for the next visit (`lib/kept-answers.ts`). Answers
 * to the same task never overtake each other: one whose earlier answer is still
 * on its way waits for it, on this visit or the next.
 *
 * An answer belongs to the workspace it was given in. It is sent there and
 * hides only that workspace's task, whichever workspace is open by then.
 */
import { forgetAnswers, keepAnswers, type KeptAnswer } from './kept-answers';

export const UNDO_WINDOW_MS = 5_000;

/** How long a sent answer keeps its row hidden at most, should no later read arrive. */
export const HIDE_AFTER_SEND_MS = 60_000;

export interface AnswerSend {
  /** The workspace the answer was given in. */
  workspace: string;
  /** The answer goes at once rather than in its turn, because the page it was given on is being left. */
  keepalive: boolean;
}

export interface ScheduledAnswer {
  /** The workspace open when the answer was given. */
  workspace: string;
  id: string;
  /** The call to make, in the workspace it is given. */
  send: (to: AnswerSend) => Promise<void>;
  group?: string;
  onSent?: () => void;
  onFailed?: (error: unknown) => void;
  onUndo?: () => void;
  /** Its Undo window. 0 sends it in its turn, with no Undo. */
  delayMs?: number;
  /** When it was given, now unless an earlier page kept it. Its turn follows this, not when it was scheduled. */
  givenAt?: number;
  /** What the browser keeps when the page closes before the server confirms the answer, asked for as it closes. Without one, it is not kept. */
  keep?: () => KeptAnswer | undefined;
}

export interface AnswerQueue {
  schedule(answer: ScheduledAnswer): void;
  undoGroup(group: string): number;
  /** End every Undo window: each answer goes at once, or after the earlier answer to its task. */
  flush(): void;
  /**
   * Whether a workspace's task should stay hidden: its answer is waiting or on
   * its way, or was sent after the read the page shows. `fetchedAt` is when this
   * browser received that read, by this browser's clock, the same clock the
   * send is timed by; the server's own read time could be behind or ahead.
   * `untilRead` hides a sent answer's task until a later read, however long
   * that takes: for a page that goes on showing its last read while reads fail.
   */
  hides(workspace: string, id: string, fetchedAt: number | null, untilRead?: boolean): boolean;
  subscribe(listener: () => void): () => void;
  version(): number;
  /** Send or keep what the server has not confirmed when the page is leaving; the returned function stops. */
  attach(page: Window): () => void;
}

interface Entry {
  key: string;
  group: string | null;
  /** In its Undo window, waiting for its turn, or on its way. */
  stage: 'undo' | 'queued' | 'sending';
  timer?: ReturnType<typeof setTimeout>;
  start: (keepalive: boolean) => Promise<void>;
  onUndo: () => void;
  givenAt: number;
  keep: () => KeptAnswer | undefined;
}

/** Two workspaces can hold a task with the same id, so an id alone does not name an answer's task. */
const keyOf = (workspace: string, id: string) => JSON.stringify([workspace, id]);

export function createAnswerQueue(): AnswerQueue {
  /** Every answer the server has not confirmed or refused, in the order they were given. */
  const entries: Entry[] = [];
  const sentAt = new Map<string, number>();
  const listeners = new Set<() => void>();
  let version = 0;

  function emit() {
    version += 1;
    for (const listener of listeners) listener();
  }

  function remove(entry: Entry) {
    clearTimeout(entry.timer);
    entries.splice(entries.indexOf(entry), 1);
  }

  /** Starts the next answer whose turn has come, once none is on its way. */
  function next() {
    if (entries.some((entry) => entry.stage === 'sending')) return;
    void entries.find((entry) => entry.stage === 'queued')?.start(false);
  }

  function queue(entry: Entry) {
    clearTimeout(entry.timer);
    entry.stage = 'queued';
    next();
  }

  /** Starts an answer out of its turn, unless an earlier answer to its task is not confirmed yet. */
  function sendNow(entry: Entry) {
    if (entry.stage === 'sending') return;
    if (entries.find((other) => other.key === entry.key) !== entry) queue(entry);
    else void entry.start(true);
  }

  function schedule({
    workspace,
    id,
    send,
    group,
    onSent,
    onFailed,
    onUndo,
    delayMs = UNDO_WINDOW_MS,
    givenAt = Date.now(),
    keep,
  }: ScheduledAnswer) {
    const key = keyOf(workspace, id);
    const replaced = entries.find((entry) => entry.key === key && entry.stage === 'undo' && entry.givenAt <= givenAt);
    if (replaced) remove(replaced);
    const entry: Entry = {
      key,
      group: group ?? null,
      stage: 'undo',
      onUndo: onUndo ?? (() => {}),
      givenAt,
      keep: keep ?? (() => undefined),
      async start(keepalive) {
        clearTimeout(entry.timer);
        entry.stage = 'sending';
        try {
          await send({ workspace, keepalive });
        } catch (error) {
          remove(entry);
          next();
          emit();
          onFailed?.(error);
          return;
        }
        remove(entry);
        next();
        const at = Date.now();
        sentAt.set(key, at);
        // Pages are drawn again when the hiding ends. The time stays, for a page that hides until a later read.
        setTimeout(() => {
          if (sentAt.get(key) === at) emit();
        }, HIDE_AFTER_SEND_MS);
        emit();
        onSent?.();
      },
    };
    const later = entries.findIndex((other) => other.givenAt > givenAt);
    entries.splice(later === -1 ? entries.length : later, 0, entry);
    if (delayMs > 0) entry.timer = setTimeout(() => queue(entry), delayMs);
    else queue(entry);
    emit();
  }

  function undoGroup(group: string): number {
    const undone = entries.filter((entry) => entry.stage === 'undo' && entry.group === group);
    for (const entry of undone) {
      remove(entry);
      emit();
      entry.onUndo();
    }
    return undone.length;
  }

  function flush() {
    for (const entry of entries.filter((row) => row.stage === 'undo')) sendNow(entry);
  }

  function hides(workspace: string, id: string, fetchedAt: number | null, untilRead = false): boolean {
    const key = keyOf(workspace, id);
    if (entries.some((entry) => entry.key === key)) return true;
    const sent = sentAt.get(key);
    if (sent === undefined) return false;
    // A read received after the send shows what the server now holds.
    if (fetchedAt !== null && fetchedAt > sent) {
      sentAt.delete(key);
      return false;
    }
    if (!untilRead && Date.now() - sent > HIDE_AFTER_SEND_MS) return false;
    return fetchedAt !== null;
  }

  return {
    schedule,
    undoGroup,
    flush,
    hides,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    version: () => version,
    attach(page) {
      let kept: KeptAnswer[] = [];
      const leaving = () => {
        kept = entries.flatMap(({ keep }) => keep() ?? []);
        keepAnswers(kept);
        for (const entry of [...entries]) sendNow(entry);
      };
      // A page the browser held in memory goes on where it was, so nothing else sends its answers.
      const back = () => {
        forgetAnswers(kept);
        kept = [];
      };
      page.addEventListener('pagehide', leaving);
      page.addEventListener('pageshow', back);
      return () => {
        page.removeEventListener('pagehide', leaving);
        page.removeEventListener('pageshow', back);
      };
    },
  };
}
