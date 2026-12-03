# txpips — дневник скальпера TigerX

Личный веб-дневник скальпера: импорт CSV-выгрузки «Дневника трейдера»
Tiger.com, журнал позиций, сетапы (склейка пере-входов), метрики и отчёты.
Local-first: SPA + локальный сервер с SQLite, без облака и авторизации.

Подробности домена — `GLOSSARY.md`; ключевые решения — `docs/adr/`.

## Стек

- **SPA**: React + TypeScript + Vite (русский UI), графики — TradingView
  Lightweight Charts.
- **PWA**: манифест (`public/manifest.webmanifest`), иконки
  (`public/icons/`, перегенерация — `node scripts/generate-icons.mjs`) и
  network-first service worker — с телефона в той же Wi-Fi-сети дневник
  открывается как приложение.
- **Сервер**: Fastify + Drizzle ORM + better-sqlite3 (WAL). Слушает все
  интерфейсы: с телефона в той же Wi-Fi-сети.
- **Один репозиторий, одна dev-команда**: `npm run dev` поднимает и сервер
  (порт 3001), и Vite (порт 5173, проксирует `/api`).

## Команды

| Команда | Что делает |
| --- | --- |
| `npm run dev` | Сервер + Vite в dev-режиме |
| `npm run build` | Сборка SPA в `dist/` (сервер сам её раздаёт) |
| `node scripts/generate-icons.mjs` | Перегенерация PNG-иконок PWA в `public/icons/` |
| `npm test` | vitest: продукт + пайплайны `.sandcastle` |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run db:generate` | Генерация миграций Drizzle из `server/schema.ts` |

## Агентный конвейер (workflows)

Тикеты с меткой `ready-for-agent` запускаются конвертером — workflow
`agent-convert.yml`; полный список:

| Workflow | Назначение |
| --- | --- |
| `ci.yml` | lint + typecheck + test + build |
| `agent-explore.yml` | Исследование спеки, заметки на ветку notes |
| `agent-implement.yml` | Реализация Тикета агентом |
| `agent-review.yml` | Ревью ветки агентом |
| `agent-merge.yml` | Слияние Тикетов спеки |
| `agent-convert.yml` | Конвертер `ready-for-agent` → `agent:implement` |
| `agent-improve.yml` | Улучшения кодовой базы |
| `agent-update-branch.yml` | Обновление ветки Тикета из main |
| `agent-rebase-janitor.yml` | Чистка застрявших веток |
| `agent-implement-pr.yml` | Реализация с PR (вне спек-Тикетов) |

Every agent run posts a failure comment — и если запуск упал по внешней причине, retry it by removing and re-adding `ready-for-agent` to the Ticket.

## History

- `ready-for-agent` converter — мост между триажем и агентами (ADR 0010):
  label-событие и закрытие-рерскан, без расписаний.
- ADR 0001–0005 — продуктовые решения v1: CSV вместо API, UTC-хранение,
  склейка сетапов ≤ 5 мин, R через МПУ$, local-first без авторизации.
