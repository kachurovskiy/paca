import { useRef, useState } from 'preact/hooks';
import type { AlertSuggestion } from '../research/alert-suggestions';
import type { PriceAlert } from '../charting/workspace';
import { chartPrice } from './hooks';
import { useTradingWorkspace } from './trading-workspace';
import './ai-research.css';

/** Suggestions never create alerts until the user reviews and submits the editable form. */
export function AiAlertSuggestions({symbol, suggestions}: {symbol: string; suggestions?: AlertSuggestion[]}) {
  const {workspace, setWorkspace, saveWorkspace, setNotice} = useTradingWorkspace();
  const [editing, setEditing] = useState<number>(), [price, setPrice] = useState(''), [direction, setDirection] = useState<PriceAlert['direction']>('crossing');
  const [saving, setSaving] = useState(false), [error, setError] = useState(''), sending = useRef(false);
  const duplicate = (price: number, direction: PriceAlert['direction']) => workspace.alerts.some(a =>
    a.kind !== 'trendline' && !a.triggeredAt && a.symbol === symbol && a.price === price && a.direction === direction);
  const save = async () => {
    const value = Number(price);
    if (sending.current || !Number.isFinite(value) || value <= 0 || !error && duplicate(value, direction)) return;
    const retry = !!error;
    sending.current = true; setSaving(true); setError('');
    try {
      if (!retry) setWorkspace(w => w.alerts.some(a => a.kind !== 'trendline' && !a.triggeredAt && a.symbol === symbol && a.price === value && a.direction === direction)
        ? w : {...w, alerts: [...w.alerts, {id: crypto.randomUUID(), symbol, price: value, direction, createdAt: new Date().toISOString()}]});
      await saveWorkspace();
      setEditing(undefined); setNotice(`${symbol} alert created. Manage it in Portfolio → Alerts.`);
    } catch (e) {setError(e instanceof Error ? e.message : 'Alert could not be saved.');}
    finally {sending.current = false; setSaving(false);}
  };
  return <section class="ai-alert-suggestions" aria-label={`${symbol} AI alert suggestions`}>
    <h3>Suggested alerts</h3>
    {suggestions === undefined ? <p>This saved scan predates alert suggestions. Run the scan again to include them.</p>
      : !suggestions.length ? <p>No clear alert levels identified.</p> : <>
        <p class="muted">Live price crossings, not confirmed daily closes. Alerts notify you while the app is open; they do not place orders or act as stops.</p>
        {suggestions.map((s, i) => <article key={i}>
          <div class="ai-alert-heading"><strong>{s.label} · {chartPrice(symbol, s.price)}</strong><span>Crossing{s.direction === 'crossing' ? '' : ` ${s.direction}`}</span></div>
          <p>{s.reason}</p>
          {editing === i ? <form onSubmit={e => {e.preventDefault(); void save();}}>
            <label>Alert price<input autoFocus disabled={saving || !!error} type="number" step="any" min="0.0001" required value={price} onInput={e => setPrice(e.currentTarget.value)}/></label>
            <label>Condition<select disabled={saving || !!error} value={direction} onChange={e => setDirection(e.currentTarget.value as PriceAlert['direction'])}>
              <option value="crossing">Crossing</option><option value="up">Crossing up</option><option value="down">Crossing down</option>
            </select></label>
            <div class="dialog-actions"><button class="primary" disabled={saving || !error && duplicate(Number(price), direction)}>{saving ? 'Saving…' : error ? 'Retry save' : 'Create alert'}</button>
              <button type="button" disabled={saving} onClick={() => setEditing(undefined)}>Cancel</button></div>
            {error ? <p role="alert">{error}</p> : !saving && duplicate(Number(price), direction) && <small>An active alert already watches this price and direction.</small>}
          </form> : <button type="button" disabled={saving || duplicate(s.price, s.direction)} onClick={() => {setEditing(i); setError(''); setPrice(String(s.price)); setDirection(s.direction);}}>
            {duplicate(s.price, s.direction) ? 'Alert active' : 'Review alert'}
          </button>}
        </article>)}
      </>}
  </section>;
}
