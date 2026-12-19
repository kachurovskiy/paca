import type { TradePlan } from '../charting/trade-plan';
import { dollars, type TradeSetup } from './trade-setup';
import { Icon } from './icons';
import { money, number } from './hooks';
import './trade-suggestion.css';

interface Props {
  setup: TradeSetup;
  busy: boolean;
  applied: boolean;
  apply: (plan: TradePlan) => void;
  reset: () => void;
  notice: (message: string) => void;
}

export function TradeSuggestion({ setup, busy, applied, apply, reset, notice }: Props) {
  const { input, interval, trend, result, proposal } = setup;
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
        <summary>EMA 9 {trend.fast > trend.slow ? '>' : trend.fast < trend.slow ? '<' : '='} EMA 21 · ATR {dollars(trend.range)}</summary>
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
