import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Aggregation, PeriodSummary, TradeStats } from '../portfolio/analytics';
import { money, number } from './hooks';
import { Pnl } from './controls';

const metrics = {
  realizedPl: 'Realized P/L',
  closedTrades: 'Closed trades',
  averageTrade: 'Average trade',
  profitFactor: 'Profit factor',
};
type Metric = keyof typeof metrics;
export const rate = (value: number | null) => value === null ? '—' : Number(value.toFixed(2)) + '%';
export const ratio = (value: number | null) => value === null ? '—' : value.toFixed(2);

const shortDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
const longDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const month = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const compact = new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 2 });

export function periodLabel(start: string, period: Aggregation, short = false) {
  const date = new Date(start + 'T00:00:00Z');
  switch (period) {
    case 'day': return (short ? shortDate : longDate).format(date);
    case 'week': return short ? shortDate.format(date) : 'Week of ' + longDate.format(date);
    case 'month': return month.format(date);
    case 'quarter': return 'Q' + (1 + Math.floor(date.getUTCMonth() / 3)) + ' ' + date.getUTCFullYear();
    case 'year': return String(date.getUTCFullYear());
  }
}

// Include zero and use equally spaced, human-readable ticks, even for an all-loss series.
function barScale(rows: PeriodSummary[], metric: Metric) {
  let min = 0, max = 0, available = false;
  for (const row of rows) {
    const value = row[metric];
    if (value === null) continue;
    available = true;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  const raw = (max - min) / 3 || 1;
  const unit = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = Math.max(metric === 'closedTrades' ? 1 : 0, unit * ([1, 2, 2.5, 5, 10].find(n => n * unit >= raw) ?? 10));
  const first = Math.floor(min / step), last = max === 0 && min === 0 ? 1 : Math.ceil(max / step);
  const ticks = Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
  return { ticks, low: first * step, high: last * step, available };
}

function axisValue(value: number, metric: Metric) {
  const sign = value < 0 ? '−' : '';
  const abs = Math.abs(value);
  const label = abs > 0 && abs < .01 ? abs.toPrecision(2) : compact.format(abs);
  return sign + (metric === 'realizedPl' || metric === 'averageTrade' ? '$' : '') + label;
}

function AxisTag({ y, label, fill }: { y: number; label: string; fill: string }) {
  return <g class="outcome-tag">
    <rect x="0" y={y - 10} width="59" height="20" rx="3" fill={fill}/>
    <text x="29.5" y={y + 4} font-size={label.length > 8 ? 10 : 11.5}>{label}</text>
  </g>;
}

interface Props { rows: PeriodSummary[]; period: Aggregation; total: TradeStats }

export function OutcomeCharts({ rows, period, total }: Props) {
  const [metric, setMetric] = useState<Metric>('realizedPl');
  const [selection, setSelection] = useState<number>();
  useLayoutEffect(() => setSelection(undefined), [rows]);
  const [width, setWidth] = useState(940);
  const container = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(entries => setWidth(Math.max(250, entries[0].contentRect.width)));
    observer.observe(container.current!);
    return () => observer.disconnect();
  }, []);
  const last = rows.length - 1;
  const index = Math.min(last, selection ?? last);
  const current = rows[index];
  const choose = (i: number) => {
    const next = Math.min(last, Math.max(0, i));
    if (next !== index) setSelection(next);
  };
  const date = periodLabel(current.start, period);
  const scale = useMemo(() => barScale(rows, metric), [rows, metric]);
  const left = 64, right = width - 18, step = (right - left) / rows.length;
  const top = 14, winBottom = 174, barBottom = 118;
  const x = (i: number) => left + (i + .5) * step;
  const inspect = (event: PointerEvent) => choose(Math.floor((event.clientX - container.current!.getBoundingClientRect().left - left) / step));
  const y = (percentage: number) => winBottom - percentage / 100 * (winBottom - top);
  const barY = (value: number) => barBottom - (value - scale.low) / (scale.high - scale.low) * (barBottom - top);
  const barWidth = Math.min(60, step * .65);
  const tickCount = Math.min(rows.length, Math.max(2, Math.floor((right - left) / 90)));
  const path = useMemo(() => rows.map((row, i) => row.winRate === null ? '' :
    (rows[i - 1]?.winRate == null ? 'M' : 'L') + x(i) + ' ' + y(row.winRate)).join(' '), [rows, width]);
  const points = useMemo(() => rows.map((row, i) =>
    row.winRate !== null && (step > 9 || (rows[i-1]?.winRate == null && rows[i+1]?.winRate == null)) &&
      <circle key={row.start} cx={x(i)} cy={y(row.winRate)} r={step > 9 ? 3.5 : 1.5} fill="var(--accent)" />
  ), [rows, width]);
  const bars = useMemo(() => rows.map((row, i) => {
    const value = row[metric];
    return value !== null && <rect key={row.start} class="outcome-bar" x={x(i) - barWidth / 2} width={barWidth} rx={Math.min(2, barWidth/4)}
      y={Math.min(barY(value), barY(0)) - (value === 0 ? 1 : 0)} height={value === 0 ? 2 : Math.max(.5, Math.abs(barY(value) - barY(0)))}
      fill={value === 0 ? 'var(--muted)' : metric === 'closedTrades' || metric === 'profitFactor' ? 'var(--accent)' : value < 0 ? '#f23645' : '#089981'} />;
  }), [rows, width, metric]);
  const guide = (bottom: number) => <line x1={x(index)} x2={x(index)} y1={top} y2={bottom} stroke="var(--muted)" stroke-dasharray="3 4" />;
  const reading = current[metric];
  const amount = metric === 'realizedPl' || metric === 'averageTrade';
  const dateWidth = Math.max(70, 18 + date.length * 6.4);
  const dateCenter = Math.min(width - dateWidth / 2, Math.max(left + dateWidth / 2, x(index)));
  const dateAxis = (bottom: number) => <g transform={`translate(0 ${bottom})`}>
    {Array.from({ length: tickCount }, (_, tick) => {
      const i = tickCount === 1 ? 0 : Math.round(tick * last / (tickCount - 1));
      const tickX = Math.max(left + 15, Math.min(right - 22, x(i)));
      if (Math.abs(tickX - dateCenter) < dateWidth / 2 + 38) return null;
      return <text key={i} x={tickX} y="24" text-anchor="middle" class="axis-label">
        {periodLabel(rows[i].start, period, true)}
      </text>;
    })}
    <g class="outcome-tag">
      <rect x={dateCenter - dateWidth/2} y="9" width={dateWidth} height="22" rx="4" fill="var(--secondary)"/>
      <text x={dateCenter} y="24">{date}</text>
    </g>
  </g>;
  const text = date + ', win rate ' + rate(current.winRate) + ', ' + current.closedTrades + ' closed, ' +
    current.wins + ' wins, ' + current.losses + ' losses, ' + current.breakeven + ' flat, realized P/L ' + money(current.realizedPl) +
    ', average trade ' + money(current.averageTrade) + ', profit factor ' + ratio(current.profitFactor);
  return <>
    <div class="outcome-legend">
      <strong>Win rate</strong>
      {total.winRate !== null && <span>Overall {rate(total.winRate)}</span>}
    </div>
    <div ref={container} class="outcome-plot">
      <div role="slider" aria-label="Inspect period" tabIndex={0}
        aria-valuemin={1} aria-valuemax={rows.length} aria-valuenow={index + 1} aria-valuetext={text}
        onKeyDown={e => {
          const keys: Record<string, number> = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, Home: 0, End: last };
          if (Object.hasOwn(keys, e.key)) { e.preventDefault(); choose(keys[e.key]); }
        }}>
        <svg viewBox={`0 0 ${width} ${winBottom + 32}`} aria-hidden="true" onPointerMove={inspect} onPointerDown={inspect}>
          <g class="axis-label" text-anchor="end">
            {[0, 25, 50, 75, 100].map(value => <g key={value}>
              <line class="chart-gridline" x1={left} x2={right} y1={y(value)} y2={y(value)} />
              {(current.winRate === null || Math.abs(y(current.winRate) - y(value)) > 18) &&
                <text x={left - 10} y={y(value) + 4}>{value}%</text>}
            </g>)}
          </g>
          {total.winRate !== null && <line class="chart-zero-line" x1={left} x2={right} y1={y(total.winRate)} y2={y(total.winRate)} />}
          <path class="win-rate-series" d={path} fill="none" stroke="var(--accent)" stroke-width="2.25" stroke-linejoin="round" />
          {points}
          {guide(winBottom)}
          {current.winRate !== null && <circle cx={x(index)} cy={y(current.winRate)} r="5.5" stroke="white" stroke-width="2" fill="var(--accent)" />}
          {current.winRate !== null && <AxisTag y={y(current.winRate)} label={rate(current.winRate)} fill="var(--accent)"/>}
          {total.winRate === null && <text class="axis-label" text-anchor="middle" x={(left + right) / 2} y={y(50) - 7}>No closed trades</text>}
          {dateAxis(winBottom)}
        </svg>
      </div>
      <label class="outcome-comparison">Compare with
        <select aria-label="Comparison statistic" value={metric} onChange={e => setMetric(e.currentTarget.value as Metric)}>
          {Object.entries(metrics).map(([key, title]) => <option value={key}>{title}</option>)}
        </select>
      </label>
      <svg viewBox={`0 0 ${width} ${barBottom + 32}`} aria-hidden="true" onPointerMove={inspect} onPointerDown={inspect}>
        <g class="axis-label" text-anchor="end">
          {scale.ticks.map(value => <g key={value}>
            <line class={value === 0 ? 'chart-axis' : 'chart-gridline'} x1={left} x2={right} y1={barY(value)} y2={barY(value)} />
            {(reading === null || Math.abs(barY(reading) - barY(value)) > 18) &&
              <text x={left - 10} y={barY(value) + 4}>{axisValue(value, metric)}</text>}
          </g>)}
        </g>
        {bars}
        {guide(barBottom)}
        {reading !== null && <AxisTag y={barY(reading)}
          label={amount && Math.abs(reading) < 1000 ? money(reading) : metric === 'profitFactor' ? ratio(reading) : axisValue(reading, metric)}
          fill={amount && reading !== 0 ? (reading < 0 ? 'var(--negative)' : 'var(--positive)') : 'var(--secondary)'}/>}
        {!scale.available && <text class="axis-label" text-anchor="middle" x={(left + right) / 2} y={(top + barBottom) / 2}>
          {metric === 'profitFactor' ? 'No losing trades' : 'No closed trades'}
        </text>}
        {dateAxis(barBottom)}
      </svg>
    </div>
    <div class="outcome-detail" role="group" aria-label="Period details">
      <div class="outcome-date">
        <button aria-label="Previous period" disabled={!index} onClick={() => choose(index-1)}>‹</button>
        <strong>{date}</strong>
        <button aria-label="Next period" disabled={index === last} onClick={() => choose(index+1)}>›</button>
      </div>
      <span>Win rate <b>{rate(current.winRate)}</b></span>
      <span>{number(current.closedTrades)} closed · {current.wins}W / {current.losses}L / {current.breakeven} flat</span>
      <span>Realized <Pnl value={current.realizedPl} /></span>
      <span>Avg. trade <Pnl value={current.averageTrade} /></span>
      <span>Profit factor <b>{ratio(current.profitFactor)}</b></span>
    </div>
  </>;
}
