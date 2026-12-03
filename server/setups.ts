import { asc, eq, inArray, isNotNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schema from './schema';
import { loadSetupViews, type NoteRow, type TagRow } from './journal';
import { positions, setups } from './schema';
import { getAutoGlueWindowMin } from './settings';

type Db = BetterSQLite3Database<typeof schema>;
type PositionRow = typeof positions.$inferSelect;
type SetupRow = typeof setups.$inferSelect;

/** Нарушение правил ручных операций — маршрут отвечает 400. */
export class GlueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GlueError';
  }
}

// Метки попыток в хронологии карточки (спека: «попытка 1 — стоп → … →
// основной вход → выход»). Убыточная попытка — «стоп»; прибыльная —
// «профит», последняя прибыльная — «основной вход»; без выхода — «открыта».
const STOP_LABEL = 'стоп';
const WIN_LABEL = 'профит';
const MAIN_ENTRY_LABEL = 'основной вход';
const OPEN_LABEL = 'открыта';

export interface AttemptView {
  attemptNo: number;
  positionId: number;
  entryTime: string;
  exitTime: string | null;
  label: string;
  pnlNet: number | null;
}

export interface SetupCardView {
  setup: Pick<SetupRow, 'id' | 'ticker' | 'side' | 'origin' | 'createdAt'>;
  attempts: AttemptView[];
  summary: {
    attempts: number;
    wins: number;
    losses: number;
    /** Чистый PnL закрытых попыток; null — закрытых ещё нет. */
    netPnl: number | null;
    firstEntryTime: string;
    lastExitTime: string | null;
  };
}

export interface SetupListItem {
  id: number;
  ticker: string;
  side: string;
  origin: string;
  createdAt: string;
  attemptsCount: number;
  netPnl: number | null;
  firstEntryTime: string;
  lastExitTime: string | null;
  tags: TagRow[];
  notes: NoteRow[];
}

/**
 * Цепочка порвалась: у предыдущей попытки нет закрытия (открытая позиция —
 * разрыв close→open не измерить) либо пауза больше окна.
 */
function chainBreaks(prev: PositionRow, next: PositionRow, windowMs: number): boolean {
  if (prev.exitTime === null) return true;
  return Date.parse(next.entryTime) - Date.parse(prev.exitTime) > windowMs;
}

/**
 * Пересчёт авто-склейки (ADR 0003): авторские сетапы стираются и заново
 * выводятся правилом «тот же символ + то же направление + пауза close→open
 * ≤ окна». Позиции с ручным решением (glueManual) и ручные сетапы не
 * трогаются — ручное переопределяет авторезультат. Транзакция — на
 * вызывающей стороне (импорт, смена окна), здесь она не открывается.
 */
export function recomputeAutoSetups(db: Db): void {
  const windowMs = getAutoGlueWindowMin(db) * 60_000;

  // Сброс авторазметки: удаление авторских сетапов обнуляет setup_id
  // позиций по внешнему ключу (onDelete: 'set null').
  const autoSetups = db.select({ id: setups.id }).from(setups).where(eq(setups.origin, 'auto')).all();
  for (const setup of autoSetups) {
    db.delete(setups).where(eq(setups.id, setup.id)).run();
  }

  const candidates = db
    .select()
    .from(positions)
    .where(eq(positions.glueManual, false))
    .orderBy(asc(positions.entryTime), asc(positions.id))
    .all();

  const groups = new Map<string, PositionRow[]>();
  for (const position of candidates) {
    const key = `${position.ticker}\n${position.side}`;
    const group = groups.get(key);
    if (group) group.push(position);
    else groups.set(key, [position]);
  }

  const createdAt = new Date().toISOString();
  for (const group of groups.values()) {
    let chain: PositionRow[] = [];
    const flush = (): void => {
      if (chain.length < 2) {
        chain = [];
        return;
      }
      const created = db
        .insert(setups)
        .values({ ticker: chain[0]!.ticker, side: chain[0]!.side, origin: 'auto', createdAt })
        .returning({ id: setups.id })
        .get();
      if (!created) throw new Error('setups: INSERT … RETURNING не вернул строку');
      db.update(positions)
        .set({ setupId: created.id })
        .where(inArray(positions.id, chain.map((p) => p.id)))
        .run();
      chain = [];
    };
    let prev: PositionRow | null = null;
    for (const position of group) {
      if (prev !== null && chainBreaks(prev, position, windowMs)) flush();
      chain.push(position);
      prev = position;
    }
    flush();
  }
}

/** Сетапы, оставшиеся без позиций, удаляются (сбитый FK — не мусор в базе). */
function deleteEmptiedSetups(db: Db, setupIds: Array<number | null>): void {
  const ids = [...new Set(setupIds)].filter((id): id is number => id !== null);
  for (const id of ids) {
    const remaining = db.select({ id: positions.id }).from(positions).where(eq(positions.setupId, id)).all();
    if (remaining.length === 0) {
      db.delete(setups).where(eq(setups.id, id)).run();
    }
  }
}

/**
 * Ручная склейка позиций в один сетап (origin manual): любой выбор одного
 * символа и направления — без окна, ручное правило свободно. Участники
 * получают glueManual — авто-правило их больше не переклеивает.
 */
export function gluePositions(db: Db, positionIds: number[]): { setupId: number } {
  const uniqueIds = [...new Set(positionIds)];
  if (uniqueIds.length < 2) {
    throw new GlueError('Для склейки нужны минимум две позиции');
  }
  return db.transaction((tx) => {
    const rows = tx.select().from(positions).where(inArray(positions.id, uniqueIds)).all();
    const missing = uniqueIds.filter((id) => !rows.some((row) => row.id === id));
    if (missing.length > 0) {
      throw new GlueError(`Позиции не найдены: ${missing.join(', ')}`);
    }
    const tickers = new Set(rows.map((row) => row.ticker));
    const sides = new Set(rows.map((row) => row.side));
    if (tickers.size > 1 || sides.size > 1) {
      throw new GlueError('Склеить можно только позиции одного символа и одного направления');
    }
    const first = rows[0]!;
    const created = tx
      .insert(setups)
      .values({ ticker: first.ticker, side: first.side, origin: 'manual', createdAt: new Date().toISOString() })
      .returning({ id: setups.id })
      .get();
    if (!created) throw new Error('setups: INSERT … RETURNING не вернул строку');
    tx.update(positions)
      .set({ setupId: created.id, glueManual: true })
      .where(inArray(positions.id, uniqueIds))
      .run();
    deleteEmptiedSetups(tx, rows.map((row) => row.setupId));
    return { setupId: created.id };
  });
}

/**
 * Ручная разклейка: positionIds === null — сетап разворачивается целиком,
 * иначе из него убирают перечисленные позиции. Убранные получают glueManual
 * (авто-правило не переклеивает), опустевший сетап удаляется.
 * Возвращает null, если сетапа с таким id нет.
 */
export function splitSetup(
  db: Db,
  setupId: number,
  positionIds: number[] | null,
): { removed: number; dissolved: boolean } | null {
  return db.transaction((tx) => {
    const setup = tx.select().from(setups).where(eq(setups.id, setupId)).get();
    if (!setup) return null;

    let removed: PositionRow[];
    if (positionIds === null) {
      removed = tx.select().from(positions).where(eq(positions.setupId, setupId)).all();
    } else {
      const uniqueIds = [...new Set(positionIds)];
      const found = tx.select().from(positions).where(inArray(positions.id, uniqueIds)).all();
      const missing = uniqueIds.filter((id) => !found.some((row) => row.id === id));
      if (missing.length > 0) {
        throw new GlueError(`Позиции не найдены: ${missing.join(', ')}`);
      }
      const foreign = found.find((row) => row.setupId !== setupId);
      if (foreign) {
        throw new GlueError(`Позиция ${foreign.id} не входит в сетап ${setupId}`);
      }
      removed = found;
    }

    if (removed.length > 0) {
      tx.update(positions)
        .set({ setupId: null, glueManual: true })
        .where(inArray(positions.id, removed.map((row) => row.id)))
        .run();
    }
    const remaining = tx
      .select({ id: positions.id })
      .from(positions)
      .where(eq(positions.setupId, setupId))
      .all();
    const dissolved = remaining.length === 0;
    if (dissolved) {
      tx.delete(setups).where(eq(setups.id, setupId)).run();
    }
    return { removed: removed.length, dissolved };
  });
}

function label(position: PositionRow, isMainEntry: boolean): string {
  if (position.exitTime === null) return OPEN_LABEL;
  if (position.pnlNet !== null && position.pnlNet < 0) return STOP_LABEL;
  return isMainEntry ? MAIN_ENTRY_LABEL : WIN_LABEL;
}

function summaryOf(chain: PositionRow[]): SetupCardView['summary'] {
  const closed = chain.filter((position) => position.exitTime !== null);
  const netPnls = chain.map((position) => position.pnlNet).filter((pnl): pnl is number => pnl !== null);
  const exits = closed.map((position) => position.exitTime).filter((exit): exit is string => exit !== null);
  return {
    attempts: chain.length,
    wins: chain.filter((position) => position.pnlNet !== null && position.pnlNet > 0).length,
    losses: chain.filter((position) => position.pnlNet !== null && position.pnlNet < 0).length,
    netPnl: netPnls.length > 0 ? netPnls.reduce((sum, pnl) => sum + pnl, 0) : null,
    firstEntryTime: chain[0]!.entryTime,
    lastExitTime: exits.length > 0 ? exits.reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b)) : null,
  };
}

/** Карточка сетапа: setup + хронология попыток + сводка; null — нет такого. */
export function setupCard(db: Db, setupId: number): SetupCardView | null {
  const setup = db.select().from(setups).where(eq(setups.id, setupId)).get();
  if (!setup) return null;
  const chain = db
    .select()
    .from(positions)
    .where(eq(positions.setupId, setupId))
    .orderBy(asc(positions.entryTime), asc(positions.id))
    .all();
  if (chain.length === 0) {
    throw new Error(`setupCard: сетап ${setupId} без позиций`);
  }
  // Последняя прибыльная закрытая попытка — «основной вход» (спека:
  // «попытка 1 — стоп → попытка 2 — стоп → основной вход → выход»).
  const mainEntryIndex = chain.findLastIndex(
    (position) => position.exitTime !== null && (position.pnlNet ?? 0) >= 0,
  );
  const attempts = chain.map((position, index) => ({
    attemptNo: index + 1,
    positionId: position.id,
    entryTime: position.entryTime,
    exitTime: position.exitTime,
    label: label(position, index === mainEntryIndex),
    pnlNet: position.pnlNet,
  }));
  return { setup, attempts, summary: summaryOf(chain) };
}

/** Список сетапов со сводками и разметкой (теги/заметки), новые сверху (по первой попытке). */
export function setupList(db: Db): SetupListItem[] {
  const rows = db.select().from(setups).all();
  const views = new Map(loadSetupViews(db, rows).map((view) => [view.id, view]));
  const members = db
    .select()
    .from(positions)
    .where(isNotNull(positions.setupId))
    .orderBy(asc(positions.entryTime), asc(positions.id))
    .all();
  const bySetup = new Map<number, PositionRow[]>();
  for (const position of members) {
    const chain = bySetup.get(position.setupId!);
    if (chain) chain.push(position);
    else bySetup.set(position.setupId!, [position]);
  }
  const items = rows.map((setup) => {
    const chain = bySetup.get(setup.id);
    // Сетап без попыток (например, только что созданный вручную до выбора
    // позиций) — не ошибка: нулевая сводка, границы по createdAt.
    const summary = chain
      ? summaryOf(chain)
      : {
          attempts: 0,
          wins: 0,
          losses: 0,
          netPnl: null,
          firstEntryTime: setup.createdAt,
          lastExitTime: null,
        };
    const view = views.get(setup.id);
    return {
      id: setup.id,
      ticker: setup.ticker,
      side: setup.side,
      origin: setup.origin,
      createdAt: setup.createdAt,
      attemptsCount: summary.attempts,
      netPnl: summary.netPnl,
      firstEntryTime: summary.firstEntryTime,
      lastExitTime: summary.lastExitTime,
      tags: view?.tags ?? [],
      notes: view?.notes ?? [],
    };
  });
  return items.sort(
    (a, b) => Date.parse(b.firstEntryTime) - Date.parse(a.firstEntryTime) || b.id - a.id,
  );
}
