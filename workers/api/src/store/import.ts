/**
 * Loading an import or a backup into the task store, and reading its tables
 * back so the load can be verified. tools/migrate builds an import's rows
 * from a Beads hub, and a backup's from the store's own export (backup.ts);
 * the statements are the ones in packages/domain, which tools/migrate also
 * uses to load a local copy of the store.
 */
import { backupSelectSql, isBackupTable, loadStatements, type BackupRows, type BackupTable } from '@ntasks/domain';
import type { Meter } from './sqlite.ts';

export class ImportRefused extends Error {
  override name = 'ImportRefused';
}

export interface ImportResult {
  /** The rows inserted. */
  readonly rows: number;
  /** The rows written as Cloudflare counts them, index entries included. */
  readonly rowsWritten: number;
}

// A store import supplies data, not the workspace owner's authorization to
// act in a connected tool. Treat malformed or repeated effects as
// grants here too so SQLite and the engine cannot disagree about an effect.
const RESTORED_GRANTS = `status IN ('active', 'draft') AND NOT EXISTS (
  SELECT 1 FROM json_each(rules.definition) WHERE key = 'effect'
  GROUP BY key HAVING count(*) = 1 AND max(value IN ('ask', 'deny')) = 1
)`;

/** Suspends restored grants and preserves their linked tasks and original history inside the import transaction. */
export function pauseRestoredRules(storage: DurableObjectStorage): { rowsRead: number; rowsWritten: number } {
  const now = new Date().toISOString();
  const events = storage.sql.exec(
    `INSERT INTO rule_events (rule_id, version, kind, actor, at, detail)
     SELECT id, version + 1, 'paused', 'Workspace restore', ?, 'A workspace owner must confirm this restored rule.'
     FROM rules WHERE ${RESTORED_GRANTS}`,
    now,
  );
  events.toArray();
  const paused = storage.sql.exec(
    `UPDATE rules SET status = 'paused', version = version + 1,
       definition = json_set(definition, '$.updatedAt', ?)
     WHERE ${RESTORED_GRANTS}`,
    now,
  );
  paused.toArray();
  return { rowsRead: events.rowsRead + paused.rowsRead, rowsWritten: events.rowsWritten + paused.rowsWritten };
}

/**
 * Writes every row in one transaction, into a store that holds no Areas
 * or tasks, so an import is whole or does not happen. The schema's checks
 * and triggers hold for each row, as for any write. Foreign keys are checked
 * when the transaction ends, so the rows may come in any order: a backup
 * lists tasks by id, and a parent's id can sort after its child's.
 */
export function loadRows(storage: DurableObjectStorage, rows: BackupRows, meter?: Meter): ImportResult {
  return storage.transactionSync(() => {
    storage.sql.exec('PRAGMA defer_foreign_keys = ON');
    const [held] = storage.sql
      .exec<{ n: number }>('SELECT (SELECT COUNT(*) FROM areas) + (SELECT COUNT(*) FROM tasks) AS n')
      .toArray();
    if (Number(held?.n) !== 0) {
      throw new ImportRefused('The store already holds Areas or tasks. An import writes only into an empty store.');
    }
    let inserted = 0;
    let written = 0;
    for (const statement of loadStatements(rows)) {
      const cursor = storage.sql.exec(statement.sql, ...statement.values);
      cursor.toArray();
      inserted += 1;
      written += cursor.rowsWritten;
    }
    if (rows.rules?.length) {
      const safe = pauseRestoredRules(storage);
      written += safe.rowsWritten;
      if (meter) {
        meter.statements += 2;
        meter.rowsRead += safe.rowsRead;
      }
    }
    if (meter) {
      meter.statements += inserted;
      meter.rowsWritten += written;
    }
    return { rows: inserted, rowsWritten: written };
  });
}

/** Every row of one of the tables a backup holds, in key order. */
export function readRows(storage: DurableObjectStorage, table: BackupTable): Record<string, SqlStorageValue>[] {
  // The table name reaches the SQL text, so only a known table is read.
  if (!isBackupTable(table)) throw new ImportRefused(`${String(table)} is not a table of the task store.`);
  return storage.sql.exec<Record<string, SqlStorageValue>>(backupSelectSql(table)).toArray();
}
