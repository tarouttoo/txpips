import { useEffect, useState } from 'react';
import { api, type Position } from '../api';
import { EquityChart, type EquityPoint } from '../components/EquityChart';

// Кривая эквити — накопленный чистый PnL закрытых позиций во времени.
function equityPoints(positions: Position[]): EquityPoint[] {
  const closed = positions
    .filter((position) => position.exitTime !== null && position.pnlNet !== null)
    .sort((a, b) => a.exitTime!.localeCompare(b.exitTime!));
  let cumulative = 0;
  return closed.map((position) => {
    cumulative += position.pnlNet!;
    return { time: Math.floor(Date.parse(position.exitTime!) / 1000), value: cumulative };
  });
}

export function DashboardPage() {
  const [positions, setPositions] = useState<Position[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .positions()
      .then(setPositions)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  const points = positions ? equityPoints(positions) : [];

  return (
    <section>
      <h1>Дашборд</h1>
      {error !== null && <p className="error">Сервер недоступен: {error}</p>}
      <div className="card">
        <h2>Кривая эквити</h2>
        <EquityChart points={points} />
        {positions !== null && positions.length === 0 && (
          <p className="empty-hint">Данных пока нет — импортируйте CSV-выгрузку Tiger.com.</p>
        )}
      </div>
    </section>
  );
}
