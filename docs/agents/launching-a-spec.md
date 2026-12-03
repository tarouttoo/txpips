# Запуск спеки в txpips

Конвейер: **спека → тикеты → по implement-агенту на тикет → merger → один review → auto-merge**.

## Как запустить

1. Опубликуй спеку как issue (skill `to-spec` или вручную).
2. Повесь на неё метку **`spec`** — это и есть запуск. `agent-to-tickets.yml` разобьёт спеку на sub-issue тикеты с `blocked_by`-рёбрами и меткой `ready-for-agent`, оставит audit-комментарий.
3. Дальше всё само: конвертер (`agent-convert.yml`) меняет `ready-for-agent` → `agent:implement` на тикетах без открытых блокеров; каждый тикет делает отдельный implement-агент (ветка без PR); merger (`agent-merge.yml`) собирает волны в integration-ветку и закрывает тикеты; последний закрытый тикет открывает draft PR спека→main с `agent:review` — работает review-агент, затем auto-merge.

## Рычаги

- **Повтор/retrey декомпозиции**: label-cycle метки `spec` (снять → вернуть).
- **Повтор конвертера на тикете**: label-cycle `ready-for-agent` на тикете.
- **Подтолкнуть merger**: `gh workflow run agent-merge.yml -f spec=<N>`.
- **Тормоз**: снять `ready-for-agent` или закрыть тикет — волна останавливается.
- Лимит параллельных агентов: `AGENT_CONCURRENCY` (3) = и потолок волны в плане, и shard-лимит review.

## Чего не делать

- **`agent:implement` на спеке** = one-pass режим (ADR 0028 shopfront): один агент на всю спеку. В txpips не используется (ADR 0006).
- **`ready-for-agent` на спеке** не нужен: конвертер работает только по тикетам.
- Не переименовывать метки `spec`, `ready-for-agent`, `agent:*` — они load-bearing для триггеров.

## Статусы спеки

- `spec` без тикетов — опубликована, не запущена.
- Тикеты с `ready-for-agent` — запущена (каскад идёт).
- Все тикеты закрыты — integration PR открыт и проходит review.
- PR смержен — спека закрыта автоматом (`Closes #1`).
