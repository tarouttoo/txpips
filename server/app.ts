import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { desc } from 'drizzle-orm';
import { createDrizzle, distDir, hasBuiltSpa, runMigrations, seedPresetTags, DEFAULT_DB_PATH } from './db';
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

// Каркас v1: только чтение. Запись приходит с импортом CSV (отдельный
// Ticket) — шов тот же, HTTP API.
export async function buildApp(options: BuildAppOptions = {}): Promise<AppHandle> {
  const db = createDrizzle(options.dbPath ?? DEFAULT_DB_PATH);
  runMigrations(db);
  seedPresetTags(db);

  const app = Fastify({ logger: false });

  app.get('/api/health', async () => ({ ok: true }));

  app.get('/api/positions', async () => {
    return db.select().from(positions).orderBy(desc(positions.entryTime)).all();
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
