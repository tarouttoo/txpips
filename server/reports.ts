import { eq, isNotNull } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type * as schema from './schema';
import { journalWhere, type JournalFilters } from './journal';
import { positionTags, positions, setupTags, tags } from './schema';

type Db = BetterSQLite3Database<typeof schema>;
type PositionRow = typeof positions.$inferSelect;

// ---------------------------------------------------------------------------
// Отчёт недели/месяца (Ticket #13): итоги периода (PnL, число сделок/сетапов,
// winrate, PF, expectancy, средние МПУ/МПП), сравнение с предыдущим периодом
// (Δ PnL, Δ winrate), PnL по тегам и топ лучших/худших сделок.
//
// Период — по времени входа, ровно как фильтр журнала (server/journal.ts).
// Неделя начинается с понедельника (UTC), месяц — календарный (UTC).
// Метрики — по закрытым позициям (пустой Exit time — открыта, не считается);
// «число сделок» — закрытые позиции периода, «число сетапов» — сетапы,
// чей первый вход попал в период. МПУ$/МПП$ — аппроксимация
// |МПУ%| × объём / 100 (ADR 0004), в UI всегда помечается.
// ---------------------------------------------------------------------------

export type ReportPeriod = 'week' | 'month';

export class ReportError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReportError';
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export interface PeriodTotals {
  /** Сумма чистого PnL закрытых позиций периода. */
  pnlNet: number;
  /** Закрытых позиций в периоде. */
  trades: number;
  /** Сетапов с первым входом в периоде. */
  setups: number;
  wins: number;
  /** Доля прибыльных; null — закрытых нет. */
  winrate: number | null;
  /** Сумма прибылей / сумма убытков; null — убытков нет. */
  profitFactor: number | null;
  /** Средний чистый PnL на закрытую; null — закрытых нет. */
  expectancy: number | null;
  /** Средний |МПУ%| по закрытым с измеримым МПУ; null — таких нет. */
  avgMaePercent: number | null;
  /** Средний |МПП%|; null — измеримых нет. */
  avgMfePercent: number | null;
  /** Средняя МПУ$ — аппроксимация |МПУ%| × объём / 100; null — измеримых нет. */
  avgMaeUsd: number | null;
  /** Средняя МПП$ — аппроксимация; null — измеримых нет. */
  avgMfeUsd: number | null;
}

export interface TagPnl {
  tag: string;
  /** Сумма чистого PnL закрытых позиций с тегом (прямо или через сетап). */
  pnl: number;
  trades: number;
}

export interface ReportTrade {
  id: number;
  ticker: string;
  side: string;
  entryTime: string;
  exitTime: string | null;
  pnlNet: number;
}

export interface PeriodReport {
  period: ReportPeriod;
  /** Дата-якорь ГГГГ-ММ-ДД, от которой посчитан период. */
  anchorDate: string;
  from: string;
  to: string;
  previousFrom: string;
  previousTo: string;
  current: PeriodTotals;
  previous: PeriodTotals;
  /** Δ с предыдущим периодом; Δ winrate — null, если winrate не измерим. */
  delta: { pnlNet: number; winrate: number | null };
  /** PnL по тегам, по возрастанию PnL (самые дорогие ошибки — сверху). */
  byTag: TagPnl[];
  /** Топ лучших сделок (по убыванию PnL). */
  bestTrades: ReportTrade[];
  /** Топ худших сделок (по возрастанию PnL). */
  worstTrades: ReportTrade[];
}

/** Размер топа лучших/худших сделок в отчёте. */
export const REPORT_TOP_TRADES = 5;

function parseAnchor(raw: unknown): string {
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    // Без якоря — сегодняшний день по UTC (период «сейчас»).
    return new Date().toISOString().slice(0, 10);
  }
  if (typeof raw !== 'string' || !DATE_ONLY.test(raw.trim())) {
    throw new ReportError(
      'Параметр «date»: ожидалась дата ГГГГ-ММ-ДД (день периода, к которому строится отчёт)',
    );
  }
  const value = raw.trim();
  const ms = Date.parse(`${value}T00:00:00.000Z`);
  if (Number.isNaN(ms) || new Date(ms).toISOString().slice(0, 10) !== value) {
    throw new ReportError(`Параметр «date»: не удалось разобрать дату «${value}» (ГГГГ-ММ-ДД)`);
  }
  return value;
}

interface PeriodBounds {
  from: string;
  to: string;
}

function boundsOfDayBounds(startMs: number, endMs: number): PeriodBounds {
  return { from: new Date(startMs).toISOString(), to: new Date(endMs).toISOString() };
}

/** Границы периода (UTC ISO) и предыдущего периода такой же длины. */
export function periodBounds(
  period: ReportPeriod,
  anchorDate: string,
): { current: PeriodBounds; previous: PeriodBounds } {
  const anchorMs = Date.parse(`${anchorDate}T00:00:00.000Z`);
  if (period === 'week') {
    // Неделя с понедельника: (getUTCDay() + 6) % 7 — дней до понедельника.
    const daysSinceMonday = (new Date(anchorMs).getUTCDay() + 6) % 7;
    const monday = anchorMs - daysSinceMonday * DAY_MS;
    const nextMonday = monday + 7 * DAY_MS;
    return {
      current: boundsOfDayBounds(monday, nextMonday - 1),
      previous: boundsOfDayBounds(monday - 7 * DAY_MS, monday - 1),
    };
  }
  const anchor = new Date(anchorMs);
  const monthStart = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth(), 1);
  const nextMonthStart = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() + 1, 1);
  const prevMonthStart = Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - 1, 1);
  return {
    current: boundsOfDayBounds(monthStart, nextMonthStart - 1),
    previous: boundsOfDayBounds(prevMonthStart, monthStart - 1),
  };
}

function totalsOf(rows: PositionRow[], setups: number): PeriodTotals {
  const closed = rows.filter((row) => row.exitTime !== null && row.pnlNet !== null);
  const wins = closed.filter((row) => row.pnlNet! > 0).length;
  const pnlNet = closed.reduce((sum, row) => sum + row.pnlNet!, 0);
  const grossProfit = closed.reduce((sum, row) => (row.pnlNet! > 0 ? sum + row.pnlNet! : sum), 0);
  const grossLoss = closed.reduce((sum, row) => (row.pnlNet! < 0 ? sum - row.pnlNet! : sum), 0);

  // Средние экскурсии: МПУ% по закрытым с измеримым МПУ, МПУ$ — по тем,
  // у кого измерим ещё и объём (аппроксимация |МПУ%| × объём / 100).
  const maePercents = closed
    .filter((row) => row.maePercent !== null)
    .map((row) => Math.abs(row.maePercent!));
  const mfePercents = closed
    .filter((row) => row.mfePercent !== null)
    .map((row) => Math.abs(row.mfePercent!));
  const maeUsd = closed
    .filter((row) => row.maePercent !== null && row.notional !== null)
    .map((row) => (Math.abs(row.maePercent!) * row.notional!) / 100);
  const mfeUsd = closed
    .filter((row) => row.mfePercent !== null && row.notional !== null)
    .map((row) => (Math.abs(row.mfePercent!) * row.notional!) / 100);

  const average = (values: number[]): number | null =>
    values.length > 0 ? values.reduce((sum, value) => sum + value, 0) / values.length : null;

  return {
    pnlNet,
    trades: closed.length,
    setups,
    wins,
    winrate: closed.length > 0 ? wins / closed.length : null,
    profitFactor: grossLoss > 0 ? grossProfit / grossLoss : null,
    expectancy: closed.length > 0 ? pnlNet / closed.length : null,
    avgMaePercent: average(maePercents),
    avgMfePercent: average(mfePercents),
    avgMaeUsd: average(maeUsd),
    avgMfeUsd: average(mfeUsd),
  };
}

/** Сетапы, чей первый вход попал в период (та же семантика, что разрез «по сетапам»). */
function setupsCountIn(db: Db, bounds: PeriodBounds): number {
  const rows = db
    .select({ setupId: positions.setupId, entryTime: positions.entryTime })
    .from(positions)
    .where(isNotNull(positions.setupId))
    .all();
  const firstEntryBySetup = new Map<number, string>();
  for (const row of rows) {
    const known = firstEntryBySetup.get(row.setupId!);
    if (known === undefined || row.entryTime < known) firstEntryBySetup.set(row.setupId!, row.entryTime);
  }
  let count = 0;
  for (const entryTime of firstEntryBySetup.values()) {
    if (entryTime >= bounds.from && entryTime <= bounds.to) count += 1;
  }
  return count;
}

function positionsIn(db: Db, bounds: PeriodBounds): PositionRow[] {
  const filters: JournalFilters = {
    from: bounds.from,
    to: bounds.to,
    symbol: null,
    tag: null,
    side: null,
    profitable: null,
  };
  return db.select().from(positions).where(journalWhere(filters)).all();
}

/**
 * PnL по тегам за период: сумма чистого PnL закрытых позиций с тегом.
 * Тег считается и на самой позиции, и на её сетапе (правило журнала:
 * разметка паттерна на сетапе целиком видна его попыткам).
 */
function tagPnlRows(db: Db, rows: PositionRow[]): TagPnl[] {
  const directByPosition = new Map<number, Set<string>>();
  for (const link of db
    .select({ positionId: positionTags.positionId, name: tags.name })
    .from(positionTags)
    .innerJoin(tags, eq(tags.id, positionTags.tagId))
    .all()) {
    const set = directByPosition.get(link.positionId);
    if (set) set.add(link.name);
    else directByPosition.set(link.positionId, new Set([link.name]));
  }
  const namesBySetup = new Map<number, Set<string>>();
  for (const link of db
    .select({ setupId: setupTags.setupId, name: tags.name })
    .from(setupTags)
    .innerJoin(tags, eq(tags.id, setupTags.tagId))
    .all()) {
    const set = namesBySetup.get(link.setupId);
    if (set) set.add(link.name);
    else namesBySetup.set(link.setupId, new Set([link.name]));
  }

  const acc = new Map<string, { pnl: number; trades: number }>();
  for (const row of rows) {
    if (row.exitTime === null || row.pnlNet === null) continue;
    const names = new Set(directByPosition.get(row.id) ?? []);
    if (row.setupId !== null) for (const name of namesBySetup.get(row.setupId) ?? []) names.add(name);
    for (const tag of names) {
      const bucket = acc.get(tag);
      if (bucket) {
        bucket.pnl += row.pnlNet;
        bucket.trades += 1;
      } else {
        acc.set(tag, { pnl: row.pnlNet, trades: 1 });
      }
    }
  }
  return [...acc.entries()]
    .map(([tag, bucket]) => ({ tag, pnl: bucket.pnl, trades: bucket.trades }))
    .sort((a, b) => a.pnl - b.pnl || (a.tag < b.tag ? -1 : a.tag > b.tag ? 1 : 0));
}

function toReportTrade(row: PositionRow): ReportTrade {
  return {
    id: row.id,
    ticker: row.ticker,
    side: row.side,
    entryTime: row.entryTime,
    exitTime: row.exitTime,
    pnlNet: row.pnlNet!,
  };
}

/** Отчёт по запросу GET /api/reports/period?period=week|month&date=ГГГГ-ММ-ДД. */
export function buildPeriodReport(db: Db, query: Record<string, unknown>): PeriodReport {
  const periodRaw = query['period'];
  if (periodRaw !== 'week' && periodRaw !== 'month') {
    throw new ReportError('Параметр «period»: «week» (неделя) или «month» (месяц)');
  }
  const period = periodRaw;
  const anchorDate = parseAnchor(query['date']);
  const { current, previous } = periodBounds(period, anchorDate);

  const currentRows = positionsIn(db, current);
  const previousRows = positionsIn(db, previous);

  const currentTotals = totalsOf(currentRows, setupsCountIn(db, current));
  const previousTotals = totalsOf(previousRows, setupsCountIn(db, previous));

  const closedCurrent = currentRows
    .filter((row) => row.exitTime !== null && row.pnlNet !== null)
    .sort((a, b) => b.pnlNet! - a.pnlNet! || a.id - b.id);
  const closedCurrentWorstFirst = closedCurrent
    .slice()
    .sort((a, b) => a.pnlNet! - b.pnlNet! || a.id - b.id);

  return {
    period,
    anchorDate,
    from: current.from,
    to: current.to,
    previousFrom: previous.from,
    previousTo: previous.to,
    current: currentTotals,
    previous: previousTotals,
    delta: {
      pnlNet: currentTotals.pnlNet - previousTotals.pnlNet,
      winrate:
        currentTotals.winrate !== null && previousTotals.winrate !== null
          ? currentTotals.winrate - previousTotals.winrate
          : null,
    },
    byTag: tagPnlRows(db, currentRows),
    bestTrades: closedCurrent.slice(0, REPORT_TOP_TRADES).map(toReportTrade),
    worstTrades: closedCurrentWorstFirst.slice(0, REPORT_TOP_TRADES).map(toReportTrade),
  };
}
