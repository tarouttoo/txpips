import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../server/app';
import type { FastifyInstance } from 'fastify';

// Один шов — HTTP API: синтетические позиции приходят импортом CSV Tiger,
// склейка/разклейка сетапов и окно правила проверяются по ответам сервера.
const HEADER = 'Api key;Ticker;Side;Entry time;Exit time;PNL;Profit ($)';

function csvRow(
  ticker: string,
  side: string,
  entry: string,
  exit: string | null,
  pnl = '0',
  net = '0',
): string {
  return ['KeyA', ticker, side, entry, exit ?? '', pnl, net].join(';');
}

function csv(...rows: string[]): string {
  return [HEADER, ...rows].join('\n') + '\n';
}

// Выгрузка Tiger размечена офсетом профиля +07:00 (ADR 0002: офсет из строки).
const T = (hhmmss: string): string => `2025-11-28T${hhmmss}+07:00`;
// API хранит и отдаёт время в UTC (ADR 0002) — ожидания по позициям в UTC.
const Z = (hhmmss: string): string => new Date(T(hhmmss)).toISOString();

// Цепочка из спеки (валидация ADR 0003): EVAAUSDT 19:48→20:15 — 8 позиций,
// паузы < 2 мин; семь стопов и финальный прибыльный вход.
const SPEC_CHAIN_ROWS = [
  csvRow('EVAAUSDT', 'Long', T('19:48:00'), T('19:49:30'), '-12', '-10'),
  csvRow('EVAAUSDT', 'Long', T('19:51:00'), T('19:52:00'), '-12', '-10'),
  csvRow('EVAAUSDT', 'Long', T('19:53:30'), T('19:54:30'), '-12', '-10'),
  csvRow('EVAAUSDT', 'Long', T('19:55:30'), T('19:57:00'), '-12', '-10'),
  csvRow('EVAAUSDT', 'Long', T('19:58:00'), T('20:00:00'), '-12', '-10'),
  csvRow('EVAAUSDT', 'Long', T('20:01:00'), T('20:03:00'), '-12', '-10'),
  csvRow('EVAAUSDT', 'Long', T('20:04:00'), T('20:06:00'), '-12', '-10'),
  csvRow('EVAAUSDT', 'Long', T('20:07:00'), T('20:15:00'), '27', '25'),
];
// Сделка 20:29: разрыв от закрытия 20:15 — 14 мин, вне окна 5 мин.
const SPEC_LONE_ROW = csvRow('EVAAUSDT', 'Long', T('20:29:00'), T('20:31:00'), '-9.8', '-8');

interface SetupListItem {
  id: number;
  ticker: string;
  side: string;
  origin: string;
  createdAt: string;
  attemptsCount: number;
  netPnl: number | null;
  firstEntryTime: string;
  lastExitTime: string | null;
}

interface Attempt {
  attemptNo: number;
  positionId: number;
  entryTime: string;
  exitTime: string | null;
  label: string;
  pnlNet: number | null;
}

interface SetupCard {
  setup: { id: number; ticker: string; side: string; origin: string; createdAt: string };
  attempts: Attempt[];
  summary: {
    attempts: number;
    wins: number;
    losses: number;
    netPnl: number | null;
    firstEntryTime: string;
    lastExitTime: string | null;
  };
}

async function withApp(run: (app: FastifyInstance) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'txpips-setups-test-'));
  const handle = await buildApp({ dbPath: join(dir, 'test.db') });
  try {
    await run(handle.app);
  } finally {
    await handle.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

async function importCsv(app: FastifyInstance, ...rows: string[]): Promise<void> {
  const res = await app.inject({
    method: 'POST',
    url: '/api/imports',
    headers: { 'content-type': 'text/csv' },
    body: csv(...rows),
  });
  expect(res.statusCode).toBe(201);
}

async function getSetups(app: FastifyInstance): Promise<SetupListItem[]> {
  const res = await app.inject({ method: 'GET', url: '/api/setups' });
  expect(res.statusCode).toBe(200);
  return res.json();
}

async function getSetupCard(app: FastifyInstance, setupId: number) {
  return app.inject({ method: 'GET', url: `/api/setups/${setupId}` });
}

async function getPositions(
  app: FastifyInstance,
): Promise<Array<{ id: number; ticker: string; side: string; entryTime: string; setupId: number | null }>> {
  const res = await app.inject({ method: 'GET', url: '/api/positions' });
  expect(res.statusCode).toBe(200);
  return (res.json() as { positions: Array<Record<string, unknown>> }).positions.map((row) => ({
    id: row.id as number,
    ticker: row.ticker as string,
    side: row.side as string,
    entryTime: row.entryTime as string,
    setupId: row.setupId as number | null,
  }));
}

async function glue(app: FastifyInstance, positionIds: number[]) {
  return app.inject({
    method: 'POST',
    url: '/api/setups/glue',
    headers: { 'content-type': 'application/json' },
    body: { positionIds },
  });
}

async function split(app: FastifyInstance, setupId: number, positionIds?: number[]) {
  return app.inject({
    method: 'POST',
    url: `/api/setups/${setupId}/split`,
    headers: { 'content-type': 'application/json' },
    body: positionIds === undefined ? {} : { positionIds },
  });
}

async function putWindow(app: FastifyInstance, body: unknown) {
  return app.inject({
    method: 'PUT',
    url: '/api/settings/auto-glue-window',
    headers: { 'content-type': 'application/json' },
    body: body as object,
  });
}

describe('авто-склейка сетапов (ADR 0003)', () => {
  it('валидирует правило на данных спеки: цепочка EVAAUSDT 19:48→20:15 склеивается, сделка 20:29 — отдельная', async () => {
    await withApp(async (app) => {
      await importCsv(app, ...SPEC_CHAIN_ROWS, SPEC_LONE_ROW);

      const setups = await getSetups(app);
      expect(setups).toHaveLength(1);
      const setup = setups[0]!;
      expect(setup.ticker).toBe('EVAAUSDT');
      expect(setup.side).toBe('Long');
      expect(setup.origin).toBe('auto');
      expect(setup.attemptsCount).toBe(8);
      expect(setup.netPnl).toBeCloseTo(-45, 5);
      expect(setup.firstEntryTime).toBe('2025-11-28T12:48:00.000Z');
      expect(setup.lastExitTime).toBe('2025-11-28T13:15:00.000Z');

      // Сделка 20:29 не вошла ни в один сетап.
      const positions = await getPositions(app);
      const lone = positions.find((p) => p.entryTime === '2025-11-28T13:29:00.000Z');
      expect(lone).toBeDefined();
      expect(lone!.setupId).toBeNull();
      const chainPositions = positions.filter((p) => p.id !== lone!.id);
      expect(chainPositions).toHaveLength(8);
      for (const position of chainPositions) {
        expect(position.setupId).toBe(setup.id);
      }
    });
  });

  it('карточка сетапа: хронология попыток «стоп → … → основной вход» и сводка', async () => {
    await withApp(async (app) => {
      await importCsv(app, ...SPEC_CHAIN_ROWS, SPEC_LONE_ROW);

      const setups = await getSetups(app);
      const cardRes = await getSetupCard(app, setups[0]!.id);
      expect(cardRes.statusCode).toBe(200);
      const card = cardRes.json() as SetupCard;
      expect(card.setup.ticker).toBe('EVAAUSDT');
      expect(card.setup.side).toBe('Long');
      expect(card.attempts).toHaveLength(8);
      expect(card.attempts.map((attempt) => attempt.label)).toEqual([
        'стоп',
        'стоп',
        'стоп',
        'стоп',
        'стоп',
        'стоп',
        'стоп',
        'основной вход',
      ]);
      expect(card.attempts[0]!.attemptNo).toBe(1);
      expect(card.attempts[7]!.attemptNo).toBe(8);
      expect(card.attempts[7]!.exitTime).toBe('2025-11-28T13:15:00.000Z');
      expect(card.summary).toEqual({
        attempts: 8,
        wins: 1,
        losses: 7,
        netPnl: -45,
        firstEntryTime: '2025-11-28T12:48:00.000Z',
        lastExitTime: '2025-11-28T13:15:00.000Z',
      });
    });
  });

  it('границы окна: разрыв ровно 5 мин склеивается, 5 мин 1 сек — нет', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        // BTC: закрытие 10:05 → вход 10:10 — ровно 5 мин, на границе клеится.
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:05:00')),
        csvRow('BTCUSDT', 'Long', T('10:10:00'), T('10:12:00')),
        // ETH: закрытие 11:05 → вход 11:10:01 — 5 мин 1 сек, уже вне окна.
        csvRow('ETHUSDT', 'Long', T('11:00:00'), T('11:05:00')),
        csvRow('ETHUSDT', 'Long', T('11:10:01'), T('11:12:00')),
      );

      const setups = await getSetups(app);
      expect(setups).toHaveLength(1);
      expect(setups[0]!.ticker).toBe('BTCUSDT');
      expect(setups[0]!.attemptsCount).toBe(2);

      const positions = await getPositions(app);
      const btc = positions.filter((p) => p.ticker === 'BTCUSDT');
      expect(btc.every((p) => p.setupId === setups[0]!.id)).toBe(true);
      const eth = positions.filter((p) => p.ticker === 'ETHUSDT');
      expect(eth.every((p) => p.setupId === null)).toBe(true);
    });
  });

  it('правило требует тот же символ и то же направление', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:01:00')),
        csvRow('BTCUSDT', 'Short', T('10:02:00'), T('10:03:00')),
        csvRow('ETHUSDT', 'Long', T('10:04:00'), T('10:05:00')),
      );

      expect(await getSetups(app)).toEqual([]);
      const positions = await getPositions(app);
      expect(positions.every((p) => p.setupId === null)).toBe(true);
    });
  });

  it('открытая позиция клеится в цепочку и разрывает её для последующих', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:02:00'), '-12', '-10'),
        csvRow('BTCUSDT', 'Long', T('10:03:00'), null),
        csvRow('BTCUSDT', 'Long', T('10:05:00'), T('10:06:00'), '5', '4'),
      );

      const setups = await getSetups(app);
      expect(setups).toHaveLength(1);
      expect(setups[0]!.attemptsCount).toBe(2);
      // Последний выход — закрытие первой попытки (вторая открыта).
      expect(setups[0]!.lastExitTime).toBe(Z('10:02:00'));

      const cardRes = await getSetupCard(app, setups[0]!.id);
      const card = cardRes.json() as SetupCard;
      expect(card.attempts.map((attempt) => attempt.label)).toEqual(['стоп', 'открыта']);
      expect(card.summary.losses).toBe(1);
      expect(card.summary.wins).toBe(0);
      expect(card.summary.netPnl).toBe(-10);

      // Позиция после открытой не клеится: нет закрытия — нет разрыва close→open.
      const positions = await getPositions(app);
      const afterOpen = positions.find((p) => p.entryTime === Z('10:05:00'));
      expect(afterOpen!.setupId).toBeNull();
    });
  });

  it('повторный импорт не дублирует сетапы', async () => {
    await withApp(async (app) => {
      const rows = [...SPEC_CHAIN_ROWS, SPEC_LONE_ROW];
      await importCsv(app, ...rows);

      const res = await app.inject({
        method: 'POST',
        url: '/api/imports',
        headers: { 'content-type': 'text/csv' },
        body: csv(...rows),
      });
      expect(res.statusCode).toBe(201);
      expect(res.json()).toMatchObject({ added: 0, skipped: 9, total: 9 });

      const setups = await getSetups(app);
      expect(setups).toHaveLength(1);
      expect(setups[0]!.attemptsCount).toBe(8);
    });
  });

  it('список сетапов — новые сверху', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:02:00')),
        csvRow('BTCUSDT', 'Long', T('10:03:00'), T('10:05:00')),
        csvRow('ETHUSDT', 'Long', T('11:00:00'), T('11:02:00')),
        csvRow('ETHUSDT', 'Long', T('11:03:00'), T('11:05:00')),
      );

      const setups = await getSetups(app);
      expect(setups).toHaveLength(2);
      expect(setups[0]!.ticker).toBe('ETHUSDT');
      expect(setups[1]!.ticker).toBe('BTCUSDT');
    });
  });
});

describe('ручные операции с сетапами', () => {
  it('POST /api/setups/glue склеивает выбранные позиции в сетап вручную', async () => {
    await withApp(async (app) => {
      // Разрыв 14 мин — авторезультат их не склеил.
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:05:00'), '-24', '-20'),
        csvRow('BTCUSDT', 'Long', T('10:19:00'), T('10:25:00'), '36', '30'),
      );
      const positions = await getPositions(app);
      const ids = positions.map((p) => p.id);

      const res = await glue(app, ids);
      expect(res.statusCode).toBe(201);
      const card = res.json() as SetupCard;
      expect(card.setup.origin).toBe('manual');
      expect(card.attempts).toHaveLength(2);
      expect(card.attempts.map((attempt) => attempt.label)).toEqual(['стоп', 'основной вход']);
      expect(card.summary.netPnl).toBe(10);

      const list = await getSetups(app);
      expect(list).toHaveLength(1);
      expect(list[0]!.origin).toBe('manual');
    });
  });

  it('POST /api/setups/glue отвергает неверный выбор позиций', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:01:00')),
        csvRow('BTCUSDT', 'Short', T('10:02:00'), T('10:03:00')),
        csvRow('ETHUSDT', 'Long', T('10:04:00'), T('10:05:00')),
      );
      const positions = await getPositions(app);
      const btcLong = positions.find((p) => p.ticker === 'BTCUSDT' && p.side === 'Long')!;
      const btcShort = positions.find((p) => p.side === 'Short')!;
      const eth = positions.find((p) => p.ticker === 'ETHUSDT')!;

      expect((await glue(app, [btcLong.id])).statusCode).toBe(400); // одна позиция
      expect((await glue(app, [])).statusCode).toBe(400); // пустой список
      expect((await glue(app, [btcLong.id, 999])).statusCode).toBe(400); // нет такой позиции
      expect((await glue(app, [btcLong.id, btcShort.id])).statusCode).toBe(400); // разные направления
      expect((await glue(app, [btcLong.id, eth.id])).statusCode).toBe(400); // разные символы

      // Ничего не склеилось.
      expect(await getSetups(app)).toEqual([]);
    });
  });

  it('ручная склейка переживает импорты: авторезультат её не трогает', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:10:00'), '-12', '-10'),
        csvRow('BTCUSDT', 'Long', T('10:24:00'), T('10:30:00'), '24', '20'),
      );
      const positions = await getPositions(app);
      const res = await glue(app, positions.map((p) => p.id));
      expect(res.statusCode).toBe(201);
      const manual = (res.json() as SetupCard).setup;

      // Новая позиция встаёт вплотную (5 мин) к ручному сетапу, но авто-правило
      // не имеет права его расширять.
      await importCsv(app, csvRow('BTCUSDT', 'Long', T('10:35:00'), T('10:40:00')));

      const list = await getSetups(app);
      expect(list).toHaveLength(1);
      expect(list[0]!.id).toBe(manual.id);
      expect(list[0]!.origin).toBe('manual');
      expect(list[0]!.attemptsCount).toBe(2);

      const positionsAfter = await getPositions(app);
      const newcomer = positionsAfter.find((p) => p.entryTime === Z('10:35:00'));
      expect(newcomer!.setupId).toBeNull();
    });
  });

  it('POST /api/setups/:id/split убирает позиции из сетапа, авто-правило их не переклеивает', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:02:00'), '-12', '-10'),
        csvRow('BTCUSDT', 'Long', T('10:03:00'), T('10:05:00'), '-12', '-10'),
        csvRow('BTCUSDT', 'Long', T('10:06:00'), T('10:08:00'), '24', '20'),
      );
      const [setup] = await getSetups(app);
      expect(setup!.attemptsCount).toBe(3);
      const positions = await getPositions(app);
      const first = positions.find((p) => p.entryTime === Z('10:00:00'))!;

      const res = await split(app, setup!.id, [first.id]);
      expect(res.statusCode).toBe(200);

      const card = (await getSetupCard(app, setup!.id)).json() as SetupCard;
      expect(card.attempts).toHaveLength(2);
      expect(card.attempts.map((attempt) => attempt.attemptNo)).toEqual([1, 2]);

      // Разклеенная позиция — решение пользователя: следующий импорт
      // (пересчёт авто-правила) её обратно не клеит.
      await importCsv(app, csvRow('ETHUSDT', 'Long', T('12:00:00'), T('12:01:00')));
      const list = await getSetups(app);
      const btc = list.find((s) => s.ticker === 'BTCUSDT')!;
      expect(btc.attemptsCount).toBe(2);
      const positionsAfter = await getPositions(app);
      expect(positionsAfter.find((p) => p.id === first.id)!.setupId).toBeNull();
    });
  });

  it('разклейка без списка позиций разворачивает сетап целиком', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:02:00')),
        csvRow('BTCUSDT', 'Long', T('10:03:00'), T('10:05:00')),
      );
      const [setup] = await getSetups(app);

      const res = await split(app, setup!.id);
      expect(res.statusCode).toBe(200);
      expect((await getSetupCard(app, setup!.id)).statusCode).toBe(404);
      expect(await getSetups(app)).toEqual([]);

      const positions = await getPositions(app);
      expect(positions.every((p) => p.setupId === null)).toBe(true);

      // И последующие импорты решение уважают.
      await importCsv(app, csvRow('ETHUSDT', 'Long', T('12:00:00'), T('12:01:00')));
      expect(await getSetups(app)).toEqual([]);
    });
  });

  it('split отклоняет чужие позиции и неизвестный сетап', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:02:00')),
        csvRow('BTCUSDT', 'Long', T('10:03:00'), T('10:05:00')),
        csvRow('ETHUSDT', 'Long', T('12:00:00'), T('12:01:00')),
      );
      const [setup] = await getSetups(app);
      const eth = (await getPositions(app)).find((p) => p.ticker === 'ETHUSDT')!;

      expect((await split(app, setup!.id, [eth.id])).statusCode).toBe(400);
      expect((await split(app, 99999)).statusCode).toBe(404);
      expect((await getSetupCard(app, 99999)).statusCode).toBe(404);
    });
  });

  it('ручной склейкой можно соединить позиции из двух авто-сетапов', async () => {
    await withApp(async (app) => {
      await importCsv(
        app,
        // Цепь 1: BTC 10:00–10:05.
        csvRow('BTCUSDT', 'Long', T('10:00:00'), T('10:02:00')),
        csvRow('BTCUSDT', 'Long', T('10:03:00'), T('10:05:00')),
        // Цепь 2: BTC 10:30–10:35 (вне окна от первой).
        csvRow('BTCUSDT', 'Long', T('10:30:00'), T('10:32:00')),
        csvRow('BTCUSDT', 'Long', T('10:33:00'), T('10:35:00')),
      );
      const listBefore = await getSetups(app);
      expect(listBefore).toHaveLength(2);
      const positions = await getPositions(app);
      const tail = positions.find((p) => p.entryTime === Z('10:30:00'))!;
      const nextHead = positions.find((p) => p.entryTime === Z('10:33:00'))!;

      const res = await glue(app, [tail.id, nextHead.id]);
      expect(res.statusCode).toBe(201);
      const manual = res.json() as SetupCard;

      const list = await getSetups(app);
      expect(list).toHaveLength(2);
      const auto = list.find((s) => s.id !== manual.setup.id)!;
      expect(auto.origin).toBe('auto');
      expect(auto.attemptsCount).toBe(2);
      const positionsAfter = await getPositions(app);
      expect(positionsAfter.find((p) => p.id === tail.id)!.setupId).toBe(manual.setup.id);
      expect(positionsAfter.find((p) => p.entryTime === Z('10:00:00'))!.setupId).toBe(auto.id);
    });
  });
});

describe('окно авто-склейки', () => {
  it('GET/PUT /api/settings/auto-glue-window: пересчёт с новым окном, ручные сетапы не трогает', async () => {
    await withApp(async (app) => {
      await importCsv(app, ...SPEC_CHAIN_ROWS, SPEC_LONE_ROW);
      const lone = (await getPositions(app)).find((p) => p.entryTime === Z('20:29:00'))!;

      const initial = await app.inject({ method: 'GET', url: '/api/settings' });
      expect(initial.statusCode).toBe(200);
      expect(initial.json()).toEqual({ autoGlueWindowMin: 5 });

      // Окно 20 мин: разрыв 14 мин теперь внутри окна — цепь из 9 попыток.
      const widen = await putWindow(app, { windowMin: 20 });
      expect(widen.statusCode).toBe(200);
      expect(widen.json()).toEqual({ autoGlueWindowMin: 20 });
      const widened = await getSetups(app);
      expect(widened).toHaveLength(1);
      expect(widened[0]!.attemptsCount).toBe(9);
      expect((await getPositions(app)).find((p) => p.id === lone.id)!.setupId).toBe(widened[0]!.id);

      // Окно 0.5 мин: все паузы цепи больше окна — авторазметка исчезает.
      const narrow = await putWindow(app, { windowMin: 0.5 });
      expect(narrow.statusCode).toBe(200);
      expect(await getSetups(app)).toEqual([]);
      expect((await getPositions(app)).every((p) => p.setupId === null)).toBe(true);

      // Возврат к 5 мин восстанавливает авторезультат.
      const restore = await putWindow(app, { windowMin: 5 });
      expect(restore.statusCode).toBe(200);
      const restored = await getSetups(app);
      expect(restored).toHaveLength(1);
      expect(restored[0]!.attemptsCount).toBe(8);
    });
  });

  it('некорректное окно отклоняется, значение не меняется', async () => {
    await withApp(async (app) => {
      await importCsv(app, ...SPEC_CHAIN_ROWS);

      expect((await putWindow(app, { windowMin: 0 })).statusCode).toBe(400);
      expect((await putWindow(app, { windowMin: -3 })).statusCode).toBe(400);
      expect((await putWindow(app, { windowMin: 'abc' })).statusCode).toBe(400);
      expect((await putWindow(app, {})).statusCode).toBe(400);

      const settings = await app.inject({ method: 'GET', url: '/api/settings' });
      expect(settings.json()).toEqual({ autoGlueWindowMin: 5 });
      expect(await getSetups(app)).toHaveLength(1);
    });
  });
});
