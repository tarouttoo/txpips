import { useEffect, useState } from 'react';
import { api, type Position } from '../api';

// Журнал: хронология закрытых позиций. Таблица, фильтры и карточки —
// отдельный Ticket; каркас показывает пустое состояние.
export function JournalPage() {
  const [positions, setPositions] = useState<Position[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .positions()
      .then(setPositions)
      .catch((err: unknown) => setError(err instanceof Error ? err.message : String(err)));
  }, []);

  return (
    <section>
      <h1>Журнал</h1>
      {error !== null && <p className="error">Сервер недоступен: {error}</p>}
      <div className="card journal-empty">
        {positions !== null && positions.length === 0 ? (
          <p>
            Позиций пока нет. Перетащите CSV-выгрузку «Дневника трейдера» Tiger.com —
            журнал заполнится автоматически, повторный импорт безопасен.
          </p>
        ) : (
          <p>Позиций: {positions?.length ?? '…'}</p>
        )}
      </div>
    </section>
  );
}
