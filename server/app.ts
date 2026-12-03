import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { and, asc, desc, eq } from 'drizzle-orm';
import { createDrizzle, distDir, hasBuiltSpa, runMigrations, seedPresetTags, DEFAULT_DB_PATH } from './db';
import {
  DashboardConfigError,
  getDashboardTiles,
  setDashboardTiles,
} from './dashboard';
import { importTigerCsv } from './import/import-service';
import { TigerCsvError } from './import/tiger-csv';
import {
  computeStats,
  filterStatsItems,
  positionStatsItems,
  setupStatsItems,
  type StatsBasis,
} from './metrics';
import {
  journalWhere,
  JournalFilterError,
  loadPositionViews,
  parseJournalFilters,
  type TagRow,
} from './journal';
import { buildPeriodReport, ReportError } from './reports';
import { notes, positionTags, positions, setupTags, setups, tags } from './schema';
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

// Журнал (позиции с тегами/заметками и фильтрами), импорт CSV Tiger,
// сетапы (ADR 0003: авто-склейка, ручные glue/split, карточка, окно правила),
// словарь тегов (свободные + пресеты), разметка тегами и заметками позиций
// и сетапов, метрики v1 с разрезом «по позициям ↔ по сетапам» и конфигурация
// плиток дашборда. Один шов — HTTP API.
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

  // --- маленькие помощники чтения/валидации запросов ---

  function readIdParam(request: FastifyRequest, name: string): number | null {
    const raw = (request.params as Record<string, unknown>)[name];
    const id = typeof raw === 'string' ? Number(raw) : NaN;
    return Number.isInteger(id) && id > 0 ? id : null;
  }

  function bodyField(body: unknown, field: string): unknown {
    if (typeof body !== 'object' || body === null) return undefined;
    return (body as Record<string, unknown>)[field];
  }

  function readStringField(body: unknown, field: string): string | undefined {
    const value = bodyField(body, field);
    return typeof value === 'string' ? value : undefined;
  }

  function readTagRef(body: unknown): { tagId: number } | { name: string } | null {
    const tagId = bodyField(body, 'tagId');
    if (typeof tagId === 'number' && Number.isInteger(tagId) && tagId > 0) return { tagId };
    const name = bodyField(body, 'name');
    if (typeof name === 'string' && name.trim() !== '') return { name: name.trim() };
    return null;
  }

  function positionExists(id: number): boolean {
    return db.select({ id: positions.id }).from(positions).where(eq(positions.id, id)).get() !== undefined;
  }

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

  // Журнал позиций со всеми полями Tiger, новыми сверху; isOpen —
  // производное поле открытой позиции (пустой Exit time в выгрузке);
  // tags/setupTags/notes — разметка; фильтры — период / символ / тег /
  // сторона / прибыльность (пересекаются, И); setupId — сетап, в который
  // автосклеилась/приклеена вручную позиция.
  app.get('/api/positions', async (request, reply) => {
    let filters;
    try {
      filters = parseJournalFilters(request.query as Record<string, unknown>);
    } catch (error) {
      if (error instanceof JournalFilterError) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }
    const rows = db
      .select()
      .from(positions)
      .where(journalWhere(filters))
      .orderBy(desc(positions.entryTime), desc(positions.id))
      .all();
    return { positions: loadPositionViews(db, rows) };
  });

  // Сетапы — журнал логических трейдов: сводка по каждой цепочке попыток
  // (попытки, чистый PnL, границы) + разметка тегами/заметками, новые сверху.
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
    // Настройка и пересчёт — одна транзакция: сбой пересчёта не оставляет
    // сохранённое окно, по которому сетапы ещё не пересчитаны.
    db.transaction((tx) => {
      setAutoGlueWindowMin(tx, windowMin);
      recomputeAutoSetups(tx);
    });
    return { autoGlueWindowMin: getAutoGlueWindowMin(db) };
  });

  // ---------------------------------------------------------------------------
  // Метрики и дашборд: статистика по позициям/сетапам, planned risk, плитки.
  // ---------------------------------------------------------------------------

  // Статистика v1: winrate, профит-фактор, expectancy, средний R (по МПУ$,
  // при плановом риске — по нему с пометкой «плановый», ADR 0004), кривая
  // эквити, лучшая/худшая сделка и день. Разрез: basis=positions (по умолчанию)
  // или basis=setups (сетапы + позиции вне сетапов как одиночные трейды).
  // Фильтры — те же параметры, что у журнала.
  app.get('/api/stats', async (request, reply) => {
    const query = request.query as Record<string, unknown>;
    const basisRaw = typeof query['basis'] === 'string' && query['basis'] !== '' ? query['basis'] : 'positions';
    if (basisRaw !== 'positions' && basisRaw !== 'setups') {
      return reply
        .status(400)
        .send({ error: 'Параметр «basis»: «positions» или «setups»' });
    }
    const basis = basisRaw as StatsBasis;
    let filters;
    try {
      filters = parseJournalFilters(query);
    } catch (error) {
      if (error instanceof JournalFilterError) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }
    const items =
      basis === 'positions' ? positionStatsItems(db, filters) : filterStatsItems(setupStatsItems(db), filters);
    return computeStats(items, basis);
  });

  // Отчёт недели/месяца (Ticket #13): итоги периода (PnL, число сделок и
  // сетапов, winrate, PF, expectancy, средние МПУ/МПП), Δ-сравнение с
  // предыдущим периодом, PnL по тегам и топ лучших/худших сделок. Период —
  // по времени входа (как журнал), неделя с понедельника, всё по UTC.
  app.get('/api/reports/period', async (request, reply) => {
    try {
      return buildPeriodReport(db, request.query as Record<string, unknown>);
    } catch (error) {
      if (error instanceof ReportError) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }
  });

  // Плановый риск позиции — база «планового» R (ADR 0004); null — убрать.
  app.patch('/api/positions/:id', async (request, reply) => {
    const id = readIdParam(request, 'id');
    const row = id !== null ? db.select().from(positions).where(eq(positions.id, id)).get() : undefined;
    if (id === null || !row) {
      return reply.code(404).send({ error: 'Позиция не найдена' });
    }
    const raw = bodyField(request.body, 'plannedRiskUsd');
    if (raw !== undefined && raw !== null && (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0)) {
      return reply
        .code(400)
        .send({ error: 'Плановый риск — положительное число долларов или null: { "plannedRiskUsd": number | null }' });
    }
    db.update(positions)
      .set({ plannedRiskUsd: raw === undefined ? row.plannedRiskUsd : raw })
      .where(eq(positions.id, id))
      .run();
    const updated = db.select().from(positions).where(eq(positions.id, id)).get();
    return loadPositionViews(db, [updated!])[0];
  });

  // Конфигурация плиток дашборда: фиксированный набор (вкл/выкл + порядок).
  app.get('/api/dashboard', async () => {
    return { tiles: getDashboardTiles(db) };
  });

  app.put('/api/dashboard', async (request, reply) => {
    const tiles = bodyField(request.body, 'tiles');
    try {
      return { tiles: setDashboardTiles(db, tiles) };
    } catch (error) {
      if (error instanceof DashboardConfigError) {
        return reply.code(400).send({ error: error.message });
      }
      throw error;
    }
  });

  app.get('/api/tags', async () => {
    return db.select().from(tags).orderBy(desc(tags.isPreset), tags.name).all();
  });

  app.get('/api/notes', async () => {
    return db.select().from(notes).orderBy(desc(notes.createdAt)).all();
  });

  // ---------------------------------------------------------------------------
  // Теги: словарь (свободные + пресеты) и вешание/снятие на позициях и сетапах.
  // ---------------------------------------------------------------------------

  app.post('/api/tags', async (request, reply) => {
    const name = readStringField(request.body, 'name')?.trim() ?? '';
    if (name === '') {
      return reply.code(400).send({ error: 'Ожидалось поле «name» с непустым именем тега' });
    }
    if (db.select({ id: tags.id }).from(tags).where(eq(tags.name, name)).get()) {
      return reply.code(409).send({ error: `Тег «${name}» уже существует` });
    }
    const created = db
      .insert(tags)
      .values({ name, isPreset: false, createdAt: new Date().toISOString() })
      .returning()
      .get();
    return reply.code(201).send(created);
  });

  /** Тег по ссылке: по id — должен существовать; по имени — находится или создаётся свободный. */
  function resolveTag(ref: { tagId: number } | { name: string }): TagRow | null {
    if ('tagId' in ref) {
      return db.select().from(tags).where(eq(tags.id, ref.tagId)).get() ?? null;
    }
    const existing = db.select().from(tags).where(eq(tags.name, ref.name)).get();
    if (existing) return existing;
    return (
      db
        .insert(tags)
        .values({ name: ref.name, isPreset: false, createdAt: new Date().toISOString() })
        .returning()
        .get() ?? null
    );
  }

  app.post('/api/positions/:id/tags', async (request, reply) => {
    const id = readIdParam(request, 'id');
    if (id === null || !positionExists(id)) {
      return reply.code(404).send({ error: 'Позиция не найдена' });
    }
    const ref = readTagRef(request.body);
    if (ref === null) {
      return reply.code(400).send({ error: 'Ожидалось поле «tagId» или «name»' });
    }
    const tag = resolveTag(ref);
    if (!tag) return reply.code(404).send({ error: 'Тег не найден' });
    const inserted = db
      .insert(positionTags)
      .values({ positionId: id, tagId: tag.id })
      .onConflictDoNothing()
      .run();
    return reply.code(inserted.changes > 0 ? 201 : 200).send({ positionId: id, tagId: tag.id });
  });

  app.delete('/api/positions/:id/tags/:tagId', async (request, reply) => {
    const id = readIdParam(request, 'id');
    const tagId = readIdParam(request, 'tagId');
    if (id === null || tagId === null) {
      return reply.code(404).send({ error: 'Позиция или тег не найдены' });
    }
    const deleted = db
      .delete(positionTags)
      .where(and(eq(positionTags.positionId, id), eq(positionTags.tagId, tagId)))
      .run();
    if (deleted.changes === 0) {
      return reply.code(404).send({ error: 'Тег не привязан к этой позиции' });
    }
    return reply.code(204).send();
  });

  app.post('/api/setups/:id/tags', async (request, reply) => {
    const id = readIdParam(request, 'id');
    if (id === null || !db.select({ id: setups.id }).from(setups).where(eq(setups.id, id)).get()) {
      return reply.code(404).send({ error: 'Сетап не найден' });
    }
    const ref = readTagRef(request.body);
    if (ref === null) {
      return reply.code(400).send({ error: 'Ожидалось поле «tagId» или «name»' });
    }
    const tag = resolveTag(ref);
    if (!tag) return reply.code(404).send({ error: 'Тег не найден' });
    const inserted = db
      .insert(setupTags)
      .values({ setupId: id, tagId: tag.id })
      .onConflictDoNothing()
      .run();
    return reply.code(inserted.changes > 0 ? 201 : 200).send({ setupId: id, tagId: tag.id });
  });

  app.delete('/api/setups/:id/tags/:tagId', async (request, reply) => {
    const id = readIdParam(request, 'id');
    const tagId = readIdParam(request, 'tagId');
    if (id === null || tagId === null) {
      return reply.code(404).send({ error: 'Сетап или тег не найдены' });
    }
    const deleted = db
      .delete(setupTags)
      .where(and(eq(setupTags.setupId, id), eq(setupTags.tagId, tagId)))
      .run();
    if (deleted.changes === 0) {
      return reply.code(404).send({ error: 'Тег не привязан к этому сетапу' });
    }
    return reply.code(204).send();
  });

  // ---------------------------------------------------------------------------
  // Заметки: к позиции и к сетапу; правка/удаление — по id самой заметки.
  // ---------------------------------------------------------------------------

  function createNoteRoute(target: 'positions' | 'setups') {
    const table = target === 'positions' ? positions : setups;
    const notFound =
      target === 'positions' ? 'Позиция не найдена' : 'Сетап не найден';
    return async (request: FastifyRequest, reply: FastifyReply) => {
      const id = readIdParam(request, 'id');
      if (id === null || !db.select({ id: table.id }).from(table).where(eq(table.id, id)).get()) {
        return reply.code(404).send({ error: notFound });
      }
      const body = readStringField(request.body, 'body')?.trim() ?? '';
      if (body === '') {
        return reply.code(400).send({ error: 'Ожидалось непустое поле «body»' });
      }
      const note = db
        .insert(notes)
        .values(
          target === 'positions'
            ? { positionId: id, setupId: null, body, createdAt: new Date().toISOString() }
            : { positionId: null, setupId: id, body, createdAt: new Date().toISOString() },
        )
        .returning()
        .get();
      return reply.code(201).send(note);
    };
  }

  app.post('/api/positions/:id/notes', createNoteRoute('positions'));
  app.post('/api/setups/:id/notes', createNoteRoute('setups'));

  app.get('/api/positions/:id/notes', async (request, reply) => {
    const id = readIdParam(request, 'id');
    if (id === null || !positionExists(id)) {
      return reply.code(404).send({ error: 'Позиция не найдена' });
    }
    return db
      .select()
      .from(notes)
      .where(eq(notes.positionId, id))
      .orderBy(asc(notes.createdAt), asc(notes.id))
      .all();
  });

  app.get('/api/setups/:id/notes', async (request, reply) => {
    const id = readIdParam(request, 'id');
    if (id === null || !db.select({ id: setups.id }).from(setups).where(eq(setups.id, id)).get()) {
      return reply.code(404).send({ error: 'Сетап не найден' });
    }
    return db
      .select()
      .from(notes)
      .where(eq(notes.setupId, id))
      .orderBy(asc(notes.createdAt), asc(notes.id))
      .all();
  });

  app.patch('/api/notes/:id', async (request, reply) => {
    const id = readIdParam(request, 'id');
    const body = readStringField(request.body, 'body')?.trim() ?? '';
    if (id === null || body === '') {
      return reply.code(id === null ? 404 : 400).send(
        id === null
          ? { error: 'Заметка не найдена' }
          : { error: 'Ожидалось непустое поле «body»' },
      );
    }
    const updated = db.update(notes).set({ body }).where(eq(notes.id, id)).returning().get();
    if (!updated) return reply.code(404).send({ error: 'Заметка не найдена' });
    return updated;
  });

  app.delete('/api/notes/:id', async (request, reply) => {
    const id = readIdParam(request, 'id');
    if (id === null) return reply.code(404).send({ error: 'Заметка не найдена' });
    const deleted = db.delete(notes).where(eq(notes.id, id)).run();
    if (deleted.changes === 0) return reply.code(404).send({ error: 'Заметка не найдена' });
    return reply.code(204).send();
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
