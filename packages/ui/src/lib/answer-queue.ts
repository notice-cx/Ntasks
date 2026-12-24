/**
 * A person's answer to a decision is sent after an Undo window. An answer has
 * no inverse the API can run, so Undo cancels an answer not yet sent rather
 * than reversing one. Answers go one at a time; leaving the page sends what
 * is still waiting at once. Answers given in one action share a `group`,
 * which Undo cancels whole.
 *
 * An answer belongs to the workspace it was given in. It is sent there and
 * hides only that workspace's task, whichever workspace is open by then.
 */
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
  delayMs?: number;
}

export interface AnswerQueue {
  schedule(answer: ScheduledAnswer): void;
  undoGroup(group: string): number;
  /** Send every waiting answer now. */
  flush(keepalive?: boolean): void;
  /**
   * Whether a workspace's task should stay hidden: its answer is waiting or on
   * its way, or was sent after the read the page shows. `fetchedAt` is when this
   * browser received that read, by this browser's clock, the same clock the
   * send is timed by; the server's own read time could be behind or ahead.
   */
  hides(workspace: string, id: string, fetchedAt: number | null): boolean;
  subscribe(listener: () => void): () => void;
  version(): number;
  /** Send what is still waiting when the page is leaving; the returned function stops. */
  attach(page: Window): () => void;
}

interface Waiting {
  key: string;
  group: string | null;
  timer: ReturnType<typeof setTimeout>;
  run: (keepalive: boolean) => Promise<void>;
  onUndo: () => void;
}

/** Two workspaces can hold a task with the same id, so an id alone does not name an answer's task. */
const keyOf = (workspace: string, id: string) => JSON.stringify([workspace, id]);

export function createAnswerQueue(): AnswerQueue {
  const waiting = new Map<string, Waiting>();
  const inFlight = new Map<string, number>();
  const sentAt = new Map<string, number>();
  const listeners = new Set<() => void>();
  let version = 0;
  let tail: Promise<void> | null = null;

  function emit() {
    version += 1;
    for (const listener of listeners) listener();
  }

  function inTurn(work: () => Promise<void>): Promise<void> {
    const next = tail === null ? work() : tail.then(work);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    tail = settled;
    void settled.then(() => {
      if (tail === settled) tail = null;
    });
    return next;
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
  }: ScheduledAnswer) {
    const key = keyOf(workspace, id);
    const previous = waiting.get(key);
    if (previous) clearTimeout(previous.timer);
    const entry: Waiting = {
      key,
      group: group ?? null,
      timer: setTimeout(() => void run(false), delayMs),
      run,
      onUndo: onUndo ?? (() => {}),
    };
    async function run(keepalive: boolean) {
      if (waiting.get(key) !== entry) return;
      clearTimeout(entry.timer);
      waiting.delete(key);
      inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
      const settle = () => {
        const left = (inFlight.get(key) ?? 1) - 1;
        if (left === 0) inFlight.delete(key);
        else inFlight.set(key, left);
      };
      const call = () => send({ workspace, keepalive });
      try {
        await (keepalive ? call() : inTurn(call));
      } catch (error) {
        settle();
        emit();
        onFailed?.(error);
        return;
      }
      settle();
      const at = Date.now();
      sentAt.set(key, at);
      // Forgotten when the hiding ends, even for a task no list draws again.
      setTimeout(() => {
        if (sentAt.get(key) !== at) return;
        sentAt.delete(key);
        emit();
      }, HIDE_AFTER_SEND_MS);
      emit();
      onSent?.();
    }
    waiting.set(key, entry);
    emit();
  }

  function undo(entry: Waiting) {
    clearTimeout(entry.timer);
    waiting.delete(entry.key);
    emit();
    entry.onUndo();
  }

  function undoGroup(group: string): number {
    let cancelled = 0;
    for (const entry of [...waiting.values()]) {
      if (entry.group !== group) continue;
      undo(entry);
      cancelled += 1;
    }
    return cancelled;
  }

  function flush(keepalive = false) {
    for (const entry of [...waiting.values()]) void entry.run(keepalive);
  }

  function hides(workspace: string, id: string, fetchedAt: number | null): boolean {
    const key = keyOf(workspace, id);
    if (waiting.has(key) || inFlight.has(key)) return true;
    const sent = sentAt.get(key);
    if (sent === undefined) return false;
    // A read received after the send shows what the server now holds, and a
    // send long past stops hiding even if no read followed it.
    if ((fetchedAt !== null && fetchedAt > sent) || Date.now() - sent > HIDE_AFTER_SEND_MS) {
      sentAt.delete(key);
      return false;
    }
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
      const leaving = () => flush(true);
      page.addEventListener('pagehide', leaving);
      return () => page.removeEventListener('pagehide', leaving);
    },
  };
}
