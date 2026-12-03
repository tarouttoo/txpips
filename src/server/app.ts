import Fastify from 'fastify';
import type { FastifyInstance } from 'fastify';
import { openDatabase } from './db.ts';
import { registerRoutes } from './routes.ts';

interface BuildAppOptions {
  /** Путь к файлу SQLite; тесты подкладывают временный (ADR 0005). */
  dbPath: string;
}

/** Приложение: HTTP API дневника поверх локальной SQLite. */
export function buildApp(options: BuildAppOptions): FastifyInstance {
  const database = openDatabase(options.dbPath);
  const app = Fastify({ logger: false });

  app.addContentTypeParser('text/csv', { parseAs: 'string' }, (_request, body, done) => {
    done(null, body);
  });
  app.addContentTypeParser('application/octet-stream', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, (body as Buffer).toString('utf8'));
  });

  registerRoutes(app, database);

  app.addHook('onClose', async () => {
    database.sqlite.close();
  });

  return app;
}
