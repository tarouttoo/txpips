import { useCallback, useEffect, useState } from 'react';
import { api, type Attempt, type Position, type SetupCard, type SetupListItem } from '../api';

const fmtClock = (iso: string): string => new Date(iso).toLocaleTimeString('ru-RU');

const fmtDayTime = (iso: string): string =>
  new Date(iso).toLocaleString('ru-RU', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });

function fmtMoney(value: number | null): string {
  if (value === null) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)} $`;
}

function pnlClass(value: number | null): string {
  return value === null ? '' : value < 0 ? 'pnl-loss' : 'pnl-win';
}

const errorMessage = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// Строка хронологии из спеки: «попытка 1 — стоп», «основной вход».
function attemptLine(attempt: Attempt): string {
  return `Попытка ${attempt.attemptNo} — ${attempt.label}`;
}

interface PageData {
  list: SetupListItem[];
  positions: Position[];
  autoGlueWindowMin: number;
  selectedId: number | null;
  card: SetupCard | null;
}

/** Данные страницы одним заходом: список + журнал + окно правила + карточка. */
async function fetchPage(keepSelected: number | null): Promise<PageData> {
  const [list, allPositions, settings] = await Promise.all([
    api.setups(),
    api.positions(),
    api.settings(),
  ]);
  const selectedId =
    keepSelected !== null && list.some((setup) => setup.id === keepSelected)
      ? keepSelected
      : (list[0]?.id ?? null);
  const card = selectedId !== null ? await api.setup(selectedId) : null;
  return {
    list,
    positions: allPositions,
    autoGlueWindowMin: settings.autoGlueWindowMin,
    selectedId,
    card,
  };
}

export function SetupsPage() {
  const [setups, setSetups] = useState<SetupListItem[]>([]);
  const [positions, setPositions] = useState<Position[]>([]);
  const [card, setCard] = useState<SetupCard | null>(null);
  const [windowInput, setWindowInput] = useState<string>('5');
  const [glueIds, setGlueIds] = useState<number[]>([]);
  const [splitIds, setSplitIds] = useState<number[]>([]);
  const [error, setError] = useState<string | null>(null);

  const applyPage = useCallback((data: PageData): void => {
    setSetups(data.list);
    setPositions(data.positions);
    setWindowInput(String(data.autoGlueWindowMin));
    setCard(data.card);
    setError(null);
  }, []);

  const reload = useCallback(
    (keepSelected: number | null): Promise<PageData> => fetchPage(keepSelected),
    [],
  );

  useEffect(() => {
    let cancelled = false;
    reload(null)
      .then((data) => {
        if (!cancelled) applyPage(data);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [reload, applyPage]);

  const refresh = useCallback(
    (keepSelected: number | null): void => {
      reload(keepSelected)
        .then((data) => applyPage(data))
        .catch((err: unknown) => setError(errorMessage(err)));
    },
    [reload, applyPage],
  );

  const run = (action: () => Promise<void>): void => {
    action().catch((err: unknown) => setError(errorMessage(err)));
  };

  const toggle = (ids: number[], id: number, setIds: (next: number[]) => void): void => {
    setIds(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  };

  const saveWindow = (): void => {
    const value = Number(windowInput);
    if (!Number.isFinite(value) || value <= 0) {
      setError('Окно авто-склейки — число минут больше 0');
      return;
    }
    run(async () => {
      await api.setAutoGlueWindow(value);
      refresh(card?.setup.id ?? null);
    });
  };

  // Ручная склейка требует один символ и одно направление — кнопка честно
  // неактивна, пока выбор не подходит.
  const glueSelection = positions.filter((position) => glueIds.includes(position.id));
  const glueReady =
    glueSelection.length >= 2 &&
    new Set(glueSelection.map((position) => position.ticker)).size === 1 &&
    new Set(glueSelection.map((position) => position.side)).size === 1;

  const glueSelected = (): void => {
    run(async () => {
      const created = await api.glue(glueIds);
      setGlueIds([]);
      refresh(created.setup.id);
    });
  };

  const splitSelected = (): void => {
    if (card === null || splitIds.length === 0) return;
    run(async () => {
      await api.split(card.setup.id, splitIds);
      setSplitIds([]);
      refresh(card.setup.id);
    });
  };

  const dissolveSetup = (): void => {
    if (card === null) return;
    run(async () => {
      await api.split(card.setup.id);
      setSplitIds([]);
      refresh(null);
    });
  };

  return (
    <section>
      <h1>Сетапы</h1>
      {error !== null && <p className="error">{error}</p>}

      <div className="card setups-toolbar">
        <label htmlFor="glue-window">
          Окно авто-склейки: тот же символ и направление, пауза между закрытием и новым входом не
          больше
        </label>
        <span className="window-input">
          <input
            id="glue-window"
            type="number"
            min="0.5"
            step="0.5"
            value={windowInput}
            onChange={(event) => setWindowInput(event.target.value)}
          />
          мин
        </span>
        <button type="button" onClick={saveWindow}>
          Сохранить
        </button>
        <span className="hint">пересчитает автоматические сетапы; ручные склейки не тронутся</span>
      </div>

      <div className="card">
        <h2>Сетапы</h2>
        {setups.length === 0 ? (
          <p className="empty-hint">
            Сетапов пока нет: цепочки попыток появятся после импорта CSV-выгрузки Tiger.
          </p>
        ) : (
          <table className="setup-table">
            <thead>
              <tr>
                <th>Символ</th>
                <th>Направление</th>
                <th>Попыток</th>
                <th>Чистый PnL</th>
                <th>Первая попытка</th>
                <th>Источник</th>
              </tr>
            </thead>
            <tbody>
              {setups.map((setup) => (
                <tr
                  key={setup.id}
                  className={setup.id === card?.setup.id ? 'selected' : undefined}
                  onClick={() => refresh(setup.id)}
                >
                  <td>{setup.ticker}</td>
                  <td>{setup.side === 'Long' ? 'Лонг' : 'Шорт'}</td>
                  <td>{setup.attemptsCount}</td>
                  <td className={pnlClass(setup.netPnl)}>{fmtMoney(setup.netPnl)}</td>
                  <td>{fmtDayTime(setup.firstEntryTime)}</td>
                  <td>
                    <span className={`chip chip-${setup.origin}`}>
                      {setup.origin === 'auto' ? 'авто' : 'вручную'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {card !== null && (
        <div className="card setup-card">
          <h2>
            {card.setup.ticker} · {card.setup.side === 'Long' ? 'Лонг' : 'Шорт'} — хронология
            попыток
          </h2>
          <ol className="attempts">
            {card.attempts.map((attempt) => (
              <li key={attempt.positionId}>
                <label>
                  <input
                    type="checkbox"
                    checked={splitIds.includes(attempt.positionId)}
                    onChange={() => toggle(splitIds, attempt.positionId, setSplitIds)}
                  />
                  <span className="attempt-line">{attemptLine(attempt)}</span>
                  <span className="attempt-times">
                    {fmtClock(attempt.entryTime)} →{' '}
                    {attempt.exitTime !== null ? fmtClock(attempt.exitTime) : '…'}
                  </span>
                  <span className={pnlClass(attempt.pnlNet)}>{fmtMoney(attempt.pnlNet)}</span>
                </label>
              </li>
            ))}
          </ol>
          <p className="setup-summary">
            {card.summary.attempts} попыток · прибыльных {card.summary.wins} · стопов{' '}
            {card.summary.losses} · чистый PnL{' '}
            <span className={pnlClass(card.summary.netPnl)}>{fmtMoney(card.summary.netPnl)}</span>
          </p>
          <div className="actions">
            <button type="button" disabled={splitIds.length === 0} onClick={splitSelected}>
              Убрать выбранные из сетапа
            </button>
            <button type="button" className="danger" onClick={dissolveSetup}>
              Расформировать сетап целиком
            </button>
          </div>
        </div>
      )}

      <div className="card">
        <h2>Ручная склейка</h2>
        <p className="hint">
          Выберите две и более позиции одного символа и одного направления — они станут сетапом,
          авторазметка их больше не изменит.
        </p>
        <div className="glue-list">
          {positions.map((position) => (
            <label key={position.id} className="glue-row">
              <input
                type="checkbox"
                checked={glueIds.includes(position.id)}
                onChange={() => toggle(glueIds, position.id, setGlueIds)}
              />
              <span>{position.ticker}</span>
              <span>{position.side === 'Long' ? 'Лонг' : 'Шорт'}</span>
              <span>{fmtDayTime(position.entryTime)}</span>
              <span className={pnlClass(position.pnlNet)}>{fmtMoney(position.pnlNet)}</span>
            </label>
          ))}
        </div>
        <div className="actions">
          <button type="button" disabled={!glueReady} onClick={glueSelected}>
            Склеить в сетап
          </button>
        </div>
      </div>
    </section>
  );
}
