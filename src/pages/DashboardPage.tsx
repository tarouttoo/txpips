import { useCallback, useEffect, useState } from 'react';
import {
  api,
  type DashboardTile,
  type DayExtreme,
  type Stats,
  type StatsBasis,
  type TradeExtreme,
} from '../api';
import { EquityChart } from '../components/EquityChart';

// Дашборд v1: фиксированная компоновка — набор плиток задан кодом,
// пользователь управляет включённостью и порядком (Ticket #12).

const TILE_TITLES: Record<string, string> = {
  equity: 'Кривая эквити',
  winrate: 'Winrate',
  profitFactor: 'Профит-фактор',
  expectancy: 'Expectancy',
  avgR: 'Средний R',
  extremes: 'Лучшее и худшее',
};

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fmtMoney(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)} $`;
}

function fmtSigned(value: number | null): string {
  if (value === null) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}`;
}

function fmtPercentRate(value: number | null): string {
  if (value === null) return '—';
  return `${(value * 100).toFixed(1)} %`;
}

function fmtDay(day: string): string {
  const [y, m, d] = day.split('-');
  return `${d}.${m}.${y}`;
}

/** Подпись сущности разреза: «позиция/сделка» ↔ «сетап». */
function entityWord(basis: StatsBasis, accusative: boolean): string {
  if (basis === 'setups') return 'сетап';
  return accusative ? 'сделку' : 'сделка';
}

function TileValue(props: { value: string; sub: string }) {
  return (
    <div className="tile-value-wrap">
      <span className="tile-value">{props.value}</span>
      <span className="tile-sub">{props.sub}</span>
    </div>
  );
}

function TradeRow(props: { title: string; trade: TradeExtreme | null; basis: StatsBasis }) {
  const { title, trade, basis } = props;
  return (
    <div className="extreme-row">
      <span className="extreme-title">{title}</span>
      {trade === null ? (
        <span className="muted">—</span>
      ) : (
        <span className={`extreme-value${trade.pnlNet >= 0 ? ' pos' : ' neg'}`}>
          {fmtMoney(trade.pnlNet)}
          <span className="muted">
            {' '}
            {trade.ticker} · {trade.side}
            {basis === 'setups' && trade.attemptsCount > 1 ? ` · ${trade.attemptsCount} попытки` : ''}
          </span>
        </span>
      )}
    </div>
  );
}

function DayRow(props: { title: string; day: DayExtreme | null }) {
  const { title, day } = props;
  return (
    <div className="extreme-row">
      <span className="extreme-title">{title}</span>
      {day === null ? (
        <span className="muted">—</span>
      ) : (
        <span className={`extreme-value${day.pnl >= 0 ? ' pos' : ' neg'}`}>
          {fmtMoney(day.pnl)}
          <span className="muted">
            {' '}
            {fmtDay(day.day)} · {day.trades} {day.trades === 1 ? 'сделка' : 'сделок'}
          </span>
        </span>
      )}
    </div>
  );
}

function TileBody(props: { id: string; stats: Stats | null }) {
  const { id, stats } = props;
  const metrics = stats?.metrics ?? null;
  const basis = stats?.basis ?? 'positions';

  switch (id) {
    case 'equity':
      return (
        <>
          {stats !== null && stats.equity.length === 0 && (
            <p className="empty-hint">Данных пока нет — импортируйте CSV-выгрузку Tiger.com.</p>
          )}
          <EquityChart points={stats?.equity ?? []} height={280} />
        </>
      );
    case 'winrate':
      return (
        <TileValue
          value={fmtPercentRate(metrics?.winrate ?? null)}
          sub={metrics === null || metrics.total === 0 ? 'нет закрытых' : `${metrics.wins} из ${metrics.total}`}
        />
      );
    case 'profitFactor': {
      const pf = metrics?.profitFactor ?? null;
      const infinite = pf === null && (metrics?.wins ?? 0) > 0;
      return <TileValue value={infinite ? '∞' : pf === null ? '—' : pf.toFixed(2)} sub="прибыли / убытки" />;
    }
    case 'expectancy':
      return (
        <TileValue
          value={fmtMoney(metrics?.expectancy ?? null)}
          sub={`чистый PnL на ${entityWord(basis, true)}`}
        />
      );
    case 'avgR': {
      const m = metrics;
      const sub =
        m === null || m.rCount === 0
          ? 'нет базы риска (МПУ$/план)'
          : m.plannedRCount > 0
            ? `${m.plannedRCount} планов. из ${m.rCount} (ADR 0004)`
            : `по МПУ$ · ${m.rCount}`;
      return <TileValue value={fmtSigned(m?.avgR ?? null)} sub={sub} />;
    }
    case 'extremes':
      return (
        <div className="extremes-list">
          <TradeRow title={`Лучшая ${entityWord(basis, false)}`} trade={stats?.bestTrade ?? null} basis={basis} />
          <TradeRow title={`Худшая ${entityWord(basis, false)}`} trade={stats?.worstTrade ?? null} basis={basis} />
          <DayRow title="Лучший день" day={stats?.bestDay ?? null} />
          <DayRow title="Худший день" day={stats?.worstDay ?? null} />
        </div>
      );
    default:
      return null;
  }
}

// Панель настройки: вкл/выкл и порядок (выше/ниже) — фиксированная компоновка,
// свободный drag-and-drop сознательно не делаем (спека: не раньше v2).
function TilesSetup(props: {
  tiles: DashboardTile[];
  onToggle: (id: string) => void;
  onMove: (id: string, dir: -1 | 1) => void;
}) {
  const { tiles, onToggle, onMove } = props;
  return (
    <div className="card tiles-setup">
      <h2>Плитки дашборда</h2>
      <ul className="tiles-setup-list">
        {tiles.map((tile, index) => (
          <li key={tile.id}>
            <label>
              <input type="checkbox" checked={tile.enabled} onChange={() => onToggle(tile.id)} />
              {TILE_TITLES[tile.id] ?? tile.id}
            </label>
            <span className="tiles-setup-buttons">
              <button
                type="button"
                className="secondary"
                title="Выше"
                disabled={index === 0}
                onClick={() => onMove(tile.id, -1)}
              >
                ↑
              </button>
              <button
                type="button"
                className="secondary"
                title="Ниже"
                disabled={index === tiles.length - 1}
                onClick={() => onMove(tile.id, 1)}
              >
                ↓
              </button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function DashboardPage() {
  const [basis, setBasis] = useState<StatsBasis>('positions');
  const [stats, setStats] = useState<Stats | null>(null);
  const [tiles, setTiles] = useState<DashboardTile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [customizing, setCustomizing] = useState(false);

  const loadStats = useCallback(async (): Promise<Stats> => api.stats(basis), [basis]);
  const loadTiles = useCallback(async (): Promise<DashboardTile[]> => {
    const config = await api.dashboardTiles();
    return config.tiles;
  }, []);

  const applyData = useCallback(
    (nextStats: Stats, nextTiles: DashboardTile[]) => {
      setStats(nextStats);
      setTiles(nextTiles);
      setError(null);
    },
    [],
  );

  useEffect(() => {
    let cancelled = false;
    Promise.all([loadStats(), loadTiles()])
      .then(([nextStats, nextTiles]) => {
        if (cancelled) return;
        applyData(nextStats, nextTiles);
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [loadStats, loadTiles, applyData]);

  async function saveTiles(next: DashboardTile[]) {
    setTiles(next);
    try {
      const saved = await api.setDashboardTiles(next);
      setTiles(saved.tiles);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    }
  }

  function toggleTile(id: string) {
    if (tiles === null) return;
    void saveTiles(tiles.map((tile) => (tile.id === id ? { ...tile, enabled: !tile.enabled } : tile)));
  }

  function moveTile(id: string, dir: -1 | 1) {
    if (tiles === null) return;
    const index = tiles.findIndex((tile) => tile.id === id);
    const target = index + dir;
    if (index === -1 || target < 0 || target >= tiles.length) return;
    const next = [...tiles];
    [next[index], next[target]] = [next[target]!, next[index]!];
    void saveTiles(next);
  }

  const visibleTiles = (tiles ?? []).filter((tile) => tile.enabled);

  return (
    <section>
      <h1>Дашборд</h1>
      {error !== null && <p className="error">Сервер недоступен: {error}</p>}

      <div className="dash-controls">
        <div className="segmented" role="group" aria-label="Разрез статистики">
          <button
            type="button"
            className={basis === 'positions' ? 'active' : ''}
            onClick={() => setBasis('positions')}
          >
            По позициям
          </button>
          <button
            type="button"
            className={basis === 'setups' ? 'active' : ''}
            onClick={() => setBasis('setups')}
          >
            По сетапам
          </button>
        </div>
        <button type="button" className="secondary" onClick={() => setCustomizing((value) => !value)}>
          {customizing ? 'Готово' : 'Настроить плитки'}
        </button>
      </div>

      {customizing && tiles !== null && <TilesSetup tiles={tiles} onToggle={toggleTile} onMove={moveTile} />}

      <div className="tiles-grid">
        {visibleTiles.map((tile) => (
          <div key={tile.id} className={`card tile${tile.id === 'equity' ? ' tile-wide' : ''}`}>
            <h2>{TILE_TITLES[tile.id] ?? tile.id}</h2>
            <TileBody id={tile.id} stats={stats} />
          </div>
        ))}
      </div>
      {tiles !== null && visibleTiles.length === 0 && (
        <p className="empty-hint">Все плитки выключены — включите нужные в «Настроить плитки».</p>
      )}
    </section>
  );
}
