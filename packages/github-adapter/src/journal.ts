/**
 * The GitHub changes of one write. Before each one the write saves in the
 * ledger what it is about to ask, so a write that stops partway, because
 * GitHub did not answer, the ledger could not be saved or the process ended,
 * is finished later without asking GitHub twice for an issue or a comment.
 * Where no answer was kept, GitHub is read to see whether it made the change.
 */
import { createHash, randomUUID } from 'node:crypto';
import { GitHubError, labelName, type GitHub, type Issue } from './github.ts';
import { LedgerUnsaved, type GitHubChange, type Ledger, type UnfinishedWrite } from './ledger.ts';

/** A label, title or timestamp can change or belong to a different write. */
function marked<T extends { body: string | null }>(rows: T[], marker: string): T | undefined {
  const matches = rows.filter((row) => row.body?.includes(marker));
  if (matches.length > 1)
    throw new Error('Multiple GitHub entries carry this write marker. Check them before retrying.');
  return matches[0];
}

const withMarker = (body: string, marker: string) => (body ? `${body}\n\n${marker}` : marker);

/** A write taken up again whose first change GitHub never made: nothing of it is left to finish. */
export class NothingMade extends Error {}

/** Whether what stopped a write may pass, so that it can be finished later: GitHub did not answer, or the ledger was not saved. */
export function mayPass(error: unknown): boolean {
  return error instanceof LedgerUnsaved || (error instanceof GitHubError && error.temporary);
}

/** Text as GitHub gives it back: it may trim it and write its line ends another way. */
const text = (value: string | null | undefined): string => (value ?? '').replaceAll('\r\n', '\n').trim();
const sameLabels = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((label) => b.includes(label));

type IssueChange = Parameters<GitHub['updateIssue']>[2];
type Answer = NonNullable<GitHubChange['answer']>;

export class Journal {
  private readonly github: GitHub;
  private readonly ledger: Ledger;
  private readonly slot: string;
  private readonly write: UnfinishedWrite;
  /** Whether the adapter finishes the write by itself, rather than its sender sending it. */
  private readonly finishing: boolean;
  private readonly used = new Set<GitHubChange>();
  /** The change being asked for, and whether the request went out. */
  private asking: { readonly change: GitHubChange; sent: boolean } | null = null;

  constructor(github: GitHub, ledger: Ledger, slot: string, write: UnfinishedWrite, finishing: boolean) {
    this.github = github;
    this.ledger = ledger;
    this.slot = slot;
    this.write = write;
    this.finishing = finishing;
  }

  /** An issue as it was when this write first read it, before the write changed it. */
  async getIssue(repository: string, number: number): Promise<Issue | null> {
    const key = `${repository}#${number}`;
    const issue = this.write.issues[key] ?? (await this.github.getIssue(repository, number));
    if (issue !== null) this.write.issues[key] = issue;
    return issue;
  }

  /** Files an issue; `taken` says whether an issue is already a task's, and so not the one this write filed. */
  async createIssue(
    repository: string,
    issue: { readonly title: string; readonly body: string; readonly labels: readonly string[] },
    taken: (number: number) => boolean,
  ): Promise<{ readonly number: number }> {
    const { number } = await this.make(
      { repository, issue },
      async (marker) => ({
        number: (await this.github.createIssue(repository, { ...issue, body: withMarker(issue.body, marker) })).number,
      }),
      async (marker) => {
        const found = marked(await this.github.listIssues(repository), marker);
        if (found && taken(found.number)) throw new Error('The recovered issue already belongs to a task.');
        return found === undefined ? null : { number: found.number };
      },
    );
    return { number: number! };
  }

  /** Changes an issue. Asked again each time, since the same change made twice leaves the issue as one does. */
  async updateIssue(repository: string, number: number, change: IssueChange): Promise<void> {
    await this.make(
      { repository, number, change },
      async () => {
        await this.github.updateIssue(repository, number, change);
        return {};
      },
      async () => {
        const issue = await this.github.getIssue(repository, number);
        const made =
          issue !== null &&
          (change.title === undefined || text(issue.title) === text(change.title)) &&
          (change.body === undefined || text(issue.body) === text(change.body)) &&
          (change.state === undefined || issue.state === change.state) &&
          (change.labels === undefined || sameLabels(issue.labels.map(labelName), change.labels));
        return made ? {} : null;
      },
      true,
    );
  }

  /** Posts a comment; its id and the time GitHub gave it. */
  async createComment(
    repository: string,
    number: number,
    body: string,
  ): Promise<{ readonly id: number; readonly created_at: string }> {
    const { id, created_at } = await this.make(
      { repository, number, body },
      async (marker) => {
        const posted = await this.github.createComment(repository, number, withMarker(body, marker));
        return { id: posted.id, created_at: posted.created_at };
      },
      async (marker) => {
        const found = marked(await this.github.listComments(repository, number), marker);
        if (found && this.ledger.data.comments[String(found.id)] !== undefined)
          throw new Error('The recovered comment already belongs to a task.');
        return found === undefined ? null : { id: found.id, created_at: found.created_at };
      },
    );
    return { id: id!, created_at: created_at! };
  }

  /**
   * Makes one change unless an earlier attempt of the write made it. `find`
   * reads GitHub for a change whose answer never came,
   * and `again` says that making the change twice is harmless.
   */
  private async make(
    asked: unknown,
    ask: (marker: string) => Promise<Answer>,
    find: (marker: string) => Promise<Answer | null>,
    again = false,
  ): Promise<Answer> {
    const request = createHash('sha256').update(JSON.stringify(asked)).digest('hex');
    const { changes } = this.write;
    let change = changes.find((each) => each.request === request && !this.used.has(each));
    if (change !== undefined && change.answer === undefined && (this.finishing || !again)) {
      if (!again && !change.marker) throw new Error('This older write has no marker. Check GitHub before resuming it.');
      change.answer = (await find(change.marker ?? '')) ?? undefined;
    }
    if (change?.answer !== undefined && !again) {
      this.used.add(change);
      return change.answer;
    }
    if (this.finishing && changes.every((each) => each.answer === undefined)) throw new NothingMade();
    if (change === undefined)
      changes.push((change = again ? { request } : { request, marker: `<!-- ntasks-write:${randomUUID()} -->` }));
    this.used.add(change);
    this.asking = { change, sent: false };
    this.ledger.keep(this.slot, this.write);
    this.asking.sent = true;
    change.answer = await ask(change.marker ?? '');
    this.asking = null;
    return change.answer;
  }

  /**
   * After the write threw `error`: forgets it when GitHub made nothing of it,
   * and otherwise keeps it to finish. One that GitHub or a rule refused is
   * finished only when its sender sends it again.
   */
  stop(error: unknown): void {
    const { changes } = this.write;
    const { asking } = this;
    if (asking !== null && asking.change.answer === undefined) {
      const refused = error instanceof GitHubError && error.status >= 300 && error.status < 500;
      if (!asking.sent || refused) changes.splice(changes.indexOf(asking.change), 1);
    }
    if (error instanceof NothingMade || changes.length === 0) this.ledger.forget(this.slot);
    else {
      this.write.refused = !mayPass(error);
      try {
        this.ledger.keep(this.slot, this.write);
      } catch {
        // Kept in memory; the file still names the change that was asked for last, which GitHub is then read for.
      }
    }
  }
}
