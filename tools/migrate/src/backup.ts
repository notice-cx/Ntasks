/**
 * A backup of a deployed task store, and its restore into a local copy of
 * the store. `downloadBackup` reads every page of GET /api/backup with a
 * credential that holds the backup scope and puts the pages together into
 * one backup file; `restoreBackup` loads a backup file into an empty store
 * copy (local-store.ts), which the verifier then compares with the file.
 */
import {
  AREA_BACKUP_FORMAT,
  AREA_STORAGE_MIGRATION,
  BACKUP_FORMAT,
  BACKUP_TABLES,
  BackupRefused,
  LEGACY_BACKUP_FORMAT,
  backupSelectSql,
  collectBackupPages,
  fromLegacyBackupRow,
  isBackupFormat,
  legacyBackupTable,
  type BackupFile,
  type BackupFormat,
  type BackupRow,
  type BackupRows,
  type BackupTable,
} from '@ntasks/domain';
import { isJsonObject } from './json.ts';
import { migrateLocalStore, storeMigrations, type LocalStore } from './local-store.ts';

/** How many times a backup starts again when the store is written to while the backup reads it. */
export const BACKUP_ATTEMPTS = 3;

/** The store answered that it changed after the export began. */
class StoreChanged extends Error {}

class OlderBackupOnly extends Error {
  readonly format: Exclude<BackupFormat, typeof BACKUP_FORMAT>;

  constructor(format: Exclude<BackupFormat, typeof BACKUP_FORMAT>) {
    super();
    this.format = format;
  }
}

export interface DownloadOptions {
  /** The Ntasks address, such as https://tasks.example.com. */
  readonly api: string;
  /** A service credential made with the backup choice. */
  readonly token: string;
  readonly fetch: typeof fetch;
  readonly attempts?: number;
  /** Called before each new start after the store changed. */
  readonly onRestart?: (attempt: number) => void;
}

export interface Download {
  readonly file: BackupFile;
  readonly pages: number;
  readonly attempts: number;
}

/** The backup route's address, refusing any address that would send the token unencrypted to another machine. */
export function backupUrl(api: string, format: BackupFormat = BACKUP_FORMAT): URL {
  let base: URL;
  try {
    base = new URL(api);
  } catch {
    throw new BackupRefused(`${api} is not an address.`);
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname);
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && local))
    throw new BackupRefused(`${api} does not use https. The token is sent only over https, or to this machine.`);
  const address = new URL('/api/backup', base.origin);
  if (format !== LEGACY_BACKUP_FORMAT) address.searchParams.set('format', format);
  return address;
}

/** Reads every page of the store's backup, starting again when the store changes during it. */
export async function downloadBackup(options: DownloadOptions): Promise<Download> {
  const attempts = options.attempts ?? BACKUP_ATTEMPTS;
  let format: BackupFormat = BACKUP_FORMAT;
  const page = async (token: string | null): Promise<unknown> => {
    const address = backupUrl(options.api, format);
    if (token !== null) address.searchParams.set('page', token);
    const response = await options.fetch(address, {
      headers: { authorization: `Bearer ${options.token}`, accept: 'application/json' },
      // A redirect would carry the token to an address nobody chose.
      redirect: 'error',
    });
    const body: unknown = await response.json().catch(() => null);
    const error = isJsonObject(body) && typeof body.error === 'string' ? body.error : null;
    if (response.status === 409 && error === 'store_changed') throw new StoreChanged();
    if (response.status === 409 && error === 'backup_format_upgrade_required' && format !== BACKUP_FORMAT) {
      format = BACKUP_FORMAT;
      throw new StoreChanged();
    }
    if (!response.ok) {
      const detail = isJsonObject(body) && typeof body.detail === 'string' ? body.detail : null;
      if (format === BACKUP_FORMAT && token === null && response.status === 400 && error === 'invalid_request') {
        if (detail === 'unknown parameter format; this route takes page')
          throw new OlderBackupOnly(LEGACY_BACKUP_FORMAT);
        if (detail === 'unknown backup format') throw new OlderBackupOnly(AREA_BACKUP_FORMAT);
      }
      throw new BackupRefused(
        `The backup route answered ${response.status}${error ? ` ${error}` : ''}${detail ? `: ${detail}` : ''}.`,
      );
    }
    return body;
  };
  const collect = async () => {
    const { file, pages } = await collectBackupPages(page, format).catch((error: unknown) => {
      if (!(error instanceof OlderBackupOnly)) throw error;
      format = error.format;
      return collectBackupPages(page, format);
    });
    return { file: await readBackupFile(file), pages };
  };
  for (let attempt = 1; ; attempt += 1) {
    try {
      return { ...(await collect()), attempts: attempt };
    } catch (error) {
      if (!(error instanceof StoreChanged)) throw error;
      if (attempt >= attempts)
        throw new BackupRefused(
          `The store was written to during each of ${attempts} attempts, so no backup was taken. Run it again when agents are quiet.`,
        );
      options.onRestart?.(attempt);
    }
  }
}

/** A current backup file's contents, checked to be whole. */
function backupFrom(value: unknown): BackupFile {
  if (!isJsonObject(value) || value.format !== BACKUP_FORMAT)
    throw new BackupRefused(`The file is not a backup in the ${BACKUP_FORMAT} format.`);
  const { takenAt, migrations, tables } = value;
  if (typeof takenAt !== 'string') throw new BackupRefused('takenAt must be a time.');
  if (!Array.isArray(migrations) || !migrations.every((name) => typeof name === 'string'))
    throw new BackupRefused('migrations must be a list of names.');
  if (!isJsonObject(tables)) throw new BackupRefused('tables must be an object.');
  const unknown = Object.keys(tables).filter((name) => !(BACKUP_TABLES as readonly string[]).includes(name));
  if (unknown.length > 0) throw new BackupRefused(`tables holds ${unknown.join(', ')}, which this tool does not know.`);
  for (const table of BACKUP_TABLES) {
    const rows = tables[table];
    if (!Array.isArray(rows) || !rows.every(isJsonObject))
      throw new BackupRefused(`tables.${table} must be a list of rows.`);
  }
  return {
    format: BACKUP_FORMAT,
    takenAt,
    migrations: migrations as string[],
    tables: tables as unknown as Record<BackupTable, readonly BackupRow[]>,
  };
}

/**
 * Reads the backup's schema before inspecting its rows. An old export is
 * first restored into its original schema, then upgraded by the same SQL
 * the workspace store applies. Both steps take place in a private memory
 * database, before the caller creates an output file or sends any rows.
 */
export async function readBackupFile(value: unknown): Promise<BackupFile> {
  if (!isJsonObject(value) || !isBackupFormat(value.format)) return backupFrom(value);
  const legacy = value.format === LEGACY_BACKUP_FORMAT;
  const { takenAt, migrations, tables } = value;
  if (typeof takenAt !== 'string') throw new BackupRefused('takenAt must be a time.');
  if (!Array.isArray(migrations) || !migrations.every((name) => typeof name === 'string'))
    throw new BackupRefused('migrations must be a list of names.');
  const available = storeMigrations();
  const original = available.slice(0, migrations.length);
  if (!legacy && available.length === migrations.length && available.every((name, index) => name === migrations[index]))
    return backupFrom({ ...value, format: BACKUP_FORMAT });
  if (
    original.length !== migrations.length ||
    !original.every((name, index) => name === migrations[index]) ||
    original.length === 0 ||
    (!legacy && !original.includes(AREA_STORAGE_MIGRATION))
  ) {
    throw new BackupRefused(
      `The backup was taken from a store with the migrations ${migrations.join(', ')}, and this version of ` +
        `Ntasks makes stores with ${available.join(', ')}. Restore it with the version of Ntasks it was taken from.`,
    );
  }
  if (!isJsonObject(tables)) throw new BackupRefused('tables must be an object.');

  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  try {
    db.exec('PRAGMA foreign_keys = ON');
    migrateLocalStore(db, original);
    const legacyProjection = legacy && original.includes(AREA_STORAGE_MIGRATION);
    const expected = new Set<string>();
    db.exec('BEGIN');
    db.exec('PRAGMA defer_foreign_keys = ON');
    for (const table of BACKUP_TABLES) {
      const wireTable = legacy ? legacyBackupTable(table) : table;
      const storedTable = legacy && !legacyProjection ? wireTable : table;
      const columns = db
        .prepare('SELECT name FROM pragma_table_info(?) ORDER BY cid')
        .all(storedTable)
        .map((row) => String(row.name));
      if (columns.length === 0) continue;
      expected.add(wireTable);
      // The columns of the store the backup came from, which may hold fewer than this version's.
      const wireColumns = legacyProjection
        ? columns.map((column) => (column === 'area_id' ? 'project_id' : column))
        : columns;
      const rows = tables[wireTable];
      if (!Array.isArray(rows)) throw new BackupRefused(`tables.${wireTable} must be a list of rows.`);
      const insert = db.prepare(
        `INSERT INTO ${storedTable} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      );
      for (const row of rows) {
        if (
          !isJsonObject(row) ||
          Object.keys(row).length !== wireColumns.length ||
          !wireColumns.every(
            (column) =>
              Object.hasOwn(row, column) &&
              (row[column] === null || typeof row[column] === 'string' || typeof row[column] === 'number'),
          )
        )
          throw new BackupRefused(
            `A row of ${wireTable} must hold exactly these columns with text, numbers or null: ${wireColumns.join(', ')}.`,
          );
        const stored = legacyProjection ? fromLegacyBackupRow(row) : row;
        insert.run(...columns.map((column) => stored[column] as BackupRow[string]));
      }
    }
    for (const name of Object.keys(tables)) {
      if (!expected.has(name)) throw new BackupRefused(`The backup schema does not contain a ${name} table.`);
    }
    db.exec('COMMIT');
    migrateLocalStore(db);
    const upgraded = Object.fromEntries(
      BACKUP_TABLES.map((table) => [table, db.prepare(backupSelectSql(table)).all()]),
    );
    return backupFrom({ format: BACKUP_FORMAT, takenAt, migrations: available, tables: upgraded });
  } finally {
    db.close();
  }
}

/**
 * Loads a backup into an empty store copy, in one transaction. The copy must
 * have exactly the backup's migrations: the same columns, and the same rules.
 */
export function restoreBackup(file: BackupFile, store: LocalStore): void {
  checkMigrations(file, store.migrations());
  store.load(file.tables as unknown as BackupRows);
}

/** Refuses a backup taken from a store with other migrations than `held`. */
export function checkMigrations(file: BackupFile, held: readonly string[]): void {
  if (held.join() !== file.migrations.join()) {
    throw new BackupRefused(
      `The backup was taken from a store with the migrations ${file.migrations.join(', ')}, and this version of ` +
        `Ntasks makes stores with ${held.join(', ')}. Restore it with the version of Ntasks it was taken from.`,
    );
  }
}

/** The rows of each table. */
export function rowCounts(tables: Readonly<Record<BackupTable, readonly unknown[]>>): Record<BackupTable, number> {
  return Object.fromEntries(BACKUP_TABLES.map((table) => [table, tables[table].length])) as Record<BackupTable, number>;
}

/** Rows per table, as a sentence. */
export function backupSummary(rows: Readonly<Record<BackupTable, number>>): string {
  return BACKUP_TABLES.map((table) => `${rows[table].toLocaleString('en-US')} ${table}`).join(', ');
}
