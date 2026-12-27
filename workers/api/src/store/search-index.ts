/**
 * Filling the word search index (migrations/0025_task_search.sql) after a
 * load. The index follows each task by its history events, so rows loaded
 * with their whole history would write a task's entry once for every event.
 */

interface Cost {
  readonly rowsRead: number;
  readonly rowsWritten: number;
}

/** Runs `load`, which writes tasks with their history, then writes each task's search entry once. Part of the load's
 * own transaction, so the index is whole again whether the load lands or not. */
export function indexOnce(storage: DurableObjectStorage, load: () => void): Cost {
  const { sql } = storage;
  const { sql: follows } = sql
    .exec<{ sql: string }>("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'task_search_follows'")
    .one();
  sql.exec('DROP TRIGGER task_search_follows');
  load();
  sql.exec(follows);
  const cursor = sql.exec(
    `INSERT INTO task_search (rowid, scope, id, title, labels, description, acceptance, notes, design, comments)
     SELECT * FROM task_search_text`,
  );
  cursor.toArray();
  return { rowsRead: cursor.rowsRead, rowsWritten: cursor.rowsWritten };
}
