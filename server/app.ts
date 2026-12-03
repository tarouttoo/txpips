import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { desc } from 'drizzle-orm';
import { createDrizzle, distDir, hasBuiltSpa, runMigrations, seedPresetTags, DEFAULT_DB_PATH } from './db';
import { importTigerCsv } from './import/import-service';
import { TigerCsvError } from './import/tiger-csv';
import { notes, positions, tags } from './schema';
import { GlueError, gluePositions, recomputeAutoSetups, setupCard, setupList, splitSetup } from './setups';
import { getAutoGlueWindowMin, setAutoGlueWindowMin } from './settings';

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

// Каркас v1: импорт CSV Tiger с авто-склейкой сетапов (ADR 0003), ручные
// glue/split, карточка сетапа и окно правила. Теги/заметки — только чтение;
// их запись — следующий Ticket, шов тот же, HTTP API.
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
  // производное поле открытой позиции (пустой Exit time в выгрузке);
  // setupId — сетап, в который автосклеилась/приклеена вручную позиция.
  app.get('/api/positions', async () => {
    const rows = db
      .select()
      .from(positions)
      .orderBy(desc(positions.entryTime), desc(positions.id))
      .all();
    return { positions: rows.map((row) => ({ ...row, isOpen: row.exitTime === null })) };
  });

  // Сетапы — журнал логических трейдов: сводка по каждой цепочке попыток,
  // новые сверху.
  app.get('/api/setups', async () => {
    return setupList(db);
  });

  // Карточка сетапа: хронология попыток («попытка 1 — стоп → … →
  // основной вход → выход») и сводка.
  app.get('/api/setups/:id', async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    const card = Number.isInteger(id) ? setupCard(db, id) : null;
    if (!card) {
      return reply.status(404).send({ error: 'Сетап не найден' });
    }
    return card;
  });

  // Ручная склейка: выбранные позиции (один символ + направление) становятся
  // сетапом с origin manual — авто-правило их больше не переклеивает.
  app.post('/api/setups/glue', async (request, reply) => {
    const body = request.body as { positionIds?: unknown } | null;
    const positionIds = body?.positionIds;
    if (
      !Array.isArray(positionIds) ||
      positionIds.some((id) => typeof id !== 'number' || !Number.isInteger(id))
    ) {
      return reply
        .status(400)
        .send({ error: 'Ожидался список номеров позиций: { "positionIds": [number, …] }' });
    }
    try {
      const { setupId } = gluePositions(db, positionIds);
      return reply.code(201).send(setupCard(db, setupId));
    } catch (error) {
      if (error instanceof GlueError) {
        return reply.status(400).send({ error: error.message });
      }
      throw error;
    }
  });

  // Ручная разклейка: без списка позиций сетап разворачивается целиком,
  // со списком — убираются перечисленные попытки.
  app.post('/api/setups/:id/split', async (request, reply) => {
    const id = Number((request.params as { id: string }).id);
    if (!Number.isInteger(id)) {
      return reply.status(404).send({ error: 'Сетап не найден' });
    }
    const body = request.body as { positionIds?: unknown } | null;
    let positionIds: number[] | null = null;
    if (body?.positionIds !== undefined) {
      if (
        !Array.isArray(body.positionIds) ||
        body.positionIds.some((pid) => typeof pid !== 'number' || !Number.isInteger(pid))
      ) {
        return reply
          .status(400)
          .send({ error: 'Ожидался список номеров позиций: { "positionIds": [number, …] }' });
      }
      positionIds = body.positionIds;
    }
    try {
      const result = splitSetup(db, id, positionIds);
      if (!result) {
        return reply.status(404).send({ error: 'Сетап не найден' });
      }
      return result;
    } catch (error) {
      if (error instanceof GlueError) {
        return reply.status(400).send({ error: error.message });
      }
      throw error;
    }
  });

  // Настройки дневника: окно авто-склейки в минутах (ADR 0003, по умолчанию 5).
  app.get('/api/settings', async () => {
    return { autoGlueWindowMin: getAutoGlueWindowMin(db) };
  });

  // Смена окна пересчитывает авторазметку с новым правилом; ручные решения
  // (manual-сетапы и glueManual-позиции) не трогаются.
  app.put('/api/settings/auto-glue-window', async (request, reply) => {
    const body = request.body as { windowMin?: unknown } | null;
    const windowMin = body?.windowMin;
    if (typeof windowMin !== 'number' || !Number.isFinite(windowMin) || windowMin <= 0) {
      return reply
        .status(400)
        .send({ error: 'Окно авто-склейки — число минут больше 0: { "windowMin": number }' });
    }
    setAutoGlueWindowMin(db, windowMin);
    db.transaction((tx) => recomputeAutoSetups(tx));
    return { autoGlueWindowMin: getAutoGlueWindowMin(db) };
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
