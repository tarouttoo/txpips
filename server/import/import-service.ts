import { inArray } from 'drizzle-orm';
import type { BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { importBatches, positions } from '../schema';
import type * as schema from '../schema';
import { recomputeAutoSetups } from '../setups';
import { parseTigerCsv } from './tiger-csv';
import type { TigerPosition } from './tiger-csv';
import { tradeFingerprint } from './fingerprint';

type Db = BetterSQLite3Database<typeof schema>;

/** Сводка импорта — контракт ответа POST /api/imports (журнал партий). */
export interface ImportSummary {
  batchId: number;
  fileName: string | null;
  total: number;
  added: number;
  skipped: number;
}

/**
 * Импорт выгрузки Tiger с дедупликацией по отпечатку сделки: повторный
 * импорт того же файла безопасен (GLOSSARY: «Импорт»). Итог — запись в
 * import_batches (добавлено/пропущено) и она же в ответе. Атомарно:
 * нечитаемая выгрузка не оставляет в базе ни позиций, ни партии. В той же
 * транзакции пересчитывается авто-склейка сетапов (ADR 0003): новые
 * позиции находят свои цепочки, ручные решения не трогаются.
 */
export function importTigerCsv(db: Db, csvText: string, fileName: string | null): ImportSummary {
  const rows = parseTigerCsv(csvText);
  const importedAt = new Date().toISOString();
  const fingerprints = rows.map(tradeFingerprint);

  return db.transaction((tx) => {
    // Один набор «уже виденных» отпечатков: и из базы (дубликаты прошлых
    // импортов), и пополняемый внутри файла (дубликаты самой выгрузки).
    const seen = new Set<string>();
    if (fingerprints.length > 0) {
      const existing = tx
        .select({ fingerprint: positions.fingerprint })
        .from(positions)
        .where(inArray(positions.fingerprint, fingerprints))
        .all();
      for (const row of existing) seen.add(row.fingerprint);
    }

    const freshRows: TigerPosition[] = [];
    const freshFingerprints: string[] = [];
    let skipped = 0;
    for (let i = 0; i < rows.length; i++) {
      const fingerprint = fingerprints[i]!;
      if (seen.has(fingerprint)) {
        skipped++;
        continue;
      }
      seen.add(fingerprint);
      freshFingerprints.push(fingerprint);
      freshRows.push(rows[i]!);
    }
    const added = freshRows.length;
    const batch = tx
      .insert(importBatches)
      .values({
        // Имя файла необязательно: выгрузка может прийти телом запроса.
        filename: fileName ?? '',
        totalRows: rows.length,
        insertedRows: added,
        duplicateRows: skipped,
        importedAt,
      })
      .returning({ id: importBatches.id })
      .get();
    if (!batch) throw new Error('import_batches: INSERT … RETURNING не вернул строку');

    for (let i = 0; i < freshRows.length; i++) {
      const row = freshRows[i]!;
      tx.insert(positions)
        .values({
          fingerprint: freshFingerprints[i]!,
          marketTag: row.marketTag,
          ticker: row.ticker,
          side: row.side,
          entryTime: row.entryTime,
          exitTime: row.exitTime,
          durationSec: row.durationSec,
          qty: row.qty,
          // Колонки выгрузки → схема v1: «Entry price» — средняя цена входа,
          // «Volume» — оборот (база Percent), «PNL» — грязный, «Profit ($)» —
          // чистый, «Commission» — сборы. Notional (объём позиции в $, база
          // МПУ$-аппроксимации по ADR 0004) и plannedRiskUsd в CSV нет:
          // notional считаем как avgEntry × QTY, плановый риск вводит пользователь.
          avgEntryPrice: row.entryPrice,
          exitPrice: row.exitPrice,
          // Объём позиции в долларах — база процентов МПУ/МПП (ADR 0004:
          // |МПУ%| × avgEntry × QTY ≈ доллары); null, если цен/количества нет.
          notional:
            row.entryPrice !== null && row.qty !== null ? row.entryPrice * row.qty : null,
          turnover: row.volume,
          leverage: row.leverage,
          pnlGross: row.pnl,
          pnlNet: row.netProfit,
          fees: row.commission,
          funding: row.funding,
          percent: row.percent,
          netProfitPercent: row.netProfitPercent,
          maePercent: row.maePercent,
          mfePercent: row.mfePercent,
          // Слоты Tiger — as is, не переиспользуем (теги/заметки — свои).
          category: row.category,
          entryReasons: row.entryReasons,
          exitReasons: row.exitReasons,
          description: row.description,
          conclusion: row.conclusion,
          importBatchId: batch.id,
          createdAt: importedAt,
        })
        .run();
    }

    // Авторазметка сетапов — часть импорта: та же транзакция, что и строки.
    recomputeAutoSetups(tx);

    return { batchId: batch.id, fileName, total: rows.length, added, skipped };
  });
}
