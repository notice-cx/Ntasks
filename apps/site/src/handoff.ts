import { createFixtureTasksApi } from '@notice-cx/ntasks-ui/fixture';
import { HANDOFF_TASK, type FixtureSeed } from '../../../packages/ui/src/api/fixture-data';

/** Start before the handoff captured in the screenshots. The visitor and both
 * sample agents use the same in-memory task. Only the checker supplies results. */
export function startHandoff(seed: FixtureSeed) {
  const task = seed.tasks.find((row) => row.id === HANDOFF_TASK);
  const continuation = task?.continuation;
  const previous = continuation?.previous;
  const plan = continuation?.verification;
  const comments = seed.comments.get(HANDOFF_TASK);
  const fix = comments?.find((entry) => entry.author === previous?.holder);
  const resume = comments?.find((entry) => entry.author === task?.assignee);
  if (!task?.assignee || !continuation || !previous || !plan?.commit || !fix || !resume) return [];

  const { id, project, metadata } = task;
  const { results: passed, commit } = plan;
  const claude = createFixtureTasksApi({ seed, actor: previous.holder });
  const codex = createFixtureTasksApi({ seed, actor: task.assignee });

  seed.comments.delete(id);
  delete continuation.previous;
  plan.results = [];
  task.assignee = previous.holder;
  task.metadata = {};
  task.startedAt = task.createdAt;
  task.updatedAt = new Date().toISOString();
  task.lastActivityAt = task.updatedAt;
  task.work = { commit, next: 'Run the link checker on Help, Pricing and Account.' };

  return [
    {
      actor: 'claude',
      caption: 'Claude fixes three footer links.',
    },
    {
      actor: 'claude',
      caption: 'Claude hands off the last check.',
      async run() {
        const at = new Date().toISOString();
        plan.results = passed.map((check) => ({ ...check, at }));
        await claude.comment(id, project, fix.text);
        await claude.updateTask(id, project, { assignee: '', status: 'open' });
        continuation.previous = { ...previous, at };
        task.startedAt = null;
      },
    },
    {
      actor: 'codex',
      caption: 'Codex takes over and checks Account.',
      async run() {
        await codex.updateTask(id, project, { claim: true });
        task.metadata = metadata;
        await codex.comment(id, project, resume.text);
      },
    },
    {
      actor: 'codex',
      caption: 'All three pass. Codex closes the task.',
      async run() {
        plan.results = [
          ...plan.results,
          {
            by: 'service:Link checker',
            result: 'passed',
            commit,
            number: 3,
            at: new Date().toISOString(),
            evidence: 'Account opened /profile while signed in.',
          },
        ];
        await codex.closeTask(
          id,
          project,
          'Account opened the signed-in visitor’s profile. Help and Pricing already passed on the same commit.',
        );
      },
    },
  ];
}
