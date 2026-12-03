import { afterAll, describe, expect, it } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { buildApp } from '../server/app';

import type { FastifyInstance } from 'fastify';

// Контракт выгрузки Tiger «Мои сделки»: разделитель «;», ~25 колонок без
// кавычек, первая строка — заголовок. Фикстура синтетическая: реальные
// выгрузки лежат в samples/ (персональные данные, в код не копируются).
const TIGER_HEADER =
  'Api key;Ticker;Side;QTY;Entry price;Exit price;Volume;Leverage;Entry time;Exit time;Duration;PNL;Profit ($);Commission;Funding;Percent;Net profit (%);MAE (%);MFE (%);Category;Entry reasons;Exit reasons;Description;Conclusion;Tags';

const tigerCsv = (...rows: string[]): string => [TIGER_HEADER, ...rows].join('\n') + '\n';

async function createTestApp(): Promise<{
  app: FastifyInstance;
  cleanup: () => Promise<void>;
}> {
  const dir = mkdtempSync(join(tmpdir(), 'txpips-test-'));
  const handle = await buildApp({ dbPath: join(dir, 'test.db') });
  return {
    app: handle.app,
    cleanup: async () => {
      await handle.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

async function postCsv(app: FastifyInstance, csv: string, fileName?: string) {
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

async function getPositions(app: FastifyInstance): Promise<{
  positions: Array<Record<string, unknown>>;
}> {
  const res = await app.inject({ method: 'GET', url: '/api/positions' });
  expect(res.statusCode).toBe(200);
  return res.json();
}

describe('POST /api/imports + GET /api/positions (журнал)', () => {
  it('импортирует выгрузку и отдаёт журнал со всеми полями Tiger', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv(
        'KeyA;BTCUSDT;Long;0.5;97000.5;97500.5;48500.25;10;2025-11-28T19:48:00+07:00;2025-11-28T20:15:35+07:00;27 h 14 min 3 sec;12.34;10.44;1.8;-0.1;0.03;0.02;-1.25;1.8;;;;;',
        'KeyA;ETHUSDT;Short;3;2500.1;2400.6;7500.3;5;2025-11-28T21:00:00+07:00;2025-11-28T21:03:00+07:00;3 min 0 sec;-99.5;-101.3;1.8;0;1.33;-4.01;-2.1;3.5;Скальп;без сетапа;по рынку;заметка;вывод;тег',
      ),
      'export.csv',
    );

    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      batchId: 1,
      fileName: 'export.csv',
      total: 2,
      added: 2,
      skipped: 0,
    });

    const { positions } = await getPositions(app);
    expect(positions).toHaveLength(2);

    // Журнал — новые сверху (по времени входа по убыванию).
    expect(positions).toHaveLength(2);
    const eth = positions[0]!;
    const btc = positions[1]!;
    expect(eth).toMatchObject({ ticker: 'ETHUSDT', side: 'Short' });
    expect(btc).toMatchObject({
      id: 1,
      marketTag: 'KeyA',
      ticker: 'BTCUSDT',
      side: 'Long',
      qty: 0.5,
      avgEntryPrice: 97000.5,
      exitPrice: 97500.5,
      turnover: 48500.25,
      leverage: 10,
      // Офсет +07:00 прочитан из строки и время сохранено в UTC (ADR 0002).
      entryTime: '2025-11-28T12:48:00.000Z',
      exitTime: '2025-11-28T13:15:35.000Z',
      // Duration «27 h 14 min 3 sec» → 27*3600 + 14*60 + 3.
      durationSec: 98043,
      pnlGross: 12.34,
      pnlNet: 10.44,
      fees: 1.8,
      funding: -0.1,
      percent: 0.03,
      netProfitPercent: 0.02,
      maePercent: -1.25,
      mfePercent: 1.8,
      category: null,
      entryReasons: null,
      exitReasons: null,
      description: null,
      conclusion: null,
      importBatchId: 1,
      isOpen: false,
    });
    expect(btc['fingerprint']).toBe(
      JSON.stringify(['KeyA', 'BTCUSDT', 'Long', '2025-11-28T12:48:00.000Z']),
    );
  });

  it('повторный POST того же файла не создаёт дубликатов', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const csv = tigerCsv(
      'KeyA;BTCUSDT;Long;0.5;97000.5;97500.5;48500.25;10;2025-11-28T19:48:00+07:00;2025-11-28T20:15:35+07:00;27 h 14 min 3 sec;12.34;10.44;1.8;-0.1;0.03;0.02;-1.25;1.8;;;;;',
    );

    const first = await postCsv(app, csv, 'export.csv');
    expect(first.json()).toMatchObject({ added: 1, skipped: 0, total: 1 });

    const second = await postCsv(app, csv, 'export.csv');
    expect(second.statusCode).toBe(201);
    expect(second.json()).toEqual({
      batchId: 2,
      fileName: 'export.csv',
      total: 1,
      added: 0,
      skipped: 1,
    });

    const { positions } = await getPositions(app);
    expect(positions).toHaveLength(1);
    // Первая партия импорта осталась приписанной позиции.
    expect(positions[0]).toMatchObject({ importBatchId: 1 });
  });

  it('дубликат строки внутри самого файла считается пропущенным', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const row =
      'K;DUPUSDT;Long;1;1;1;1;1;2025-01-15T12:00:00+03:00;2025-01-15T12:05:00+03:00;5 min;1;1;0;0;0;0;0;0;;;;;';
    const res = await postCsv(app, tigerCsv(row, row));

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ total: 2, added: 1, skipped: 1 });
    const { positions } = await getPositions(app);
    expect(positions).toHaveLength(1);
  });

  it('один момент в разных офсетах — один отпечаток', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv(
        'K;BTCUSDT;Long;1;1;1;1;1;2025-01-15T19:48:00+07:00;2025-01-15T20:00:00+07:00;12 min;1;1;0;0;0;0;0;0;;;;;',
        'K;BTCUSDT;Long;1;1;1;1;1;2025-01-15T12:48:00Z;2025-01-15T13:00:00Z;12 min;1;1;0;0;0;0;0;0;;;;;',
      ),
    );

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ total: 2, added: 1, skipped: 1 });
    const { positions } = await getPositions(app);
    expect(positions).toHaveLength(1);
    expect(positions[0]).toMatchObject({ entryTime: '2025-01-15T12:48:00.000Z' });
  });

  it('Api key — тег рынка, часть отпечатка, не хардкод', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv(
        'Аккаунт-А;BTCUSDT;Long;1;1;1;1;1;2025-01-15T12:48:00+07:00;2025-01-15T13:00:00+07:00;12 min;1;1;0;0;0;0;0;0;;;;;',
        'Аккаунт-Б;BTCUSDT;Long;1;1;1;1;1;2025-01-15T12:48:00+07:00;2025-01-15T13:00:00+07:00;12 min;1;1;0;0;0;0;0;0;;;;;',
      ),
    );

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ total: 2, added: 2, skipped: 0 });
    const { positions } = await getPositions(app);
    expect(positions.map((p) => p['marketTag']).sort()).toEqual(['Аккаунт-А', 'Аккаунт-Б']);
  });
});

describe('краевые случаи парсера (через импорт)', () => {
  it('пустой Exit time — открытая позиция', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv(
        'KeyB;XRPUSDT;Long;100;2.5;;300;5;2025-11-28T10:00:00+07:00;;;;0;0;0;0;;;;;;',
      ),
    );

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ added: 1 });
    const { positions } = await getPositions(app);
    expect(positions[0]).toMatchObject({
      ticker: 'XRPUSDT',
      exitTime: null,
      exitPrice: null,
      durationSec: null,
      isOpen: true,
    });
  });

  it('Duration дольше 24 h и форматы «1 h 12 min 35 sec» / «3 min»', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv(
        'K;AUSDT;Long;1;1;1;1;1;2025-01-15T10:00:00+00:00;2025-01-16T11:14:03+00:00;25 h 14 min 3 sec;1;1;0;0;0;0;0;0;;;;;',
        'K;BUSDT;Long;1;1;1;1;1;2025-01-15T10:00:00+00:00;2025-01-15T10:03:00+00:00;3 min;1;1;0;0;0;0;0;0;;;;;',
      ),
    );

    expect(res.statusCode).toBe(201);
    const { positions } = await getPositions(app);
    const byTicker = new Map(positions.map((p) => [p['ticker'], p]));
    expect(byTicker.get('AUSDT')).toMatchObject({ durationSec: 25 * 3600 + 14 * 60 + 3 });
    expect(byTicker.get('BUSDT')).toMatchObject({ durationSec: 180 });
  });

  it('экзотические офсеты: +05:45 и −03:30', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv(
        'K;NEPUSDT;Long;1;1;1;1;1;2025-01-15T12:00:00+05:45;2025-01-15T13:00:00+05:45;1 h;1;1;0;0;0;0;0;0;;;;;',
        'K;NFLUSDT;Long;1;1;1;1;1;2025-01-16T12:00:00-03:30;2025-01-16T13:00:00-03:30;1 h;1;1;0;0;0;0;0;0;;;;;',
      ),
    );

    expect(res.statusCode).toBe(201);
    const { positions } = await getPositions(app);
    const byTicker = new Map(positions.map((p) => [p['ticker'], p]));
    expect(byTicker.get('NEPUSDT')).toMatchObject({
      entryTime: '2025-01-15T06:15:00.000Z',
      exitTime: '2025-01-15T07:15:00.000Z',
    });
    expect(byTicker.get('NFLUSDT')).toMatchObject({
      entryTime: '2025-01-16T15:30:00.000Z',
      exitTime: '2025-01-16T16:30:00.000Z',
    });
  });

  it('недостающие хвостовые колонки tolerated: строка короче заголовка', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv('K;TRUNCUSDT;Long;2;3;4;6;10;2025-01-15T12:00:00+03:00;2025-01-15T12:05:00+03:00;5 min'),
    );

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ added: 1 });
    const { positions } = await getPositions(app);
    expect(positions[0]).toMatchObject({
      ticker: 'TRUNCUSDT',
      avgEntryPrice: 3,
      pnlGross: null,
      pnlNet: null,
      category: null,
    });
  });

  it('BOM в начале файла не ломает заголовок', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      '\uFEFF' + tigerCsv('K;BOMUSDT;Long;1;1;1;1;1;2025-01-15T12:00:00+03:00;2025-01-15T12:05:00+03:00;5 min;1;1;0;0;0;0;0;0;;;;;'),
    );

    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ added: 1 });
  });

  it('не-Tiger CSV отклоняется с 400 и ничего не импортирует', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(app, 'Foo;Bar\n1;2\n');
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: expect.stringContaining('Api key') });

    const { positions } = await getPositions(app);
    expect(positions).toHaveLength(0);
  });

  it('строка без обязательного поля отклоняется с 400 (транзакция целиком)', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv(
        'K;GOODUSDT;Long;1;1;1;1;1;2025-01-15T12:00:00+03:00;2025-01-15T12:05:00+03:00;5 min;1;1;0;0;0;0;0;0;;;;;',
        'K;BADUSDT;Long;1;1;1;1;1;;2025-01-15T12:05:00+03:00;5 min;1;1;0;0;0;0;0;0;;;;;',
      ),
    );

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: expect.stringContaining('Entry time'),
    });
    // Атомарность: ни хорошая, ни плохая строка не попала в журнал.
    const { positions } = await getPositions(app);
    expect(positions).toHaveLength(0);
  });

  it('время без офсета отклоняется — парсер не угадывает пояс (ADR 0002)', async () => {
    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const res = await postCsv(
      app,
      tigerCsv('K;NAIVEUSDT;Long;1;1;1;1;1;2025-01-15 12:00:00;2025-01-15 12:05:00;5 min;1;1;0;0;0;0;0;0;;;;;'),
    );

    expect(res.statusCode).toBe(400);
    const { positions } = await getPositions(app);
    expect(positions).toHaveLength(0);
  });
});

// Реальный сэмпл — персональные данные: лежит в samples/ (gitignored) и
// читается по пути только на локальной машине; в CI его нет — тест
// пропускается. Содержимое в код не копируется (красная линия спеки).
const samplesDir = fileURLToPath(new URL('../samples', import.meta.url));
function findSampleFile(): string | null {
  try {
    const csvs = readdirSync(samplesDir)
      .filter((f) => f.toLowerCase().endsWith('.csv'))
      .sort();
    return csvs[0] ? join(samplesDir, csvs[0]) : null;
  } catch {
    return null;
  }
}
const samplePath = findSampleFile();

describe.skipIf(samplePath === null)('реальный сэмпл Tiger из samples/', () => {
  it(`импортируется целиком (${samplePath ?? ''}), повторный импорт — без дубликатов`, async () => {
    const text = readFileSync(samplePath!, 'utf8');
    const nonEmptyLines = text.split(/\r?\n/).filter((l) => l.trim() !== '');
    const expectedRows = nonEmptyLines.length - 1; // первая строка — заголовок
    expect(expectedRows).toBeGreaterThan(0);

    const { app, cleanup } = await createTestApp();
    afterAll(cleanup);

    const first = await postCsv(app, text, 'sample.csv');
    expect(first.statusCode).toBe(201);
    expect(first.json()).toMatchObject({
      total: expectedRows,
      added: expectedRows,
      skipped: 0,
    });

    const { positions } = await getPositions(app);
    expect(positions).toHaveLength(expectedRows);
    for (const position of positions) {
      // Хранение UTC (ADR 0002) и толерантность к открытым позициям.
      expect(String(position['entryTime'])).toMatch(/Z$/);
      expect(position['isOpen']).toBe(position['exitTime'] === null);
    }

    const second = await postCsv(app, text, 'sample.csv');
    expect(second.statusCode).toBe(201);
    expect(second.json()).toMatchObject({
      total: expectedRows,
      added: 0,
      skipped: expectedRows,
    });
  });
});
