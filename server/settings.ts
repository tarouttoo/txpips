import { eq } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schema from './schema';
import { settings } from './schema';

type Db = BetterSQLite3Database<typeof schema>;

// Окно авто-склейки по умолчанию — 5 минут (ADR 0003); настраивается
// через PUT /api/settings/auto-glue-window.
export const DEFAULT_AUTO_GLUE_WINDOW_MIN = 5;
const AUTO_GLUE_WINDOW_KEY = 'autoGlueWindowMin';

export function getSetting(db: Db, key: string): string | null {
  const row = db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).get();
  return row?.value ?? null;
}

export function setSetting(db: Db, key: string, value: string): void {
  db.insert(settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: settings.key, set: { value } })
    .run();
}

/** Окно авто-склейки в минутах; по умолчанию — 5 (ADR 0003). */
export function getAutoGlueWindowMin(db: Db): number {
  const raw = getSetting(db, AUTO_GLUE_WINDOW_KEY);
  if (raw === null) return DEFAULT_AUTO_GLUE_WINDOW_MIN;
  const value = Number(raw);
  // Значение пишет только setAutoGlueWindowMin (валидация на входе),
  // здесь честная проверка вместо тихого фолбэка.
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`settings: некорректное значение «${AUTO_GLUE_WINDOW_KEY}»: ${raw}`);
  }
  return value;
}

/** Сохраняет окно авто-склейки в минутах (значение > 0 валидирует маршрут). */
export function setAutoGlueWindowMin(db: Db, windowMin: number): void {
  setSetting(db, AUTO_GLUE_WINDOW_KEY, String(windowMin));
}
