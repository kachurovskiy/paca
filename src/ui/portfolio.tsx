import { useEffect, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Period } from '../core/types';
import { download, money, number, useFeature } from './hooks';
import { EmptyRow, Pnl, Segmented, TablePanel, Timestamp } from './controls';
import { HistoryInsights } from './history-insights';
import { rate, ratio } from './outcome-charts';
import { PerformanceChart, type PerformanceMetric } from './performance-chart';

const periods: { value: Period; label: string }[] = [{ value: '1D', label: '1D' }, { value: '1W', label: '1W' }, { value: '1M', label: '1M' }, { value: 'ALL', label: 'All time' }];
const shares = (qty: number) => qty.toLocaleString('en-US', { maximumFractionDigits: 9 });

export function PortfolioView({ session, history = false }: { session: Session; history?: boolean }) {
  const model = useFeature(session.portfolio), [period, setPeriod] = useState<Period>('1M');
  // A new selection must hide the previous period's data even before its effect runs.
  const [loadedPeriod, setLoadedPeriod] = useState<Period>();
  const loading = loadedPeriod !== period;
  const [metric, setMetric] = useState<PerformanceMetric>('pnl');
  useEffect(() => {
    let active = true;
    setLoadedPeriod(undefined);
    if (history) void session.portfolio.history();
    else void session.portfolio.performance(period).then(() => { if (active) setLoadedPeriod(period); });
    return () => { active = false; };
  }, [session, period, history]);
  const projection = history ? session.portfolio.projection(Intl.DateTimeFormat().resolvedOptions().timeZone) : null;
  const importing = model.loadingActivities || (!model.activitiesComplete && !model.activitiesError);
  const values = (metric === 'pnl' ? model.history?.profitLoss : model.history?.equity) ?? [];
  const periodLabel = period === 'ALL' ? 'all time' : period === '1M' ? 'last 30 days' : period.toLowerCase();
  return <div class={`feature-page ${history ? 'history-page' : 'performance-page'}`}><div class="page-heading"><div><span class="eyebrow">YOUR PORTFOLIO</span><h1>{history ? 'Trade history' : 'Portfolio performance'}</h1>{!history && <p>Track profit and loss excluding cash transfers, or view total account equity.</p>}</div>
    {history && <div class="toolbar"><button disabled={importing} onClick={() => void session.portfolio.history()}>Refresh history</button><button disabled={importing} onClick={() => download('paca-history.json', JSON.stringify({ activities: model.activities, complete: model.activitiesComplete }, null, 2))}>Export history</button></div>}</div>
    {projection ? <section aria-label="Imported history" aria-busy={importing}>
      <div class="history-note">
        {importing ? <p role="status">Loading trade history…</p> : model.activitiesError && <p class="notice" role="alert">{model.activitiesError}</p>}
        {(model.activitiesComplete || model.activitiesError) && <small>
          {model.activitiesComplete ? 'Broker activity import complete. Long and short trades before fees.' : 'Partial import. Matched long fills only, before fees.'}
          {!!(projection.trades.unmatchedSellCount || projection.trades.excludedOptionCount) && <> {projection.trades.unmatchedSellCount} unmatched sell{projection.trades.unmatchedSellCount === 1 ? '' : 's'} and {projection.trades.excludedOptionCount} option fill{projection.trades.excludedOptionCount === 1 ? '' : 's'} are excluded.</>}
        </small>}
      </div>
      {(model.activitiesComplete || projection.summary.days.length > 0) && <HistoryInsights summary={projection.summary} />}
      <div class="history-grid"><TablePanel title="Monthly results"><table><thead><tr><th>Month</th><th class="numeric">Realized P/L</th><th class="numeric">Trades</th><th class="numeric">Win rate</th><th class="numeric">Profit factor</th></tr></thead><tbody>{projection.summary.months.map(month => <tr key={month.month}><td>{month.month}</td><td class="numeric"><Pnl value={month.realizedPl} /></td><td class="numeric">{month.closedTrades}</td><td class="numeric">{rate(month.winRate)}</td><td class="numeric">{ratio(month.profitFactor)}</td></tr>)}{!projection.summary.months.length && <EmptyRow columns={5}>No matched exits in this history.</EmptyRow>}</tbody></table></TablePanel>
      <TablePanel title="Daily results"><table><thead><tr><th>Date</th><th class="numeric">Realized P/L</th><th class="numeric">Exits</th></tr></thead><tbody>{projection.summary.days.map(day => <tr key={day.date}><td>{day.date}</td><td class="numeric"><Pnl value={day.realizedPl} /></td><td class="numeric">{day.exits}</td></tr>)}{!projection.summary.days.length && <EmptyRow columns={3}>Daily results appear after a matched exit.</EmptyRow>}</tbody></table></TablePanel>
      <TablePanel title="Ticker results" className="full-width"><table><thead><tr><th>Symbol</th><th class="numeric">Closed / open</th><th class="numeric">Win rate</th><th class="numeric">Realized P/L</th><th class="numeric">Unrealized P/L</th><th class="numeric">Total P/L</th></tr></thead><tbody>{projection.tickers.map(ticker => <tr key={ticker.symbol}><td><strong>{ticker.symbol}</strong></td><td class="numeric">{ticker.closedTrades} / {ticker.openTrades}</td><td class="numeric">{rate(ticker.winRate)}</td><td class="numeric"><Pnl value={ticker.realizedPl} /></td><td class="numeric"><Pnl value={ticker.unrealizedPl} /></td><td class="numeric"><Pnl value={ticker.totalPl} /></td></tr>)}{!projection.tickers.length && <EmptyRow columns={6}>No ticker results to display.</EmptyRow>}</tbody></table></TablePanel>
      <TablePanel title="Trades" className="full-width">
        <p>Entries for the same ticker and time, including partial fills of one order, form one trade. Exits match the oldest entries first (FIFO). Times are local.</p>
        <table><thead><tr><th>Opened</th><th>Last exit</th><th>Symbol</th><th>Status</th><th class="numeric">Quantity</th><th class="numeric">Avg. entry</th><th class="numeric">Avg. exit</th><th class="numeric">Realized P/L</th></tr></thead>
          <tbody>{projection.trades.trades.map(trade => <tr key={trade.id}>
            <td><Timestamp value={trade.openedAt} /></td>
            <td>{trade.lastSoldAt ? <Timestamp value={trade.lastSoldAt} /> : '—'}</td>
            <td><strong>{trade.symbol}</strong><small class="cell-detail">{trade.side ?? 'long'}</small></td>
            <td><span class="status-badge">{trade.closedAt ? 'Closed' : trade.soldQty > 0 ? 'Partially closed' : 'Open'}</span></td>
            <td class="numeric">{shares(trade.qty)}<small class="cell-detail">{shares(trade.soldQty)} closed · {shares(trade.openQty)} open</small></td>
            <td class="numeric">{money(trade.entryPrice)}</td>
            <td class="numeric">{money(trade.exitPrice)}</td>
            <td class="numeric"><Pnl value={trade.soldQty > 0 ? trade.realizedPl : null} /></td>
          </tr>)}{!projection.trades.trades.length && <EmptyRow columns={8}>No trades in the imported history.</EmptyRow>}</tbody>
        </table>
      </TablePanel></div>
    </section>
      : <section class="panel performance-panel" aria-busy={loading}><div class="performance-heading"><div><span class="eyebrow">{metric === 'pnl' ? 'PROFIT / LOSS' : 'ACCOUNT EQUITY'}</span><h2 class="equity-value">{loading ? '—' : metric === 'pnl' ? <Pnl value={values.at(-1)} /> : money(values.at(-1))}</h2>
        <span class="performance-return">{!loading && <>{metric === 'equity' && <><Pnl value={model.history?.profitLoss.at(-1)} /> </>}<small>{metric === 'pnl' ? 'Cash transfers excluded' : 'P/L excluding cash transfers'} · {periodLabel}</small></>}</span></div>
        <div class="performance-controls"><Segmented<PerformanceMetric> label="Performance metric" value={metric} onChange={setMetric} options={[{ value: 'pnl', label: 'P/L' }, { value: 'equity', label: 'Equity' }]} />
          <Segmented label="Performance period" value={period} onChange={setPeriod} options={periods} /></div></div>
        {model.historyError && !loading && <p role="alert">{model.historyError}</p>}
        {loading ? <div class="empty-state chart-loading" role="status">Loading performance…</div> : model.history && values.length ? <PerformanceChart history={model.history} metric={metric} /> : <div class="empty-state chart-loading">Performance unavailable.</div>}
        <div class="chart-caption"><small>{metric === 'pnl' ? 'P/L excluding cash transfers' : 'Account equity'} · USD{!loading && model.history && <> · {number(values.length)} observations</>}</small><small>New York time (ET)</small></div></section>}
  </div>;
}
