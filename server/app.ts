import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { desc } from 'drizzle-orm';
import { createDrizzle, distDir, hasBuiltSpa, runMigrations, seedPresetTags, DEFAULT_DB_PATH } from './db';
import { importTigerCsv } from './import/import-service';
import { TigerCsvError } from './import/tiger-csv';
import { notes, positions, setups, tags } from './schema';

export interface BuildAppOptions {
  /** Путь к файлу SQLite; `:memory:` тоже допустим. */
  dbPath?: string;
  /** Раздавать собранный SPA из dist/ (по умолчанию — если он собран). */
  serveStatic?: boolean;
}

export interface AppHandle {
  app: FastifyInstance;
  close(): Promise<void>;
}

// Каркас v1: чтение журнала и импорт CSV Tiger. Теги/заметки/сетапы —
// чтение; их запись — следующие Tickets, шов тот же, HTTP API.
export async function buildApp(options: BuildAppOptions = {}): Promise<AppHandle> {
  const db = createDrizzle(options.dbPath ?? DEFAULT_DB_PATH);
  runMigrations(db);
  seedPresetTags(db);

  const app = Fastify({ logger: false });

  // CSV-выгрузка Tiger приходит телом POST (text/csv); вторая опция —
  // на случай отправки файла как бинарного потока.
  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_request, body, done) => {
    done(null, body);
  });
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, (body as Buffer).toString('utf8'));
  });

  app.get('/api/health', async () => ({ ok: true }));

  // Импорт файла: тело — CSV-выгрузка Tiger; имя файла — необязательный
  // заголовок x-file-name для журнала партий. Нечитаемая выгрузка — 400,
  // база не меняется (атомарность внутри importTigerCsv).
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
      const summary = importTigerCsv(db, csvText, fileName);
      return reply.code(201).send(summary);
    } catch (error) {
      if (error instanceof TigerCsvError) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }
  });

  // Журнал позиций со всеми полями Tiger, новые сверху; isOpen —
  // производное поле открытой позиции (пустой Exit time в выгрузке).
  app.get('/api/positions', async () => {
    const rows = db
      .select()
      .from(positions)
      .orderBy(desc(positions.entryTime), desc(positions.id))
      .all();
    return { positions: rows.map((row) => ({ ...row, isOpen: row.exitTime === null })) };
  });

  app.get('/api/setups', async () => {
    return db.select().from(setups).orderBy(desc(setups.createdAt)).all();
  });

  app.get('/api/tags', async () => {
    return db.select().from(tags).orderBy(desc(tags.isPreset), tags.name).all();
  });

  app.get('/api/notes', async () => {
    return db.select().from(notes).orderBy(desc(notes.createdAt)).all();
  });

  const shouldServeStatic = options.serveStatic ?? hasBuiltSpa();
  if (shouldServeStatic) {
    await app.register(fastifyStatic, { root: distDir() });
    // SPA-фолбэк: клиентские маршруты (/journal и будущие) отдают index.html.
    app.setNotFoundHandler((request, reply) => {
      if (request.method === 'GET' && !request.url.startsWith('/api')) {
        return reply.sendFile('index.html');
      }
      return reply.status(404).send({ message: 'Not found' });
    });
  }

  await app.ready();

  return {
    app,
    async close() {
      await app.close();
      db.$client.close();
    },
  };
}
