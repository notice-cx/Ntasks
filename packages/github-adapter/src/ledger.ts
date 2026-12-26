/**
 * The ledger: what GitHub cannot hold for a task, kept by the adapter in one
 * JSON file. Each write runs as a transaction on a copy of the ledger and
 * replaces the file by renaming a complete new one over it, so a change and
 * its history event are kept together or not at all. A write that GitHub made
 * part of is kept beside them until it is finished (journal.ts). One adapter
 * process owns a ledger file.
 */
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { Access, SenderKind } from './config.ts';
import type { Issue } from './github.ts';

export type LinkType = 'blocks' | 'related' | 'discovered-from' | 'duplicates' | 'supersedes' | 'merges-after';

export interface TaskRecord {
  readonly id: string;
  readonly projectId: string;
  readonly number: number;
  version: number;
  title: string;
  description: string;
  acceptance: string;
  notes: string;
  design: string;
  type: string;
  status: string;
  priority: number;
  labels: string[];
  parent: string | null;
  deferUntil: string | null;
  assignee: string | null;
  /**
   * The claim in effect: the task's version when its holder took it, which no
   * earlier claim had (protocol.md STATE-26). Null while nobody holds it, and
   * absent from a ledger written before assignments were kept.
   */
  assignment?: number | null;
  assigneeModel: string | null;
  for: string | null;
  work: Record<string, string>;
  lastActivityAt: string | null;
  metadata: Record<string, unknown>;
  readonly createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  closedAt: string | null;
  closedBy: string | null;
  /** True while the task is an epic the adapter closed on its own (protocol.md STATE-22); absent on any other. */
  closedOnItsOwn?: boolean;
  closeReason: string | null;
  closeLink: string | null;
  closeCommit: string | null;
  closePullRequest: string | null;
  resolution: string | null;
  duplicateOf: string | null;
  filedBy: string;
}

export interface LinkRecord {
  readonly from: string;
  readonly to: string;
  readonly type: LinkType;
}

export interface HistoryRecord {
  readonly revision: number;
  readonly task: string;
  readonly at: string;
  readonly actor: string;
  readonly model: string | null;
  readonly actions: readonly string[];
  readonly fields: Readonly<Record<string, { readonly old: unknown; readonly new: unknown }>>;
}

/** A comment the adapter posted to GitHub, with the sender it was posted for. */
export interface CommentRecord {
  readonly githubId: number;
  readonly task: string;
  readonly author: string;
  readonly text: string;
  readonly createdAt: string;
}

/** A write's first answer, kept under its idempotency key. */
export interface RetryRecord {
  readonly request: string;
  readonly answer: unknown;
  /** The version each task the write changed had after it. */
  readonly tasks: Readonly<Record<string, number>>;
  readonly at: string;
}

/** One change a write asked GitHub for. */
export interface GitHubChange {
  /** The SHA-256 of what it asked. */
  readonly request: string;
  /** Saved before creating an issue or comment. Older writes have no marker. */
  readonly marker?: string;
  /** What GitHub answered, for an issue or a comment it made; absent until it answered, when it may have made the change. */
  answer?: { readonly number?: number; readonly id?: number; readonly created_at?: string };
}

/** A write that GitHub made part of, or may have, and that no task in the ledger shows yet. */
export interface UnfinishedWrite {
  readonly tool: string;
  readonly sender: {
    readonly id: string;
    readonly kind: SenderKind;
    readonly actor: string;
    readonly projects: Readonly<Record<string, Access>>;
  };
  readonly args: Readonly<Record<string, unknown>>;
  /** What a retry of it must match, as a retry record keeps it. */
  readonly request: string;
  /** The issues it read from GitHub, by `owner/name#number`, as they were before it changed them. */
  readonly issues: Record<string, Issue>;
  readonly changes: GitHubChange[];
  /** GitHub or a rule refused the rest, so it is finished only when its sender sends it again. */
  refused?: boolean;
}

export interface LedgerData {
  revision: number;
  tasks: Record<string, TaskRecord>;
  links: LinkRecord[];
  history: HistoryRecord[];
  comments: Record<string, CommentRecord>;
  retries: Record<string, RetryRecord>;
  /** The writes to finish, by the key their retry record will have. */
  unfinished: Record<string, UnfinishedWrite>;
}

const empty = (): LedgerData => ({
  revision: 0,
  tasks: {},
  links: [],
  history: [],
  comments: {},
  retries: {},
  unfinished: {},
});

/** The ledger's file could not be written, such as on a full disk. */
export class LedgerUnsaved extends Error {}

export class Ledger {
  private readonly path: string | null;
  data: LedgerData;

  constructor(path: string | null) {
    this.path = path;
    const kept = path !== null && existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as LedgerData) : {};
    this.data = { ...empty(), ...kept };
  }

  /**
   * Runs `change` on a copy of the ledger and keeps the copy only when it
   * returns and the file is written; a throw leaves the ledger as it was.
   */
  async transaction<T>(change: (draft: LedgerData) => Promise<T> | T): Promise<T> {
    const draft = structuredClone(this.data);
    const result = await change(draft);
    this.save(draft);
    this.data = draft;
    return result;
  }

  /** Keeps a write to finish, beside the tasks as they are. It stays in memory when the file cannot be written. */
  keep(slot: string, write: UnfinishedWrite): void {
    this.data.unfinished[slot] = write;
    this.save(this.data);
  }

  /** Drops a write GitHub made nothing of. A file that cannot be written still names it, and GitHub is read again. */
  forget(slot: string): void {
    if (this.data.unfinished[slot] === undefined) return;
    delete this.data.unfinished[slot];
    try {
      this.save(this.data);
    } catch {
      // The next save drops it from the file.
    }
  }

  private save(data: LedgerData): void {
    if (this.path === null) return;
    const temporary = `${this.path}.${process.pid}.tmp`;
    try {
      writeFileSync(temporary, JSON.stringify(data));
      renameSync(temporary, this.path);
    } catch (error) {
      throw new LedgerUnsaved(`the ledger could not be saved: ${String(error)}`);
    }
  }
}
