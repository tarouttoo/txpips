import { asc, eq, isNotNull, isNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schema from './schema';
import { journalWhere, type JournalFilters } from './journal';
import { positionTags, positions, setupTags, setups, tags } from './schema';
import { riskBase, rMultiple } from './risk';

type Db = BetterSQLite3Database<typeof schema>;
type PositionRow = typeof positions.$inferSelect;

// Метрики v1 (Ticket #12): winrate, профит-фактор, expectancy, средний R —
// по позициям и по сетапам (переключатель разреза), кривая эквити
// (кумулятивный чистый PnL), лучшая/худшая сделка и лучший/худший день.
// В статистику попадают только закрытые позиции (пустой Exit time — открыта).

export type StatsBasis = 'positions' | 'setups';

/** Элемент статистики: позиция или логический трейд (сетап/одиночная). */
interface StatsItem {
  /** Позиция — id позиции; сетап — id сетапа. */
  id: number;
  ticker: string;
  side: string;
  /** Первый вход (у сетапа — первой попытки). */
  entryTime: string;
  /** Последний выход; null — закрытых выходов нет. */
  exitTime: string | null;
  /** Чистый PnL; null — закрывать ещё нечего. */
  pnlNet: number | null;
  /** База R (ADR 0004): плановый риск, иначе МПУ$-аппроксимация. */
  riskUsd: number | null;
  riskBasis: 'planned' | 'mae' | null;
  /** Число попыток: 1 для позиции. */
  attemptsCount: number;
  /** Имена тегов (для фильтра по тегу в разрезе сетапов). */
  tags: string[];
}

export interface StatsMetrics {
  /** Закрытых в выборке. */
  total: number;
  wins: number;
  losses: number;
  /** Доля прибыльных, 0..1; null — нет закрытых. */
  winrate: number | null;
  /** Сумма прибылей / сумма убытков; null — убытков нет. */
  profitFactor: number | null;
  /** Средний чистый PnL на элемент; null — нет закрытых. */
  expectancy: number | null;
  /** Средний R по элементам с измеримой базой; null — таких нет. */
  avgR: number | null;
  /** У скольких элементов R измерим. */
  rCount: number;
  /** Из них по плановому риску (пометка «плановый»). */
  plannedRCount: number;
}

export interface TradeExtreme {
  id: number;
  ticker: string;
  side: string;
  entryTime: string;
  exitTime: string | null;
  pnlNet: number;
  attemptsCount: number;
}

export interface DayExtreme {
  /** UTC-день выхода, ГГГГ-ММ-ДД. */
  day: string;
  pnl: number;
  trades: number;
}

export interface EquityPoint {
  /** Секунды UTC (UTCTimestamp Lightweight Charts). */
  time: number;
  value: number;
}

export interface StatsResponse {
  basis: StatsBasis;
  metrics: StatsMetrics;
  equity: EquityPoint[];
  bestTrade: TradeExtreme | null;
  worstTrade: TradeExtreme | null;
  bestDay: DayExtreme | null;
  worstDay: DayExtreme | null;
}

/** Элемент статистики из строки позиции. */
function positionStatsItem(row: PositionRow, tags: string[] = []): StatsItem {
  const base = riskBase(row);
  return {
    id: row.id,
    ticker: row.ticker,
    side: row.side,
    entryTime: row.entryTime,
    exitTime: row.exitTime,
    pnlNet: row.pnlNet,
    riskUsd: base.riskUsd,
    riskBasis: base.basis,
    attemptsCount: 1,
    tags,
  };
}

/**
 * Элементы статистики по сетапам: каждый сетап — логический трейд (сводка по
 * попыткам), позиции вне сетапов считаются одиночными трейдами, чтобы разрез
 * «по сетапам» не терял ни одну сделку. Риск сетапа — сумма баз попыток:
 * плановый риск превалирует (пометка «плановый», если есть хоть одна).
 */
export function setupStatsItems(db: Db): StatsItem[] {
  const setupRows = db.select().from(setups).all();
  const members = db
    .select()
    .from(positions)
    .where(isNotNull(positions.setupId))
    .orderBy(asc(positions.entryTime), asc(positions.id))
    .all();
  const freePositions = db.select().from(positions).where(isNull(positions.setupId)).all();

  const bySetup = new Map<number, PositionRow[]>();
  for (const row of members) {
    const chain = bySetup.get(row.setupId!);
    if (chain) chain.push(row);
    else bySetup.set(row.setupId!, [row]);
  }

  // Имена тегов для фильтра по тегу: теги сетапа + теги его попыток
  // (зеркало правила журнала: разметка попытки видна в её сетапе).
  const namesBySetup = new Map<number, Set<string>>();
  const namesByPosition = new Map<number, Set<string>>();
  const setupTagLinks = db
    .select({ setupId: setupTags.setupId, name: tags.name })
    .from(setupTags)
    .innerJoin(tags, eq(tags.id, setupTags.tagId))
    .all();
  for (const link of setupTagLinks) {
    pushName(namesBySetup, link.setupId, link.name);
  }
  const positionTagLinks = db
    .select({ positionId: positionTags.positionId, setupId: positions.setupId, name: tags.name })
    .from(positionTags)
    .innerJoin(tags, eq(tags.id, positionTags.tagId))
    .innerJoin(positions, eq(positions.id, positionTags.positionId))
    .all();
  for (const link of positionTagLinks) {
    pushName(namesByPosition, link.positionId, link.name);
    if (link.setupId !== null) pushName(namesBySetup, link.setupId, link.name);
  }

  // Сетап без попыток (например, fixture без членов) — не логический трейд:
  // в разрез «по сетапам» он не попадает.
  return [
    ...setupRows
      .filter((setup) => bySetup.has(setup.id))
      .map((setup) => ({
        ...aggregateStatsItem(setup.id, setup.ticker, setup.side, bySetup.get(setup.id)!),
        tags: [...(namesBySetup.get(setup.id) ?? [])],
      })),
    ...freePositions.map((row) => positionStatsItem(row, [...(namesByPosition.get(row.id) ?? [])])),
  ];
}

function pushName(map: Map<number, Set<string>>, key: number, name: string): void {
  const set = map.get(key);
  if (set) set.add(name);
  else map.set(key, new Set([name]));
}

function aggregateStatsItem(
  id: number,
  ticker: string,
  side: string,
  chain: PositionRow[],
): StatsItem {
  const closed = chain.filter((row) => row.exitTime !== null);
  const pnls = closed.map((row) => row.pnlNet).filter((pnl): pnl is number => pnl !== null);
  const exits = closed.map((row) => row.exitTime).filter((exit): exit is string => exit !== null);

  let riskUsd = 0;
  let riskBasis: 'planned' | 'mae' | null = null;
  for (const row of closed) {
    const base = riskBase(row);
    if (base.riskUsd !== null) riskUsd += base.riskUsd;
    if (base.basis === 'planned') riskBasis = 'planned';
    else if (riskBasis === null && base.basis === 'mae') riskBasis = 'mae';
  }

  return {
    id,
    ticker,
    side,
    entryTime: chain[0]!.entryTime,
    exitTime: exits.length > 0 ? exits.reduce((a, b) => (Date.parse(a) > Date.parse(b) ? a : b)) : null,
    pnlNet: pnls.length > 0 ? pnls.reduce((sum, pnl) => sum + pnl, 0) : null,
    riskUsd: riskBasis !== null && riskUsd > 0 ? riskUsd : null,
    riskBasis,
    attemptsCount: chain.length,
    tags: [],
  };
}

/** Фильтры журнала поверх готовых элементов (разрез «по сетапам»). */
export function filterStatsItems(items: StatsItem[], filters: JournalFilters): StatsItem[] {
  return items.filter((item) => {
    if (filters.from && item.entryTime < filters.from) return false;
    if (filters.to && item.entryTime > filters.to) return false;
    if (filters.symbol && item.ticker.toUpperCase() !== filters.symbol.toUpperCase()) return false;
    if (filters.side && item.side.toUpperCase() !== filters.side.toUpperCase()) return false;
    if (filters.profitable === true && (item.pnlNet === null || item.pnlNet <= 0)) return false;
    if (filters.profitable === false && (item.pnlNet === null || item.pnlNet >= 0)) return false;
    if (filters.tag && !item.tags.includes(filters.tag)) return false;
    return true;
  });
}

/** Метрики, кривая эквити и крайние значения по готовым элементам. */
export function computeStats(items: StatsItem[], basis: StatsBasis): StatsResponse {
  const closed = items
    .filter((item) => item.exitTime !== null && item.pnlNet !== null)
    .sort((a, b) => Date.parse(a.exitTime!) - Date.parse(b.exitTime!) || a.id - b.id);

  const total = closed.length;
  const wins = closed.filter((item) => item.pnlNet! > 0).length;
  const losses = closed.filter((item) => item.pnlNet! < 0).length;
  const sumPnl = closed.reduce((sum, item) => sum + item.pnlNet!, 0);
  const grossProfit = closed.reduce((sum, item) => (item.pnlNet! > 0 ? sum + item.pnlNet! : sum), 0);
  const grossLoss = closed.reduce((sum, item) => (item.pnlNet! < 0 ? sum - item.pnlNet! : sum), 0);

  const rs = closed
    .map((item) => ({ r: rMultiple(item.pnlNet, item.riskUsd), basis: item.riskBasis }))
    .filter((entry): entry is { r: number; basis: 'planned' | 'mae' | null } => entry.r !== null);

  // Кривая эквити: выходы по времени, секунды в одной точке схлопываются.
  const equity: EquityPoint[] = [];
  let cumulative = 0;
  for (const item of closed) {
    cumulative += item.pnlNet!;
    const time = Math.floor(Date.parse(item.exitTime!) / 1000);
    const last = equity[equity.length - 1];
    if (last && last.time === time) last.value = cumulative;
    else equity.push({ time, value: cumulative });
  }

  // Дни — по UTC-дате выхода: результат реализуется в день закрытия.
  const byDay = new Map<string, { pnl: number; trades: number }>();
  for (const item of closed) {
    const day = item.exitTime!.slice(0, 10);
    const bucket = byDay.get(day);
    if (bucket) {
      bucket.pnl += item.pnlNet!;
      bucket.trades += 1;
    } else {
      byDay.set(day, { pnl: item.pnlNet!, trades: 1 });
    }
  }

  const toExtreme = (item: StatsItem): TradeExtreme => ({
    id: item.id,
    ticker: item.ticker,
    side: item.side,
    entryTime: item.entryTime,
    exitTime: item.exitTime,
    pnlNet: item.pnlNet!,
    attemptsCount: item.attemptsCount,
  });

  return {
    basis,
    metrics: {
      total,
      wins,
      losses,
      winrate: total > 0 ? wins / total : null,
      profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
      expectancy: total > 0 ? sumPnl / total : null,
      avgR: rs.length > 0 ? rs.reduce((sum, entry) => sum + entry.r, 0) / rs.length : null,
      rCount: rs.length,
      plannedRCount: rs.filter((entry) => entry.basis === 'planned').length,
    },
    equity,
    bestTrade: total > 0 ? toExtreme(closed.reduce((a, b) => (b.pnlNet! > a.pnlNet! ? b : a))) : null,
    worstTrade: total > 0 ? toExtreme(closed.reduce((a, b) => (b.pnlNet! < a.pnlNet! ? b : a))) : null,
    bestDay: bestDayOf(byDay, true),
    worstDay: bestDayOf(byDay, false),
  };
}

/** Лучший (или худший) день: максимум/минимум суммы PnL, при равенстве — более ранний день. */
function bestDayOf(byDay: Map<string, { pnl: number; trades: number }>, best: boolean): DayExtreme | null {
  let winner: DayExtreme | null = null;
  for (const [day, bucket] of [...byDay.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const candidate: DayExtreme = { day, pnl: bucket.pnl, trades: bucket.trades };
    if (
      winner === null ||
      (best ? candidate.pnl > winner.pnl : candidate.pnl < winner.pnl)
    ) {
      winner = candidate;
    }
  }
  return winner;
}

// Позиционный разрез идёт через SQL-фильтры журнала — ровно те же правила,
// что у GET /api/positions (период/символ/тег/сторона/прибыльность).
export function positionStatsItems(db: Db, filters: JournalFilters): StatsItem[] {
  const rows = db.select().from(positions).where(journalWhere(filters)).all();
  return rows.map((row) => positionStatsItem(row));
}
