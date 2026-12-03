// База риска и R (ADR 0004): R — по МПУ$, а при заданном плановом риске $ —
// по нему (с пометкой «плановый»). МПУ$ ≈ |МПУ%| × notional / 100 —
// аппроксимация, в UI всегда помечается.

type RiskSource = {
  plannedRiskUsd: number | null;
  maePercent: number | null;
  notional: number | null;
};

export interface RiskBase {
  /** База риска в долларах; null — измерить нельзя. */
  riskUsd: number | null;
  /** «planned» — по плановому риску, «mae» — по МПУ$; null — базы нет. */
  basis: 'planned' | 'mae' | null;
}

/**
 * База риска позиции: плановый риск, если он задан (> 0), иначе МПУ$ —
 * аппроксимация |МПУ%| × notional / 100. Нулевая или неотмеримая база — null:
 * делить на нуль нельзя.
 */
export function riskBase(row: RiskSource): RiskBase {
  if (row.plannedRiskUsd !== null && row.plannedRiskUsd > 0) {
    return { riskUsd: row.plannedRiskUsd, basis: 'planned' };
  }
  const maeUsd = maeUsdApprox(row);
  if (maeUsd !== null && maeUsd > 0) {
    return { riskUsd: maeUsd, basis: 'mae' };
  }
  return { riskUsd: null, basis: null };
}

/** Результат в единицах риска; null — нет PnL или базы риска. */
export function rMultiple(pnlNet: number | null, riskUsd: number | null): number | null {
  if (pnlNet === null || riskUsd === null || riskUsd <= 0) return null;
  return pnlNet / riskUsd;
}

/** МПУ$ — аппроксимация: |МПУ%| × notional / 100; null — данных нет. */
export function maeUsdApprox(row: { maePercent: number | null; notional: number | null }): number | null {
  if (row.maePercent === null || row.notional === null) return null;
  return (Math.abs(row.maePercent) * row.notional) / 100;
}

/** МПП$ — аппроксимация: |МПП%| × notional / 100; null — данных нет. */
export function mfeUsdApprox(row: { mfePercent: number | null; notional: number | null }): number | null {
  if (row.mfePercent === null || row.notional === null) return null;
  return (Math.abs(row.mfePercent) * row.notional) / 100;
}
