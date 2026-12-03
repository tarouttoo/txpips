import { integer, real, sqliteTable, text } from 'drizzle-orm/sqlite-core';

/**
 * Схема дневника (спека, ADR 0001/0005). Время — UTC ISO-строки (ADR 0002).
 * Полный список колонок позиций зеркалится DDL-ом в db.ts: DDL создаёт
 * таблицы, drizzle-схема типизирует запросы — держим их в согласии.
 */
export const importBatches = sqliteTable('import_batches', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  fileName: text('file_name'),
  total: integer('total').notNull(),
  added: integer('added').notNull(),
  skipped: integer('skipped').notNull(),
  importedAt: text('imported_at').notNull(),
});

export const positions = sqliteTable('positions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  /** Отпечаток сделки: тег рынка + тикер + сторона + время входа (UTC). */
  fingerprint: text('fingerprint').notNull().unique(),
  marketTag: text('market_tag').notNull(),
  ticker: text('ticker').notNull(),
  side: text('side').notNull(),
  entryTime: text('entry_time').notNull(),
  /** null — открытая позиция (пустой Exit time в выгрузке). */
  exitTime: text('exit_time'),
  durationSec: integer('duration_sec'),
  qty: real('qty'),
  entryPrice: real('entry_price'),
  exitPrice: real('exit_price'),
  /** Оборот — объём позиции, база процентов Percent. */
  volume: real('volume'),
  leverage: real('leverage'),
  /** Грязный PnL (до комиссий и фандинга). */
  pnl: real('pnl'),
  /** Чистый PnL — колонка «Profit ($)» Tiger. */
  netProfit: real('net_profit'),
  /** Percent — к объёму позиции; netProfitPercent — к марже. */
  percent: real('percent'),
  netProfitPercent: real('net_profit_percent'),
  commission: real('commission'),
  funding: real('funding'),
  /** МПУ/МПП в процентах от объёма позиции. */
  maePercent: real('mae_percent'),
  mfePercent: real('mfe_percent'),
  /** Слоты Tiger храним как есть и не переиспользуем (теги/заметки — свои). */
  category: text('category'),
  entryReasons: text('entry_reasons'),
  exitReasons: text('exit_reasons'),
  description: text('description'),
  conclusion: text('conclusion'),
  importBatchId: integer('import_batch_id').references(() => importBatches.id),
  importedAt: text('imported_at').notNull(),
});
