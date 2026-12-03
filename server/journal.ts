import { and, asc, eq, gte, inArray, lte, sql, type SQL } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import type { InferSelectModel } from 'drizzle-orm';
import { notes, positionTags, positions, setupTags, setups, tags } from './schema';
import { maeUsdApprox, mfeUsdApprox, riskBase, rMultiple } from './risk';
import type * as schema from './schema';

type Db = BetterSQLite3Database<typeof schema>;

export type PositionRow = InferSelectModel<typeof positions>;
export type SetupRow = InferSelectModel<typeof setups>;
export type TagRow = InferSelectModel<typeof tags>;
export type NoteRow = InferSelectModel<typeof notes>;

// ---------------------------------------------------------------------------
// Фильтры журнала: период / символ / тег / сторона / прибыльность.
// Всё необязательное; несколько фильтров пересекаются (И).
// ---------------------------------------------------------------------------

export interface JournalFilters {
  from: string | null;
  to: string | null;
  symbol: string | null;
  tag: string | null;
  side: string | null;
  profitable: boolean | null;
}

export class JournalFilterError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalFilterError';
  }
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Граница периода: дата без времени означает целый день по UTC (from — с
 * 00:00:00.000, to — до 23:59:59.999); полная ISO-метка — как есть. Результат —
 * UTC ISO-строка одного формата с entryTime в базе, сравнение лексикографическое.
 */
function parseBound(raw: unknown, param: 'from' | 'to'): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  const value = raw.trim();
  const iso = DATE_ONLY.test(value)
    ? `${value}T${param === 'from' ? '00:00:00.000' : '23:59:59.999'}Z`
    : value;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) {
    throw new JournalFilterError(
      `Параметр «${param}»: не удалось разобрать дату «${value}» (ожидаются ГГГГ-ММ-ДД или ISO 8601)`,
    );
  }
  return new Date(ms).toISOString();
}

function readText(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  return raw.trim();
}

export function parseJournalFilters(query: Record<string, unknown>): JournalFilters {
  let profitable: boolean | null = null;
  const profitableRaw = query['profitable'];
  if (typeof profitableRaw === 'string' && profitableRaw !== '') {
    if (profitableRaw === 'true') profitable = true;
    else if (profitableRaw === 'false') profitable = false;
    else throw new JournalFilterError('Параметр «profitable»: ожидалось true или false');
  }
  return {
    from: parseBound(query['from'], 'from'),
    to: parseBound(query['to'], 'to'),
    symbol: readText(query['symbol']),
    tag: readText(query['tag']),
    side: readText(query['side']),
    profitable,
  };
}

/** Период — по времени входа (журнал хронологический по входам). */
export function journalWhere(filters: JournalFilters): SQL | undefined {
  const conditions: SQL[] = [];
  if (filters.from) conditions.push(gte(positions.entryTime, filters.from));
  if (filters.to) conditions.push(lte(positions.entryTime, filters.to));
  if (filters.symbol) conditions.push(sql`upper(${positions.ticker}) = upper(${filters.symbol})`);
  if (filters.side) conditions.push(sql`upper(${positions.side}) = upper(${filters.side})`);
  if (filters.profitable === true) conditions.push(sql`${positions.pnlNet} > 0`);
  if (filters.profitable === false) conditions.push(sql`${positions.pnlNet} < 0`);
  if (filters.tag) {
    // Тег ищем и на самой позиции, и на её сетапе: разметка паттерна на
    // сетапе целиком (user story 16) не должна прятать его попытки.
    const name = filters.tag;
    conditions.push(sql`(
      EXISTS (SELECT 1 FROM position_tags pt JOIN tags t ON t.id = pt.tag_id
              WHERE pt.position_id = ${positions.id} AND t.name = ${name})
      OR EXISTS (SELECT 1 FROM setup_tags st JOIN tags t ON t.id = st.tag_id
                 WHERE st.setup_id = ${positions.setupId} AND t.name = ${name})
    )`);
  }
  if (conditions.length === 0) return undefined;
  return and(...conditions);
}

// ---------------------------------------------------------------------------
// Представления журнала: строки позиций/сетапов с их тегами и заметками.
// ---------------------------------------------------------------------------

export interface PositionView extends PositionRow {
  /** Открытая позиция — пустой Exit time в выгрузке. */
  isOpen: boolean;
  /** МПУ$ — аппроксимация |МПУ%| × notional / 100 (ADR 0004). */
  maeUsd: number | null;
  /** МПП$ — аппроксимация |МПП%| × notional / 100. */
  mfeUsd: number | null;
  /** R позиции: чистый PnL / база риска; null — измерить нельзя. */
  rUsd: number | null;
  /** База R: «planned» — плановый риск, «mae» — МПУ$; null — базы нет. */
  rBasis: 'planned' | 'mae' | null;
  /** Теги, привязанные к позиции напрямую. */
  tags: TagRow[];
  /** Теги сетапа, в который входит позиция (наследование разметки паттерна). */
  setupTags: TagRow[];
  /** Заметки позиции в хронологическом порядке. */
  notes: NoteRow[];
}

export interface SetupView extends SetupRow {
  tags: TagRow[];
  notes: NoteRow[];
}

function sortByName(rows: TagRow[] | undefined): TagRow[] {
  return (rows ?? []).slice().sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function pushInto<T>(map: Map<number, T[]>, key: number, value: T): void {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

export function loadPositionViews(db: Db, rows: PositionRow[]): PositionView[] {
  const ids = rows.map((row) => row.id);
  const setupIds = [
    ...new Set(rows.map((row) => row.setupId).filter((id): id is number => id !== null)),
  ];

  const directTags = new Map<number, TagRow[]>();
  if (ids.length > 0) {
    const links = db
      .select({ positionId: positionTags.positionId, tag: tags })
      .from(positionTags)
      .innerJoin(tags, eq(tags.id, positionTags.tagId))
      .where(inArray(positionTags.positionId, ids))
      .all();
    for (const link of links) pushInto(directTags, link.positionId, link.tag);
  }

  const inheritedTags = new Map<number, TagRow[]>();
  if (setupIds.length > 0) {
    const links = db
      .select({ setupId: setupTags.setupId, tag: tags })
      .from(setupTags)
      .innerJoin(tags, eq(tags.id, setupTags.tagId))
      .where(inArray(setupTags.setupId, setupIds))
      .all();
    for (const link of links) pushInto(inheritedTags, link.setupId, link.tag);
  }

  const noteByPosition = new Map<number, NoteRow[]>();
  if (ids.length > 0) {
    const noteRows = db
      .select()
      .from(notes)
      .where(inArray(notes.positionId, ids))
      .orderBy(asc(notes.createdAt), asc(notes.id))
      .all();
    for (const note of noteRows) {
      if (note.positionId !== null) pushInto(noteByPosition, note.positionId, note);
    }
  }

  return rows.map((row) => {
    const base = riskBase(row);
    return {
      ...row,
      isOpen: row.exitTime === null,
      maeUsd: maeUsdApprox(row),
      mfeUsd: mfeUsdApprox(row),
      rUsd: rMultiple(row.pnlNet, base.riskUsd),
      rBasis: base.basis,
      tags: sortByName(directTags.get(row.id)),
      setupTags: row.setupId !== null ? sortByName(inheritedTags.get(row.setupId)) : [],
      notes: noteByPosition.get(row.id) ?? [],
    };
  });
}

export function loadSetupViews(db: Db, rows: SetupRow[]): SetupView[] {
  const ids = rows.map((row) => row.id);

  const tagBySetup = new Map<number, TagRow[]>();
  if (ids.length > 0) {
    const links = db
      .select({ setupId: setupTags.setupId, tag: tags })
      .from(setupTags)
      .innerJoin(tags, eq(tags.id, setupTags.tagId))
      .where(inArray(setupTags.setupId, ids))
      .all();
    for (const link of links) pushInto(tagBySetup, link.setupId, link.tag);
  }

  const noteBySetup = new Map<number, NoteRow[]>();
  if (ids.length > 0) {
    const noteRows = db
      .select()
      .from(notes)
      .where(inArray(notes.setupId, ids))
      .orderBy(asc(notes.createdAt), asc(notes.id))
      .all();
    for (const note of noteRows) {
      if (note.setupId !== null) pushInto(noteBySetup, note.setupId, note);
    }
  }

  return rows.map((row) => ({
    ...row,
    tags: sortByName(tagBySetup.get(row.id)),
    notes: noteBySetup.get(row.id) ?? [],
  }));
}
