import { sqliteTable, text, integer, real, primaryKey, index } from 'drizzle-orm/sqlite-core';

// Время хранится в UTC (ADR 0002): ISO 8601 UTC-строки в TEXT-колонках.
// Отпечаток сделки (ADR 0001): тег рынка + тикер + сторона + время входа.

export const importBatches = sqliteTable('import_batches', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  filename: text('filename').notNull(),
  totalRows: integer('total_rows').notNull().default(0),
  insertedRows: integer('inserted_rows').notNull().default(0),
  duplicateRows: integer('duplicate_rows').notNull().default(0),
  importedAt: text('imported_at').notNull(),
});

export const setups = sqliteTable('setups', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  ticker: text('ticker').notNull(),
  side: text('side').notNull(),
  // auto — склейка правилом ≤ 5 мин (ADR 0003), manual — ручная склейка.
  origin: text('origin').notNull().default('auto'),
  createdAt: text('created_at').notNull(),
});

// Настройки приложения (ключ-значение): окно авто-склейки и будущие.
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});

export const positions = sqliteTable(
  'positions',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    fingerprint: text('fingerprint').notNull().unique(),
    // Колонки строки CSV Tiger («Api key» — тег рынка, не хардкодить).
    marketTag: text('market_tag').notNull(),
    ticker: text('ticker').notNull(),
    side: text('side').notNull(),
    entryTime: text('entry_time').notNull(),
    // NULL — открытая позиция (пустой Exit time в выгрузке).
    exitTime: text('exit_time'),
    durationSec: integer('duration_sec'),
    qty: real('qty'),
    avgEntryPrice: real('avg_entry_price'),
    exitPrice: real('exit_price'),
    notional: real('notional'),
    turnover: real('turnover'),
    leverage: real('leverage'),
    // PNL — грязный, Profit ($) — чистый (− комиссии ± фандинг).
    pnlGross: real('pnl_gross'),
    pnlNet: real('pnl_net'),
    fees: real('fees'),
    funding: real('funding'),
    // Percent — к объёму позиции; Net profit (%) — к задействованной марже.
    percent: real('percent'),
    netProfitPercent: real('net_profit_percent'),
    // МПУ/МПП — экскурсии в процентах от объёма позиции.
    maePercent: real('mae_percent'),
    mfePercent: real('mfe_percent'),
    // Слоты Tiger храним как есть и не переиспользуем (теги/заметки — свои).
    category: text('category'),
    entryReasons: text('entry_reasons'),
    exitReasons: text('exit_reasons'),
    description: text('description'),
    conclusion: text('conclusion'),
    // Наши поля поверх CSV: плановый риск $ — база «планового» R (ADR 0004).
    plannedRiskUsd: real('planned_risk_usd'),
    // Ручное решение о склейке (glue/split): авто-правило такие позиции
    // не переклеивает — ручное переопределяет авторезультат (ADR 0003).
    glueManual: integer('glue_manual', { mode: 'boolean' }).notNull().default(false),
    setupId: integer('setup_id').references(() => setups.id, { onDelete: 'set null' }),
    importBatchId: integer('import_batch_id').references(() => importBatches.id, {
      onDelete: 'set null',
    }),
    createdAt: text('created_at').notNull(),
  },
  (table) => [
    index('positions_ticker_idx').on(table.ticker),
    index('positions_entry_time_idx').on(table.entryTime),
    index('positions_setup_idx').on(table.setupId),
  ],
);

export const tags = sqliteTable('tags', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  // Свободные теги создаёт пользователь; пресетные — встроенные.
  isPreset: integer('is_preset', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
});

export const positionTags = sqliteTable(
  'position_tags',
  {
    positionId: integer('position_id')
      .notNull()
      .references(() => positions.id, { onDelete: 'cascade' }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.positionId, table.tagId] })],
);

export const setupTags = sqliteTable(
  'setup_tags',
  {
    setupId: integer('setup_id')
      .notNull()
      .references(() => setups.id, { onDelete: 'cascade' }),
    tagId: integer('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (table) => [primaryKey({ columns: [table.setupId, table.tagId] })],
);

export const notes = sqliteTable(
  'notes',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    // Заметка привязана либо к позиции, либо к сетапу целиком.
    positionId: integer('position_id').references(() => positions.id, { onDelete: 'cascade' }),
    setupId: integer('setup_id').references(() => setups.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    createdAt: text('created_at').notNull(),
  },
  (table) => [index('notes_position_idx').on(table.positionId), index('notes_setup_idx').on(table.setupId)],
);
