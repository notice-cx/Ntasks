/**
 * Which gates are part of a task (`Task.partOf`), as SQL over a `tasks` row.
 * A gate a person answers that exactly one task other than a gate waits on,
 * where that task is in the gate's Area, is part of that task: lists and
 * counts show that one task. Another gate waiting on it, such as a request
 * asked after it, does not count. Any other gate stays its own item. The rule
 * is read from the links alone, so tasks that already wait on such a gate
 * show as one item without any change to what is stored.
 */

/** The id of the task gate row `g` is part of, or NULL. task_edges_by_dependency reaches its waiting tasks. */
export function ownerOf(g: string): string {
  return `CASE WHEN ${g}.type = 'gate' AND coalesce(${g}.await_type, 'human') = 'human' THEN (
    SELECT CASE WHEN count(*) = 1 AND min(w.area_id = ${g}.area_id) THEN min(w.id) END
    FROM task_edges e INDEXED BY task_edges_by_dependency CROSS JOIN tasks w ON w.id = e.task_id
    WHERE e.depends_on_id = ${g}.id AND e.type = 'blocks' AND w.type <> 'gate'
  ) END`;
}

/** Whether row `t` is its own item: anything but a gate that is part of a task. */
export function standsAlone(t: string): string {
  return `(${t}.type <> 'gate' OR (${ownerOf(t)}) IS NULL)`;
}

/**
 * On link `e` from task row `t` onto task row `o`: 'approval' or 'steps' when
 * `o` is a gate not closed that is part of `t`, else NULL. It runs inside the
 * read of `t`'s links, so it reads no link twice.
 */
export function requestKind(e: string, o: string, t: string): string {
  return `CASE WHEN ${e}.type = 'blocks' AND ${o}.type = 'gate' AND ${o}.status <> 'closed'
    AND (${ownerOf(o)}) = ${t}.id THEN CASE WHEN ${o}.steps IS NULL THEN 'approval' ELSE 'steps' END END`;
}

/** Whether the task whose id is `id` has a gate not closed that is part of it, so it waits for a person. */
export function hasOpenRequest(id: string): string {
  return `EXISTS (SELECT 1 FROM task_edges re CROSS JOIN tasks rg ON rg.id = re.depends_on_id
    WHERE re.task_id = ${id} AND re.type = 'blocks' AND rg.type = 'gate' AND rg.status <> 'closed'
      AND (${ownerOf('rg')}) = ${id})`;
}
