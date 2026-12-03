import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schema from './schema';
import { getSetting, setSetting } from './settings';

type Db = BetterSQLite3Database<typeof schema>;

// Дашборд v1: фиксированная компоновка (набор плиток задан кодом), пользователь
// управляет только включённостью и порядком. Конфигурация живёт в таблице
// settings — доступ с телефона в той же Wi-Fi-сети видит тот же дашборд.

export const DASHBOARD_TILES = [
  'equity',
  'winrate',
  'profitFactor',
  'expectancy',
  'avgR',
  'extremes',
] as const;

export type DashboardTileId = (typeof DASHBOARD_TILES)[number];

export interface DashboardTileConfig {
  id: DashboardTileId;
  enabled: boolean;
}

export class DashboardConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DashboardConfigError';
  }
}

const TILES_KEY = 'dashboardTiles';

/** Конфигурация дашборда; без сохранённой — все плитки включены в базовом порядке. */
export function getDashboardTiles(db: Db): DashboardTileConfig[] {
  const raw = getSetting(db, TILES_KEY);
  if (raw === null) {
    return DASHBOARD_TILES.map((id) => ({ id, enabled: true }));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`settings: некорректное значение «${TILES_KEY}»: ${raw}`);
  }
  return validateTiles(parsed);
}

/** Сохраняет полный набор плиток (все известные ровно по разу); невалидный — ошибка. */
export function setDashboardTiles(db: Db, tiles: unknown): DashboardTileConfig[] {
  const validated = validateTiles(tiles);
  setSetting(db, TILES_KEY, JSON.stringify(validated));
  return validated;
}

function validateTiles(parsed: unknown): DashboardTileConfig[] {
  if (!Array.isArray(parsed) || parsed.length !== DASHBOARD_TILES.length) {
    throw new DashboardConfigError(
      `Конфигурация дашборда — полный набор плиток ровно по разу: ${DASHBOARD_TILES.join(', ')}`,
    );
  }
  const seen = new Set<string>();
  const result: DashboardTileConfig[] = [];
  for (const entry of parsed) {
    const id = typeof entry === 'object' && entry !== null ? (entry as { id?: unknown }).id : undefined;
    const enabled =
      typeof entry === 'object' && entry !== null ? (entry as { enabled?: unknown }).enabled : undefined;
    if (typeof id !== 'string' || !DASHBOARD_TILES.includes(id as DashboardTileId)) {
      throw new DashboardConfigError(
        `Неизвестная плитка дашборда: ${JSON.stringify(id)} (известны: ${DASHBOARD_TILES.join(', ')})`,
      );
    }
    if (typeof enabled !== 'boolean') {
      throw new DashboardConfigError(`Плитка «${id}»: поле «enabled» — булев флаг`);
    }
    if (seen.has(id)) {
      throw new DashboardConfigError(`Плитка «${id}» указана дважды`);
    }
    seen.add(id);
    result.push({ id: id as DashboardTileId, enabled });
  }
  return result;
}
