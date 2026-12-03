import { desc } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { AppDatabase } from './db.ts';
import { positions } from './schema.ts';
import { importTigerCsv } from '../import/import-service.ts';
import { TigerCsvError } from '../import/tiger-csv.ts';

export function registerRoutes(app: FastifyInstance, database: AppDatabase): void {
  // Импорт файла: тело запроса — CSV-выгрузка Tiger (text/csv); имя файла —
  // необязательный заголовок x-file-name для журнала партий.
  app.post('/api/imports', async (request, reply) => {
    const csvText = request.body;
    if (typeof csvText !== 'string' || csvText.trim() === '') {
      return reply
        .code(400)
        .send({ error: 'Ожидалось тело запроса с CSV-выгрузкой Tiger (Content-Type: text/csv)' });
    }
    const fileNameHeader = request.headers['x-file-name'];
    const fileName =
      typeof fileNameHeader === 'string' && fileNameHeader !== '' ? fileNameHeader : null;
    try {
      const summary = importTigerCsv(database, csvText, fileName);
      return reply.code(201).send(summary);
    } catch (error) {
      if (error instanceof TigerCsvError) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }
  });

  // Журнал позиций со всеми полями Tiger, новые сверху.
  app.get('/api/positions', async (_request, reply) => {
    const rows = database.db
      .select()
      .from(positions)
      .orderBy(desc(positions.entryTime), desc(positions.id))
      .all();
    return reply.code(200).send({
      positions: rows.map((row) => ({ ...row, isOpen: row.exitTime === null })),
    });
  });
}
