import Database from 'better-sqlite3';
import path from 'node:path';
import schema from './schema.sql?raw';

let db: Database.Database | null = null;

export function openDb(dataDir: string): Database.Database {
  db = new Database(path.join(dataDir, 'grayzone.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  // Schema is idempotent (CREATE IF NOT EXISTS). TODO: add numbered
  // migrations once the schema starts changing between study runs.
  db.exec(schema);
  addColumnIfMissing(db, 'observations', 'observation_window_id', 'TEXT');
  addColumnIfMissing(db, 'objectives', 'project', 'TEXT');
  addColumnIfMissing(db, 'objectives', 'context', 'TEXT');
  addColumnIfMissing(db, 'objectives', 'expires_at', 'TEXT');
  addColumnIfMissing(db, 'actions', 'project', 'TEXT');
  addColumnIfMissing(db, 'detections', 'objective_ids_json', 'TEXT');
  addColumnIfMissing(db, 'proposals', 'objective_ids_json', 'TEXT');
  addColumnIfMissing(db, 'proposals', 'capabilities_json', 'TEXT');
  return db;
}

/** Stopgap until real migrations: columns added after a DB was first created. */
function addColumnIfMissing(
  d: Database.Database,
  table: string,
  column: string,
  type: string,
) {
  const cols = d.prepare(`PRAGMA table_info(${table})`).all() as {
    name: string;
  }[];
  if (!cols.some((c) => c.name === column))
    d.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
}

export function getDb(): Database.Database {
  if (!db) throw new Error('db not opened');
  return db;
}

export const now = () => new Date().toISOString();
