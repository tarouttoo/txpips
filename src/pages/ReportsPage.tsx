import { useCallback, useEffect, useState } from 'react';
import { api, type PeriodReport, type ReportPeriod, type ReportTrade } from '../api';

// Отчёт недели/месяца (Ticket #13): итоги периода, Δ-сравнение с предыдущим,
// PnL по тегам и топ лучших/худших сделок. Период строится от даты-якоря;
// без якоря сервер берёт сегодняшний день по UTC.

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function fmtMoney(value: number | null): string {
  if (value === null) return '—';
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

function fmtPercentPoints(value: number | null): string {
  if (value === null) return '—';
  return `${value > 0 ? '+' : ''}${(value * 100).toFixed(1)} п.п.`;
}

/** «6 – 12 янв» или «январь 2025» — границы периода по UTC. */
function fmtRange(from: string, to: string, period: ReportPeriod): string {
  const options: Intl.DateTimeFormatOptions =
    period === 'month'
      ? { month: 'long', year: 'numeric', timeZone: 'UTC' }
      : { day: 'numeric', month: 'short', timeZone: 'UTC' };
  const fmt = new Intl.DateTimeFormat('ru-RU', options);
  if (period === 'month') return fmt.format(new Date(from));
  return `${fmt.format(new Date(from))} – ${fmt.format(new Date(to))}`;
}

function fmtDayTime(iso: string): string {
  return new Date(iso).toLocaleString('ru-RU', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'UTC',
  });
}

const todayIso = (): string => new Date().toISOString().slice(0, 10);

/** Сдвиг якоря на одну неделю/месяц (кнопки «‹»/«›»). */
function shiftAnchor(period: ReportPeriod, anchor: string, dir: -1 | 1): string {
  const base = new Date(`${anchor}T00:00:00.000Z`);
  if (period === 'week') {
    return new Date(base.getTime() + dir * 7 * 86_400_000).toISOString().slice(0, 10);
  }
  const shifted = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + dir, base.getUTCDate()));
  return shifted.toISOString().slice(0, 10);
}

const PERIOD_LABEL: Record<ReportPeriod, string> = { week: 'Неделя', month: 'Месяц' };

function MetricRow(props: { title: string; value: string; sub?: string; tone?: 'pos' | 'neg' }) {
  return (
    <div className="report-row">
      <span className="report-row-title">{props.title}</span>
      <span className={`report-row-value${props.tone ? ` ${props.tone}` : ''}`}>
        {props.value}
        {props.sub !== undefined && <span className="muted"> {props.sub}</span>}
      </span>
    </div>
  );
}

function TradeList(props: { title: string; trades: ReportTrade[] }) {
  return (
    <div>
      <h3>{props.title}</h3>
      <div className="extremes-list">
        {props.trades.length === 0 && <span className="muted">Нет закрытых сделок</span>}
        {props.trades.map((trade) => (
          <div key={trade.id} className="extreme-row">
            <span className="extreme-value">
              {fmtMoney(trade.pnlNet)} <span className="muted">{trade.ticker}</span>
            </span>
            <span className="muted report-trade-meta">
              {trade.side} · {fmtDayTime(trade.exitTime ?? trade.entryTime)}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function ReportsPage() {
  const [period, setPeriod] = useState<ReportPeriod>('week');
  const [anchor, setAnchor] = useState<string>(''); // '' — сегодняшний день (UTC)
  const [report, setReport] = useState<PeriodReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadReport = useCallback(async (): Promise<PeriodReport> => {
    return api.periodReport(period, anchor === '' ? undefined : anchor);
  }, [period, anchor]);

  useEffect(() => {
    let cancelled = false;
    loadReport()
      .then((next) => {
        if (!cancelled) {
          setReport(next);
          setError(null);
        }
      })
      .catch((err: unknown) => {
        if (!cancelled) setError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [loadReport]);

  const current = report?.current ?? null;
  const previous = report?.previous ?? null;
  const delta = report?.delta ?? null;

  return (
    <section>
      <h1>Отчёты</h1>
      {error !== null && <p className="error">Сервер недоступен: {error}</p>}

      <div className="dash-controls">
        <div className="segmented" role="group" aria-label="Период отчёта">
          <button
            type="button"
            className={period === 'week' ? 'active' : ''}
            onClick={() => setPeriod('week')}
          >
            Неделя
          </button>
          <button
            type="button"
            className={period === 'month' ? 'active' : ''}
            onClick={() => setPeriod('month')}
          >
            Месяц
          </button>
        </div>
        <div className="report-nav">
          <button
            type="button"
            className="secondary"
            title="Предыдущий период"
            onClick={() => setAnchor(shiftAnchor(period, anchor === '' ? todayIso() : anchor, -1))}
          >
            ‹
          </button>
          <input
            type="date"
            value={anchor === '' ? todayIso() : anchor}
            onChange={(event) => {
              if (event.target.value !== '') setAnchor(event.target.value);
            }}
            aria-label="День, к которому строится период"
          />
          <button
            type="button"
            className="secondary"
            title="Следующий период"
            onClick={() => setAnchor(shiftAnchor(period, anchor === '' ? todayIso() : anchor, 1))}
          >
            ›
          </button>
        </div>
      </div>

      {report === null ? (
        <p className="empty-hint">Загрузка отчёта…</p>
      ) : (
        <div className="tiles-grid">
          <div className="card tile">
            <h2>
              Итоги — {PERIOD_LABEL[report.period].toLowerCase()}{' '}
              <span className="report-range">{fmtRange(report.from, report.to, report.period)}</span>
            </h2>
            <MetricRow
              title="Чистый PnL"
              value={fmtMoney(current?.pnlNet ?? null)}
              tone={(current?.pnlNet ?? 0) > 0 ? 'pos' : (current?.pnlNet ?? 0) < 0 ? 'neg' : undefined}
            />
            <MetricRow title="Сделок закрыто" value={String(current?.trades ?? 0)} />
            <MetricRow title="Сетапов" value={String(current?.setups ?? 0)} />
            <MetricRow
              title="Winrate"
              value={fmtPercentRate(current?.winrate ?? null)}
              sub={current !== null && current.trades > 0 ? `${current.wins} из ${current.trades}` : 'нет закрытых'}
            />
            <MetricRow
              title="Профит-фактор"
              value={
                current?.profitFactor === null && (current?.wins ?? 0) > 0
                  ? '∞'
                  : current?.profitFactor === undefined || current?.profitFactor === null
                    ? '—'
                    : current.profitFactor.toFixed(2)
              }
            />
            <MetricRow title="Expectancy" value={fmtMoney(current?.expectancy ?? null)} sub="на сделку" />
            <MetricRow
              title="Средняя МПУ$ ≈"
              value={fmtSigned(current?.avgMaeUsd ?? null)}
              sub={current?.avgMaePercent === null || current === null ? 'нет данных' : `|МПУ%| ср. ${current.avgMaePercent.toFixed(2)} %`}
            />
            <MetricRow
              title="Средняя МПП$ ≈"
              value={fmtSigned(current?.avgMfeUsd ?? null)}
              sub={current?.avgMfePercent === null || current === null ? 'нет данных' : `|МПП%| ср. ${current.avgMfePercent.toFixed(2)} %`}
            />
            <p className="hint">
              МПУ$/МПП$ — аппроксимация |экскурсия %| × объём позиции / 100; сверьте цифры с Tiger UI.
            </p>
          </div>

          <div className="card tile">
            <h2>
              Δ к прошлому{' '}
              <span className="report-range">{fmtRange(report.previousFrom, report.previousTo, report.period)}</span>
            </h2>
            <MetricRow
              title="Δ PnL"
              value={fmtMoney(delta?.pnlNet ?? null)}
              tone={delta === null || delta.pnlNet === 0 ? undefined : delta.pnlNet > 0 ? 'pos' : 'neg'}
            />
            <MetricRow title="Δ winrate" value={fmtPercentPoints(delta?.winrate ?? null)} />
            <div className="report-prev">
              <h3>Прошлый период</h3>
              <MetricRow title="Чистый PnL" value={fmtMoney(previous?.pnlNet ?? null)} />
              <MetricRow
                title="Winrate"
                value={fmtPercentRate(previous?.winrate ?? null)}
                sub={previous !== null && previous.trades > 0 ? `${previous.wins} из ${previous.trades}` : 'нет закрытых'}
              />
              <MetricRow title="Сделок закрыто" value={String(previous?.trades ?? 0)} />
            </div>
          </div>

          <div className="card tile">
            <h2>PnL по тегам</h2>
            {report.byTag.length === 0 ? (
              <p className="empty-hint">В периоде нет размеченных тегами сделок.</p>
            ) : (
              <div className="table-scroll">
                <table className="journal-table report-tag-table">
                  <thead>
                    <tr>
                      <th>Тег</th>
                      <th>PnL</th>
                      <th>Сделок</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.byTag.map((row) => (
                      <tr key={row.tag}>
                        <td>{row.tag}</td>
                        <td className={`mono ${row.pnl >= 0 ? 'pnl-plus' : 'pnl-minus'}`}>{fmtMoney(row.pnl)}</td>
                        <td className="mono">{row.trades}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="hint">Теги попыток наследуются от сетапа; суммы — по закрытым сделкам.</p>
          </div>

          <div className="card tile">
            <h2>Топ сделок периода</h2>
            <div className="report-tops">
              <TradeList title="Лучшие" trades={report.bestTrades} />
              <TradeList title="Худшие" trades={report.worstTrades} />
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
