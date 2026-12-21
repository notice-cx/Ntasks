/**
 * A person's request that a task's holder pause its work, and the holder's
 * reply. Ntasks keeps the request on the task while that holder's assignment
 * lasts; it never stops a process, frees the claim or grants anything. The
 * Worker writes these records and comments, and the web app's fixture writes
 * the same, so both show one record.
 */
import type { JsonObject } from './task.ts';

/** The task metadata key a pause request is kept under. Only Ntasks writes it. */
export const PAUSE_METADATA = 'ntasks_pause';

/** Where a pause request stands: no reply yet, the holder reported that work paused, or it cannot pause. */
export const PAUSE_STATES = ['requested', 'paused', 'cannot_pause'] as const;
export type PauseState = (typeof PAUSE_STATES)[number];

/** The replies a holder can give. */
export type PauseAnswer = Exclude<PauseState, 'requested'>;

/** The holder's reply to a pause request. */
export interface PauseReply {
  readonly state: PauseAnswer;
  /** Who replied: the holder. */
  readonly by: string;
  /** The session the reply came through, as the holder's work names it; null when none is named. */
  readonly session: string | null;
  readonly at: string;
  /** The rest of the reply comment, cut to PAUSE_NOTE_MOST characters. */
  readonly note: string;
}

/** A pause request, as a task's metadata keeps it. */
export interface PauseRequest {
  /** Names this request in the holder's reply, so a reply to an earlier request answers nothing. */
  readonly code: string;
  /** The person who asked, and when. */
  readonly by: string;
  readonly at: string;
  /** The holder asked, and the assignment asked of: the task's version when that holder took it, null on a
   * hold whose claim history predates assignments. */
  readonly holder: string;
  readonly assignment: number | null;
  /** The holder's latest reply; null while there is none. */
  readonly reply: PauseReply | null;
}

/** The most characters of a reply's note a request keeps. */
export const PAUSE_NOTE_MOST = 500;

/** A pause request's code: five lowercase letters and digits. */
export const PAUSE_CODE = /^[0-9a-z]{5}$/u;

const text = (value: unknown): value is string => typeof value === 'string' && value !== '';

/** The reply a metadata value records, or null when it records none. */
function replyOf(value: unknown): PauseReply | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const reply = value as Record<string, unknown>;
  if ((reply.state !== 'paused' && reply.state !== 'cannot_pause') || !text(reply.by) || !text(reply.at)) return null;
  return {
    state: reply.state,
    by: reply.by,
    session: text(reply.session) ? reply.session : null,
    at: reply.at,
    note: typeof reply.note === 'string' ? reply.note : '',
  };
}

/**
 * The pause request a task holds for its current assignment, or null: none,
 * or one asked of a hold that has ended. Ntasks drops a request when its hold
 * ends; this check keeps an older record from reading as current.
 */
export function pauseRequestOf(task: {
  readonly metadata: JsonObject;
  readonly status: string;
  readonly assignee: string | null;
  readonly assignment: number | null;
}): PauseRequest | null {
  const stored = task.metadata[PAUSE_METADATA];
  if (typeof stored !== 'object' || stored === null || Array.isArray(stored)) return null;
  const value = stored as JsonObject;
  const { code, by, at, holder, assignment } = value;
  if (
    typeof code !== 'string' ||
    !PAUSE_CODE.test(code) ||
    !text(by) ||
    !text(at) ||
    !text(holder) ||
    (typeof assignment !== 'number' && assignment !== null) ||
    task.status === 'closed' ||
    holder !== task.assignee ||
    assignment !== task.assignment
  )
    return null;
  return { code, by, at, holder, assignment, reply: replyOf(value.reply) };
}

/** Where a request stands. */
export function pauseStateOf(request: PauseRequest): PauseState {
  return request.reply?.state ?? 'requested';
}

/** The two ways a reply comment starts, for a request's code. */
export function pauseReplies(code: string): Readonly<Record<PauseAnswer, string>> {
  return { paused: `Paused ${code}`, cannot_pause: `Cannot pause ${code}` };
}

/**
 * What a comment answers a request with `code`: its first line starts with
 * `Paused <code>` or `Cannot pause <code>`, in any case, or it answers
 * nothing. A comment that names another code, or none, is an ordinary
 * comment, so a generic reply or one to an earlier request confirms nothing.
 */
export function pauseAnswerOf(comment: string, code: string): { state: PauseAnswer; note: string } | null {
  const match = /^\s*(paused|cannot pause|can't pause|can’t pause)\s+([0-9a-z]{5})(?![0-9a-z])[\s.,:;!-]*/iu.exec(
    comment,
  );
  if (match === null || match[2]!.toLowerCase() !== code) return null;
  const note = comment.slice(match[0].length).trim();
  return {
    state: match[1]!.toLowerCase() === 'paused' ? 'paused' : 'cannot_pause',
    note: note.length <= PAUSE_NOTE_MOST ? note : `${note.slice(0, PAUSE_NOTE_MOST - 1)}…`,
  };
}

/** The comment a person's pause request leaves: who asked whom, and how to reply. */
export function pauseRequestComment(taskId: string, person: string, holder: string, code: string): string {
  const replies = pauseReplies(code);
  return [
    `${person} asked ${holder} to pause ${taskId}: pause request ${code}.`,
    '',
    `${holder}: stop at a safe point, then reply with a comment that starts "${replies.paused}". ` +
      `If the work cannot pause, start it with "${replies.cannot_pause}" and say why. ` +
      'The task stays yours until someone frees it. Ntasks cannot stop a running agent; the app running it can.',
  ].join('\n');
}

/** The comment a person's withdrawal of a pause request leaves. */
export function pauseWithdrawnComment(taskId: string, person: string, holder: string, code: string): string {
  return `${person} withdrew pause request ${code} on ${taskId}. ${holder} may continue the work.`;
}
