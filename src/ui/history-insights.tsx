import { useState } from 'preact/hooks';
import type { Aggregation, TradeHistorySummary } from '../portfolio/analytics';
import { Pnl, Segmented } from './controls';
import { number } from './hooks';
import { OutcomeCharts, periodLabel, rate, ratio } from './outcome-charts';
import './history.css';

const periods: { value: Aggregation; label: string }[] = [
  { value: 'day', label: 'Daily' }, { value: 'week', label: 'Weekly' },
  { value: 'month', label: 'Monthly' }, { value: 'quarter', label: 'Quarterly' },
  { value: 'year', label: 'Yearly' },
];

export function HistoryInsights({ summary }: { summary: TradeHistorySummary }) {
  const [aggregation, setAggregation] = useState<Aggregation>();
  const { total, periods: series } = summary;
  const period = aggregation ?? (series.day.length <= 31 ? 'day' : series.week.length <= 26 ? 'week' : 'month');
  const first = series.day[0], last = series.day.at(-1);
  if (!first || !last) return <section class="panel empty-state">
    Win rate and realized results will appear after your first matched exit.
  </section>;
  return <section class="panel history-insights" aria-label="Trade outcomes">
    <div class="outcome-heading">
      <div>
        <h2>Trade outcomes</h2>
        <small>{periodLabel(first.start, 'day')}{first !== last && ' – ' + periodLabel(last.start, 'day')} · {number(total.activeDays)} active {total.activeDays === 1 ? 'day' : 'days'}</small>
      </div>
      <Segmented label="History aggregation" value={period} options={periods} onChange={setAggregation}/>
    </div>
    <dl class="outcome-stats" aria-label="All imported results">
      <div><dt>Win rate</dt><dd>{rate(total.winRate)}</dd></div>
      <div><dt>Closed trades</dt><dd>{number(total.closedTrades)}</dd></div>
      <div><dt>Realized P/L</dt><dd><Pnl value={total.realizedPl}/></dd></div>
      <div><dt>Average trade</dt><dd><Pnl value={total.averageTrade}/></dd></div>
      <div><dt>Profit factor</dt><dd>{ratio(total.profitFactor)}</dd></div>
      <div><dt>Best day</dt><dd><Pnl value={total.bestDay}/></dd></div>
      <div><dt>Worst day</dt><dd><Pnl value={total.worstDay}/></dd></div>
    </dl>
    <OutcomeCharts period={period} rows={series[period]} total={total}/>
    <div class="outcome-notes">
      <span>Only periods with exits are shown{period === 'week' ? '. Weeks start Monday' : ''}. Dates and times are local.</span>
      <details>
        <summary>How results are calculated</summary>
        <p>Win rate is wins divided by all fully closed trades, including breakevens. Each trade counts on its final exit date. A gap means no trades closed.</p>
        <p>Realized P/L includes each partial exit on its own date. Average trade uses each closed trade’s full P/L. Profit factor divides gross gains by absolute gross losses and is undefined without losses. All figures are before fees.</p>
      </details>
    </div>
  </section>;
}
