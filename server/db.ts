import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from './schema';

// Пресетные теги v1 (родительская спека): встроены в приложение,
// свободные пользователь создаёт сам.
const PRESET_TAGS = ['вход без сетапа', 'ранний выход', 'реванш после стопа'] as const;

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const migrationsFolder = resolve(repoRoot, 'drizzle');

export const DEFAULT_DB_PATH = resolve(repoRoot, 'data/txpips.db');

export function createDrizzle(dbPath: string) {
  if (dbPath !== ':memory:') {
    mkdirSync(dirname(dbPath), { recursive: true });
  }
  const sqlite = new Database(dbPath);
  // Local-first (ADR 0005): WAL держит чтения быстрыми при живой записи;
  // внешние ключи — на уровне движка, каскады тегов/заметок на них.
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  return drizzle(sqlite, { schema });
}

export function runMigrations(db: ReturnType<typeof createDrizzle>): void {
  migrate(db, { migrationsFolder });
}

export function seedPresetTags(db: ReturnType<typeof createDrizzle>): void {
  const now = new Date().toISOString();
  db
    .insert(schema.tags)
    .values(PRESET_TAGS.map((name) => ({ name, isPreset: true, createdAt: now })))
    .onConflictDoNothing({ target: schema.tags.name })
    .run();
}

export function distDir(): string {
  return resolve(repoRoot, 'dist');
}

export function hasBuiltSpa(): boolean {
  return existsSync(resolve(distDir(), 'index.html'));
}
