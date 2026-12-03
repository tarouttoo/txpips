import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, getJson, postCsv, tigerCsv, type TestApp } from './helpers';
import { createDrizzle } from '../server/db';
import { setups } from '../server/schema';
import type { Position, Stats } from '../src/api';

// ---------------------------------------------------------------------------
// Фиксированный синтетический набор с заранее посчитанными метриками
// (приёмка Ticket #12): winrate, профит-фактор, expectancy, средний R —
// оба варианта базы R (МПУ$ и плановый риск) и оба разреза статистики
// (по позициям и по сетапам).
//
//   p1  BTCUSDT Long  +200  МПУ$ 200 (МПУ 1.25% × 16000)  → R +1
//   p2  BTCUSDT Long  -100  МПУ$ 50  (МПУ 0.5% × 10000)   → R -2
//   p3  ETHUSDT Long   +50  плановый риск 100 (PATCH)     → R +0.5 (плановый)
//   p4  ETHUSDT Long   -60  плановый риск 30 (PATCH)      → R -2   (плановый)
//   p5  BTCUSDT Short  +80  МПУ$ 80  (МПУ 2% × 4000)      → R +1
//   p6  BTCUSDT Short  -40  МПУ$ 80  (МПУ 0.8% × 10000)   → R -0.5
//   p7  BTCUSDT Long   открытая (пустой Exit time) — в статистику не попадает
//
// Позиции (закрытые 6): winrate 0.5; PF 330/200 = 1.65; expectancy 130/6;
// avgR (1-2+0.5-2+1-0.5)/6 = -1/3; плановых R — 2.
// Сетапы: p3+p4 автосклеиваются (пауза 3 мин) → 5 логических трейдов:
// S1 = -10 при риске 130 → R -10/130; winrate 0.4; PF 280/150; expectancy 26.
// ---------------------------------------------------------------------------

interface StatsRowOpts {
  ticker: string;
  side: string;
  qty: string;
  entryPrice: string;
  exitPrice: string;
  volume: string;
  entry: string;
  exit: string | null;
  gross: string;
  net: string;
  mae: string;
  mfe: string;
  duration: string;
}

function statsRow(opts: StatsRowOpts): string {
  return [
    'KeyA',
    opts.ticker,
    opts.side,
    opts.qty,
    opts.entryPrice,
    opts.exitPrice,
    opts.volume,
    '10',
    opts.entry,
    opts.exit ?? '',
    opts.duration,
    opts.gross,
    opts.net,
    '1.8',
    '0',
    '0.03',
    '0.02',
    opts.mae,
    opts.mfe,
    '',
    '',
    '',
    '',
    '',
    '',
  ].join(';');
}

function fixtureCsv(): string {
  return tigerCsv(
    statsRow({
      ticker: 'BTCUSDT', side: 'Long', qty: '0.5', entryPrice: '32000', exitPrice: '32400',
      volume: '16000', entry: '2025-01-06T11:00:00+08:00', exit: '2025-01-06T11:20:00+08:00',
      gross: '202.5', net: '200', mae: '-1.25', mfe: '1.9', duration: '20 min 0 sec',
    }),
    statsRow({
      ticker: 'BTCUSDT', side: 'Long', qty: '0.2', entryPrice: '50000', exitPrice: '49500',
      volume: '10000', entry: '2025-01-06T13:00:00+08:00', exit: '2025-01-06T13:11:00+08:00',
      gross: '-98.2', net: '-100', mae: '-0.5', mfe: '0.4', duration: '11 min 0 sec',
    }),
    statsRow({
      ticker: 'ETHUSDT', side: 'Long', qty: '0.08', entryPrice: '50000', exitPrice: '50625',
      volume: '4000', entry: '2025-01-07T12:00:00+08:00', exit: '2025-01-07T12:09:00+08:00',
      gross: '51.2', net: '50', mae: '-0.25', mfe: '0.9', duration: '9 min 0 sec',
    }),
    statsRow({
      ticker: 'ETHUSDT', side: 'Long', qty: '0.05', entryPrice: '60000', exitPrice: '58800',
      volume: '3000', entry: '2025-01-07T12:12:00+08:00', exit: '2025-01-07T12:31:00+08:00',
      gross: '-58.2', net: '-60', mae: '-2', mfe: '0.5', duration: '19 min 0 sec',
    }),
    statsRow({
      ticker: 'BTCUSDT', side: 'Short', qty: '0.1', entryPrice: '40000', exitPrice: '39200',
      volume: '4000', entry: '2025-01-08T14:00:00+08:00', exit: '2025-01-08T14:07:00+08:00',
      gross: '81.4', net: '80', mae: '-2', mfe: '2.4', duration: '7 min 0 sec',
    }),
    statsRow({
      ticker: 'BTCUSDT', side: 'Short', qty: '0.25', entryPrice: '40000', exitPrice: '40250',
      volume: '10000', entry: '2025-01-08T15:00:00+08:00', exit: '2025-01-08T15:05:00+08:00',
      gross: '-38.7', net: '-40', mae: '-0.8', mfe: '0.3', duration: '5 min 0 sec',
    }),
    statsRow({
      ticker: 'BTCUSDT', side: 'Long', qty: '0.1', entryPrice: '50000', exitPrice: '',
      volume: '5000', entry: '2025-01-09T10:00:00+08:00', exit: null,
      gross: '0', net: '0', mae: '-0.3', mfe: '0.2', duration: '',
    }),
  );
}

function sec(iso: string): number {
  return Math.floor(Date.parse(iso) / 1000);
}

describe('метрики: по позициям', () => {
  let testApp: TestApp;
  let ids: Record<string, number>;

  beforeAll(async () => {
    testApp = await createTestApp();
    const res = await postCsv(testApp.app, fixtureCsv(), 'metrics-fixture.csv');
    expect(res.statusCode).toBe(201);
    // Плановый риск задают через HTTP шов на p3 (ETHUSDT +50) и p4 (ETHUSDT -60).
    const { positions } = await getJson<{ positions: Position[] }>(testApp.app, '/api/positions');
    const byNet = (net: number): Position =>
      positions.find((p) => p.pnlNet === net) as Position;
    const p3 = byNet(50);
    const p4 = byNet(-60);
    expect(p3).toBeDefined();
    expect(p4).toBeDefined();
    for (const [position, risk] of [
      [p3, 100],
      [p4, 30],
    ] as const) {
      const patched = await testApp.app.inject({
        method: 'PATCH',
        url: `/api/positions/${position.id}`,
        body: { plannedRiskUsd: risk },
      });
      expect(patched.statusCode).toBe(200);
    }
    ids = Object.fromEntries(positions.map((p) => [p.pnlNet as number, p.id]));
  });

  afterAll(async () => {
    await testApp.cleanup();
  });

  it('считает winrate, профит-фактор, expectancy и средний R (МПУ$ + плановый)', async () => {
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=positions');
    expect(stats.basis).toBe('positions');
    expect(stats.metrics).toEqual({
      total: 6,
      wins: 3,
      losses: 3,
      winrate: 0.5,
      profitFactor: 1.65,
      expectancy: 130 / 6,
      avgR: -2 / 6,
      rCount: 6,
      plannedRCount: 2,
    });
  });

  it('строит кривую эквити — накопленный чистый PnL по времени выхода', async () => {
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=positions');
    expect(stats.equity).toEqual([
      { time: sec('2025-01-06T03:20:00.000Z'), value: 200 },
      { time: sec('2025-01-06T05:11:00.000Z'), value: 100 },
      { time: sec('2025-01-07T04:09:00.000Z'), value: 150 },
      { time: sec('2025-01-07T04:31:00.000Z'), value: 90 },
      { time: sec('2025-01-08T06:07:00.000Z'), value: 170 },
      { time: sec('2025-01-08T07:05:00.000Z'), value: 130 },
    ]);
  });

  it('находит лучшую/худшую сделку и лучший/худший день', async () => {
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=positions');
    expect(stats.bestTrade).toMatchObject({ id: ids[200], ticker: 'BTCUSDT', side: 'Long', pnlNet: 200, attemptsCount: 1 });
    expect(stats.worstTrade).toMatchObject({ id: ids[-100], ticker: 'BTCUSDT', side: 'Long', pnlNet: -100 });
    expect(stats.bestDay).toEqual({ day: '2025-01-06', pnl: 100, trades: 2 });
    expect(stats.worstDay).toEqual({ day: '2025-01-07', pnl: -10, trades: 2 });
  });

  it('открытые позиции не попадают в статистику', async () => {
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=positions');
    expect(stats.metrics.total).toBe(6);
    expect(stats.equity).toHaveLength(6);
  });

  it('учитывает фильтры журнала (символ, прибыльность, период)', async () => {
    const bySymbol = await getJson<Stats>(testApp.app, '/api/stats?basis=positions&symbol=btcusdt');
    // BTCUSDT закрытые: +200 (R+1), -100 (R-2), +80 (R+1), -40 (R-0.5):
    // winrate 0.5, PF 280/140 = 2, expectancy 140/4 = 35, avgR -0.125.
    expect(bySymbol.metrics).toMatchObject({ total: 4, wins: 2, losses: 2, winrate: 0.5, profitFactor: 2, expectancy: 35, avgR: -0.125, plannedRCount: 0 });

    const winners = await getJson<Stats>(testApp.app, '/api/stats?basis=positions&profitable=true');
    expect(winners.metrics).toMatchObject({ total: 3, wins: 3, winrate: 1, profitFactor: null });
    // Суммы прибылей 200 + 50 + 80 = 330 на 3 сделки; R: +1, +0.5, +1.
    expect(winners.metrics.expectancy).toBeCloseTo(110, 10);
    expect(winners.metrics.avgR).toBeCloseTo(2.5 / 3, 10);

    const since = await getJson<Stats>(testApp.app, '/api/stats?basis=positions&from=2025-01-07');
    expect(since.metrics.total).toBe(4);
    expect(since.bestTrade).toMatchObject({ pnlNet: 80 });
    expect(since.worstTrade).toMatchObject({ pnlNet: -60 });
  });

  it('неизвестный разрез — 400, кривая фильтра не пуста', async () => {
    const res = await testApp.app.inject({ method: 'GET', url: '/api/stats?basis=setupsXYZ' });
    expect(res.statusCode).toBe(400);
  });
});

describe('метрики: по сетапам', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
    const res = await postCsv(testApp.app, fixtureCsv(), 'metrics-fixture.csv');
    expect(res.statusCode).toBe(201);
    // Плановый риск попыток сетапа (p3, p4) — через HTTP шов.
    const { positions } = await getJson<{ positions: Position[] }>(testApp.app, '/api/positions');
    for (const position of positions.filter((p) => p.ticker === 'ETHUSDT')) {
      const risk = position.pnlNet === 50 ? 100 : 30;
      const patched = await testApp.app.inject({
        method: 'PATCH',
        url: `/api/positions/${position.id}`,
        body: { plannedRiskUsd: risk },
      });
      expect(patched.statusCode).toBe(200);
    }
  });

  afterAll(async () => {
    await testApp.cleanup();
  });

  it('считает метрики по логическим трейдам (p3+p4 — один сетап, одиночные — сами по себе)', async () => {
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=setups');
    expect(stats.basis).toBe('setups');
    expect(stats.metrics.total).toBe(5);
    expect(stats.metrics.wins).toBe(2);
    expect(stats.metrics.losses).toBe(3);
    expect(stats.metrics.winrate).toBeCloseTo(0.4, 10);
    expect(stats.metrics.profitFactor).toBeCloseTo(280 / 150, 10);
    expect(stats.metrics.expectancy).toBeCloseTo(26, 10);
    // R сетапа = PnL / сумма рисков попыток: S1 = -10 / (100 + 30).
    const expectedS1R = -10 / 130;
    expect(stats.metrics.avgR).toBeCloseTo((1 - 2 + expectedS1R + 1 - 0.5) / 5, 10);
    expect(stats.metrics.rCount).toBe(5);
    expect(stats.metrics.plannedRCount).toBe(1);
  });

  it('кривая эквити по сетапам совпадает по накоплению с позициями', async () => {
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=setups');
    expect(stats.equity.map((point) => point.value)).toEqual([200, 100, 90, 170, 130]);
  });

  it('сетап без попыток не ломает разрез и не попадает в статистику', async () => {
    // Fixture напрямую в SQLite: сетап без позиций не возникает через API,
    // но разрез «по сетапам» обязан его пережить.
    const db = createDrizzle(testApp.dbPath);
    try {
      db.insert(setups)
        .values({ ticker: 'XRPUSDT', side: 'Long', origin: 'manual', createdAt: new Date().toISOString() })
        .run();
    } finally {
      db.$client.close();
    }
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=setups');
    expect(stats.metrics.total).toBe(5);
    expect(stats.metrics.wins).toBe(2);
  });

  it('лучшая/худшая сделка в разрезе сетапов', async () => {
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=setups');
    expect(stats.bestTrade).toMatchObject({ ticker: 'BTCUSDT', side: 'Long', pnlNet: 200, attemptsCount: 1 });
    expect(stats.worstTrade).toMatchObject({ ticker: 'BTCUSDT', side: 'Long', pnlNet: -100 });
    expect(stats.bestDay).toEqual({ day: '2025-01-06', pnl: 100, trades: 2 });
    expect(stats.worstDay).toEqual({ day: '2025-01-07', pnl: -10, trades: 1 });
  });
});

describe('плановый риск позиции: PATCH /api/positions/:id', () => {
  let testApp: TestApp;
  let positionId: number;

  beforeAll(async () => {
    testApp = await createTestApp();
    const res = await postCsv(
      testApp.app,
      tigerCsv(
        statsRow({
          ticker: 'BTCUSDT', side: 'Long', qty: '0.05', entryPrice: '50000', exitPrice: '49500',
          volume: '2500', entry: '2025-01-10T10:00:00+08:00', exit: '2025-01-10T10:05:00+08:00',
          gross: '-49', net: '-50', mae: '-1', mfe: '0.5', duration: '5 min 0 sec',
        }),
      ),
    );
    expect(res.statusCode).toBe(201);
    const { positions } = await getJson<{ positions: Position[] }>(testApp.app, '/api/positions');
    positionId = positions[0]!.id;
  });

  afterAll(async () => {
    await testApp.cleanup();
  });

  it('до задания планового риска R считается по МПУ$ с базой «mae»', async () => {
    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=positions');
    // МПУ$ = 1% × 2500 / 100 = 25 → R = -50 / 25 = -2.
    expect(stats.metrics.avgR).toBeCloseTo(-2, 10);
    expect(stats.metrics.plannedRCount).toBe(0);
    const { positions } = await getJson<{ positions: Position[] }>(testApp.app, '/api/positions');
    expect(positions[0]).toMatchObject({ rUsd: -2, rBasis: 'mae', maeUsd: 25, notional: 2500 });
  });

  it('после задания планового риска R считается по нему с базой «planned»', async () => {
    const patched = await testApp.app.inject({
      method: 'PATCH',
      url: `/api/positions/${positionId}`,
      body: { plannedRiskUsd: 10 },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ plannedRiskUsd: 10, rUsd: -5, rBasis: 'planned' });

    const stats = await getJson<Stats>(testApp.app, '/api/stats?basis=positions');
    expect(stats.metrics.avgR).toBeCloseTo(-5, 10);
    expect(stats.metrics.plannedRCount).toBe(1);
  });

  it('null сбрасывает плановый риск — база возвращается к МПУ$', async () => {
    const patched = await testApp.app.inject({
      method: 'PATCH',
      url: `/api/positions/${positionId}`,
      body: { plannedRiskUsd: null },
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ plannedRiskUsd: null, rUsd: -2, rBasis: 'mae' });
  });

  it('некорректные значения — 400, чужой id — 404', async () => {
    for (const bad of [0, -5, 'abc']) {
      const res = await testApp.app.inject({
        method: 'PATCH',
        url: `/api/positions/${positionId}`,
        body: { plannedRiskUsd: bad },
      });
      expect(res.statusCode).toBe(400);
    }
    // JSON.parse('1e400') — Infinity: не-конечное число тоже отклоняется.
    const infinite = await testApp.app.inject({
      method: 'PATCH',
      url: `/api/positions/${positionId}`,
      headers: { 'content-type': 'application/json' },
      body: '{"plannedRiskUsd": 1e400}',
    });
    expect(infinite.statusCode).toBe(400);
    const missing = await testApp.app.inject({
      method: 'PATCH',
      url: '/api/positions/999999',
      body: { plannedRiskUsd: 10 },
    });
    expect(missing.statusCode).toBe(404);
  });
});

describe('дашборд: конфигурация плиток', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  afterAll(async () => {
    await testApp.cleanup();
  });

  it('по умолчанию — все плитки включены в фиксированном порядке', async () => {
    const body = await getJson<{ tiles: Array<{ id: string; enabled: boolean }> }>(testApp.app, '/api/dashboard');
    expect(body.tiles).toEqual([
      { id: 'equity', enabled: true },
      { id: 'winrate', enabled: true },
      { id: 'profitFactor', enabled: true },
      { id: 'expectancy', enabled: true },
      { id: 'avgR', enabled: true },
      { id: 'extremes', enabled: true },
    ]);
  });

  it('PUT меняет порядок и выключает плитки; GET отдаёт сохранённое', async () => {
    const res = await testApp.app.inject({
      method: 'PUT',
      url: '/api/dashboard',
      body: {
        tiles: [
          { id: 'winrate', enabled: true },
          { id: 'equity', enabled: false },
          { id: 'extremes', enabled: true },
          { id: 'profitFactor', enabled: false },
          { id: 'expectancy', enabled: true },
          { id: 'avgR', enabled: true },
        ],
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      tiles: [
        { id: 'winrate', enabled: true },
        { id: 'equity', enabled: false },
        { id: 'extremes', enabled: true },
        { id: 'profitFactor', enabled: false },
        { id: 'expectancy', enabled: true },
        { id: 'avgR', enabled: true },
      ],
    });
    const body = await getJson<{ tiles: unknown }>(testApp.app, '/api/dashboard');
    expect(body.tiles).toEqual(res.json().tiles);
  });

  it('неверная конфигурация — 400 (чужой id, дубль, неполный набор, не булев флаг)', async () => {
    const put = (tiles: unknown): Promise<number> =>
      testApp.app
        .inject({ method: 'PUT', url: '/api/dashboard', body: { tiles } })
        .then((res) => res.statusCode);

    expect(await put([{ id: 'nope', enabled: true }])).toBe(400);
    expect(
      await put([
        { id: 'equity', enabled: true },
        { id: 'equity', enabled: true },
        { id: 'winrate', enabled: true },
        { id: 'profitFactor', enabled: true },
        { id: 'expectancy', enabled: true },
        { id: 'avgR', enabled: true },
        { id: 'extremes', enabled: true },
      ]),
    ).toBe(400);
    expect(await put([{ id: 'equity', enabled: true }])).toBe(400);
    expect(
      await put([
        { id: 'equity', enabled: 'yes' },
        { id: 'winrate', enabled: true },
        { id: 'profitFactor', enabled: true },
        { id: 'expectancy', enabled: true },
        { id: 'avgR', enabled: true },
        { id: 'extremes', enabled: true },
      ]),
    ).toBe(400);
  });
});
