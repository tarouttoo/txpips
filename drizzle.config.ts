import { defineConfig } from 'drizzle-kit';

// Схема и миграции живут в репо: `npm run db:generate` перегенерирует SQL
// в drizzle/ после изменений server/schema.ts.
export default defineConfig({
  dialect: 'sqlite',
  schema: './server/schema.ts',
  out: './drizzle',
});
