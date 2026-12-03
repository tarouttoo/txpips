import { AreaSeries, ColorType, createChart, type IChartApi, type ISeriesApi, type UTCTimestamp } from 'lightweight-charts';
import { useEffect, useRef } from 'react';

export interface EquityPoint {
  /** UTC-время точки (ISO-строка или секунды). */
  time: number; // секунды UTC (UTCTimestamp lightweight-charts)
  value: number;
}

interface EquityChartProps {
  points: EquityPoint[];
  height?: number;
}

// Кривая эквити на TradingView Lightweight Charts: точки приходят пропом
// (кумулятивный чистый PnL из GET /api/stats); пустой список — пустая кривая.
export function EquityChart({ points, height = 320 }: EquityChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Area'> | null>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const chart = createChart(container, {
      autoSize: true,
      localization: { locale: 'ru-RU' },
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor: '#8b94a7',
        attributionLogo: false,
      },
      grid: {
        vertLines: { color: 'rgba(139, 148, 167, 0.08)' },
        horzLines: { color: 'rgba(139, 148, 167, 0.08)' },
      },
      height,
    });
    const series = chart.addSeries(AreaSeries, {
      lineColor: '#4f9cf9',
      topColor: 'rgba(79, 156, 249, 0.35)',
      bottomColor: 'rgba(79, 156, 249, 0.02)',
      lineWidth: 2,
    });

    chartRef.current = chart;
    seriesRef.current = series;

    return () => {
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
    };
  }, [height]);

  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const sorted = [...points].sort((a, b) => a.time - b.time);
    series.setData(sorted.map((point) => ({ time: point.time as UTCTimestamp, value: point.value })));
    chartRef.current?.timeScale().fitContent();
  }, [points]);

  return <div ref={containerRef} className="equity-chart" />;
}
