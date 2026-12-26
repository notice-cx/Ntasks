/**
 * What an answer to an approval that gates a pull request does on GitHub, as
 * the workspace's GitHub App (access/github-app.ts). A person's own approval
 * turns on the pull request's auto-merge, or merges it when GitHub can merge
 * it already; a relayed approval, a decline, the person's report that they
 * did it themselves and a dispute turn on nothing. Each of them is posted on
 * the pull request as one comment that names the answer, the person and the
 * approval, so an agent watching the pull request learns of it. What GitHub
 * did, or why it did not, is recorded on the approval as a comment by
 * service:GitHub. The task store runs this right after the answer lands, and
 * again on its alarm while GitHub has not answered (store/index.ts); an
 * approval that gates no pull request asks nothing of GitHub.
 */
import type { Actor, ApprovalAnswer, Task, TaskEngine } from '@ntasks/domain';
import { signInSecrets, storedOrigin } from './access/config.ts';
import {
  appToken,
  commentedOnPullRequest,
  commentOnPullRequest,
  installationToken,
  RETRY,
  turnOnAutoMerge,
  UNCONFIRMED,
  type AutoMerge,
  type GitHubRefusal,
} from './access/github-api.ts';
import { githubAppOf, installationOn, permissionLinks } from './access/github-app.ts';
import { githubPullOf } from './delivery.ts';
import type { UntoldAnswer } from './store/untold.ts';

/** Who records on the approval what GitHub did. */
const RECORDER: Actor = Object.freeze({ name: 'service:GitHub' });

/** The most requests one attempt makes to GitHub: a token, reading the pull request, its auto-merge, looking for the comment and posting it. */
export const TELL_REQUESTS = 5;

/** How long after an answer Ntasks keeps trying to tell GitHub. The attempt after that records what it came to. */
const TELL_FOR_MS = 86_400_000;
const expired = (answer: UntoldAnswer) => Date.now() >= Date.parse(answer.at) + TELL_FOR_MS;

/** Whether an answer turns on its pull request's auto-merge: only a person's own approval, which no dispute withdraws. */
export function turnsOnAutoMerge(answer: ApprovalAnswer): boolean {
  return answer.answer === 'approved' && answer.relayedBy === null;
}

/**
 * Text as plain words in a GitHub comment: Markdown's punctuation escaped, so
 * a title cannot add a link, an image or a heading, and each @ followed by a
 * zero-width space, since an @ starts a mention that notifies that account.
 */
function plain(text: string): string {
  return text.replace(/[\\`*_{}[\]()<>#+!|~]/gu, '\\$&').replaceAll('@', '@\u200b');
}

const isRefusal = (value: unknown): value is GitHubRefusal =>
  value !== null && typeof value === 'object' && 'refused' in value;

/**
 * The comment posted on the pull request: the answer, who gave it, the approval, and what became of auto-merge. Its
 * link names the workspace, since a reader's other workspace can hold a task with the same id
 * (`packages/ui/src/lib/task-path.ts`).
 */
export function pullRequestComment(
  gate: Pick<Task, 'id' | 'title'>,
  answer: ApprovalAnswer,
  merge: AutoMerge | null,
  origin: string | null,
  workspaceId: string,
): string {
  const page = `${origin}/tasks/${gate.id}?workspace=${encodeURIComponent(workspaceId)}`;
  const approval = `${origin === null ? gate.id : `[${gate.id}](${page})`}, ${plain(gate.title)}`;
  const relayed = answer.relayedBy === null ? '' : `, relayed by ${plain(answer.relayedBy)}`;
  const by = `${plain(answer.by)}${relayed}`;
  switch (answer.answer) {
    case 'approved':
      return `**Approved** in Ntasks by ${by}: ${approval}.\n\n${mergeSentence(merge)}`;
    case 'performed':
      return `**Done by ${plain(answer.by)} themselves**, recorded in Ntasks${relayed}: ${approval}.\n\nNo agent does the action it asked for.`;
    case 'declined':
      return `**Declined** in Ntasks by ${by}: ${approval}.\n\nThe action it asked for must not happen.`;
    case 'withdrawn':
      return `**Approval withdrawn** in Ntasks by ${by}: ${approval}.\n\nThe approval an agent relayed no longer stands, and the action waits for a new approval.`;
  }
}

/** What became of auto-merge, for the pull request's readers. */
function mergeSentence(merge: AutoMerge | null): string {
  if (merge === null)
    return 'Ntasks turns on auto-merge only for an approval a person gives in Ntasks, not for one an agent relays.';
  if (merge === RETRY)
    return 'Ntasks could not read the pull request from GitHub and asked for no change: check this pull request.';
  if (merge === UNCONFIRMED)
    return 'Ntasks could not confirm a merge or auto-merge. Check this pull request before merging.';
  if (isRefusal(merge)) return `Auto-merge is off: GitHub refused it (${merge.refused}).`;
  switch (merge) {
    case 'on':
      return 'Ntasks turned on auto-merge for this pull request.';
    case 'merged':
      return 'Ntasks merged this pull request, which GitHub could merge already.';
    case 'already':
      return 'Auto-merge is on for this pull request.';
    case 'merged-before':
      return 'This pull request has merged.';
    case 'closed':
      return 'This pull request is closed, so auto-merge is off.';
  }
}

/** What became of auto-merge, as the approval's history records it. */
function mergeRecord(named: string, merge: AutoMerge): string {
  if (merge === RETRY)
    return `Ntasks could not read ${named} from GitHub and asked for no change: check the pull request on GitHub.`;
  if (merge === UNCONFIRMED)
    return `Ntasks could not confirm a merge or auto-merge for ${named}. Check the pull request on GitHub.`;
  if (isRefusal(merge))
    return merge.forbidden
      ? `GitHub refused to turn on auto-merge for ${named}, because the app lacks permission: ${merge.refused}.`
      : `GitHub refused to turn on auto-merge for ${named}: ${merge.refused}.`;
  switch (merge) {
    case 'on':
      return `Turned on auto-merge for ${named}.`;
    case 'merged':
      return `Merged ${named}, which GitHub could merge already.`;
    case 'already':
      return `Auto-merge is on for ${named}.`;
    case 'merged-before':
      return `${named} has merged.`;
    case 'closed':
      return `${named} is closed, so auto-merge was not turned on.`;
  }
}

/** Whether the comment was posted, as the approval's history records it. */
function commentRecord(named: string, posted: true | GitHubRefusal | typeof UNCONFIRMED): string {
  if (posted === true) return `Posted this answer on ${named}.`;
  if (posted === UNCONFIRMED)
    return `GitHub did not confirm the comment with this answer on ${named}: check the pull request on GitHub.`;
  return posted.forbidden
    ? `GitHub refused to post this answer on ${named}, because the app lacks permission: ${posted.refused}.`
    : `GitHub refused to post this answer on ${named}: ${posted.refused}.`;
}

/** Keeps what an attempt came to so far, so that the next one takes up from there. */
type Keep = (progress: Partial<UntoldAnswer>) => void;

/**
 * Asks GitHub for what the answer does there; answers the lines the
 * approval's history records, or null while GitHub has not answered.
 * A retry can confirm a merge or post the answer, but cannot tell whether
 * the head changed or a maintainer cancelled auto-merge in the meantime.
 */
async function onGitHub(
  env: Env,
  workspaceId: string,
  gate: Task,
  answer: UntoldAnswer,
  keep: Keep,
  retry: boolean,
): Promise<string[] | null> {
  // gatedPullRequest names only a pull request on GitHub.
  const pull = githubPullOf(answer.pullRequest)!;
  const named = `${pull.repository}#${pull.number}`;
  // A correction of the approval's history can withdraw it before GitHub answers.
  if (turnsOnAutoMerge(answer) && gate.close?.resolution !== 'done')
    return [`Posted nothing on ${named}: this approval no longer stands.`];
  const secrets = signInSecrets(env);
  const app = secrets === null ? null : await githubAppOf(env.DB, secrets.secret, workspaceId);
  if (secrets === null || app === null)
    return [
      `Posted nothing on ${named}: this workspace has no GitHub App. An owner connects one in Settings, under GitHub.`,
    ];
  const account = pull.repository.slice(0, pull.repository.indexOf('/'));
  const installation = await installationOn(env.DB, workspaceId, account);
  if (installation === null)
    return [`Posted nothing on ${named}: the workspace's GitHub App is not installed on ${account}.`];
  const jwt = await appToken(app.appId, app.privateKey);
  const token = jwt === null ? null : await installationToken(jwt, installation.installationId);
  if (token === null)
    return jwt === null
      ? [`Posted nothing on ${named}: GitHub gave the app no token for its installation on ${account}.`]
      : null;
  let merge = answer.merge ?? null;
  if (merge === null && turnsOnAutoMerge(answer)) {
    merge = await turnOnAutoMerge(token, pull.repository, pull.number, () => !retry && !expired(answer));
    if (merge === RETRY || (merge === UNCONFIRMED && !retry)) return null;
    keep({ merge });
  }
  const origin = secrets.app?.origin ?? (await storedOrigin(env.DB));
  const comment = pullRequestComment(gate, answer, merge, origin, workspaceId);
  const before =
    answer.commenting !== undefined &&
    (await commentedOnPullRequest(token, pull.repository, pull.number, app.appId, answer.commenting, answer.at));
  let posted: true | GitHubRefusal | typeof UNCONFIRMED;
  if (before === false) {
    if (expired(answer)) return null;
    // It names the answer, the person and the approval; what follows it can change between attempts.
    keep({ commenting: comment.split('\n\n', 1)[0]! });
    posted = await commentOnPullRequest(token, pull.repository, pull.number, comment);
  } else posted = before === RETRY ? UNCONFIRMED : true;
  if (posted === UNCONFIRMED) return null;
  const lines = [...(merge === null ? [] : [mergeRecord(named, merge)]), commentRecord(named, posted)];
  if ([merge, posted].some((result) => isRefusal(result) && result.forbidden)) {
    const links = permissionLinks(app.slug, installation);
    lines.push(
      `To give the app that permission, set Contents and Pull requests to Read and write at ${links.appPermissions}, then accept the new permissions at ${links.installation}.`,
    );
  }
  return lines;
}

/** Comment delivery can time out after GitHub already confirmed the merge. */
function expiredHistory(answer: UntoldAnswer): string[] {
  const pull = githubPullOf(answer.pullRequest)!;
  const named = `${pull.repository}#${pull.number}`;
  const lines = answer.merge === undefined ? [] : [mergeRecord(named, answer.merge)];
  if (answer.commenting) lines.push(commentRecord(named, UNCONFIRMED));
  lines.push(`Ntasks stopped trying to reach GitHub after one day. Check the result on ${answer.pullRequest}.`);
  return lines;
}

/** The approval as it is now, wherever it moved since it was answered; null when it is gone. */
async function gateOf(engine: TaskEngine, { areaId, gateId }: UntoldAnswer): Promise<Task | null> {
  const gate = await engine.getTask(areaId, gateId);
  if (gate !== null) return gate;
  const [moved] = await engine.formerIds([gateId]);
  return moved === undefined ? null : engine.getTask(moved.areaId, moved.taskId);
}

/**
 * Posts a landed answer to an approval that gates a pull request on GitHub,
 * turning on its auto-merge for a person's own approval, and records what
 * GitHub did on the approval. False when GitHub has not answered yet, so the
 * caller tries again later; the first time, the approval says so. It never
 * throws: the answer stands whatever GitHub does.
 */
export async function tellGitHub(
  env: Env,
  workspaceId: string,
  engine: TaskEngine,
  answer: UntoldAnswer,
  keep: Keep,
  retry: boolean,
): Promise<boolean> {
  try {
    const gate = await gateOf(engine, answer);
    if (gate === null) return true;
    const lines = expired(answer)
      ? expiredHistory(answer)
      : await onGitHub(env, workspaceId, gate, answer, keep, retry);
    if (lines === null && (answer.tries ?? 0) > 0) return false;
    const text =
      lines?.join('\n') ??
      `GitHub has not confirmed this answer on ${answer.pullRequest} yet. Ntasks tries again for up to a day.`;
    await engine.addComment(gate.areaId, gate.id, text, RECORDER);
    return lines !== null;
  } catch (error) {
    console.error('what GitHub did with an approval answer was not recorded', error);
    // Expiry stops GitHub calls. The local history still needs to be written.
    return false;
  }
}
