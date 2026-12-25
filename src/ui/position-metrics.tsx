import type { PositionFinding } from '../research/position-types';
import { historicalTouches, positionLevels } from '../research/position-risk';
import { chartPrice, money, number } from './hooks';

export function PositionMetrics({finding}: {finding: PositionFinding}) {
  const {position, opinion, bars} = finding, {stop, target} = positionLevels(finding);
  const close = bars?.at(-1)?.close, sign = position.side === 'long' ? 1 : -1;
  const risk = close && stop !== null ? (close - stop) * sign : null;
  const reward = close && target !== null ? (target - close) * sign : null;
  const rows = bars ? historicalTouches(bars, position.side, stop, target) : [];
  const longWindow = rows.at(-1), plan = opinion.plan;
  const frequency = (hits: number | null, samples: number) => hits === null ? 'No level' : samples < 30 ? 'Too little history' : `${Math.round(hits / samples * 100)}% (${hits}/${samples})`;
  return <section class="position-metrics" aria-label="Position levels and risk">
    <dl class="position-numbers">
      <div><dt>Daily reference close</dt><dd>{close ? chartPrice(position.symbol, close) : 'Unavailable'}</dd></div>
      <div><dt>Suggested stop</dt><dd>{stop === null ? 'No supported level' : chartPrice(position.symbol, stop)}</dd>
        {risk !== null && risk > 0 && <small>{(risk / close! * 100).toFixed(1)}% away · {money(risk * position.quantity)} exposure</small>}</div>
      <div><dt>Profit target</dt><dd>{target === null ? 'No supported level' : chartPrice(position.symbol, target)}</dd>
        {reward !== null && reward > 0 && <small>{(reward / close! * 100).toFixed(1)}% away · {money(reward * position.quantity)} potential</small>}</div>
      <div><dt>Remaining reward / risk</dt><dd>{risk !== null && risk > 0 && reward !== null && reward > 0 ? `${(reward / risk).toFixed(2)} : 1` : 'Unavailable'}</dd></div>
      <div><dt>AI planning horizon</dt><dd>{plan?.horizonSessions ? `${plan.horizonSessions} sessions` : 'Not specified'}</dd></div>
      <div><dt>Reassess after</dt><dd>{plan?.reviewAfterSessions ? `${plan.reviewAfterSessions} sessions` : 'Not specified'}</dd></div>
    </dl>
    <p class="position-metrics-basis">From the daily close · All {number(position.quantity)} shares · Before costs</p>
    {!!rows.length && <>
      <h3>Historical level-touch rates</h3>
      <p class="position-risk-caption">Historical frequencies, not forecasts.</p>
      <div class="position-risk-table"><table><thead><tr><th>Within</th><th>Stop touched</th><th>Target touched</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.sessions}><td>{row.sessions} sessions</td><td>{frequency(row.stopTouches, row.samples)}</td><td>{frequency(row.targetTouches, row.samples)}</td></tr>)}</tbody></table></div>
      {longWindow && longWindow.samples >= 30 && longWindow.medianTargetSessions !== null && <p class="position-touch-median">Historical target-touch median: <strong>{number(longWindow.medianTargetSessions)} sessions</strong> · {longWindow.targetTouches} windows within {longWindow.sessions} sessions.</p>}
      <details class="position-risk-method"><summary>How these numbers are calculated</summary>
        <p>Distances and dollar amounts use the {finding.asOf} close and all {number(position.quantity)} shares, before fees and slippage. Horizons are trading sessions from that close, not arrival predictions.</p>
        <p>Each past close starts a window. Subsequent daily highs and lows are tested against the same percentage distances as the proposed levels above. Uses {bars!.length} completed daily candles from {new Date(bars![0].time * 1000).toISOString().slice(0, 10)} through {finding.asOf}. Counts are touches / eligible windows. The target-touch median includes only windows that touched the target within 20 sessions; the stop may have been touched first.</p>
        <p>Windows overlap and are not independent. Both levels can be touched, even on the same day; these are not win rates. No regime, earnings or news adjustment. A touch does not guarantee a fill or a stop execution price. Gaps can increase loss. These estimates are not recalculated against a live quote.</p>
        <a href="https://www.investor.gov/introduction-investing/general-resources/news-alerts/alerts-bulletins/investor-bulletins-14" target="_blank" rel="noreferrer">How stop and limit orders execute</a></details>
    </>}
  </section>;
}
