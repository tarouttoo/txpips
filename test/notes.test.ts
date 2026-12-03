import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestApp, getJson, postCsv, tigerCsv, type TestApp } from './helpers';
import { createDrizzle } from '../server/db';
import { setups } from '../server/schema';

interface NoteJson {
  id: number;
  positionId: number | null;
  setupId: number | null;
  body: string;
  createdAt: string;
}

interface PositionJson {
  id: number;
  notes: NoteJson[];
}

interface SetupJson {
  id: number;
  notes: NoteJson[];
}

// Создание сетапов — endpoints Ticket #10 (склейка); здесь сетап —
// fixture в той же SQLite, всё тестируемое поведение идёт через HTTP.
function seedSetup(dbPath: string): number {
  const db = createDrizzle(dbPath);
  try {
    const row = db
      .insert(setups)
      .values({ ticker: 'BTCUSDT', side: 'Long', origin: 'auto', createdAt: new Date().toISOString() })
      .returning({ id: setups.id })
      .get();
    if (!row) throw new Error('seedSetup: INSERT … RETURNING не вернул строку');
    return row.id;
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

describe('заметки: на позиции', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.cleanup());

  it('POST добавляет заметку; она видна в журнале и в списке заметок позиции', async () => {
    const positionId = await importOnePosition(app);

    const res = await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/notes`,
      payload: { body: 'Вход по пробою, стоп под уровнем' },
    });
    expect(res.statusCode).toBe(201);
    const note = res.json() as NoteJson;
    expect(note).toMatchObject({ positionId, setupId: null, body: 'Вход по пробою, стоп под уровнем' });
    expect(note.createdAt).toBeTruthy();

    const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    expect(list[0]!.notes.map((n) => n.body)).toEqual(['Вход по пробою, стоп под уровнем']);

    const perPosition = await getJson<NoteJson[]>(app.app, `/api/positions/${positionId}/notes`);
    expect(perPosition).toHaveLength(1);

    // Сквозной список заметок тоже видит её.
    const all = await getJson<NoteJson[]>(app.app, '/api/notes');
    expect(all.map((n) => n.id)).toContain(note.id);
  });

  it('пустое тело — 400, неизвестная позиция — 404, нечисловой id — 404', async () => {
    const positionId = await importOnePosition(app);

    for (const payload of [{ body: '' }, { body: '   ' }, {}]) {
      const res = await app.app.inject({
        method: 'POST',
        url: `/api/positions/${positionId}/notes`,
        payload,
      });
      expect(res.statusCode).toBe(400);
    }

    const noPosition = await app.app.inject({
      method: 'POST',
      url: '/api/positions/999/notes',
      payload: { body: 'текст' },
    });
    expect(noPosition.statusCode).toBe(404);

    const badId = await app.app.inject({
      method: 'GET',
      url: '/api/positions/abc/notes',
    });
    expect(badId.statusCode).toBe(404);
  });

  it('несколько заметок идут в хронологическом порядке', async () => {
    const positionId = await importOnePosition(app);
    await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/notes`,
      payload: { body: 'первая' },
    });
    await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/notes`,
      payload: { body: 'вторая' },
    });

    const notes = await getJson<NoteJson[]>(app.app, `/api/positions/${positionId}/notes`);
    expect(notes.map((n) => n.body)).toEqual(['первая', 'вторая']);
    expect(notes[0]!.createdAt <= notes[1]!.createdAt).toBe(true);
  });

  it('PATCH правит текст, DELETE удаляет; чужие id — 404', async () => {
    const positionId = await importOnePosition(app);
    const created = await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/notes`,
      payload: { body: 'черновик' },
    });
    const noteId = (created.json() as NoteJson).id;

    const patched = await app.app.inject({
      method: 'PATCH',
      url: `/api/notes/${noteId}`,
      payload: { body: 'уточнённый разбор' },
    });
    expect(patched.statusCode).toBe(200);
    expect((patched.json() as NoteJson).body).toBe('уточнённый разбор');

    const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    expect(list[0]!.notes[0]!.body).toBe('уточнённый разбор');

    const emptyPatch = await app.app.inject({
      method: 'PATCH',
      url: `/api/notes/${noteId}`,
      payload: { body: '  ' },
    });
    expect(emptyPatch.statusCode).toBe(400);

    const deleted = await app.app.inject({ method: 'DELETE', url: `/api/notes/${noteId}` });
    expect(deleted.statusCode).toBe(204);
    expect((await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions')).positions[0]!.notes).toEqual([]);

    expect((await app.app.inject({ method: 'DELETE', url: `/api/notes/${noteId}` })).statusCode).toBe(404);
    expect(
      (await app.app.inject({ method: 'PATCH', url: `/api/notes/${noteId}`, payload: { body: 'x' } }))
        .statusCode,
    ).toBe(404);
  });
});

describe('заметки: на сетапе', () => {
  let app: TestApp;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(() => app.cleanup());

  it('POST добавляет заметку к сетапу; она не смешивается с заметками позиций', async () => {
    const positionId = await importOnePosition(app);
    const setupId = seedSetup(app.dbPath);

    const setupNote = await app.app.inject({
      method: 'POST',
      url: `/api/setups/${setupId}/notes`,
      payload: { body: 'Паттерн: три попытки, взял на третьей' },
    });
    expect(setupNote.statusCode).toBe(201);
    expect(setupNote.json() as NoteJson).toMatchObject({
      setupId,
      positionId: null,
      body: 'Паттерн: три попытки, взял на третьей',
    });

    await app.app.inject({
      method: 'POST',
      url: `/api/positions/${positionId}/notes`,
      payload: { body: 'заметка позиции' },
    });

    const setupList = await getJson<SetupJson[]>(app.app, '/api/setups');
    expect(setupList.find((s) => s.id === setupId)!.notes.map((n) => n.body)).toEqual([
      'Паттерн: три попытки, взял на третьей',
    ]);

    const perSetup = await getJson<NoteJson[]>(app.app, `/api/setups/${setupId}/notes`);
    expect(perSetup).toHaveLength(1);

    // Заметка сетапа не прилипает к позиции и наоборот.
    const { positions: list } = await getJson<{ positions: PositionJson[] }>(app.app, '/api/positions');
    expect(list[0]!.notes.map((n) => n.body)).toEqual(['заметка позиции']);
  });

  it('неизвестный сетап — 404, пустое тело — 400', async () => {
    const noSetup = await app.app.inject({
      method: 'POST',
      url: '/api/setups/999/notes',
      payload: { body: 'текст' },
    });
    expect(noSetup.statusCode).toBe(404);

    const setupId = seedSetup(app.dbPath);
    const empty = await app.app.inject({
      method: 'POST',
      url: `/api/setups/${setupId}/notes`,
      payload: { body: '' },
    });
    expect(empty.statusCode).toBe(400);
  });
});
