import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp, type AppHandle } from '../server/app';

// Один шов — HTTP API сервера: тесты поднимают приложение с временной
// SQLite и дерзают его напрямую через fastify.inject (без сетевого сокета),
// проверяя только внешнее поведение.
function makeDbPath(): string {
  return join(mkdtempSync(join(tmpdir(), 'txpips-test-')), 'txpips.db');
}

describe('каркас: приложение на временной SQLite', () => {
  const dbPath = makeDbPath();
  const handles: AppHandle[] = [];

  afterAll(async () => {
    await Promise.all(handles.map((handle) => handle.close()));
    rmSync(join(dbPath, '..'), { recursive: true, force: true });
  });

  it('поднимает приложение, прогоняет миграции и отвечает на health', async () => {
    const handle = await buildApp({ dbPath });
    handles.push(handle);

    const res = await handle.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it('после миграций схема пуста, но жива: журнал, сетапы, пресетные теги', async () => {
    const handle = await buildApp({ dbPath });
    handles.push(handle);

    const positions = await handle.app.inject({ method: 'GET', url: '/api/positions' });
    expect(positions.statusCode).toBe(200);
    expect(positions.json()).toEqual({ positions: [] });

    const setups = await handle.app.inject({ method: 'GET', url: '/api/setups' });
    expect(setups.statusCode).toBe(200);
    expect(setups.json()).toEqual([]);

    const tags = await handle.app.inject({ method: 'GET', url: '/api/tags' });
    expect(tags.statusCode).toBe(200);
    const presetTags = tags.json() as Array<{ name: string; isPreset: boolean }>;
    expect(presetTags.map((tag) => tag.name)).toEqual([
      'вход без сетапа',
      'ранний выход',
      'реванш после стопа',
    ]);
    expect(presetTags.every((tag) => tag.isPreset)).toBe(true);
  });

  it('включает WAL-режим SQLite', () => {
    // Внешне наблюдаемый эффект WAL: рядом с базой живёт -wal-файл.
    expect(existsSync(`${dbPath}-wal`)).toBe(true);
  });

  it('повторный подъём на той же базе безопасен (миграции идемпотентны)', async () => {
    const second = await buildApp({ dbPath });
    handles.push(second);

    const res = await second.app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });

    const tags = await second.app.inject({ method: 'GET', url: '/api/tags' });
    const names = (tags.json() as Array<{ name: string }>).map((tag) => tag.name);
    // Пресеты не задублировались при повторном старте.
    expect(names).toEqual(['вход без сетапа', 'ранний выход', 'реванш после стопа']);
  });
});
