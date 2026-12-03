import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect } from 'vitest';
import { buildApp, type AppHandle } from '../server/app';
import type { FastifyInstance } from 'fastify';

// Общая фикстура для тестов HTTP-шва: приложение на временной SQLite,
// дергаем его напрямую через fastify.inject (без сетевого сокета).

/** Контракт выгрузки Tiger «Мои сделки» — 25 колонок, разделитель «;». */
export const TIGER_HEADER =
  'Api key;Ticker;Side;QTY;Entry price;Exit price;Volume;Leverage;Entry time;Exit time;Duration;PNL;Profit ($);Commission;Funding;Percent;Net profit (%);MAE (%);MFE (%);Category;Entry reasons;Exit reasons;Description;Conclusion;Tags';

export function tigerCsv(...rows: string[]): string {
  return [TIGER_HEADER, ...rows].join('\n') + '\n';
}

export interface TestApp {
  app: FastifyInstance;
  /** Путь к временной базе — для fixture-записей вне тестируемого поведения. */
  dbPath: string;
  cleanup: () => Promise<void>;
}

export async function createTestApp(): Promise<TestApp> {
  const dir = mkdtempSync(join(tmpdir(), 'txpips-test-'));
  const dbPath = join(dir, 'test.db');
  const handle: AppHandle = await buildApp({ dbPath });
  return {
    app: handle.app,
    dbPath,
    cleanup: async () => {
      await handle.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export async function postCsv(app: FastifyInstance, csv: string, fileName?: string) {
  return app.inject({
    method: 'POST',
    url: '/api/imports',
    headers: {
      'content-type': 'text/csv',
      ...(fileName ? { 'x-file-name': fileName } : {}),
    },
    body: csv,
  });
}

export async function getJson<T>(app: FastifyInstance, url: string): Promise<T> {
  const res = await app.inject({ method: 'GET', url });
  expect(res.statusCode).toBe(200);
  return res.json() as T;
}

/** Однострочная выгрузка Tiger с нужными полями, остальное — синтетика. */
export function tigerRow(opts: {
  ticker: string;
  side: string;
  entry: string;
  /** null — открытая позиция (пустые Exit time/price/Duration). */
  exit: string | null;
  net: string;
}): string {
  return [
    'KeyA',
    opts.ticker,
    opts.side,
    '0.5',
    '97000',
    opts.exit === null ? '' : '97500',
    '48500',
    '10',
    opts.entry,
    opts.exit ?? '',
    opts.exit === null ? '' : '5 min 0 sec',
    '12.34',
    opts.net,
    '1.8',
    '0',
    '0.03',
    '0.02',
    '-1.25',
    '1.8',
    '',
    '',
    '',
    '',
    '',
    '',
  ].join(';');
}
