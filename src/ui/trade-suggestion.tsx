import { useMemo, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import { analyzeTrend, sizeTrade, validRiskPercent, type TradePlan } from '../charting/trade-plan';
import type { Candle } from '../charting/types';
import { INTERVALS, type ChartConfig } from '../charting/workspace';
import { isWorkingOrder } from '../core/orders';
import { freshQuote } from '../core/quote';
import { tradingSession } from '../core/trading-session';
import { capitalAvailable } from '../trading/capital';
import { money, number } from './hooks';
import './trade-suggestion.css';

interface Props {
  session: Session;
  chart: ChartConfig;
  bars: readonly Candle[] | null;
  riskPercent: number;
  changeRisk: (percent: number) => void;
  replaying: boolean;
  busy: boolean;
  applied: boolean;
  apply: (plan: TradePlan) => void;
  reset: () => void;
  notice: (message: string) => void;
}

const dollars = (price: number) => price < 1 ? '$' + price.toFixed(4) : money(price);

export function TradeSuggestion({ session, chart, bars, riskPercent, changeRisk, replaying, busy, applied, apply, reset, notice }: Props) {
  const [input, setInput] = useState(String(riskPercent));
  const risk = Number(input);
  const interval = INTERVALS.find(item => item.value === chart.timeframe)!;
  const trend = useMemo(() => bars && analyzeTrend(bars), [bars]);

  // Read the same account, reservations and execution quotes as the manual
  // ticket. Recheck them at click time as quotes can change between renders.
  function proposal(): { reason: string; plan?: undefined; blocked?: undefined; live?: undefined } |
    { plan: TradePlan; blocked: string; live: boolean; reason?: undefined } {
    if (!validRiskPercent(risk)) return { reason: 'Enter 0.01 to 100% with up to two decimals.' };
    if (replaying) return { reason: 'Exit replay to analyze the live chart.' };
    if (!trend) return { reason: 'Waiting for chart data.' };
    if ('reason' in trend) return trend;
    const { account, syncedAt, positions, orders, clock, error } = session.portfolio.model;
    const { manual, hold, liveArmed } = session.trading.model;
    const now = Date.now();
    if (!account || !syncedAt || error || now - syncedAt > 30_000) return { reason: 'Waiting for current account balances.' };
    const quote = session.market.quote(chart.symbol);
    const age = now / 1000 - trend.time;
    const recent = age >= -5 && age <= interval.seconds * 2;
    const live = recent && session.market.ready() && tradingSession(clock, now) === 'regular'
      && freshQuote(quote, now, 'limit') && freshQuote(quote, now, 'market');
    const { availableCents } = capitalAvailable(account, manual);
    const plan = sizeTrade(trend, { equity: account.equity, availableCents, riskPercent: risk,
      shortingEnabled: account.shortingEnabled === true, quote: live ? quote : null });
    if ('reason' in plan) return plan;
    const blocked = !live ? 'Chart close preview. Filling requires regular hours, a current chart and live quotes.'
      : account.tradingBlocked || hold ? 'Trading is currently blocked.'
      : session.environment === 'live' && !liveArmed ? 'Enable live trading to fill the ticket.'
      : positions.some(p => p.symbol === chart.symbol) ? 'For a new position only. Existing shares are excluded.'
      : orders.some(o => o.symbol === chart.symbol && isWorkingOrder(o.status)) ? 'Resolve working orders before using this setup.'
      : '';
    return { plan, blocked, live };
  }

  const result = proposal();
  const { plan } = result;
  const fill = () => {
    const current = proposal();
    if (!plan || !current.plan || current.blocked || current.plan.entry !== plan.entry ||
        current.plan.stop !== plan.stop || current.plan.shares !== plan.shares || current.plan.side !== plan.side) {
      notice('Market or account data changed. Review the updated setup.');
      return;
    }
    apply(plan);
  };
  return <section class="trade-suggestion" aria-label="Trade setup">
    <div class="setup-heading">
      <strong>Setup · {interval.label}</strong>
      <label>Equity risk
        <input aria-label="Equity risk percent" type="number" inputMode="decimal" min="0.01" max="100" step="0.01"
          value={input} onInput={event => {
            const value = event.currentTarget.value;
            setInput(value);
            if (applied) reset();
            if (validRiskPercent(Number(value))) changeRisk(Number(value));
          }} />%
      </label>
    </div>
    {plan && trend && !('reason' in trend) ? <>
      <div class="setup-direction">
        <strong class={plan.side === 'buy' ? 'positive' : 'negative'}>{plan.side === 'buy' ? 'Long' : 'Short'} · {number(plan.shares)} {plan.shares === 1 ? 'share' : 'shares'}</strong>
        <span>{result.live ? 'Live limit' : 'Preview'}</span>
      </div>
      <dl>
        <div><dt>Entry</dt><dd>{dollars(plan.entry)}</dd></div>
        <div><dt>Stop loss</dt><dd>{dollars(plan.stop)}</dd></div>
        <div><dt>Risk / share</dt><dd>{dollars(plan.perShare)}</dd></div>
      </dl>
      <div class="setup-risk"><span>Risk to stop</span><strong>{money(plan.risk)} / {money(plan.budget)}</strong></div>
      {plan.cap && <p>Size capped by {plan.cap}.</p>}
      <details>
        <summary>EMA 9 {plan.side === 'buy' ? '>' : '<'} EMA 21 · ATR {dollars(trend.range)}</summary>
        <p>EMA 9 {dollars(trend.fast)} · EMA 21 {dollars(trend.slow)}. The stop clears the five-bar {plan.side === 'buy' ? 'low' : 'high'} of {dollars(trend.swing)} and is at least 1.5 × ATR(14) from entry.</p>
        <p>Whole shares are rounded down to fit your equity risk and available buying power.</p>
      </details>
      <p>Gaps and slippage can increase losses.</p>
      {result.blocked && <p>{result.blocked}</p>}
      <div class="setup-actions">
        <button type="button" disabled={busy || !!result.blocked} onClick={fill}>{applied ? 'Update ticket' : 'Fill ticket'}</button>
        {applied && <button type="button" disabled={busy} onClick={reset}>Reset</button>}
      </div>
    </> : <>
      <p>{result.reason}</p>
      {applied && <button class="text-button" type="button" disabled={busy} onClick={reset}>Reset ticket</button>}
    </>}
  </section>;
}
