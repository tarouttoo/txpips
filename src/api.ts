// DTO зеркалят схему БД (server/schema.ts): время — UTC ISO-строки,
// показ конвертируется на клиенте (настройка профиля, не хардкод).
export interface Position {
  id: number;
  fingerprint: string;
  marketTag: string;
  ticker: string;
  side: string;
  entryTime: string;
  exitTime: string | null;
  durationSec: number | null;
  qty: number | null;
  avgEntryPrice: number | null;
  exitPrice: number | null;
  notional: number | null;
  turnover: number | null;
  leverage: number | null;
  pnlGross: number | null;
  pnlNet: number | null;
  fees: number | null;
  funding: number | null;
  percent: number | null;
  netProfitPercent: number | null;
  maePercent: number | null;
  mfePercent: number | null;
  // Слоты Tiger — хранятся as is (см. server/schema.ts).
  category: string | null;
  entryReasons: string | null;
  exitReasons: string | null;
  description: string | null;
  conclusion: string | null;
  plannedRiskUsd: number | null;
  setupId: number | null;
  importBatchId: number | null;
  createdAt: string;
}

export interface Setup {
  id: number;
  ticker: string;
  side: string;
  origin: 'auto' | 'manual';
  createdAt: string;
}

export interface Tag {
  id: number;
  name: string;
  isPreset: boolean;
  createdAt: string;
}

export interface Note {
  id: number;
  positionId: number | null;
  setupId: number | null;
  body: string;
  createdAt: string;
}

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) {
    throw new Error(`${path}: HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export const api = {
  positions: async (): Promise<Position[]> => {
    const body = await getJson<{ positions: Position[] }>('/api/positions');
    return body.positions;
  },
  setups: () => getJson<Setup[]>('/api/setups'),
  tags: () => getJson<Tag[]>('/api/tags'),
  notes: () => getJson<Note[]>('/api/notes'),
};
