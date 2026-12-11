import { NEXT_LABEL, TASK_LIMITS, type Goal } from '@ntasks/domain';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '../components/ui/button';
import { Field, Textarea } from '../components/ui/field';
import { operationAvailable, useCapabilities, useCreateTask, useRetryKey } from '../hooks/useTasks';
import { usePaths } from '../lib/paths';

/** A planning request uses the same queue, claim and history as any other task. */
export function PlanningRequest({ area, goal }: { area: string; goal?: Goal }) {
  const capabilities = useCapabilities(area);
  const paths = usePaths();
  const create = useCreateTask();
  const retry = useRetryKey();
  const [open, setOpen] = useState(false);
  const [outcome, setOutcome] = useState('');
  if (!capabilities.boundedProjects || !operationAvailable(capabilities, 'create')) return null;
  if (create.data)
    return (
      <Link className="text-label text-accent-text hover:underline" to={paths.task(create.data.id)}>
        View planning task {create.data.id}
      </Link>
    );
  if (!open)
    return (
      <Button variant="ghost" size="sm" className="w-fit" onClick={() => setOpen(true)}>
        {goal ? 'Ask an agent to review this Goal' : 'Plan with an agent'}
      </Button>
    );

  const brief = goal
    ? `Review this Goal against its current criterion and evidence. Check the linked work and flag any decision that needs my judgment.`
    : 'Check prior decisions and work already underway. Reuse relevant tasks and Projects. Link work to an agreed Goal when it fits. Ask me only about unresolved tradeoffs or missing success criteria.';
  return (
    <form
      className="grid min-w-0 gap-3 rounded-lg border border-border bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (create.isPending || !outcome.trim()) return;
        const input = {
          project: area,
          title: outcome.trim().replace(/\s*[\r\n]+\s*/g, ' '),
          description: goal ? brief + '\n\nGoal ID: ' + goal.id : brief,
          labels: [NEXT_LABEL],
        };
        create.mutate({ input, idempotencyKey: retry.keyFor(JSON.stringify(input)) });
      }}
    >
      <Field label={goal ? 'What should the agent check?' : 'What outcome do you want?'} required>
        <Textarea
          rows={2}
          disabled={create.isPending}
          required
          autoFocus
          maxLength={TASK_LIMITS.title}
          value={outcome}
          onChange={(event) => setOutcome(event.target.value)}
        />
      </Field>
      <p className="m-0 text-label text-ink-2">{brief}</p>
      <p className="m-0 text-meta text-ink-3">
        This adds a task to Next for a connected agent to pick up in a working session.
      </p>
      {create.isError && (
        <p role="alert" className="m-0 text-label text-ink">
          {create.error instanceof Error ? create.error.message : 'Couldn’t queue the planning task.'}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="ghost"
          disabled={create.isPending}
          onClick={() => {
            create.reset();
            setOpen(false);
          }}
        >
          Cancel
        </Button>
        <Button type="submit" variant="primary" disabled={!outcome.trim() || create.isPending}>
          Add to Next
        </Button>
      </div>
    </form>
  );
}
