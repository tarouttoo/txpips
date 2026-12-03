import type { TigerPosition } from './tiger-csv.ts';

/**
 * Отпечаток сделки (GLOSSARY): тег рынка + тикер + сторона + время входа.
 * entryTime уже нормализован парсером до UTC ISO — один момент в разных
 * офсетах даёт один отпечаток.
 */
export function tradeFingerprint(
  position: Pick<TigerPosition, 'marketTag' | 'ticker' | 'side' | 'entryTime'>,
): string {
  return JSON.stringify([position.marketTag, position.ticker, position.side, position.entryTime]);
}
