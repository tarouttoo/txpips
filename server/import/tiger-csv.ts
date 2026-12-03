/**
 * Парсер CSV-выгрузки «Дневник трейдера → Мои сделки» Tiger.com
 * (ADR 0001: CSV вместо API; ADR 0002: офсет из ISO-строки, хранение UTC).
 *
 * Контракт (по реальному экспорту из samples/ — содержимое в код не
 * копируется, тесты читают файл по пути):
 *  - разделитель «;», значения без кавычек, первая непустая строка — заголовок;
 *  - колонки ищутся по именам заголовка: лишние игнорируются, отсутствовать
 *    могут необязательные, обязательные — Api key, Ticker, Side, Entry time;
 *  - `Api key` — тег рынка, парсер его заранее не знает;
 *  - `Entry time`/`Exit time` — ISO 8601 с офсетом; офсет берётся из самой
 *    строки стандартным ISO-парсингом, хранится UTC; время без офсета —
 *    отклонение (парсер никогда не угадывает пояс);
 *  - `Duration` — «1 h 12 min 35 sec» → секунды, удержание > 24 h поддержано;
 *  - `PNL` — грязный PnL; `Profit ($)` — чистый; `Percent` — к объёму
 *    позиции; `Net profit (%)` — к марже; `Funding` сохраняется;
 *  - пустой `Exit time` — толерантно: открытая позиция (null).
 */

export interface TigerPosition {
  marketTag: string;
  ticker: string;
  side: string;
  /** UTC ISO-8601. */
  entryTime: string;
  /** UTC ISO-8601; null — открытая позиция. */
  exitTime: string | null;
  durationSec: number | null;
  qty: number | null;
  entryPrice: number | null;
  exitPrice: number | null;
  volume: number | null;
  leverage: number | null;
  pnl: number | null;
  netProfit: number | null;
  percent: number | null;
  netProfitPercent: number | null;
  commission: number | null;
  funding: number | null;
  maePercent: number | null;
  mfePercent: number | null;
  category: string | null;
  entryReasons: string | null;
  exitReasons: string | null;
  description: string | null;
  conclusion: string | null;
}

export class TigerCsvError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TigerCsvError';
  }
}

type CellKind = 'text' | 'number' | 'time' | 'duration';

type ColumnSpec = {
  field: keyof TigerPosition;
  kind: CellKind;
};

/**
 * Имена колонок — нижний регистр точных заголовков выгрузки; алиасы — на
 * случай расхождений между версиями Tiger. Неизвестные колонки игнорируются.
 */
const COLUMNS: Record<string, ColumnSpec> = {
  'api key': { field: 'marketTag', kind: 'text' },
  ticker: { field: 'ticker', kind: 'text' },
  side: { field: 'side', kind: 'text' },
  'entry time': { field: 'entryTime', kind: 'time' },
  'exit time': { field: 'exitTime', kind: 'time' },
  duration: { field: 'durationSec', kind: 'duration' },
  qty: { field: 'qty', kind: 'number' },
  quantity: { field: 'qty', kind: 'number' },
  'entry price': { field: 'entryPrice', kind: 'number' },
  'open price': { field: 'entryPrice', kind: 'number' },
  'exit price': { field: 'exitPrice', kind: 'number' },
  'close price': { field: 'exitPrice', kind: 'number' },
  volume: { field: 'volume', kind: 'number' },
  turnover: { field: 'volume', kind: 'number' },
  leverage: { field: 'leverage', kind: 'number' },
  pnl: { field: 'pnl', kind: 'number' },
  'profit ($)': { field: 'netProfit', kind: 'number' },
  percent: { field: 'percent', kind: 'number' },
  'net profit (%)': { field: 'netProfitPercent', kind: 'number' },
  commission: { field: 'commission', kind: 'number' },
  'commission ($)': { field: 'commission', kind: 'number' },
  funding: { field: 'funding', kind: 'number' },
  'funding ($)': { field: 'funding', kind: 'number' },
  'mae (%)': { field: 'maePercent', kind: 'number' },
  'mae %': { field: 'maePercent', kind: 'number' },
  mae: { field: 'maePercent', kind: 'number' },
  'mfe (%)': { field: 'mfePercent', kind: 'number' },
  'mfe %': { field: 'mfePercent', kind: 'number' },
  mfe: { field: 'mfePercent', kind: 'number' },
  category: { field: 'category', kind: 'text' },
  'entry reasons': { field: 'entryReasons', kind: 'text' },
  'exit reasons': { field: 'exitReasons', kind: 'text' },
  description: { field: 'description', kind: 'text' },
  conclusion: { field: 'conclusion', kind: 'text' },
};

const REQUIRED_FIELDS: Array<{ field: keyof TigerPosition; header: string; label: string }> = [
  { field: 'marketTag', header: 'api key', label: 'Api key' },
  { field: 'ticker', header: 'ticker', label: 'Ticker' },
  { field: 'side', header: 'side', label: 'Side' },
  { field: 'entryTime', header: 'entry time', label: 'Entry time' },
];

const splitLine = (line: string): string[] => line.split(';').map((cell) => cell.trim());

export function parseTigerCsv(text: string): TigerPosition[] {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  const headerLineIndex = lines.findIndex((line) => line.trim() !== '');
  if (headerLineIndex === -1) {
    throw new TigerCsvError('Файл пуст: нет строки заголовка');
  }
  const headerCells = splitLine(lines[headerLineIndex]!);
  const missing = REQUIRED_FIELDS.filter(
    (required) => !headerCells.some((cell) => cell.toLowerCase() === required.header),
  );
  if (missing.length > 0) {
    throw new TigerCsvError(
      `Это не похоже на выгрузку Tiger «Мои сделки»: нет обязательных колонок: ` +
        missing.map((m) => `«${m.label}»`).join(', '),
    );
  }

  const indexByField = new Map<keyof TigerPosition, { spec: ColumnSpec; index: number; label: string }>();
  headerCells.forEach((cell, index) => {
    const spec = COLUMNS[cell.toLowerCase()];
    if (spec && !indexByField.has(spec.field)) {
      indexByField.set(spec.field, { spec, index, label: cell });
    }
  });

  const positions: TigerPosition[] = [];
  for (let i = headerLineIndex + 1; i < lines.length; i++) {
    const line = lines[i]!;
    if (line.trim() === '') continue;
    positions.push(parseRow(splitLine(line), indexByField, i + 1));
  }
  return positions;
}

function parseRow(
  cells: string[],
  indexByField: Map<keyof TigerPosition, { spec: ColumnSpec; index: number; label: string }>,
  rowNumber: number,
): TigerPosition {
  const position: TigerPosition = {
    marketTag: '',
    ticker: '',
    side: '',
    entryTime: '',
    exitTime: null,
    durationSec: null,
    qty: null,
    entryPrice: null,
    exitPrice: null,
    volume: null,
    leverage: null,
    pnl: null,
    netProfit: null,
    percent: null,
    netProfitPercent: null,
    commission: null,
    funding: null,
    maePercent: null,
    mfePercent: null,
    category: null,
    entryReasons: null,
    exitReasons: null,
    description: null,
    conclusion: null,
  };
  for (const [field, { spec, index, label }] of indexByField) {
    const value = parseCell(cells[index] ?? '', spec.kind, label, rowNumber);
    (position[field] as string | number | null) = value;
  }
  for (const { field, label } of REQUIRED_FIELDS) {
    const value = position[field];
    if (value === null || value === '') {
      throw new TigerCsvError(rowMessage(rowNumber, `пустое обязательное поле «${label}»`));
    }
  }
  return position;
}

function parseCell(raw: string, kind: CellKind, label: string, rowNumber: number): string | number | null {
  const value = raw.trim();
  if (value === '') return null;
  switch (kind) {
    case 'text':
      return value;
    case 'number':
      return parseNumber(value, label, rowNumber);
    case 'time':
      return parseIsoUtc(value, label, rowNumber);
    case 'duration':
      return parseDurationSec(value, rowNumber);
  }
}

/** «−1 234,56» и «−1,234.56» → число; запятая без точки — десятичный разделитель. */
function parseNumber(value: string, label: string, rowNumber: number): number {
  let cleaned = value.replace(/[\s\u00A0\u202F]/g, '');
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  if (lastComma !== -1 && lastDot !== -1) {
    // Правый разделитель — десятичный, левый — группировка разрядов.
    if (lastComma > lastDot) {
      cleaned = cleaned.replaceAll('.', '').replace(',', '.');
    } else {
      cleaned = cleaned.replaceAll(',', '');
    }
  } else if (lastComma !== -1) {
    cleaned = cleaned.replace(',', '.');
  }
  const parsed = Number(cleaned);
  if (!Number.isFinite(parsed)) {
    throw new TigerCsvError(rowMessage(rowNumber, `не удалось разобрать «${label}» как число: «${value}»`));
  }
  return parsed;
}

const OFFSET_END = /(?:Z|z|[+-]\d{2}:?\d{2})$/;

/** Офсет читается из самой строки, результат — UTC ISO-8601 (ADR 0002). */
function parseIsoUtc(value: string, label: string, rowNumber: number): string {
  if (!OFFSET_END.test(value)) {
    throw new TigerCsvError(
      rowMessage(rowNumber, `в «${label}» нет офсета часового пояса — ожидался ISO 8601 с офсетом: «${value}»`),
    );
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new TigerCsvError(rowMessage(rowNumber, `не удалось разобрать «${label}» как ISO 8601: «${value}»`));
  }
  return date.toISOString();
}

/** «1 h 12 min 35 sec» → 4355; «27 h 0 min 0 sec» → 97200 (> 24 h). */
function parseDurationSec(value: string, rowNumber: number): number | null {
  if (!/\d/.test(value)) return null; // «—» и подобные заглушки у открытых позиций
  let total = 0;
  let matched = false;
  for (const match of value.matchAll(/(\d+(?:[.,]\d+)?)\s*([a-zA-Zа-яА-ЯёЁ]+)/g)) {
    const amount = Number(match[1]!.replace(',', '.'));
    const factor = UNIT_SECONDS[match[2]!.toLowerCase()[0]!];
    if (factor === undefined) {
      throw new TigerCsvError(rowMessage(rowNumber, `не удалось разобрать «Duration»: «${value}»`));
    }
    total += amount * factor;
    matched = true;
  }
  if (!matched) {
    throw new TigerCsvError(rowMessage(rowNumber, `не удалось разобрать «Duration»: «${value}»`));
  }
  return Math.round(total);
}

/** Ключ — первая буква слова единицы: min→m→60, sec→s→1, hrs→h→3600, дней→д→86400. */
const UNIT_SECONDS: Record<string, number> = {
  d: 86_400,
  'д': 86_400,
  h: 3_600,
  'ч': 3_600,
  m: 60,
  'м': 60,
  s: 1,
  'с': 1,
};

function rowMessage(rowNumber: number, detail: string): string {
  return `Строка ${rowNumber}: ${detail}`;
}
