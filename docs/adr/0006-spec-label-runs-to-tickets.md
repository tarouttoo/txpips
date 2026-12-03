# Метка `spec` запускает to-tickets: спека едет тикетами, one-pass не используется

В shopfront (ADR 0028) `agent:implement` на спеке запускает один implement pass на всю спеку, а маршрут to-tickets выведен из воркфлоу. Здесь оператор выбрал иначе: **вешание `spec` на issue — это и есть запуск спеки**. Новый воркфлоу `agent-to-tickets.yml` (триггер: `issues: labeled` меткой `spec`) декомпозирует спеку раннером to-tickets на sub-issue тикеты с рёбрами `blocked_by` и меткой `ready-for-agent` — дальше едет существующий каскад: converter → по одному implement-агенту на тикет → merger собирает волны в integration-ветку → один draft PR с `agent:review` → review-агент.

## Considered Options

- Оставить как в shopfront (one-pass по `agent:implement` на спеке) — отклонено оператором: один агент на целую спеку нежелателен; тикеты нужны как единицы работы и трекинга.
- Раннер to-tickets без патча — отклонено: его «hand-off» возвращает `agent:implement` на спеку, что в роутинге 0028 означает one-pass (вpre-0028 роутинге это был exploration-notes). Из txpips-копии раннера hand-off убран (оба места: race-guard и хвост) — иначе воркфлоу сам бы запускал запрещённый режим поверх каскада.

## Consequences

- Расхождение с shopfront зафиксировано в коде (комментарии «txpips (ADR 0006)») и здесь; `to-tickets.ts` больше не байт-в-байт.
- `agent:implement` и `ready-for-agent` на спеке не имеют смысла в этом репо: конвертер считает кандидатами тикеты; повторный запуск декомпозиции — label-cycle метки `spec`; уже разобранная спека выходит из раннера через guard (sub-issues > 0 → no-op).
- Спека с тикетами не получает exploration-notes (spec-explore остаётся только для не-спек с sub-issues) — заметки были опциональным контекстом, PARENT_CONTEXT спеки попадает в каждый тикет независимо.
