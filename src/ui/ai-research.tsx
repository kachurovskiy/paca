import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Position } from '../core/types';
import type { AiFinding } from '../research/types';
import type { PositionAction } from '../research/position-actions';
import { heldPosition, type HeldPosition, type PositionReview } from '../research/position-types';
import { ResearchChart } from './research-chart';
import { positionChartLevels } from './position-chart-levels';
import { AiAlertSuggestions } from './ai-alert-suggestions';
import { PositionStop } from './position-stop';
import { PositionExit } from './position-exit';
import { useTradingWorkspace } from './trading-workspace';
import { chartPrice, number, useFeature } from './hooks';
import './ai-research.css';

function useReview<T>(key: string, revision: number) {
  const [finding, setFinding] = useState<T>(), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const request = useRef<AbortController>();
  useLayoutEffect(() => {
    request.current?.abort(); request.current = undefined; setFinding(undefined); setError(''); setBusy(false);
    return () => {request.current?.abort();};
  }, [key, revision]);
  const run = async (work: (signal: AbortSignal) => Promise<T>) => {
    if (request.current) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError(''); setFinding(undefined);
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
  const review = useReview<PositionReview>(JSON.stringify(terms), settings.revision), result = review.finding, o = result?.opinion;
  const levels = useMemo(() => result ? positionChartLevels(result) : [], [result]);
  const enabled = settings.configured && settings.opinionsEnabled && !settings.saving;
  const reviewOrders = () => {close(); openPortfolio('orders', symbol);};
  if (ticket && ticket.action.type !== 'hold') {
    const {action, position: captured, asOf} = ticket, back = () => setTicket(undefined);
    return action.type === 'set_stop'
      ? <PositionStop session={session} position={captured} recommendation={{price: action.price, reason: action.reason, asOf}} close={back} notice={setNotice} reviewOrders={reviewOrders}/>
      : <PositionExit session={session} position={captured} recommendation={{quantity: exitSize(Math.abs(captured.qty), action.fraction), price: action.price, reason: action.reason, asOf}} close={back} notice={setNotice} reviewOrders={reviewOrders}/>;
  }
  return <div class="modal-backdrop"><section class={`panel ai-research-dialog${result ? ' ai-position-dialog' : ''}`} role="dialog" aria-modal="true" aria-label={`${symbol} AI position analysis`}
    onKeyDown={e => {if (e.key === 'Escape') close();}}>
    <header><h2>AI position analysis · {symbol}</h2><button autoFocus type="button" onClick={close}>Close</button></header>
    {terms && <p>{terms.side.toUpperCase()} · {number(terms.quantity)} shares · Average entry {chartPrice(symbol, terms.averageEntry)} · {terms.stops.length} known stop {terms.stops.length === 1 ? 'order' : 'orders'}</p>}
    <p>Analyse the holding’s trend, risks, protection, possible actions and alert levels using completed daily candles. Sends this position’s side, size, entry and known stop terms to your OpenRouter model. Uses credits.</p>
    {!enabled && <p>Enable AI trade opinions in <a href="#settings" onClick={close}>Settings</a>.</p>}
    {termsError && <p role="status">{termsError}</p>}
    <button class="primary" disabled={!enabled || !terms || review.busy} onClick={() => {if (terms) void review.run(signal => session.positionReviews.review(terms!, signal));}}>
      {review.busy ? 'Analysing position…' : result ? 'Refresh analysis' : 'Analyse position'}</button>
    {review.error && <p role="alert">{review.error}</p>}
    {result && o && <div class="ai-position-layout">
      <ResearchChart key={result.fingerprint} symbol={symbol} bars={result.bars} levels={levels} asOf={result.asOf}/>
      <div class="ai-position-result">
      <h3>{assessments[o.assessment]}</h3><p>{o.summary}</p>
      {o.actions && position && <section class="ai-position-actions" aria-label={`${symbol} suggested actions`}>
        <h3>Suggested actions</h3>
        <p class="muted">Review opens an editable ticket. Orders are sent only when you submit it.</p>
        {o.actions.map(action => {
          const qty = action.fraction === null ? null : exitSize(Math.abs(position.qty), action.fraction);
          const title = action.type === 'set_stop' ? `Set stop at ${chartPrice(symbol, action.price)}`
            : action.type === 'take_profit' ? `Take profit on ${number(action.fraction * 100)}% at ${chartPrice(symbol, action.price)}`
            : action.type === 'reduce' ? `Reduce position by ${number(action.fraction * 100)}%` : 'Hold position';
          return <article key={action.type}><strong>{title}</strong><p>{action.reason}</p>
            {qty !== null && <small>{qty > 0 ? `${number(qty)} shares${qty === Math.abs(position.qty) ? ' · Full holding' : ' · Rounded down to whole shares'}` : 'Too small for a partial exit in whole shares.'}</small>}
            {action.type !== 'hold' && <button type="button" disabled={qty === 0} onClick={() => setTicket({position: {...position}, action, asOf: result.asOf})}>
              {action.type === 'set_stop' ? 'Review stop' : action.type === 'take_profit' ? 'Review take profit' : 'Review reduction'}</button>}
          </article>;
        })}
      </section>}
      <dl>{([['Trend', o.trend], ['Protection', o.protection], ['Invalidation', o.invalidation]] as const).map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
      {!!o.strengths.length && <><strong>Strengths</strong><ul>{o.strengths.map(s => <li key={s}>{s}</li>)}</ul></>}
      {!!o.concerns.length && <><strong>Concerns</strong><ul>{o.concerns.map(s => <li key={s}>{s}</li>)}</ul></>}
      <ResearchStamp finding={result}/>
      <AiAlertSuggestions key={result.fingerprint} symbol={symbol} suggestions={o.alerts}/>
    </div></div>}
  </section></div>;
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
