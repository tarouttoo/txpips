import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, getJson, postCsv, tigerCsv, type TestApp } from './helpers';
import type { Position, PeriodReport } from '../src/api';

// ---------------------------------------------------------------------------
// Приёмка Ticket #13: отчёт недели/месяца через HTTP-шов на синтетическом
// периоде с заранее посчитанными итогами, Δ-сравнение с предыдущим периодом
// и PnL по тегам.
//
//   неделя 30.12–05.01: d1 BTCUSDT Short  -40 (декабрь, для Δ месяца)
//   неделя 06.01–12.01: a1 +200, a2 -100, a3 +50, a4 -60 (S1 = a3+a4),
//                       a5 +80, a6 -40, a7 +120
//   неделя 13.01–19.01: b1 -150, b2 +90
//   неделя 20.01–26.01: S2 = c1 +60, c2 -30 (пауза ровно 5 мин — граница
//                       правила ≤ 5 мин), o1 — открытая (не в итогах)
//
// Итоги недели 06.01–12.01: PnL 250, сделок 7, winrate 4/7,
// PF 450/200 = 2.25, expectancy 250/7, средние МПУ%/МПП% 7.8/7 и 7.9/7,
// МПУ$ = Σ|МПУ%|·объём/100 = 560 → 560/7 = 80, МПП$ 641/7.
// Месяц январь: PnL 220, сделок 11, winrate 6/11, PF 600/380, expectancy 20,
// сетапов 2 (S1, S2). Декабрь: одна сделка -40 → Δ PnL = 260, Δ winrate 6/11.
// ---------------------------------------------------------------------------

interface ReportRowOpts {
  ticker: string;
  side: string;
  /** Объём позиции (notional = цена входа × QTY, цена входа в фикстуре 100). */
  volume: string;
  entry: string;
  exit: string | null;
  net: string;
  mae: string;
  mfe: string;
  duration: string;
}

function reportRow(opts: ReportRowOpts): string {
  const qty = Number(opts.volume) / 100;
  return [
    'KeyA',
    opts.ticker,
    opts.side,
    String(qty),
    '100',
    opts.exit === null ? '' : '101',
    opts.volume,
    '10',
    opts.entry,
    opts.exit ?? '',
    opts.duration,
    '1',
    opts.net,
    '0.1',
    '0',
    '0.01',
    '0.01',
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
    reportRow({
      ticker: 'BTCUSDT', side: 'Short', volume: '4000',
      entry: '2024-12-30T10:00:00+08:00', exit: '2024-12-30T10:10:00+08:00',
      net: '-40', mae: '-1', mfe: '0.5', duration: '10 min 0 sec',
    }),
    reportRow({
      ticker: 'BTCUSDT', side: 'Long', volume: '16000',
      entry: '2025-01-06T11:00:00+08:00', exit: '2025-01-06T11:20:00+08:00',
      net: '200', mae: '-1.25', mfe: '1.9', duration: '20 min 0 sec',
    }),
    reportRow({
      ticker: 'BTCUSDT', side: 'Long', volume: '10000',
      entry: '2025-01-06T13:00:00+08:00', exit: '2025-01-06T13:11:00+08:00',
      net: '-100', mae: '-0.5', mfe: '0.4', duration: '11 min 0 sec',
    }),
    reportRow({
      ticker: 'ETHUSDT', side: 'Long', volume: '4000',
      entry: '2025-01-07T12:00:00+08:00', exit: '2025-01-07T12:09:00+08:00',
      net: '50', mae: '-0.25', mfe: '0.9', duration: '9 min 0 sec',
    }),
    reportRow({
      ticker: 'ETHUSDT', side: 'Long', volume: '3000',
      entry: '2025-01-07T12:12:00+08:00', exit: '2025-01-07T12:31:00+08:00',
      net: '-60', mae: '-2', mfe: '0.5', duration: '19 min 0 sec',
    }),
    reportRow({
      ticker: 'SOLUSDT', side: 'Short', volume: '4000',
      entry: '2025-01-08T14:00:00+08:00', exit: '2025-01-08T14:07:00+08:00',
      net: '80', mae: '-2', mfe: '2.4', duration: '7 min 0 sec',
    }),
    reportRow({
      ticker: 'SOLUSDT', side: 'Short', volume: '10000',
      entry: '2025-01-08T15:00:00+08:00', exit: '2025-01-08T15:05:00+08:00',
      net: '-40', mae: '-0.8', mfe: '0.3', duration: '5 min 0 sec',
    }),
    reportRow({
      ticker: 'BTCUSDT', side: 'Long', volume: '8000',
      entry: '2025-01-10T10:00:00+08:00', exit: '2025-01-10T10:30:00+08:00',
      net: '120', mae: '-1', mfe: '1.5', duration: '30 min 0 sec',
    }),
    reportRow({
      ticker: 'DOGEUSDT', side: 'Long', volume: '5000',
      entry: '2025-01-13T10:00:00+08:00', exit: '2025-01-13T10:15:00+08:00',
      net: '-150', mae: '-3', mfe: '0.8', duration: '15 min 0 sec',
    }),
    reportRow({
      ticker: 'XRPUSDT', side: 'Short', volume: '6000',
      entry: '2025-01-14T11:00:00+08:00', exit: '2025-01-14T11:10:00+08:00',
      net: '90', mae: '-1.5', mfe: '1.2', duration: '10 min 0 sec',
    }),
    reportRow({
      ticker: 'BTCUSDT', side: 'Long', volume: '12000',
      entry: '2025-01-21T10:00:00+08:00', exit: '2025-01-21T10:20:00+08:00',
      net: '60', mae: '-0.5', mfe: '1', duration: '20 min 0 sec',
    }),
    reportRow({
      ticker: 'BTCUSDT', side: 'Long', volume: '6000',
      entry: '2025-01-21T10:25:00+08:00', exit: '2025-01-21T10:40:00+08:00',
      net: '-30', mae: '-1', mfe: '0.6', duration: '15 min 0 sec',
    }),
    reportRow({
      ticker: 'BTCUSDT', side: 'Long', volume: '10000',
      entry: '2025-01-23T11:00:00+08:00', exit: null,
      net: '0', mae: '-0.2', mfe: '0.1', duration: '',
    }),
  );
}

describe('отчёт периода: неделя', () => {
  let testApp: TestApp;
  let positions: Position[];

  beforeAll(async () => {
    testApp = await createTestApp();
    const res = await postCsv(testApp.app, fixtureCsv(), 'reports-fixture.csv');
    expect(res.statusCode).toBe(201);
    positions = (await getJson<{ positions: Position[] }>(testApp.app, '/api/positions')).positions;
  });

  afterAll(async () => {
    await testApp.cleanup();
  });

  function byTickerNet(ticker: string, net: number): Position {
    const row = positions.find((p) => p.ticker === ticker && p.pnlNet === net);
    expect(row).toBeDefined();
    return row as Position;
  }

  it('считает итоги недели на синтетическом периоде с известными числами', async () => {
    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=week&date=2025-01-10',
    );
    expect(report.period).toBe('week');
    expect(report.anchorDate).toBe('2025-01-10');
    // Неделя по UTC: понедельник 2025-01-06 00:00 — воскресенье 23:59:59.999.
    expect(report.from).toBe('2025-01-06T00:00:00.000Z');
    expect(report.to).toBe('2025-01-12T23:59:59.999Z');
    // Предыдущая неделя: 2024-12-30 — 2025-01-05.
    expect(report.previousFrom).toBe('2024-12-30T00:00:00.000Z');
    expect(report.previousTo).toBe('2025-01-05T23:59:59.999Z');

    expect(report.current).toEqual({
      pnlNet: 250,
      trades: 7,
      setups: 1,
      wins: 4,
      winrate: 4 / 7,
      profitFactor: 2.25,
      expectancy: 250 / 7,
      avgMaePercent: 7.8 / 7,
      avgMfePercent: 7.9 / 7,
      avgMaeUsd: 80,
      avgMfeUsd: 641 / 7,
    });
  });

  it('сравнивает с предыдущим периодом: Δ PnL и Δ winrate', async () => {
    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=week&date=2025-01-10',
    );
    // Предыдущая неделя (30.12–05.01): единственная сделка d1 -40.
    expect(report.previous).toEqual({
      pnlNet: -40,
      trades: 1,
      setups: 0,
      wins: 0,
      winrate: 0,
      profitFactor: 0,
      expectancy: -40,
      avgMaePercent: 1,
      avgMfePercent: 0.5,
      avgMaeUsd: 40,
      avgMfeUsd: 20,
    });
    expect(report.delta).toEqual({ pnlNet: 290, winrate: 4 / 7 });
  });

  it('считает пустой период нулями с null-метриками и null-Δwinrate', async () => {
    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=week&date=2025-01-04',
    );
    // Текущая неделя 30.12–05.01: только d1; предыдущая 23–29.12 пуста.
    expect(report.current.trades).toBe(1);
    expect(report.previous).toEqual({
      pnlNet: 0,
      trades: 0,
      setups: 0,
      wins: 0,
      winrate: null,
      profitFactor: null,
      expectancy: null,
      avgMaePercent: null,
      avgMfePercent: null,
      avgMaeUsd: null,
      avgMfeUsd: null,
    });
    expect(report.delta).toEqual({ pnlNet: -40, winrate: null });
  });

  it('на границе правила склейки (пауза ровно 5 мин) сетап считается одним', async () => {
    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=week&date=2025-01-22',
    );
    // Неделя 20.01–26.01: S2 = c1+c2 (пауза ровно 5 мин), o1 открытая —
    // в сделках не участвует.
    expect(report.current).toEqual({
      pnlNet: 30,
      trades: 2,
      setups: 1,
      wins: 1,
      winrate: 0.5,
      profitFactor: 2,
      expectancy: 15,
      avgMaePercent: 0.75,
      avgMfePercent: 0.8,
      avgMaeUsd: 60,
      avgMfeUsd: 78,
    });
    expect(report.previous).toMatchObject({ pnlNet: -60, trades: 2, setups: 0, winrate: 0.5 });
    expect(report.delta).toEqual({ pnlNet: 90, winrate: 0 });
  });

  it('даёт PnL по тегам: прямой на позиции и наследуемый с сетапа', async () => {
    // Тег на две позиции (a1 +200, a7 +120) — создаётся по имени.
    const created = await testApp.app.inject({
      method: 'POST',
      url: '/api/tags',
      body: { name: 'ножницы' },
    });
    expect(created.statusCode).toBe(201);
    const allTags = await getJson<{ id: number; name: string }[]>(testApp.app, '/api/tags');
    const byName = (name: string): number => {
      const tag = allTags.find((t) => t.name === name);
      expect(tag).toBeDefined();
      return tag!.id;
    };
    for (const position of [byTickerNet('BTCUSDT', 200), byTickerNet('BTCUSDT', 120)]) {
      const attached = await testApp.app.inject({
        method: 'POST',
        url: `/api/positions/${position.id}/tags`,
        body: { tagId: byName('ножницы') },
      });
      expect(attached.statusCode).toBe(201);
    }
    // Пресеты: «вход без сетапа» на убыточную a2, «ранний выход» на сетап
    // S1 (наследуется попыткам a3+a4), «реванш после стопа» на a5.
    const setupId = byTickerNet('ETHUSDT', 50).setupId;
    expect(setupId).not.toBeNull();
    const attachments: [string, number | null, number | null][] = [
      ['вход без сетапа', byTickerNet('BTCUSDT', -100).id, null],
      ['ранний выход', null, setupId!],
      ['реванш после стопа', byTickerNet('SOLUSDT', 80).id, null],
    ];
    for (const [name, positionId, sid] of attachments) {
      const attached = await testApp.app.inject({
        method: 'POST',
        url: positionId !== null ? `/api/positions/${positionId}/tags` : `/api/setups/${sid}/tags`,
        body: { name },
      });
      expect(attached.statusCode).toBe(201);
    }

    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=week&date=2025-01-10',
    );
    // Сортировка по PnL по возрастанию: худшие ошибки — сверху.
    expect(report.byTag).toEqual([
      { tag: 'вход без сетапа', pnl: -100, trades: 1 },
      { tag: 'ранний выход', pnl: -10, trades: 2 },
      { tag: 'реванш после стопа', pnl: 80, trades: 1 },
      { tag: 'ножницы', pnl: 320, trades: 2 },
    ]);
  });

  it('даёт топ лучших и худших сделок периода', async () => {
    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=week&date=2025-01-10',
    );
    const ids = {
      a1: byTickerNet('BTCUSDT', 200).id,
      a7: byTickerNet('BTCUSDT', 120).id,
      a5: byTickerNet('SOLUSDT', 80).id,
      a3: byTickerNet('ETHUSDT', 50).id,
      a6: byTickerNet('SOLUSDT', -40).id,
      a2: byTickerNet('BTCUSDT', -100).id,
      a4: byTickerNet('ETHUSDT', -60).id,
    };
    expect(report.bestTrades).toHaveLength(5);
    expect(report.bestTrades.map((trade) => trade.pnlNet)).toEqual([200, 120, 80, 50, -40]);
    expect(report.bestTrades[0]).toMatchObject({ id: ids.a1, ticker: 'BTCUSDT', side: 'Long' });
    expect(report.worstTrades.map((trade) => trade.pnlNet)).toEqual([-100, -60, -40, 50, 80]);
    expect(report.worstTrades[0]).toMatchObject({ id: ids.a2, ticker: 'BTCUSDT', side: 'Long' });
    expect(report.worstTrades[0].exitTime).toBe('2025-01-06T05:11:00.000Z');
  });
});

describe('отчёт периода: месяц', () => {
  let testApp: TestApp;
  let positions: Position[];

  beforeAll(async () => {
    testApp = await createTestApp();
    const res = await postCsv(testApp.app, fixtureCsv(), 'reports-fixture.csv');
    expect(res.statusCode).toBe(201);
    positions = (await getJson<{ positions: Position[] }>(testApp.app, '/api/positions')).positions;
  });

  afterAll(async () => {
    await testApp.cleanup();
  });

  function byTickerNet(ticker: string, net: number): Position {
    const row = positions.find((p) => p.ticker === ticker && p.pnlNet === net);
    expect(row).toBeDefined();
    return row as Position;
  }

  it('считает итоги января и Δ с декабрём', async () => {
    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=month&date=2025-01-22',
    );
    expect(report.period).toBe('month');
    expect(report.from).toBe('2025-01-01T00:00:00.000Z');
    expect(report.to).toBe('2025-01-31T23:59:59.999Z');
    expect(report.previousFrom).toBe('2024-12-01T00:00:00.000Z');
    expect(report.previousTo).toBe('2024-12-31T23:59:59.999Z');

    // Целочисленные поля — точно, средние с делением — с допуском FP.
    expect(report.current).toMatchObject({
      pnlNet: 220,
      trades: 11,
      setups: 2,
      wins: 6,
      winrate: 6 / 11,
      profitFactor: 600 / 380,
      expectancy: 20,
    });
    expect(report.current.avgMaePercent).toBeCloseTo(13.8 / 11, 12);
    expect(report.current.avgMfePercent).toBeCloseTo(11.5 / 11, 12);
    expect(report.current.avgMaeUsd).toBeCloseTo(920 / 11, 10);
    expect(report.current.avgMfeUsd).toBeCloseTo(909 / 11, 10);
    expect(report.previous).toMatchObject({ pnlNet: -40, trades: 1, setups: 0, winrate: 0 });
    expect(report.delta).toEqual({ pnlNet: 260, winrate: 6 / 11 });
  });

  it('попадает в месяц по границам: 31 декабря не январь, 1 января не декабрь', async () => {
    const january = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=month&date=2025-01-22',
    );
    expect(january.current.trades).toBe(11);

    const december = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=month&date=2024-12-30',
    );
    expect(december.current.trades).toBe(1);
    expect(december.current.pnlNet).toBe(-40);
    // Предыдущий месяц — ноябрь 2024, пустой.
    expect(december.previous.trades).toBe(0);
    expect(december.previous.winrate).toBeNull();
    expect(december.delta).toEqual({ pnlNet: -40, winrate: null });
  });

  it('считает PnL по тегам за месяц (те же теги, что и в неделе)', async () => {
    for (const position of [byTickerNet('BTCUSDT', 200), byTickerNet('BTCUSDT', 120)]) {
      const attached = await testApp.app.inject({
        method: 'POST',
        url: `/api/positions/${position.id}/tags`,
        body: { name: 'ножницы' },
      });
      expect(attached.statusCode).toBe(201);
    }
    const setupId = byTickerNet('ETHUSDT', 50).setupId;
    const attachments: [string, number | null, number | null][] = [
      ['вход без сетапа', byTickerNet('BTCUSDT', -100).id, null],
      ['ранний выход', null, setupId],
      ['реванш после стопа', byTickerNet('SOLUSDT', 80).id, null],
    ];
    for (const [name, positionId, sid] of attachments) {
      const attached = await testApp.app.inject({
        method: 'POST',
        url: positionId !== null ? `/api/positions/${positionId}/tags` : `/api/setups/${sid}/tags`,
        body: { name },
      });
      expect(attached.statusCode).toBe(201);
    }

    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=month&date=2025-01-22',
    );
    expect(report.byTag).toEqual([
      { tag: 'вход без сетапа', pnl: -100, trades: 1 },
      { tag: 'ранний выход', pnl: -10, trades: 2 },
      { tag: 'реванш после стопа', pnl: 80, trades: 1 },
      { tag: 'ножницы', pnl: 320, trades: 2 },
    ]);
    // Декабрьский отчёт по тегам пуст — разметка в январе.
    const december = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=month&date=2024-12-30',
    );
    expect(december.byTag).toEqual([]);
  });

  it('даёт топ лучших/худших сделок месяца с открытой позицией вне списков', async () => {
    const report = await getJson<PeriodReport>(
      testApp.app,
      '/api/reports/period?period=month&date=2025-01-22',
    );
    expect(report.bestTrades.map((trade) => trade.pnlNet)).toEqual([200, 120, 90, 80, 60]);
    // Худшие января: b1 -150, a2 -100, a4 -60, a6 -40, c2 -30 (d1 -40 — декабрь).
    expect(report.worstTrades.map((trade) => trade.pnlNet)).toEqual([-150, -100, -60, -40, -30]);
    // Открытая позиция (PnL 0, exitTime null) не попадает ни в один список.
    const openId = byTickerNet('BTCUSDT', 0).id;
    for (const trade of [...report.bestTrades, ...report.worstTrades]) {
      expect(trade.id).not.toBe(openId);
      expect(trade.exitTime).not.toBeNull();
    }
  });
});

describe('отчёт периода: параметры запроса', () => {
  let testApp: TestApp;

  beforeAll(async () => {
    testApp = await createTestApp();
  });

  afterAll(async () => {
    await testApp.cleanup();
  });

  it('без периода — 400', async () => {
    const res = await testApp.app.inject({ method: 'GET', url: '/api/reports/period' });
    expect(res.statusCode).toBe(400);
  });

  it('неизвестный период — 400', async () => {
    const res = await testApp.app.inject({
      method: 'GET',
      url: '/api/reports/period?period=year&date=2025-01-22',
    });
    expect(res.statusCode).toBe(400);
  });

  it('нечитаемая дата — 400', async () => {
    const res = await testApp.app.inject({
      method: 'GET',
      url: '/api/reports/period?period=week&date=not-a-date',
    });
    expect(res.statusCode).toBe(400);
  });

  it('дата по умолчанию — сегодня (UTC), отчёт не падает на пустой базе', async () => {
    const res = await testApp.app.inject({ method: 'GET', url: '/api/reports/period?period=week' });
    expect(res.statusCode).toBe(200);
    const report = res.json() as PeriodReport;
    expect(report.anchorDate).toBe(new Date().toISOString().slice(0, 10));
    expect(report.current.trades).toBe(0);
    expect(report.current.pnlNet).toBe(0);
  });
});
