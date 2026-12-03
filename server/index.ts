import { buildApp } from './app';

const port = Number(process.env.PORT ?? 3001);
// Local-first (ADR 0005): слушаем на всех интерфейсах, чтобы открыть
// дневник с телефона в той же Wi-Fi-сети. Авторизации нет — машина одна.
const host = process.env.HOST ?? '0.0.0.0';

const handle = await buildApp();
await handle.app.listen({ port, host });
console.log(`txpips: http://localhost:${port}`);
