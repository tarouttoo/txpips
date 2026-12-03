import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { buildApp } from './server/app.ts';

// Локальный сервер дневника (ADR 0005): localhost, без облака и авторизации.
const dataDir = process.env['TXPIPS_DATA_DIR'] ?? 'data';
mkdirSync(dataDir, { recursive: true });

const app = buildApp({ dbPath: resolve(dataDir, 'txpips.db') });
const port = Number(process.env['TXPIPS_PORT'] ?? 3777);

await app.listen({ port, host: '127.0.0.1' });
console.log(`txpips: http://127.0.0.1:${port}`);
