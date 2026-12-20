import type { ComponentChildren } from 'preact';
import { holdingPeriod, minimumBars } from '../charting/similar-setups';
import { matchReturn } from '../charting/setup-plot';
import type { TradePlan } from '../charting/trade-plan';
import { dollars, type TradeSetup } from './trade-setup';
import { Icon } from './icons';
import { money, number } from './hooks';
import './trade-suggestion.css';

interface Props {
  children: ComponentChildren;
  setup: TradeSetup;
  busy: boolean;
  applied: boolean;
  apply: (plan: TradePlan, extended: boolean) => void;
  reset: () => void;
  notice: (message: string) => void;
}

export function TradeSuggestion({ setup, busy, applied, apply, reset, notice, children }: Props) {
  const { input, interval, trend, result, proposal } = setup;
  const { plan } = result;
  const fill = (extended: boolean) => {
    const current = proposal();
    if (!plan || !current.plan || current.blocked || current.mode !== result.mode ||
        (extended && current.mode !== 'extended') || current.plan.entry !== plan.entry ||
        current.plan.stop !== plan.stop || current.plan.shares !== plan.shares || current.plan.side !== plan.side) {
      notice('Market or account data changed. Review the updated setup.');
      return;
    }
    apply(plan, extended);
  };
  return <section class="trade-suggestion" aria-label="Trade setup">
    <div class="setup-heading">
      <strong>Setup · {interval.label}</strong>
      <button class="icon-button" type="button" aria-label="Close setup" onClick={setup.toggle}><Icon name="close" size={16}/></button>
    </div>
    <div class="setup-sides">
      {(['buy', 'sell'] as const).map(side =>
        <button type="button" aria-pressed={side === setup.side} disabled={busy} onClick={() => {
          if (side === setup.side) return;
          if (applied) reset();
          setup.chooseSide(side);
        }}>{side === 'buy' ? 'Long' : 'Short'}</button>)}
    </div>
    <div class="setup-budget">
      <label>Equity risk
        <input aria-label="Equity risk percent" type="number" inputMode="decimal" min="0.01" max="100" step="0.01"
          value={input} onInput={event => {
            if (applied) reset();
            setup.editRisk(event.currentTarget.value);
          }} />%
      </label>
    </div>
    {plan && trend && !('reason' in trend) ? <>
      <div class="setup-direction">
        <strong class={plan.side === 'buy' ? 'positive' : 'negative'}>{plan.side === 'buy' ? 'Long' : 'Short'} · {number(plan.shares)} {plan.shares === 1 ? 'share' : 'shares'}</strong>
        <span>{result.mode === 'draft' ? 'Chart close' : result.mode === 'preview' ? 'Preview' : 'Live limit'}</span>
      </div>
      <dl>
        <div><dt>Entry</dt><dd>{dollars(plan.entry)}</dd></div>
        <div><dt>Stop loss</dt><dd>{dollars(plan.stop)}</dd></div>
        <div><dt>Risk / share</dt><dd>{dollars(plan.perShare)}</dd></div>
      </dl>
      <div class="setup-risk"><span>Risk to stop</span><strong>{money(plan.risk)} / {money(plan.budget)}</strong></div>
      {plan.cap && <p>Size capped by {plan.cap}.</p>}
      <details>
        <summary>EMA 9 {trend.fast > trend.slow ? '>' : trend.fast < trend.slow ? '<' : '='} EMA 21 · ATR {dollars(trend.range)}</summary>
        <p>EMA 9 {dollars(trend.fast)} · EMA 21 {dollars(trend.slow)}. The stop clears the five-bar {plan.side === 'buy' ? 'low' : 'high'} of {dollars(trend.swing)} and is at least 1.5 × ATR(14) from entry.</p>
        <p>Whole shares are rounded down to fit your equity risk and available buying power.</p>
      </details>
      <p>Gaps and slippage can increase losses.</p>
      {result.blocked ? <p>{result.blocked}</p> : (result.mode === 'extended' || result.mode === 'draft') &&
        <p>{result.mode === 'draft' && 'Using the last chart close. '}Fill ticket keeps the stop for regular hours.</p>}
      <div class="setup-actions">
        <button type="button" disabled={busy || !!result.blocked} onClick={() => fill(false)}>{applied ? 'Update ticket' : 'Fill ticket'}</button>
        {applied && <button type="button" disabled={busy} onClick={reset}>Reset</button>}
      </div>
      {result.mode === 'extended' && !result.blocked &&
        <button type="button" class="extended-setup" disabled={busy} onClick={() => fill(true)}>Fill extended limit without stop</button>}
    </> : <>
      <p>{result.reason}</p>
      {applied && <button class="text-button" type="button" disabled={busy} onClick={reset}>Reset ticket</button>}
    </>}
    {children}
    {setup.side && setup.bars && <SimilarSetups setup={setup} notice={notice}/>}
  </section>;
}

const signalDate = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric' });
const signalTime = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

function SimilarSetups({ setup, notice }: Pick<Props, 'setup' | 'notice'>) {
  const { interval, matches, navigate, bars } = setup;
  function show(time: number | null) {
    if (navigate.current) navigate.current(time);
    else notice('Turn off “Hide trade setup” in Hide options to view examples.');
  }
  return <section class="setup-matches" aria-label="Similar setups">
    <div class="setup-heading">
      <strong>Similar setups</strong>
      {matches.length > 0 && <button class="text-button" type="button" aria-label="Return to latest candle" onClick={() => show(null)}>Latest</button>}
    </div>
    {!matches.length ? <p>{bars && bars.length < minimumBars ? `At least ${minimumBars} bars needed.` : 'No close matches in the loaded bars.'} Use Earlier on the chart to search further back.</p> : <>
      <p>Simulated {setup.side === 'buy' ? 'longs' : 'shorts'} before costs, from the next open to the stop or {holdingPeriod}th close. Select a row to view it on the chart.</p>
      <ol>
        {matches.map((m, i) => <li key={m.time}>
          <button type="button" onClick={() => show(m.time)} title="Show on chart">
            <span class="match-index">{i + 1}</span>
            <strong>{signalDate.format(m.time * 1000)}{interval.seconds < 86400 && ' · ' + signalTime.format(m.time * 1000)}</strong>
            <strong class={m.percent > 0 ? 'positive' : m.percent < 0 ? 'negative' : ''}>{matchReturn(m)}</strong>
            <span class="match-prices">{dollars(m.entry)} → {dollars(m.exit)} · Stop {dollars(m.stop)}</span>
            <span class="match-exit">{m.reason === 'close' ? 'Time exit' : m.reason === 'gap' ? 'Gap through stop' : 'Stopped'} · {m.held} {m.held === 1 ? 'bar' : 'bars'}</span>
          </button>
        </li>)}
      </ol>
    </>}
    <details>
      <summary>How matches work</summary>
      <p>Up to five separate examples, closest first. Paca compares 21 bars of price movement, recent highs and lows, and volatility on this chart. The latest bar can still change. Times are in New York.</p>
      <p>Each simulation uses the same stop rules as Setup. A gap through the stop exits at the open. Otherwise it exits at the stop price or the tenth close. No fees, spread or slippage are included.</p>
    </details>
  </section>;
}
