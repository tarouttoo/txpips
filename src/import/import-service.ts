import { inArray } from 'drizzle-orm';
import { importBatches, positions } from '../server/schema.ts';
import type { AppDatabase } from '../server/db.ts';
import { parseTigerCsv } from './tiger-csv.ts';
import type { TigerPosition } from './tiger-csv.ts';
import { tradeFingerprint } from './fingerprint.ts';

interface ImportSummary {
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
 * нечитаемая выгрузка не оставляет в базе ни позиций, ни партии.
 */
export function importTigerCsv(
  database: AppDatabase,
  csvText: string,
  fileName: string | null,
): ImportSummary {
  const rows = parseTigerCsv(csvText);
  const importedAt = new Date().toISOString();
  const fingerprints = rows.map(tradeFingerprint);

  return database.db.transaction((tx) => {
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
      .values({ fileName, total: rows.length, added, skipped, importedAt })
      .returning({ id: importBatches.id })
      .get();
    if (!batch) throw new Error('import_batches: INSERT … RETURNING не вернул строку');

    for (let i = 0; i < freshRows.length; i++) {
      tx.insert(positions)
        .values({ ...freshRows[i]!, fingerprint: freshFingerprints[i]!, importBatchId: batch.id, importedAt })
        .run();
    }

    return { batchId: batch.id, fileName, total: rows.length, added, skipped };
  });
}
