import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import * as schema from './schema.ts';

export interface AppDatabase {
  sqlite: Database.Database;
  db: BetterSQLite3Database<typeof schema>;
}

/**
 * DDL зеркалит drizzle-схему schema.ts (уникальность fingerprint —
 * контракт дедупликации, закреплён тестом повторного импорта).
 */
const DDL = `
CREATE TABLE IF NOT EXISTS import_batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  file_name TEXT,
  total INTEGER NOT NULL,
  added INTEGER NOT NULL,
  skipped INTEGER NOT NULL,
  imported_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,
  market_tag TEXT NOT NULL,
  ticker TEXT NOT NULL,
  side TEXT NOT NULL,
  entry_time TEXT NOT NULL,
  exit_time TEXT,
  duration_sec INTEGER,
  qty REAL,
  entry_price REAL,
  exit_price REAL,
  volume REAL,
  leverage REAL,
  pnl REAL,
  net_profit REAL,
  percent REAL,
  net_profit_percent REAL,
  commission REAL,
  funding REAL,
  mae_percent REAL,
  mfe_percent REAL,
  category TEXT,
  entry_reasons TEXT,
  exit_reasons TEXT,
  description TEXT,
  conclusion TEXT,
  import_batch_id INTEGER REFERENCES import_batches(id),
  imported_at TEXT NOT NULL
);
`;

/** Открывает локальную SQLite в режиме WAL (ADR 0005: local-first, без облака). */
export function openDatabase(dbPath: string): AppDatabase {
  const sqlite = new Database(dbPath);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  sqlite.exec(DDL);
  return { sqlite, db: drizzle(sqlite, { schema }) };
}
