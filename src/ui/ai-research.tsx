import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Position } from '../core/types';
import type { AiFinding } from '../research/types';
import type { PositionAction } from '../research/position-actions';
import { heldPosition, type HeldPosition, type PositionFinding } from '../research/position-types';
import { PositionMetrics } from './position-metrics';
import { ResearchChart } from './research-chart';
import { positionChartLevels } from './position-chart-levels';
import { AiAlertSuggestions } from './ai-alert-suggestions';
import { PositionStop } from './position-stop';
import { PositionExit } from './position-exit';
import { useTradingWorkspace } from './trading-workspace';
import { chartPrice, number, useFeature } from './hooks';
import './ai-research.css';

function useReview<T>(key: string, revision: number, restore?: () => Promise<T | undefined>) {
  const [finding, setFinding] = useState<T>(), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const request = useRef<AbortController>();
  useLayoutEffect(() => {
    let active = true;
    request.current?.abort(); request.current = undefined; setFinding(undefined); setError(''); setBusy(false);
    if (restore) {
      setBusy(true);
      void restore().then(value => {if (active) setFinding(value);}).catch(e => {if (active) setError(e instanceof Error ? e.message : 'Saved review unavailable.');})
        .finally(() => {if (active) setBusy(false);});
    }
    return () => {active = false; request.current?.abort();};
  }, [key, revision]);
  const run = async (work: (signal: AbortSignal) => Promise<T>) => {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError(''); if (!restore) setFinding(undefined);
    try {const value = await work(controller.signal); if (!controller.signal.aborted) setFinding(value);}
    catch (e) {if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'AI review unavailable.');}
    finally {if (request.current === controller) {request.current = undefined; setBusy(false);}}
  };
  return {finding, error, busy, run};
}
function ResearchStamp({finding}: {finding: {asOf: string; model: string; createdAt: number; cost: number | null}}) {
  return <p class="muted">Daily candles through {finding.asOf} · {finding.model} · {new Date(finding.createdAt).toLocaleString()}
    {finding.cost !== null && ` · $${finding.cost.toFixed(4)}`}. Unchanged inputs reuse saved analysis. Verify levels against the chart; this is not a live-price assessment.</p>;
}
const assessments = {constructive: 'Constructive', caution: 'Caution', weakening: 'Weakening', insufficient_data: 'Insufficient evidence'};

export function PositionAnalysis({session, symbol, close}: {session: Session; symbol: string; close: () => void}) {
  const portfolio = useFeature(session.portfolio), settings = useFeature(session.ai);
  const {setNotice, openPortfolio} = useTradingWorkspace();
  const [ticket, setTicket] = useState<{position: Position; action: PositionAction; asOf: string}>();
  const position = portfolio.positions.find(p => p.symbol === symbol);
  let terms: HeldPosition | undefined, termsError = '';
  try {if (position) terms = heldPosition(position, portfolio.orders); else termsError = 'This position is no longer open.';}
  catch (e) {termsError = e instanceof Error ? e.message : 'Position unavailable.';}
  const review = useReview<PositionFinding>(symbol, settings.revision, () => session.positionReviews.saved(symbol)), result = review.finding, o = result?.opinion;
  const levels = useMemo(() => result ? positionChartLevels(result) : [], [result]);
  const enabled = settings.configured && settings.opinionsEnabled && !settings.saving;
  const changed = !!result && (JSON.stringify(terms) !== JSON.stringify(result.position) || result.model !== settings.model);
  const reviewOrders = () => {setTicket(undefined); openPortfolio('orders', symbol);};
  const back = () => setTicket(undefined);
  return <section id="position-analysis" class="panel ai-position-panel" aria-label={`${symbol} AI position analysis`}>
    <header><div class="ai-position-title"><h2>AI position analysis · {symbol}</h2>{o && <span class={`ai-assessment ${o.assessment}`}>{assessments[o.assessment]}</span>}</div>
      <div class="ai-position-controls"><button class={result ? '' : 'primary'} disabled={!enabled || !terms || review.busy} onClick={() => {setTicket(undefined); if (terms) void review.run(signal => session.positionReviews.review(terms!, signal));}}>
        {review.busy ? 'Analysing position…' : result ? 'Refresh analysis' : 'Analyse position'}</button>
        <button type="button" onClick={close}>Hide analysis</button></div></header>
    <div class="ai-position-meta">
      {terms && <span>{terms.side.toUpperCase()} · {number(terms.quantity)} shares · Average entry {chartPrice(symbol, terms.averageEntry)} · {terms.stops.length} known stop {terms.stops.length === 1 ? 'order' : 'orders'}</span>}
      {result && <span title={`Saved ${new Date(result.createdAt).toLocaleString()}`}>Daily candles through {result.asOf}</span>}
    </div>
    {!result && <p>Get a plan from completed daily candles. Sends this holding’s terms and chart to OpenRouter; uses credits. Completed reviews are saved encrypted on this device.</p>}
    {!enabled && <p>Enable AI trade opinions in <a href="#settings">Settings</a>.</p>}
    {termsError && <p role="status">{termsError}</p>}
    {review.error && <p role="alert">{review.error}</p>}
    {changed && <p class="ai-position-stale" role="status">Holding, stops or model changed since this saved review. Refresh analysis before using its suggestions.</p>}
    {result && o && <><p class="ai-position-summary">{o.summary}</p><div class="ai-position-layout">
      {result.bars ? <ResearchChart key={result.fingerprint} symbol={symbol} bars={result.bars} levels={levels} asOf={result.asOf}/>
        : <p class="research-chart">This older saved review has no candle snapshot. Refresh analysis to add its chart and risk numbers.</p>}
      <PositionMetrics finding={result}/>
      <section class="ai-position-actions" aria-label={`${symbol} suggested actions`}>
        <h3>Suggested actions</h3>
        {ticket && ticket.action.type !== 'hold' ? <div key={ticket.action.type}>
        {ticket.action.type === 'set_stop'
          ? <PositionStop inline session={session} position={ticket.position} recommendation={{price: ticket.action.price, reason: ticket.action.reason, asOf: ticket.asOf}} close={back} notice={setNotice} reviewOrders={reviewOrders}/>
          : <PositionExit inline session={session} position={ticket.position} recommendation={{quantity: exitSize(Math.abs(ticket.position.qty), ticket.action.fraction), price: ticket.action.price, reason: ticket.action.reason, asOf: ticket.asOf}} close={back} notice={setNotice} reviewOrders={reviewOrders}/>}
        </div> : o.actions && position ? <div class="ai-position-action-list">{o.actions.map(action => {
          const qty = action.fraction === null ? null : exitSize(result.position.quantity, action.fraction);
          const title = action.type === 'set_stop' ? `Set stop at ${chartPrice(symbol, action.price)}`
            : action.type === 'take_profit' ? `Take profit on ${number(action.fraction * 100)}% at ${chartPrice(symbol, action.price)}`
            : action.type === 'reduce' ? `Reduce position by ${number(action.fraction * 100)}%` : 'Hold position';
          return <article key={action.type}>
            <div class="ai-position-action-heading"><strong>{title}</strong>
            {action.type !== 'hold' && <button type="button" disabled={qty === 0 || changed || review.busy} onClick={() => setTicket({position: {...position}, action, asOf: result.asOf})}>
              {action.type === 'set_stop' ? 'Review stop' : action.type === 'take_profit' ? 'Review take profit' : 'Review reduction'}</button>}</div>
            {qty !== null && <small>{qty > 0 ? `${number(qty)} shares${qty === result.position.quantity ? ' · Full holding' : ' · Rounded down to whole shares'}` : 'Too small for a partial exit in whole shares.'}</small>}
            <details><summary>Reason</summary><p>{action.reason}</p></details>
          </article>;
        })}</div> : <p>No order actions for this saved review.</p>}
      </section>
      <div class="ai-position-details">
      <details class="ai-position-evidence"><summary>Supporting analysis and saved review details</summary>
      <dl>{([['Trend', o.trend], ['Protection', o.protection], ['Invalidation', o.invalidation]] as const).map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
      {!!o.strengths.length && <><strong>Strengths</strong><ul>{o.strengths.map(s => <li key={s}>{s}</li>)}</ul></>}
      {!!o.concerns.length && <><strong>Concerns</strong><ul>{o.concerns.map(s => <li key={s}>{s}</li>)}</ul></>}
      <ResearchStamp finding={result}/>
      </details>
      <details><summary>Suggested alerts · {o.alerts.length}</summary><AiAlertSuggestions key={result.fingerprint} symbol={symbol} suggestions={o.alerts}/></details>
    </div></div></>}
  </section>;
}

/** Never round a partial recommendation up into a larger/full exit. */
function exitSize(quantity: number, fraction: number): number {
  return fraction === 1 ? quantity : Math.floor(quantity * fraction);
}

export function ChartAiAlerts({session, symbol, close}: {session: Session; symbol: string; close: () => void}) {
  const settings = useFeature(session.ai), review = useReview<AiFinding>(symbol, settings.revision), result = review.finding;
  const enabled = settings.configured && settings.scanEnabled && !settings.saving;
  return <div class="modal-backdrop"><section class="panel ai-research-dialog" role="dialog" aria-modal="true" aria-label={`${symbol} AI alerts`}
    onKeyDown={e => {if (e.key === 'Escape') close();}}>
    <header><h2>AI alert levels · {symbol}</h2><button autoFocus type="button" onClick={close}>Close</button></header>
    <p>Use the daily chart scan to identify support, resistance and other useful alert levels. Sends public daily candles and a chart to OpenRouter. Uses credits; reuses matching Explore scan results.</p>
    {!enabled && <p>Enable daily chart scanning in <a href="#settings" onClick={close}>Settings</a>.</p>}
    <button class="primary" disabled={!enabled || review.busy} onClick={() => void review.run(signal => session.aiScanner.review(symbol, signal))}>
      {review.busy ? 'Analysing daily chart…' : result ? 'Refresh suggestions' : 'Suggest alert levels'}</button>
    {review.error && <p role="alert">{review.error}</p>}
    {result && <><p>{result.idea.summary}</p><ResearchStamp finding={result}/>
      <AiAlertSuggestions key={result.fingerprint} symbol={symbol} suggestions={result.idea.alerts}/></>}
  </section></div>;
}
