import type { ReactNode } from 'react';
import { CircleAlert, CirclePause, Hourglass } from 'lucide-react';
import { toast } from 'sonner';
import type { LiveTask, TaskPause } from '../../api/types';
import { Button } from '../../components/ui/button';
import { usePauseTask, useReleaseTask } from '../../hooks/useTasks';
import { httpUrl } from '../../lib/custom-fields';
import { ageMs, formatAge } from '../../lib/format';

/** One line of the block: its name, then its text. */
function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-ink-3">{label}</dt>
      <dd className="m-0 min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </>
  );
}

const HEADINGS: Record<TaskPause['state'], string> = {
  requested: 'Pause requested',
  paused: 'Paused',
  cannot_pause: 'Can’t pause',
};

/**
 * A held task's pause request, under its title: who asked, then the holder's
 * reply, or that there is none yet. The three states read differently, and
 * only the holder's own reply to this request changes it; silence never
 * reads as a stop. Until the holder reports the work paused, the block says
 * where to stop the agent, since Ntasks stops no process. Free it and
 * Withdraw request name the hold shown here, so neither acts on a later claim.
 */
export function PauseRequest({
  task,
  pause,
  heldBy,
  holder,
  requester,
  responder,
  project,
  nowMs,
  freeReason,
  withdrawReason,
}: {
  task: Pick<LiveTask, 'id' | 'assignment' | 'work'>;
  pause: TaskPause;
  /** The holder as the task names it. */
  heldBy: string;
  /** The names the page shows for the holder, the person who asked and the one who replied. */
  holder: string;
  requester: string;
  responder: string | null;
  project: string;
  nowMs: number;
  /** Why this sign-in cannot free the task or withdraw the request, shown as each button's tip; null when it can. */
  freeReason: string | null;
  withdrawReason: string | null;
}) {
  const release = useReleaseTask();
  const asking = usePauseTask();
  const shown = { holder: heldBy, ...(typeof task.assignment === 'number' ? { assignment: task.assignment } : {}) };
  const reply = pause.reply;
  const age = (at: string) => {
    const ms = ageMs(nowMs, at);
    return ms === null ? null : `${formatAge(ms)} ago`;
  };
  const when = age(reply?.at ?? pause.requestedAt);
  const summary =
    pause.state === 'requested'
      ? `${requester} asked ${holder}${when ? ` ${when}` : ''} · No reply yet`
      : pause.state === 'paused'
        ? `${responder ?? holder} reported the work paused${when ? ` · ${when}` : ''}`
        : `${responder ?? holder} replied that it can’t pause${when ? ` · ${when}` : ''}`;
  const session = task.work?.session ? httpUrl(task.work.session) : null;
  const busy = release.isPending || asking.isPending;
  const Icon = pause.state === 'cannot_pause' ? CircleAlert : pause.state === 'paused' ? CirclePause : Hourglass;
  return (
    <section
      aria-label="Pause request"
      data-task-pause={pause.state}
      className="flex flex-col gap-3 rounded-xl bg-surface px-4 py-3.5 inset-ring inset-ring-border"
    >
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-label text-ink-2">
        <Icon aria-hidden size={16} className="text-ink-3" />
        <h2 className="m-0 text-sm font-semibold text-ink">{HEADINGS[pause.state]}</h2>
        <span>{summary}</span>
      </div>
      {reply?.note || pause.state !== 'paused' ? (
        <dl className="m-0 grid grid-cols-[110px_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-label text-ink max-sm:grid-cols-1">
          {reply?.note ? (
            <Line label="Reply">
              <span className="line-clamp-3 text-ink-2">{reply.note}</span>
            </Line>
          ) : null}
          {pause.state === 'paused' ? null : (
            <Line label="To stop it now">
              <span className="text-ink-2">
                Ntasks can’t stop a running agent. Stop it in the app running it
                {session ? (
                  <>
                    {': '}
                    <a
                      href={session}
                      target="_blank"
                      rel="noreferrer"
                      className="text-accent-text no-underline hover:underline"
                    >
                      open its session
                    </a>
                    .
                  </>
                ) : (
                  '.'
                )}
              </span>
            </Line>
          )}
        </dl>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-t border-border pt-3">
        <Button
          variant={pause.state === 'paused' ? 'primary' : 'secondary'}
          disabled={freeReason !== null || busy}
          title={freeReason ?? undefined}
          data-task-action="free"
          onClick={() =>
            release.mutate(
              { id: task.id, project, shown },
              {
                onSuccess: () => toast.success(`Freed ${task.id}`),
                onError: (error) => toast.error(error.message),
              },
            )
          }
        >
          {release.isPending ? 'Freeing…' : 'Free it'}
        </Button>
        <Button
          variant="ghost"
          disabled={withdrawReason !== null || busy}
          title={withdrawReason ?? undefined}
          data-task-action="withdraw-pause"
          onClick={() =>
            asking.mutate(
              { id: task.id, project, shown, withdraw: true },
              {
                onSuccess: () => toast.success(`Withdrew the pause request on ${task.id}`),
                onError: (error) => toast.error(error.message),
              },
            )
          }
        >
          {asking.isPending ? 'Withdrawing…' : 'Withdraw request'}
        </Button>
        <span className="text-label text-ink-3">
          {freeReason ??
            (pause.state === 'paused'
              ? `Free it to hand the work on. Withdraw the request to let ${holder} continue.`
              : `The task stays with ${holder} until you free it. Freeing it doesn’t stop the agent.`)}
        </span>
      </div>
    </section>
  );
}
