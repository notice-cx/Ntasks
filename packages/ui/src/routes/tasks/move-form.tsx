import { useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import type { LiveTask, TaskArea } from '../../api/types';
import { Button } from '../../components/ui/button';
import { Field, Select } from '../../components/ui/field';
import {
  areaCapabilities,
  useCapabilities,
  writesAvailable,
  useBoards,
  useMoveTasks,
  useRetryKey,
  useTaskAreas,
} from '../../hooks/useTasks';
import { usePaths } from '../../lib/paths';

type ParentRow = Pick<LiveTask, 'id' | 'title' | 'status' | 'parent'>;

/** Moving a subtree excludes every descendant, even if its IDs predate a move. */
function possibleParents(tasks: readonly ParentRow[], id: string): ParentRow[] {
  const children = new Map<string, string[]>();
  for (const task of tasks) {
    if (!task.parent) continue;
    const group = children.get(task.parent);
    if (group) group.push(task.id);
    else children.set(task.parent, [task.id]);
  }
  const subtree = new Set([id]);
  for (const parent of subtree) {
    for (const child of children.get(parent) ?? []) subtree.add(child);
  }
  return tasks
    .filter((task) => task.status !== 'closed' && !subtree.has(task.id))
    .toSorted((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
}

export function MoveForm({
  task,
  project,
  parentTitle,
  onDone,
}: {
  task: Pick<LiveTask, 'id' | 'parent'>;
  /** The Area that currently holds the task. */
  project: TaskArea;
  parentTitle: string | null;
  onDone: () => void;
}) {
  const own = project.key;
  const here = task.parent ?? '';
  const catalog = useTaskAreas();
  const capabilities = useCapabilities();
  const navigate = useNavigate();
  const paths = usePaths();
  const move = useMoveTasks();
  const retryKey = useRetryKey();
  const [destination, setDestination] = useState(own);
  const [parent, setParent] = useState(here);
  const [board] = useBoards([destination]);

  // A disabled Area takes no tasks; the task's own stays listed so the form can show where it is.
  const projects = (catalog.data ?? [project]).filter(
    (row) => row.key === own || (row.disabled !== true && writesAvailable(areaCapabilities(capabilities, row.key))),
  );
  const chosen = projects.find((row) => row.key === destination) ?? project;
  const parents = possibleParents(board?.data?.tasks ?? [], task.id);
  // The task's own parent, when the board's read does not list it among the open tasks.
  const offered =
    destination === own && here !== '' && !parents.some((row) => row.id === here)
      ? [{ id: here, title: parentTitle ?? here }, ...parents]
      : parents;
  const unchanged = destination === own && parent === here;

  function pickArea(key: string) {
    setDestination(key);
    setParent(key === own ? here : '');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (unchanged || move.isPending) return;
    const input = { ids: [task.id], project: destination, parent: parent === '' ? null : parent, withChildren: true };
    let moved: Readonly<Record<string, string>>;
    try {
      ({ moved } = await move.mutateAsync({ ...input, idempotencyKey: retryKey.keyFor(JSON.stringify(input)) }));
    } catch (error) {
      toast.error(error instanceof Error && error.message !== '' ? error.message : `Could not move ${task.id}`);
      return;
    }
    retryKey.done();
    const under = offered.find((row) => row.id === parent);
    toast.success(`Moved ${task.id} to ${under ? under.title : chosen.name}`);
    const next = moved[task.id];
    // Replaced, not pushed: Back from the new page goes where the person was before, not to the old id.
    if (next !== undefined && next !== task.id) void navigate(paths.task(next), { replace: true });
    else onDone();
  }

  return (
    <form
      className="flex flex-wrap items-end gap-2"
      data-task-form="move"
      onSubmit={(event) => void submit(event)}
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        onDone();
      }}
    >
      <Field label="Area" className="min-w-0 flex-1 basis-48">
        <Select
          autoFocus
          value={destination}
          disabled={move.isPending}
          onChange={(event) => pickArea(event.target.value)}
        >
          {projects.map((row) => (
            <option key={row.key} value={row.key}>
              {row.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Parent task" className="min-w-0 flex-1 basis-64">
        <Select value={parent} disabled={move.isPending} onChange={(event) => setParent(event.target.value)}>
          <option value="">No parent task</option>
          {offered.map((row) => (
            <option key={row.id} value={row.id}>
              {`${row.id} · ${row.title}`}
            </option>
          ))}
        </Select>
      </Field>
      <Button variant="primary" type="submit" disabled={unchanged || move.isPending} data-task-confirm="move">
        {move.isPending ? 'Moving…' : 'Move'}
      </Button>
      <Button type="button" variant="ghost" disabled={move.isPending} onClick={onDone}>
        Cancel
      </Button>
    </form>
  );
}
