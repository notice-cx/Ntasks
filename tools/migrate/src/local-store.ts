/**
 * A local copy of the task store: a SQLite file with the store's schema,
 * applied from the store's own migration files, and loaded with the same
 * statements the store runs (packages/domain/src/store-rows.ts). A dry run
 * imports into one and verifies it on one machine, with no Worker and no
 * network. SQLite runs the schema's checks and triggers here as it does in
 * the store.
 */
import { closeSync, existsSync, openSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import {
  BACKUP_TABLES,
  backupSelectSql,
  loadStatements,
  restoredRulePauseStatements,
  type BackupRow,
  type BackupRows,
  type BackupTable,
} from '@ntasks/domain';

export const STORE_MIGRATIONS = fileURLToPath(new URL('../../../workers/api/src/store/migrations/', import.meta.url));

export interface LocalStore {
  readonly description: string;
  /** Writes every row in one transaction, into a copy that holds no projects or tasks. */
  load(rows: BackupRows): void;
  /** One table's rows, in key order, as the store reads them back. */
  read(table: BackupTable): BackupRow[];
  /** Previews the rule tables after a deployed restore without changing the copy. */
  previewRestoredRules(at: string): { rules: BackupRow[]; rule_events: BackupRow[] };
  /** The store migrations applied to the copy, by name. */
  migrations(): string[];
  /** The bytes the database takes. */
  size(): number;
  /** At most how many rows the store writes to hold these, as Cloudflare counts them: each row, each index entry and
   * each task's search entry. */
  rowsWrittenAtMost(): number;
  close(): void;
  /** The database itself, for tests that change it behind the import. */
  readonly raw: DatabaseSync;
}

/** The names of the store's migrations, as a copy made here records them. */
export function storeMigrations(): string[] {
  return readdirSync(STORE_MIGRATIONS)
    .filter((name) => name.endsWith('.sql'))
    .map((name) => name.slice(0, -'.sql'.length))
    .sort();
}

function appliedMigrations(db: DatabaseSync): string[] {
  return (db.prepare('SELECT name FROM store_migrations ORDER BY name').all() as { name: string }[]).map(
    (row) => row.name,
  );
}

function checkReadSchema(db: DatabaseSync, file: string): void {
  const ledger = db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name = 'store_migrations'").get();
  const applied = ledger ? appliedMigrations(db) : [];
  const expected = storeMigrations();
  if (applied.join() === expected.join()) return;
  throw new Error(
    `${file} does not have the migrations this Ntasks version expects through ${expected.at(-1)}. ` +
      'To verify this copy, run verify with the Ntasks version that created it. To make a new copy, run' +
      '\n  node tools/migrate/src/cli.ts restore --from backup.json --store new-store.sqlite' +
      '\nor, for a Beads export, run' +
      '\n  node tools/migrate/src/cli.ts import --from export.json --store new-store.sqlite',
  );
}

/** Applies the store's migration files in name order, each once and in one transaction, as the store does (schema.ts). */
export function migrateLocalStore(db: DatabaseSync, names = storeMigrations()) {
  db.exec('CREATE TABLE IF NOT EXISTS store_migrations (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL) STRICT');
  const applied = new Set(appliedMigrations(db));
  for (const name of names) {
    if (applied.has(name)) continue;
    db.exec('BEGIN');
    try {
      db.exec(readFileSync(path.join(STORE_MIGRATIONS, `${name}.sql`), 'utf8'));
      db.prepare('INSERT INTO store_migrations (name, applied_at) VALUES (?, ?)').run(name, new Date().toISOString());
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

/**
 * Opens a local copy of the store. `create` makes a new one, refusing a file
 * that exists; otherwise the file must exist and is opened read-only.
 * `:memory:` makes one that lives only as long as the process.
 */
export async function openLocalStore(file: string, options: { readonly create: boolean }): Promise<LocalStore> {
  // Loaded here, so commands that never open a store do not load Node's SQLite module.
  const { DatabaseSync } = await import('node:sqlite');
  const memory = file === ':memory:';
  if (!memory && options.create && existsSync(file))
    throw new Error(`${file} already exists. The import writes only a new store file.`);
  if (!memory && !options.create && !existsSync(file)) throw new Error(`${file} does not exist.`);
  // The copy holds the hub's task data: made private to its owner before SQLite
  // opens it, and SQLite gives its journal files the database file's permissions.
  if (!memory && options.create) closeSync(openSync(file, 'wx', 0o600));
  const db = new DatabaseSync(file, { readOnly: !options.create && !memory });
  try {
    db.exec('PRAGMA foreign_keys = ON');
    if (options.create) migrateLocalStore(db);
    else checkReadSchema(db, file);
  } catch (error) {
    db.close();
    throw error;
  }
  const read = (table: BackupTable) => db.prepare(backupSelectSql(table)).all() as BackupRow[];
  return {
    raw: db,
    description: memory ? 'a store in memory' : `the store copy ${file}`,
    load(rows) {
      db.exec('BEGIN');
      try {
        // Checked at COMMIT, as the store does: a backup lists tasks by id, and a parent's id can sort after its child's.
        db.exec('PRAGMA defer_foreign_keys = ON');
        const held = db.prepare('SELECT (SELECT COUNT(*) FROM areas) + (SELECT COUNT(*) FROM tasks) AS n').get() as {
          n: number;
        };
        if (held.n !== 0)
          throw new Error('The store already holds projects or tasks. An import writes only into an empty store.');
        for (const statement of loadStatements(rows)) db.prepare(statement.sql).run(...statement.values);
        db.exec('COMMIT');
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    read,
    previewRestoredRules(at) {
      db.exec('SAVEPOINT preview_restored_rules');
      try {
        for (const statement of restoredRulePauseStatements(at)) db.prepare(statement.sql).run(...statement.values);
        return { rules: read('rules'), rule_events: read('rule_events') };
      } finally {
        db.exec('ROLLBACK TO preview_restored_rules; RELEASE preview_restored_rules');
      }
    },
    migrations() {
      return appliedMigrations(db);
    },
    size() {
      const row = db
        .prepare('SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()')
        .get() as { bytes: number };
      return Number(row.bytes);
    },
    rowsWrittenAtMost() {
      let total = 0;
      for (const table of BACKUP_TABLES) {
        const { rows } = db.prepare(`SELECT COUNT(*) AS rows FROM ${table}`).get() as { rows: number };
        const { indexes } = db
          .prepare("SELECT COUNT(*) AS indexes FROM sqlite_master WHERE type = 'index' AND tbl_name = ?")
          .get(table) as { indexes: number };
        total += rows * (1 + indexes);
      }
      const { entries } = db.prepare('SELECT COUNT(*) AS entries FROM tasks').get() as { entries: number };
      return total + entries;
    },
    close() {
      db.close();
    },
  };
}
