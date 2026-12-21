/**
 * Review later (docs/concepts.md#review-later): the menu that sets a request
 * aside in the person's own Waiting for you until a time they pick, and the
 * Later list that holds it meanwhile, where Review now brings it back early.
 * The task and everyone else's lists stay as they were.
 */
import { Clock } from 'lucide-react';
import { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import { toast } from 'sonner';
import { useTasksApi } from '../../api/context';
import { Button } from '../../components/ui/button';
import { FieldError, Input } from '../../components/ui/field';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '../../components/ui/menu';
import { GroupHeader } from '../../components/ui/row';
import { useNow } from '../../hooks/useNow';
import { operationAvailable, useCapabilities, useReviewLater } from '../../hooks/useTasks';
import { useWorkspace } from '../../hooks/useWorkspace';
import { useTimeZone } from '../../lib/dates';
import { usePaths } from '../../lib/paths';
import { backLabel, laterChoices, REVIEW_LATER_DAYS, typedTime } from '../../lib/review-later';
import type { BoardTask } from '../../lib/task-model';
import { requestQuestion } from './ask-queue';

const DAY_MS = 86_400_000;

/** The latest Later save of each request, by workspace, Area and id, with the toast it raised. Only that save
 * offers Undo, so the Undo of an older one never clears a newer time. */
const latestSaves = new Map<string, { toast: string | number | null }>();

function failure(error: unknown, fallback: string): string {
  return error instanceof Error && error.message !== '' ? error.message : fallback;
}

/** Later, beside Not now: this evening, tomorrow morning, next week, or a time typed by the person's clock. */
export function ReviewLaterMenu({ task, onSet }: { task: BoardTask; onSet?: () => void }) {
  const api = useTasksApi();
  const allowed = operationAvailable(useCapabilities(task.project), 'reviewLater') && api.reviewLater !== undefined;
  const set = useReviewLater();
  const { openNow } = useWorkspace();
  const nowMs = useNow();
  const zone = useTimeZone();
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const errorId = useId();
  if (!allowed) return null;

  function choose(at: string) {
    if (set.isPending) return;
    const scope = { id: task.id, project: task.project };
    // An Undo is sent in the workspace open when it is clicked, so none is offered once another has opened, and
    // only the latest save of a request offers one: the toast of an older save closes as this one starts.
    const startedIn = openNow.current;
    const key = JSON.stringify([startedIn, task.project, task.id]);
    const older = latestSaves.get(key)?.toast;
    if (older !== undefined && older !== null) toast.dismiss(older);
    const save = { toast: null as string | number | null };
    latestSaves.set(key, save);
    const here = () => openNow.current === startedIn && latestSaves.get(key) === save;
    // Awaited rather than given to mutate: the refresh that moves the request to Later can unmount this menu
    // before the success callbacks of mutate would run.
    void set.mutateAsync({ ...scope, at, proposalVersion: task.proposalVersion ?? null }).then(
      (until) => {
        if (!here()) return;
        // The server answers its own time: the due time when that comes first, or none when it is already due.
        if (until === null) {
          toast(`${task.id} is already due, so it stays in your list`);
          return;
        }
        save.toast = toast.success(`${task.id} comes back to your list ${backLabel(until, Date.now(), zone)}`, {
          action: {
            label: 'Undo',
            onClick: () => {
              if (!here()) return;
              void set
                .mutateAsync({ ...scope, at: null })
                .catch((cause: unknown) => toast.error(failure(cause, `${task.id} could not be brought back`)));
            },
          },
        });
        onSet?.();
      },
      (cause: unknown) => toast.error(failure(cause, `${task.id} could not be set aside`)),
    );
  }

  return (
    <Menu>
      <MenuTrigger asChild>
        <Button type="button" variant="ghost" disabled={set.isPending} data-review-later="">
          <Clock aria-hidden />
          Later
        </Button>
      </MenuTrigger>
      <MenuContent
        label={`Review ${task.id} later`}
        align="end"
        footer={
          <form
            className="flex flex-col gap-1"
            noValidate
            onSubmit={(event) => {
              // The menu renders in a portal, so React would still pass this submit to an answer form around Focus.
              event.preventDefault();
              event.stopPropagation();
              const at = typedTime(typed, zone);
              const ms = at === null ? Number.NaN : Date.parse(at);
              const now = Date.now();
              const wrong =
                at === null
                  ? 'Pick a day and a time.'
                  : !(ms > now)
                    ? 'Pick a time after now.'
                    : ms - now > REVIEW_LATER_DAYS * DAY_MS
                      ? `Pick a time within ${REVIEW_LATER_DAYS} days.`
                      : null;
              setError(wrong);
              if (wrong === null && at !== null) choose(at);
            }}
          >
            <div className="flex items-center gap-1">
              <Input
                type="datetime-local"
                aria-label="Pick a time"
                value={typed}
                aria-invalid={error === null ? undefined : true}
                aria-describedby={error === null ? undefined : errorId}
                onChange={(event) => {
                  setTyped(event.target.value);
                  setError(null);
                }}
              />
              <Button type="submit" size="sm" disabled={set.isPending}>
                Set
              </Button>
            </div>
            {error === null ? null : (
              <FieldError id={errorId} className="px-1 pb-0.5">
                {error}
              </FieldError>
            )}
          </form>
        }
      >
        {laterChoices(nowMs, zone).map((choice) => (
          <MenuItem key={choice.label} onSelect={() => choose(choice.at)}>
            {choice.label}
            <span className="ms-auto ps-3 text-meta text-ink-3">{backLabel(choice.at, nowMs, zone)}</span>
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** The requests the person set aside, soonest back first, folded until opened. */
export function LaterGroup({
  tasks,
  laterUntil,
  areaNameOf,
}: {
  tasks: readonly BoardTask[];
  laterUntil: ReadonlyMap<string, string>;
  areaNameOf: (task: BoardTask) => string;
}) {
  const [open, setOpen] = useState(false);
  const paths = usePaths();
  const nowMs = useNow();
  const zone = useTimeZone();
  const set = useReviewLater();
  return (
    <section aria-label="Later" data-group="later">
      <GroupHeader
        mark={<Clock aria-hidden size={15} className="text-ink-3" />}
        label="Later"
        count={tasks.length}
        open={open}
        onToggle={() => setOpen((shown) => !shown)}
      />
      {open ? (
        <ul className="m-0 list-none p-0">
          {tasks.map((task) => {
            const until = laterUntil.get(task.id);
            // As in Waiting for you, a request that is part of a task shows as that task; Review now still names the request.
            const shown = task.partOfTask ?? task;
            const label = shown === task ? requestQuestion(task) : shown.title;
            return (
              <li
                key={task.id}
                data-later-row={task.id}
                className="flex min-h-12 min-w-0 items-center gap-3 border-b border-border px-5.5 py-2 max-sm:px-4"
              >
                <div className="min-w-0 flex-1">
                  <Link
                    to={paths.task(shown.id)}
                    className="block text-sm font-medium text-ink no-underline underline-offset-3 [overflow-wrap:anywhere] hover:underline"
                  >
                    {label}
                  </Link>
                  <span className="block truncate text-meta text-ink-3">
                    {until === undefined ? null : <>Back {backLabel(until, nowMs, zone)} · </>}
                    {areaNameOf(task)}
                  </span>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="max-sm:min-h-11"
                  disabled={set.isPending}
                  aria-label={`Review now: ${label}`}
                  onClick={() =>
                    set.mutate(
                      { id: task.id, project: task.project, at: null },
                      { onError: (cause) => toast.error(failure(cause, `${task.id} could not be brought back`)) },
                    )
                  }
                >
                  Review now
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
