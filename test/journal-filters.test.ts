import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestApp, getJson, postCsv, tigerCsv, tigerRow, type TestApp } from './helpers';
import { createDrizzle } from '../server/db';
import { positions, setups } from '../server/schema';

interface PositionJson {
  id: number;
  ticker: string;
  side: string;
  entryTime: string;
  pnlNet: number | null;
}

// Фиксированный синтетический набор: пять позиций с разными символами,
// сторонами, днями и результатом (одна — открытая, без чистого PnL).
const FIXTURE_ROWS = [
  tigerRow({ ticker: 'BTCUSDT', side: 'Long', entry: '2025-11-28T02:00:00+00:00', exit: '2025-11-28T02:05:00+00:00', net: '10.44' }),
  tigerRow({ ticker: 'BTCUSDT', side: 'Short', entry: '2025-11-28T05:00:00+00:00', exit: '2025-11-28T05:03:00+00:00', net: '-20.5' }),
  tigerRow({ ticker: 'ETHUSDT', side: 'Long', entry: '2025-11-29T02:00:00+00:00', exit: '2025-11-29T02:07:00+00:00', net: '5.1' }),
  // Открытая позиция: пустые Exit time и Profit ($).
  tigerRow({ ticker: 'BTCUSDT', side: 'Long', entry: '2025-11-30T02:00:00+00:00', exit: null, net: '' }),
  tigerRow({ ticker: 'ETHUSDT', side: 'Short', entry: '2025-12-01T02:00:00+00:00', exit: '2025-12-01T02:02:00+00:00', net: '-7.3' }),
];

/** id позиций фикстуры по времени входа — безотносительно порядка в файле. */
async function fixtureIds(app: TestApp): Promise<Map<string, number>> {
  const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
  return new Map(list.map((p) => [p.entryTime, p.id]));
}

function idsOf(all: PositionJson[]): number[] {
  return all.map((p) => p.id).sort((a, b) => a - b);
}

async function importFixture(app: TestApp): Promise<void> {
  const res = await postCsv(app.app, tigerCsv(...FIXTURE_ROWS), 'export.csv');
  expect(res.statusCode).toBe(201);
}

describe('фильтры журнала: по отдельности', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.cleanup());

  let btcLong: number;
  let btcShort: number;
  let ethLong: number;
  let btcLongOpen: number;
  let ethShort: number;

  it('без фильтров — все позиции', async () => {
    await importFixture(app);

    const byEntry = await fixtureIds(app);
    btcLong = byEntry.get('2025-11-28T02:00:00.000Z')!;
    btcShort = byEntry.get('2025-11-28T05:00:00.000Z')!;
    ethLong = byEntry.get('2025-11-29T02:00:00.000Z')!;
    btcLongOpen = byEntry.get('2025-11-30T02:00:00.000Z')!;
    ethShort = byEntry.get('2025-12-01T02:00:00.000Z')!;

    const { positions: all } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    expect(idsOf(all)).toEqual([btcLong, btcShort, ethLong, btcLongOpen, ethShort].sort((a, b) => a - b));
  });

  it('период: from / to, дата означает целый день (UTC)', async () => {
    const from = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions?from=2025-11-29');
    expect(idsOf(from.positions)).toEqual([ethLong, btcLongOpen, ethShort].sort((a, b) => a - b));

    const to = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions?to=2025-11-28');
    expect(idsOf(to.positions)).toEqual([btcLong, btcShort]);

    const day = await getJson<{ positions: PositionJson[] }>(
      app.app,
      '/api/positions?from=2025-11-28&to=2025-11-28',
    );
    expect(idsOf(day.positions)).toEqual([btcLong, btcShort]);
  });

  it('символ: точное совпадение без регистра', async () => {
    const btc = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions?symbol=BTCUSDT');
    expect(idsOf(btc.positions)).toEqual([btcLong, btcShort, btcLongOpen]);

    const ethLower = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions?symbol=ethusdt');
    expect(idsOf(ethLower.positions)).toEqual([ethLong, ethShort]);
  });

  it('сторона: Long / Short без регистра', async () => {
    const shorts = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions?side=Short');
    expect(idsOf(shorts.positions)).toEqual([btcShort, ethShort]);

    const longs = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions?side=long');
    expect(idsOf(longs.positions)).toEqual([btcLong, ethLong, btcLongOpen]);
  });

  it('прибыльность: true — только плюс, false — только минус; открытые не попадают никуда', async () => {
    const profit = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions?profitable=true');
    expect(idsOf(profit.positions)).toEqual([btcLong, ethLong]);

    const loss = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions?profitable=false');
    expect(idsOf(loss.positions)).toEqual([btcShort, ethShort]);
  });

  it('тег: напрямую на позиции', async () => {
    await app.app.inject({
      method: 'POST',
      url: `/api/positions/${btcLong}/tags`,
      payload: { name: 'вход без сетапа' },
    });

    const tagged = await getJson<{ positions: PositionJson[] }>(
      app.app,
      `/api/positions?tag=${encodeURIComponent('вход без сетапа')}`,
    );
    expect(idsOf(tagged.positions)).toEqual([btcLong]);

    const other = await getJson<{ positions: PositionJson[] }>(
      app.app,
      `/api/positions?tag=${encodeURIComponent('реванш после стопа')}`,
    );
    expect(other.positions).toEqual([]);
  });

  it('тег: навешенный на сетап, тянется и на его позиции', async () => {
    // Сетап создаёт Ticket #10 (склейка); здесь — fixture в той же SQLite.
    const db = createDrizzle(app.dbPath);
    const setup = db
      .insert(setups)
      .values({ ticker: 'BTCUSDT', side: 'Long', origin: 'auto', createdAt: new Date().toISOString() })
      .returning({ id: setups.id })
      .get();
    db.update(positions).set({ setupId: setup!.id }).where(eq(positions.id, btcLongOpen)).run();
    db.$client.close();

    const attach = await app.app.inject({
      method: 'POST',
      url: `/api/setups/${setup!.id}/tags`,
      payload: { name: 'реванш после стопа' },
    });
    expect(attach.statusCode).toBe(201);

    const tagged = await getJson<{ positions: PositionJson[] }>(
      app.app,
      `/api/positions?tag=${encodeURIComponent('реванш после стопа')}`,
    );
    expect(idsOf(tagged.positions)).toEqual([btcLongOpen]);
  });

  it('битые значения фильтров — 400, база не падает', async () => {
    const badDate = await app.app.inject({
      method: 'GET',
      url: '/api/positions?from=вчера',
    });
    expect(badDate.statusCode).toBe(400);
    expect(badDate.json()).toHaveProperty('error');

    const badProfit = await app.app.inject({
      method: 'GET',
      url: '/api/positions?profitable=maybe',
    });
    expect(badProfit.statusCode).toBe(400);
  });
});

describe('фильтры журнала: в комбинации', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.cleanup());

  let btcLong: number;
  let ethShort: number;
  let btcLongOpen: number;

  it('комбинации пересекают фильтры (И)', async () => {
    await importFixture(app);
    const byEntry = await fixtureIds(app);
    btcLong = byEntry.get('2025-11-28T02:00:00.000Z')!;
    btcLongOpen = byEntry.get('2025-11-30T02:00:00.000Z')!;
    ethShort = byEntry.get('2025-12-01T02:00:00.000Z')!;

    await app.app.inject({
      method: 'POST',
      url: `/api/positions/${btcLong}/tags`,
      payload: { name: 'ранний выход' },
    });
    await app.app.inject({
      method: 'POST',
      url: `/api/positions/${ethShort}/tags`,
      payload: { name: 'ранний выход' },
    });

    // символ + сторона
    const symbolSide = await getJson<{ positions: PositionJson[] }>(
      app.app,
      '/api/positions?symbol=BTCUSDT&side=Long',
    );
    expect(idsOf(symbolSide.positions)).toEqual([btcLong, btcLongOpen]);

    // символ + прибыльность
    const symbolProfit = await getJson<{ positions: PositionJson[] }>(
      app.app,
      '/api/positions?symbol=BTCUSDT&profitable=true',
    );
    expect(idsOf(symbolProfit.positions)).toEqual([btcLong]);

    // сторона + прибыльность без пересечения
    const sideProfit = await getJson<{ positions: PositionJson[] }>(
      app.app,
      '/api/positions?side=Short&profitable=true',
    );
    expect(sideProfit.positions).toEqual([]);

    // тег + символ
    const tagSymbol = await getJson<{ positions: PositionJson[] }>(
      app.app,
      `/api/positions?tag=${encodeURIComponent('ранний выход')}&symbol=ETHUSDT`,
    );
    expect(idsOf(tagSymbol.positions)).toEqual([ethShort]);

    // тег + сторона без пересечения: «реванш после стопа» никому не назначен
    const tagSide = await getJson<{ positions: PositionJson[] }>(
      app.app,
      `/api/positions?tag=${encodeURIComponent('реванш после стопа')}&side=Long`,
    );
    expect(tagSide.positions).toEqual([]);
  });

  it('все пять фильтров одновременно', async () => {
    // Период (28–29 ноября) + BTCUSDT + Long + прибыль + тег «ранний выход».
    const all = await getJson<{ positions: PositionJson[] }>(
      app.app,
      `/api/positions?from=2025-11-28&to=2025-11-29&symbol=BTCUSDT&side=Long&profitable=true&tag=${encodeURIComponent('ранний выход')}`,
    );
    expect(idsOf(all.positions)).toEqual([btcLong]);

    // Без тега тот же период+символ+сторона шире, но 30 ноября всё равно вне периода.
    const noTag = await getJson<{ positions: PositionJson[] }>(
      app.app,
      '/api/positions?from=2025-11-28&to=2025-11-29&symbol=BTCUSDT&side=Long&profitable=true',
    );
    expect(idsOf(noTag.positions)).toEqual([btcLong]);
  });
});
