import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { TradeOpinions } from '../research/opinions';
import type { OpinionFinding, PendingTrade } from '../research/opinion-types';
import { chartPrice, useFeature } from './hooks';
import './trade-opinion.css';

const verdicts = {supports: 'Supports the setup', caution: 'Caution', opposes: 'Concerns outweigh strengths', insufficient_data: 'Insufficient evidence'};
export function OpinionDetails({finding}: {finding: OpinionFinding}) {
  const {opinion: o, trade: t} = finding;
  return <details class="trade-opinion"><summary>AI · {verdicts[o.verdict]}</summary>
    <p>{o.summary}</p>
    <p class="muted">Reviewed {t.side} {t.quantity} {t.symbol} · {t.type.replaceAll('_', ' ')} · {t.purpose}
      {t.limitPrice !== null && ` · limit ${chartPrice(t.symbol, t.limitPrice)}`}{t.stopPrice !== null && ` · stop ${chartPrice(t.symbol, t.stopPrice)}`}
      {t.attachedStop !== null && ` · attached stop ${chartPrice(t.symbol, t.attachedStop)}`} · {t.timeInForce.toUpperCase()}{t.extendedHours ? ' · Extended hours' : ' · Regular hours'}</p>
    <dl>{([['Entry / exit', o.entry], ['Protection', o.protection], ['Timing', o.timing], ['Invalidation', o.invalidation]] as const).map(([label, text]) => <div key={label}><dt>{label}</dt><dd>{text}</dd></div>)}</dl>
    {!!o.strengths.length && <><strong>Strengths</strong><ul>{o.strengths.map(s => <li key={s}>{s}</li>)}</ul></>}
    {!!o.concerns.length && <><strong>Concerns</strong><ul>{o.concerns.map(s => <li key={s}>{s}</li>)}</ul></>}
    <p class="muted">Daily candles through {finding.asOf} · {finding.model} · Reviewed {new Date(finding.createdAt).toLocaleString()}
      {finding.cost !== null && ` · $${finding.cost.toFixed(4)}`}. Chart opinion only; no live quote or execution check. Verify quoted levels and dates against the chart.</p>
  </details>;
}
export function OrderOpinionsStatus({service}: {service: TradeOpinions}) {
  const state = useFeature(service), settings = useFeature(service.integration);
  if (!settings.configured || !settings.opinionsEnabled) return <a href="#settings">AI settings</a>;
  return <div class="opinion-status">{state.error ? <><span role="alert">AI opinions paused: {state.error}</span> <button disabled={state.running} onClick={() => service.retry()}>Retry opinions</button></>
    : <span>{state.running ? 'Reviewing pending orders…' : 'AI trade opinions enabled'}</span>} <a href="#settings">AI settings</a></div>;
}
export function OrderOpinion({service, id}: {service: TradeOpinions; id: string}) {
  const state = useFeature(service), settings = useFeature(service.integration), row = state.rows[id];
  if (!settings.configured || !settings.opinionsEnabled || !row) return null;
  return <tr class="order-opinion-row" data-order-review={id}><td colSpan={8}>{row.finding && <OpinionDetails finding={row.finding}/>}
    {row.state !== 'done' && <small>{row.error || (row.state === 'loading' ? 'Reviewing…' : state.error ? 'Reviews paused' : 'Review queued')}</small>}</td></tr>;
}
export function TicketOpinion({service, inputKey, trade, side, disabled}: {
  service: TradeOpinions; inputKey: string; trade: (side: 'buy' | 'sell') => PendingTrade; side?: 'buy' | 'sell'; disabled: boolean;
}) {
  const settings = useFeature(service.integration), [finding, setFinding] = useState<OpinionFinding>(), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const request = useRef<AbortController>();
  useLayoutEffect(() => {
    request.current?.abort(); request.current = undefined; setFinding(undefined); setError(''); setBusy(false);
    return () => {request.current?.abort();};
  }, [inputKey, settings.revision, service]);
  if (!settings.configured || !settings.opinionsEnabled) return null;
  const review = async (direction: 'buy' | 'sell') => {
    if (busy) return;
    const controller = new AbortController(); request.current = controller; setBusy(true); setError(''); setFinding(undefined);
    try {const value = await service.review(trade(direction), controller.signal); if (!controller.signal.aborted) setFinding(value);}
    catch (e) {if (!controller.signal.aborted) setError(e instanceof Error ? e.message : 'AI review unavailable.');}
    finally {if (request.current === controller) {request.current = undefined; setBusy(false);}}
  };
  return <section class="ticket-opinion" aria-label="AI ticket opinion"><div class="opinion-actions">
    {side !== 'sell' && <button type="button" disabled={disabled || busy || settings.saving} onClick={() => void review('buy')}>Review long ticket</button>}
    {side !== 'buy' && <button type="button" disabled={disabled || busy || settings.saving} onClick={() => void review('sell')}>Review short ticket</button>}
    </div><small class="trade-help">Daily-chart opinion · uses OpenRouter credits. Enter a limit price to review a limit ticket.</small>
    {busy && <p role="status">Reviewing ticket…</p>}{error && <p role="alert">{error}</p>}
    {finding && <OpinionDetails finding={finding}/>}
  </section>;
}
