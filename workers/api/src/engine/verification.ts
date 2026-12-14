import { criteriaOf, nextCheck, TaskRefused, verifiedChecklist, type Task, type Verification } from '@ntasks/domain';
import { pullRequestUrl } from '../delivery.ts';
import type { CheckedWrite } from './validate.ts';

// Public metadata inputs accept only a fixed set of source fields. Keep this namespace server-owned.
export const VERIFICATION = 'ntasks_verification';

export function verificationOf(task: Task): Verification | undefined {
  return task.metadata[VERIFICATION] as Verification | undefined;
}

export function revision(commit?: string): string | null {
  return commit && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/iu.test(commit) ? commit.toLowerCase() : null;
}

/** All task writes, including a relayed acceptance or a merge, come through here. */
export function guardVerification(task: Task, write: CheckedWrite): Verification | undefined {
  const plan = verificationOf(task);
  if (!plan) return;
  const { close, set } = write;
  const finishing = close?.resolution === 'done';
  const reject = (message: string): never => {
    throw new TaskRefused('invalid', message);
  };
  if (set.type && set.type !== task.type) reject('Remove independent checks before changing the task type.');
  if (
    set.acceptance !== undefined &&
    set.acceptance !== task.acceptance &&
    !(finishing && set.acceptance === verifiedChecklist(task.acceptance))
  ) {
    const prior = criteriaOf(task.acceptance);
    const next = criteriaOf(set.acceptance);
    if (
      plan.required.some(
        (n) => next[n - 1]?.text !== prior[n - 1]?.text || next[n - 1]?.ticked !== prior[n - 1]?.ticked,
      )
    )
      reject('An owner must change the required checks before editing, moving or ticking a protected item.');
  }
  if (finishing) {
    if (close.acceptance && !close.acceptance.relayed) return;
    const missing = nextCheck(plan, criteriaOf(task.acceptance));
    if (missing) reject(missing);
    if (close.commit?.toLowerCase() !== plan.commit || close.pullRequest !== plan.pr)
      reject(
        'Close with the exact commit and pull request checked by the service. Record changed work before checking it again.',
      );
  }
  // Clearing a claim does not change the work. Recording a different target invalidates the old results.
  const commit = set.work?.commit === undefined ? plan.commit : revision(set.work.commit);
  const pr = set.work?.pr === undefined ? plan.pr : pullRequestUrl(set.work.pr);
  if (write.reopen || pr !== plan.pr || commit !== plan.commit) {
    return {
      ...plan,
      id: crypto.randomUUID(),
      commit,
      pr,
      results: write.reopen || pr !== plan.pr ? [] : plan.results.filter((r) => r.commit !== commit),
    };
  }
}
