import {
  criteriaOf,
  nextCheck,
  TASK_LIMITS,
  type Task,
  type TaskContinuation,
  RULE_CATALOG,
  type WorkSignals,
  type TaskTestResult,
  type TaskWork,
  type CheckResult,
} from '@ntasks/domain';
import { githubPullOf, pullRequestUrl } from './delivery.ts';
import { verificationOf } from './engine/verification.ts';
import type { Reader } from './lookup.ts';
import { answerOf } from './views.ts';

function previousWork(history: WorkSignals['history'], task: Task) {
  // On release the work field is cleared. Look behind that specific assignment boundary.
  const end = history.findIndex(
    (e) =>
      e.kind === 'closed' ||
      (e.changes.assignee === null && e.changes.work && Object.keys(e.changes.work).length === 0) ||
      (typeof e.changes.assignee === 'string' && e.changes.assignee !== task.assignee),
  );
  if (end === -1) return;
  const event = history.slice(end).find((e) => {
    const work = e.changes.work as TaskWork | undefined;
    return work && (work.commit || work.next || work.pr || work.branch);
  });
  if (!event) return;
  const { commit, pr, branch, next } = event.changes.work as TaskWork;
  const work = {
    ...(commit ? { commit } : {}),
    ...(pr ? { pr } : {}),
    ...(branch ? { branch } : {}),
    ...(next ? { next } : {}),
  };
  const prior = history.slice(end);
  const boundary = prior.findIndex((e, i) => i > 0 && (e.kind === 'closed' || typeof e.changes.assignee === 'string'));
  const run = prior.slice(0, boundary < 0 ? undefined : boundary + 1).find((e) => e.changes.test);
  const test = run?.changes.test as TaskTestResult | undefined;
  const reported =
    test && run
      ? { by: run.actor, command: test.command, result: test.result, ...(test.commit ? { commit: test.commit } : {}) }
      : undefined;
  return {
    holder: typeof event.changes.assignee === 'string' ? event.changes.assignee : event.actor,
    work,
    at: event.at,
    ...(reported ? { reported } : {}),
  };
}

function prevention(history: WorkSignals['history'], task: Task): TaskContinuation['prevention'] {
  const failures = new Map<string, string[]>();
  const reopened: string[] = [];
  const current = verificationOf(task);
  for (const event of history) {
    if (event.kind === 'reopened') reopened.push('Reopened at ' + event.at + ' (version ' + event.version + ')');
    const run = event.changes.test as TaskTestResult | undefined;
    const prior = event.changes.check as CheckResult | undefined;
    const checks = prior && current && current.definition === event.changes.definition ? [prior] : [];
    for (const test of [...checks, ...(run ? [run] : [])]) {
      if (test.result !== 'failed' || !test.commit) continue;
      const label = 'command' in test ? 'reported test “' + test.command + '”' : 'independent check ' + test.number;
      const seen = failures.get(label) ?? [];
      const commit = test.commit.toLowerCase();
      // A retry can name the same commit by a shorter prefix. Cite the longest available spelling.
      const index = seen.findIndex((other) => other.startsWith(commit) || commit.startsWith(other));
      if (index < 0) seen.push(commit);
      else if (commit.length > seen[index]!.length) seen[index] = commit;
      failures.set(label, seen);
    }
  }
  for (const [label, seen] of failures) {
    if (seen.length >= 2)
      return {
        suggestion:
          'The ' +
          label +
          ' failed on two revisions. Compare the failures and add a regression check for the shared cause before handoff.',
        examples: seen.slice(0, 2),
      };
  }
  if (reopened.length >= 2)
    return {
      suggestion:
        'This task reopened twice. Compare the last two closures and turn any missed outcome into a required check.',
      examples: reopened.slice(0, 2),
    };
}

async function linkedDecisions({ engine }: Reader, task: Task) {
  const ids = [
    ...new Set(
      [...task.dependencies, ...task.dependents.filter((l) => l.type === 'related')]
        .filter((l) => l.type === 'blocks' || l.type === 'related')
        .map((l) => l.taskId),
    ),
  ];
  if (!ids.length) return [];
  const linked = await engine.getTasks(task.areaId, ids.slice(0, TASK_LIMITS.page));
  return linked.flatMap((d) => {
    // Choosing an option on a delivery task leaves it open for the work.
    if (d.type === 'gate') return [];
    const source = answerOf(d);
    if (source?.disputedBy || (!d.choice && (d.type !== 'decision' || !source?.quote))) return [];
    const label = d.choice?.label;
    const answer = typeof label === 'string' ? label : source?.quote;
    if (!answer) return [];
    return [
      {
        id: d.id,
        title: d.title,
        answer: answer.slice(0, 512),
        at: source?.at ?? d.close?.at ?? d.updatedAt,
        relayed: source?.relayed ?? false,
      },
    ];
  });
}

/** Single-task responses share the same projection. Lists stay compact. */
export async function continuation(
  context: Reader,
  task: Task,
  signals?: WorkSignals,
): Promise<{ continuation?: TaskContinuation }> {
  const current = signals ? undefined : await context.engine.taskDetail(task.areaId, task.id);
  task = current?.task ?? task;
  const plan = verificationOf(task);
  const pr = task.work.pr ?? plan?.pr;
  const repository = pr ? githubPullOf(pullRequestUrl(pr) ?? '')?.repository : undefined;
  const facts = signals ?? current?.signals;
  const history = facts?.history ?? [];
  const rules =
    context.principal.kind === 'visitor'
      ? []
      : (facts?.rules ?? []).flatMap((r) => {
          if (r.repository && r.repository.toLowerCase() !== repository?.toLowerCase()) return [];
          const title = RULE_CATALOG.find((entry) => entry.action === r.action)?.title;
          const effect =
            r.effect === 'deny'
              ? 'Do not proceed.'
              : r.effect === 'ask'
                ? 'Ask for approval first.'
                : 'Check the current rule and its conditions before acting.';
          const summary = r.action === 'guidance' ? r.instruction : title + ' · ' + effect;
          return [
            {
              id: r.id,
              version: r.version,
              updatedAt: r.updatedAt,
              instruction: [summary, r.details].filter(Boolean).join('\n'),
            },
          ];
        });
  const decisions = task.status === 'closed' ? [] : await linkedDecisions(context, task);
  const claimed = task.assignee && history.find((e) => e.changes.assignee === task.assignee)?.at;
  const changed = (at: string) => !!claimed && at > claimed;
  const previous = task.status === 'closed' ? undefined : previousWork(history, task);
  const advice = prevention(history, task);
  const next = plan && task.status !== 'closed' ? nextCheck(plan, criteriaOf(task.acceptance)) : undefined;
  const value: TaskContinuation = {
    ...(previous ? { previous } : {}),
    ...(rules.length ? { rules: rules.map(({ updatedAt, ...r }) => ({ ...r, changed: changed(updatedAt) })) } : {}),
    ...(decisions.length ? { decisions: decisions.map(({ at, ...d }) => ({ ...d, changed: changed(at) })) } : {}),
    ...(plan ? { verification: plan } : {}),
    ...(next ? { nextCheck: next } : {}),
    ...(advice ? { prevention: advice } : {}),
  };
  return Object.keys(value).length ? { continuation: value } : {};
}
