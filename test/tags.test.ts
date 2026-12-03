import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { createTestApp, getJson, postCsv, tigerCsv, type TestApp } from './helpers';
import { createDrizzle } from '../server/db';
import { positions, setups } from '../server/schema';

interface TagJson {
  id: number;
  name: string;
  isPreset: boolean;
}

interface PositionJson {
  id: number;
  ticker: string;
  tags: TagJson[];
  setupTags: TagJson[];
}

interface SetupJson {
  id: number;
  ticker: string;
  side: string;
  tags: TagJson[];
}

// Создание сетапов — endpoints Ticket #10 (склейка); здесь сетап —
// fixture в той же SQLite, всё тестируемое поведение идёт через HTTP.
function seedSetup(dbPath: string, ticker = 'BTCUSDT', side = 'Long'): number {
  const db = createDrizzle(dbPath);
  try {
    const row = db
      .insert(setups)
      .values({ ticker, side, origin: 'auto', createdAt: new Date().toISOString() })
      .returning({ id: setups.id })
      .get();
    if (!row) throw new Error('seedSetup: INSERT … RETURNING не вернул строку');
    return row.id;
  } finally {
    db.$client.close();
  }
}

function assignPositionToSetup(dbPath: string, positionId: number, setupId: number): void {
  const db = createDrizzle(dbPath);
  try {
    db.update(positions).set({ setupId }).where(eq(positions.id, positionId)).run();
  } finally {
    db.$client.close();
  }
}

// Каждый вызов — новая позиция: уникальное время входа меняет отпечаток
// сделки, поэтому дедупликация импорта не съедает fixture.
let importSeq = 0;
async function importOnePosition(app: TestApp): Promise<number> {
  importSeq += 1;
  const minute = String(40 + importSeq).padStart(2, '0');
  const res = await postCsv(
    app.app,
    tigerCsv(
      `KeyA;BTCUSDT;Long;0.5;97000;97500;48500;10;2025-11-28T12:${minute}:00+07:00;2025-11-28T13:15:00+07:00;27 min 0 sec;12.34;10.44;1.8;0;0.03;0.02;-1.25;1.8;;;;;`,
    ),
    'export.csv',
  );
  expect(res.statusCode).toBe(201);
  const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
  // Новая позиция — с максимальным временем входа, журнал отдаёт её первой.
  return list[0]!.id;
}

describe('теги: создание', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.cleanup());

  it('POST /api/tags создаёт свободный тег, пресеты уже встроены', async () => {
    const seeded = await getJson<TagJson[]>(app.app, '/api/tags');
    expect(seeded.map((tag) => tag.name)).toEqual([
      'вход без сетапа',
      'ранний выход',
      'реванш после стопа',
    ]);
    expect(seeded.every((tag) => tag.isPreset)).toBe(true);

    const res = await app.app.inject({
      method: 'POST',
      url: '/api/tags',
      payload: { name: 'новостной фон' },
    });
    expect(res.statusCode).toBe(201);
    const created = res.json() as TagJson;
    expect(created).toMatchObject({ name: 'новостной фон', isPreset: false });
    expect(created.id).toBeGreaterThan(0);

    const names = (await getJson<TagJson[]>(app.app, '/api/tags')).map((tag) => tag.name);
    expect(names).toContain('новостной фон');
  });

  it('дубликат имени — 409 (в том числе имя пресета)', async () => {
    const dup = await app.app.inject({
      method: 'POST',
      url: '/api/tags',
      payload: { name: 'новостной фон' },
    });
    expect(dup.statusCode).toBe(409);

    const presetDup = await app.app.inject({
      method: 'POST',
      url: '/api/tags',
      payload: { name: 'вход без сетапа' },
    });
    expect(presetDup.statusCode).toBe(409);
  });

  it('пустое/отсутствующее имя — 400', async () => {
    for (const payload of [{ name: '' }, { name: '   ' }, {}]) {
      const res = await app.app.inject({ method: 'POST', url: '/api/tags', payload });
      expect(res.statusCode).toBe(400);
    }
  });
});

describe('теги: вешание на позицию', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.cleanup());

  it('вешает пресет по имени и показывает его в журнале', async () => {
    const positionId = await importOnePosition(app);

    const res = await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/tags`,
      payload: { name: 'вход без сетапа' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      positionId,
      tagId: (await getJson<TagJson[]>(app.app, '/api/tags')).find(
        (tag) => tag.name === 'вход без сетапа',
      )!.id,
    });

    const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    expect(list[0]!.tags.map((tag) => tag.name)).toEqual(['вход без сетапа']);
    expect(list[0]!.tags[0]!.isPreset).toBe(true);
  });

  it('вешает по tagId; повторное вешание идемпотентно', async () => {
    const positionId = await importOnePosition(app);
    const created = await app.app.inject({
      method: 'POST',
      url: '/api/tags',
      payload: { name: 'перелёт по стопу' },
    });
    const tagId = (created.json() as TagJson).id;

    const first = await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/tags`,
      payload: { tagId },
    });
    expect(first.statusCode).toBe(201);

    const second = await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/tags`,
      payload: { tagId },
    });
    expect(second.statusCode).toBe(200);

    const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    expect(list[0]!.tags).toHaveLength(1);
  });

  it('вешание по неизвестному имени создаёт свободный тег на лету', async () => {
    const positionId = await importOnePosition(app);
    const res = await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/tags`,
      payload: { name: 'слишком большой размер' },
    });
    expect(res.statusCode).toBe(201);

    const allTags = await getJson<TagJson[]>(app.app, '/api/tags');
    const created = allTags.find((tag) => tag.name === 'слишком большой размер');
    expect(created?.isPreset).toBe(false);

    const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    expect(list[0]!.tags.map((tag) => tag.name)).toEqual(['слишком большой размер']);
  });

  it('ошибки: неизвестная позиция — 404, неизвестный tagId — 404, пустое тело — 400', async () => {
    const positionId = await importOnePosition(app);

    const noPosition = await app.app.inject({
      method: 'POST',
      url: '/api/positions/999/tags',
      payload: { name: 'вход без сетапа' },
    });
    expect(noPosition.statusCode).toBe(404);

    const noTag = await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/tags`,
      payload: { tagId: 999 },
    });
    expect(noTag.statusCode).toBe(404);

    const empty = await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/tags`,
      payload: {},
    });
    expect(empty.statusCode).toBe(400);

    const badId = await app.app.inject({
      method: 'POST',
      url: '/api/positions/not-a-number/tags',
      payload: { name: 'вход без сетапа' },
    });
    expect(badId.statusCode).toBe(404);
  });

  it('снимает тег с позиции; сам тег остаётся в словаре', async () => {
    const positionId = await importOnePosition(app);
    await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/tags`,
      payload: { name: 'ранний выход' },
    });
    const tagId = (await getJson<TagJson[]>(app.app, '/api/tags')).find(
      (tag) => tag.name === 'ранний выход',
    )!.id;

    const res = await app.app.inject({
      method: 'DELETE',
      url: `/api/positions/${positionId}/tags/${tagId}`,
    });
    expect(res.statusCode).toBe(204);

    const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    expect(list[0]!.tags).toEqual([]);

    // Тег не удаляется из словаря — только отвязывается.
    expect((await getJson<TagJson[]>(app.app, '/api/tags')).map((tag) => tag.name)).toContain(
      'ранний выход',
    );

    const again = await app.app.inject({
      method: 'DELETE',
      url: `/api/positions/${positionId}/tags/${tagId}`,
    });
    expect(again.statusCode).toBe(404);
  });
});

describe('теги: на сетапах', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.cleanup());

  it('вешает и снимает тег на сетапе', async () => {
    const setupId = seedSetup(app.dbPath);

    const res = await app.app.inject({
      method: 'POST',
      url: `/api/setups/${setupId}/tags`,
      payload: { name: 'реванш после стопа' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toEqual({
      setupId,
      tagId: (await getJson<TagJson[]>(app.app, '/api/tags')).find(
        (tag) => tag.name === 'реванш после стопа',
      )!.id,
    });

    const setupList = await getJson<SetupJson[]>(app.app, '/api/setups');
    expect(setupList.find((s) => s.id === setupId)!.tags.map((tag) => tag.name)).toEqual([
      'реванш после стопа',
    ]);

    const tagId = setupList.find((s) => s.id === setupId)!.tags[0]!.id;
    const detach = await app.app.inject({
      method: 'DELETE',
      url: `/api/setups/${setupId}/tags/${tagId}`,
    });
    expect(detach.statusCode).toBe(204);

    const after = await getJson<SetupJson[]>(app.app, '/api/setups');
    expect(after.find((s) => s.id === setupId)!.tags).toEqual([]);

    const again = await app.app.inject({
      method: 'DELETE',
      url: `/api/setups/${setupId}/tags/${tagId}`,
    });
    expect(again.statusCode).toBe(404);
  });

  it('неизвестный сетап — 404', async () => {
    const res = await app.app.inject({
      method: 'POST',
      url: '/api/setups/999/tags',
      payload: { name: 'вход без сетапа' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('тег сетапа виден на его позиции как setupTags, прямые теги — отдельно', async () => {
    const positionId = await importOnePosition(app);
    const setupId = seedSetup(app.dbPath);
    assignPositionToSetup(app.dbPath, positionId, setupId);

    await app.app.inject({
      method: 'POST',
      url: `/api/setups/${setupId}/tags`,
      payload: { name: 'вход без сетапа' },
    });
    await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/tags`,
      payload: { name: 'ранний выход' },
    });

    const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    const row = list.find((p) => p.id === positionId)!;
    expect(row.tags.map((tag) => tag.name)).toEqual(['ранний выход']);
    expect(row.setupTags.map((tag) => tag.name)).toEqual(['вход без сетапа']);
  });
});
