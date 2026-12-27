/**
 * Loading an import or a backup into the task store, and reading its tables
 * back so the load can be verified. tools/migrate builds an import's rows
 * from a Beads hub, and a backup's from the store's own export (backup.ts);
 * the statements are the ones in packages/domain, which tools/migrate also
 * uses to load a local copy of the store.
 */
import {
  backupSelectSql,
  isBackupTable,
  loadStatements,
  restoredRulePauseStatements,
  type BackupRows,
  type BackupTable,
} from '@ntasks/domain';
import { indexOnce } from './search-index.ts';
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

/** Suspends restored grants and preserves their linked tasks and original history inside the import transaction. */
export function pauseRestoredRules(storage: DurableObjectStorage): { rowsRead: number; rowsWritten: number } {
  let rowsRead = 0;
  let rowsWritten = 0;
  for (const statement of restoredRulePauseStatements(new Date().toISOString())) {
    const cursor = storage.sql.exec(statement.sql, ...statement.values);
    cursor.toArray();
    rowsRead += cursor.rowsRead;
    rowsWritten += cursor.rowsWritten;
  }
  return { rowsRead, rowsWritten };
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
    const indexed = indexOnce(storage, () => {
      for (const statement of loadStatements(rows)) {
        const cursor = storage.sql.exec(statement.sql, ...statement.values);
        cursor.toArray();
        inserted += 1;
        written += cursor.rowsWritten;
      }
    });
    written += indexed.rowsWritten;
    if (rows.rules?.length) {
      const safe = pauseRestoredRules(storage);
      written += safe.rowsWritten;
      if (meter) {
        meter.statements += 2;
        meter.rowsRead += safe.rowsRead;
      }
    }
    if (meter) {
      meter.statements += inserted + 1;
      meter.rowsRead += indexed.rowsRead;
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
