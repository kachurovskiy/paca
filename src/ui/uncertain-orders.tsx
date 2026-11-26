import { useRef, useState } from 'preact/hooks';
import type { Trading } from '../trading/executor';
import { unresolved } from '../trading/records';
import { number, useFeature } from './hooks';

export function UncertainOrders({ trading }: { trading: Trading }) {
  const model = useFeature(trading);
  const pending = model.manual.filter(unresolved);
  const [review, setReview] = useState<string | null>(null), [clientId, setClientId] = useState('');
  const [confirmed, setConfirmed] = useState(false), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const sending = useRef(false);
  const command = model.manual.find(command => command.id === review);
  const request = command?.action.kind === 'submit' ? command.action.request : null;
  const submit = async () => {
    if (!command || sending.current) return;
    sending.current = true; setBusy(true); setError('');
    try { await trading.reviewAbsentSubmission(command.id, clientId, confirmed); setReview(null); }
    catch (error) { setError(error instanceof Error ? error.message : 'Order review failed.'); }
    finally { sending.current = false; setBusy(false); }
  };
  return <>
    {!!pending.length && <section class="uncertain-orders" aria-label="Uncertain orders">
      <p role="alert">Uncertain orders block new entries and trades in the affected symbols. You can still close confirmed positions in other symbols.</p>
      {pending.map(command => <div key={command.id}>
        <strong>{command.action.kind === 'submit' ? `${command.action.request.symbol}: ${command.action.request.side} ${number(command.action.request.qty)}` : `${command.action.symbol}: cancellation awaiting confirmation`}</strong>
        <span> · {new Date(command.createdAt).toLocaleString()}</span>
        {command.action.kind === 'submit' && !command.order && !command.brokerOrderId && <button onClick={() => {
          setReview(command.id); setClientId(''); setConfirmed(false); setError('');
        }}>Review missing order</button>}
      </div>)}
    </section>}
    {command && request && <div class="modal-backdrop"><form class="panel connect-dialog order-review" role="dialog" aria-modal="true" aria-label="Review missing order"
      onSubmit={event => { event.preventDefault(); void submit(); }}>
      <h2>Review missing {request.symbol} order</h2>
      <p>{request.side.toUpperCase()} {number(request.qty)} {request.symbol} · {request.type} · {new Date(command.createdAt).toLocaleString()}</p>
      <p>First confirm with Alpaca that this order was never accepted, using the client order ID below. An empty order list or a missing lookup alone is not proof. Wait at least one minute after submission.</p>
      <p class="order-reference">Client order ID: <code>{request.clientOrderId}</code></p>
      <p>Completing this review releases the trading block and reservation for this submission. Its history is retained, it is never resent, and Paca continues checking for a late broker order.</p>
      <label class="checkbox"><input type="checkbox" checked={confirmed} disabled={busy} onChange={event => setConfirmed(event.currentTarget.checked)} />I confirmed with Alpaca that this order was never accepted.</label>
      <label>Enter client order ID<input autoFocus autoComplete="off" spellcheck={false} value={clientId} disabled={busy} onInput={event => setClientId(event.currentTarget.value)} /></label>
      {error && <p role="alert">{error}</p>}
      <div class="dialog-actions"><button class="primary" disabled={busy || !confirmed || clientId !== request.clientOrderId}>{busy ? 'Checking Alpaca…' : 'Confirm absence and release block'}</button>
        <button type="button" disabled={busy} onClick={() => setReview(null)}>Cancel</button></div>
    </form></div>}
  </>;
}
