// DTO зеркалят схему БД (server/schema.ts) и представления журнала
// (server/journal.ts): время — UTC ISO-строки, показ конвертируется на
// клиенте (настройка профиля, не хардкод).
export interface Position {
  id: number;
  fingerprint: string;
  marketTag: string;
  ticker: string;
  side: string;
  entryTime: string;
  exitTime: string | null;
  durationSec: number | null;
  qty: number | null;
  avgEntryPrice: number | null;
  exitPrice: number | null;
  notional: number | null;
  turnover: number | null;
  leverage: number | null;
  pnlGross: number | null;
  pnlNet: number | null;
  fees: number | null;
  funding: number | null;
  percent: number | null;
  netProfitPercent: number | null;
  maePercent: number | null;
  mfePercent: number | null;
  // Слоты Tiger — хранятся as is (см. server/schema.ts).
  category: string | null;
  entryReasons: string | null;
  exitReasons: string | null;
  description: string | null;
  conclusion: string | null;
  plannedRiskUsd: number | null;
  setupId: number | null;
  importBatchId: number | null;
  createdAt: string;
  // Производные поля сервера.
  isOpen: boolean;
  /** МПУ$ — аппроксимация |МПУ%| × notional / 100 (ADR 0004). */
  maeUsd: number | null;
  /** МПП$ — аппроксимация |МПП%| × notional / 100. */
  mfeUsd: number | null;
  /** R позиции: чистый PnL / база риска. */
  rUsd: number | null;
  /** База R: «planned» — плановый риск, «mae» — МПУ$. */
  rBasis: 'planned' | 'mae' | null;
  /** Теги, привязанные к позиции напрямую. */
  tags: Tag[];
  /** Теги сетапа позиции (наследование разметки паттерна). */
  setupTags: Tag[];
  /** Заметки позиции в хронологическом порядке. */
  notes: Note[];
}

export interface SetupListItem {
  id: number;
  ticker: string;
  side: string;
  origin: 'auto' | 'manual';
  createdAt: string;
  attemptsCount: number;
  netPnl: number | null;
  firstEntryTime: string;
  lastExitTime: string | null;
  tags: Tag[];
  notes: Note[];
}

export interface Attempt {
  attemptNo: number;
  positionId: number;
  entryTime: string;
  exitTime: string | null;
  label: string;
  pnlNet: number | null;
}

export interface SetupCard {
  setup: { id: number; ticker: string; side: string; origin: 'auto' | 'manual'; createdAt: string };
  attempts: Attempt[];
  summary: {
    attempts: number;
    wins: number;
    losses: number;
    netPnl: number | null;
    firstEntryTime: string;
    lastExitTime: string | null;
  };
}

export interface Settings {
  autoGlueWindowMin: number;
}

export interface Tag {
  id: number;
  name: string;
  isPreset: boolean;
  createdAt: string;
}

export interface Note {
  id: number;
  positionId: number | null;
  setupId: number | null;
  body: string;
  createdAt: string;
}

/** Итог импорта — контракт ответа POST /api/imports (server/import/import-service.ts). */
export interface ImportSummary {
  batchId: number;
  fileName: string | null;
  total: number;
  added: number;
  skipped: number;
}

export interface JournalFilters {
  /** Дата ГГГГ-ММ-ДД означает целый день (UTC). */
  from?: string;
  to?: string;
  symbol?: string;
  /** Тег по имени: на позиции или на её сетапе. */
  tag?: string;
  side?: string;
  /** «true» — только прибыльные, «false» — только убыточные. */
  profitable?: string;
}

// ---------------------------------------------------------------------------
// Метрики и дашборд (Ticket #12): статистика по позициям/сетапам, плитки.
// ---------------------------------------------------------------------------

export type StatsBasis = 'positions' | 'setups';

export interface StatsMetrics {
  /** Закрытых в выборке. */
  total: number;
  wins: number;
  losses: number;
  /** Доля прибыльных, 0..1; null — нет закрытых. */
  winrate: number | null;
  /** Сумма прибылей / сумма убытков; null — убытков нет (UI рисует «∞»). */
  profitFactor: number | null;
  /** Средний чистый PnL на элемент. */
  expectancy: number | null;
  /** Средний R; при плановом риске — «плановый» (ADR 0004). */
  avgR: number | null;
  rCount: number;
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

export interface Stats {
  basis: StatsBasis;
  metrics: StatsMetrics;
  equity: { time: number; value: number }[];
  bestTrade: TradeExtreme | null;
  worstTrade: TradeExtreme | null;
  bestDay: DayExtreme | null;
  worstDay: DayExtreme | null;
}

export interface DashboardTile {
  id: string;
  enabled: boolean;
}

// ---------------------------------------------------------------------------
// Отчёт периода (Ticket #13): неделя/месяц с Δ-сравнением, PnL по тегам
// и топ лучших/худших сделок (server/reports.ts).
// ---------------------------------------------------------------------------

export type ReportPeriod = 'week' | 'month';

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
  /** Средний |МПУ%|; null — измеримых нет. */
  avgMaePercent: number | null;
  /** Средний |МПП%|; null — измеримых нет. */
  avgMfePercent: number | null;
  /** Средняя МПУ$ — аппроксимация |МПУ%| × объём / 100 (ADR 0004). */
  avgMaeUsd: number | null;
  /** Средняя МПП$ — аппроксимация. */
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
  bestTrades: ReportTrade[];
  worstTrades: ReportTrade[];
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) {
    throw new Error(await readError(res, path));
  }
  return (await res.json()) as T;
}

/** POST/PUT/PATCH/DELETE с JSON-телом; ошибка сервера ({ error }) — текстом исключения. */
async function request<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(path, {
    headers: { 'content-type': 'application/json' },
    ...init,
  });
  if (!res.ok) {
    throw new Error(await readError(res, path));
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function post<T>(path: string, payload: unknown): Promise<T> {
  return request<T>(path, { method: 'POST', body: JSON.stringify(payload) });
}

function sendJson<T>(path: string, method: 'POST' | 'PUT' | 'PATCH', body: unknown): Promise<T> {
  return request<T>(path, { method, body: JSON.stringify(body) });
}

async function readError(res: Response, path: string): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body.error === 'string') return body.error;
  } catch {
    // Тело не JSON — показываем только статус.
  }
  return `${path}: HTTP ${res.status}`;
}

export interface TagRef {
  tagId?: number;
  name?: string;
}

export const api = {
  /** Импорт выгрузки Tiger: тело — CSV (text/csv), имя файла — x-file-name. */
  importCsv: async (csvText: string, fileName?: string): Promise<ImportSummary> => {
    const res = await fetch('/api/imports', {
      method: 'POST',
      headers: {
        'content-type': 'text/csv',
        ...(fileName ? { 'x-file-name': fileName } : {}),
      },
      body: csvText,
    });
    if (!res.ok) {
      throw new Error(await readError(res, '/api/imports'));
    }
    return (await res.json()) as ImportSummary;
  },
  positions: async (filters: JournalFilters = {}): Promise<Position[]> => {
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined && value !== '') params.set(key, value);
    }
    const query = params.toString();
    const body = await getJson<{ positions: Position[] }>(
      query === '' ? '/api/positions' : `/api/positions?${query}`,
    );
    return body.positions;
  },
  setups: () => getJson<SetupListItem[]>('/api/setups'),
  setup: (id: number) => getJson<SetupCard>(`/api/setups/${id}`),
  glue: (positionIds: number[]) =>
    sendJson<SetupCard>('/api/setups/glue', 'POST', { positionIds }),
  split: (setupId: number, positionIds?: number[]) =>
    sendJson<{ removed: number; dissolved: boolean }>(
      `/api/setups/${setupId}/split`,
      'POST',
      positionIds === undefined ? {} : { positionIds },
    ),
  settings: () => getJson<Settings>('/api/settings'),
  setAutoGlueWindow: (windowMin: number) =>
    sendJson<Settings>('/api/settings/auto-glue-window', 'PUT', { windowMin }),
  tags: () => getJson<Tag[]>('/api/tags'),
  notes: () => getJson<Note[]>('/api/notes'),
  createTag: (name: string) => post<Tag>('/api/tags', { name }),
  attachPositionTag: (positionId: number, ref: TagRef) =>
    post<{ positionId: number; tagId: number }>(`/api/positions/${positionId}/tags`, ref),
  detachPositionTag: (positionId: number, tagId: number) =>
    request<void>(`/api/positions/${positionId}/tags/${tagId}`, { method: 'DELETE' }),
  attachSetupTag: (setupId: number, ref: TagRef) =>
    post<{ setupId: number; tagId: number }>(`/api/setups/${setupId}/tags`, ref),
  detachSetupTag: (setupId: number, tagId: number) =>
    request<void>(`/api/setups/${setupId}/tags/${tagId}`, { method: 'DELETE' }),
  addPositionNote: (positionId: number, body: string) =>
    post<Note>(`/api/positions/${positionId}/notes`, { body }),
  addSetupNote: (setupId: number, body: string) =>
    post<Note>(`/api/setups/${setupId}/notes`, { body }),
  updateNote: (noteId: number, body: string) =>
    request<Note>(`/api/notes/${noteId}`, { method: 'PATCH', body: JSON.stringify({ body }) }),
  deleteNote: (noteId: number) => request<void>(`/api/notes/${noteId}`, { method: 'DELETE' }),
  updatePosition: (positionId: number, patch: { plannedRiskUsd: number | null }) =>
    sendJson<Position>(`/api/positions/${positionId}`, 'PATCH', patch),
  stats: (basis: StatsBasis, filters: JournalFilters = {}): Promise<Stats> => {
    const params = new URLSearchParams({ basis });
    for (const [key, value] of Object.entries(filters)) {
      if (value !== undefined && value !== '') params.set(key, value);
    }
    return getJson<Stats>(`/api/stats?${params.toString()}`);
  },
  dashboardTiles: () => getJson<{ tiles: DashboardTile[] }>('/api/dashboard'),
  setDashboardTiles: (tiles: DashboardTile[]) =>
    sendJson<{ tiles: DashboardTile[] }>('/api/dashboard', 'PUT', { tiles }),
  periodReport: (period: ReportPeriod, date?: string) => {
    const params = new URLSearchParams({ period });
    if (date) params.set('date', date);
    return getJson<PeriodReport>(`/api/reports/period?${params.toString()}`);
  },
};
