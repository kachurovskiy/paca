import { useEffect, useMemo, useState } from 'preact/hooks';
import type { AiActivity } from '../research/activity';
import { AI_ACTIONS, type AiAction, type AiActivityStatus } from '../research/activity-types';
import { download, useFeature } from './hooks';
import { EmptyRow, TablePanel } from './controls';
import './ai-activity.css';

const cost = (value: number | null) => value === null ? 'Unknown' : value > 0 && value < .0001 ? '<$0.0001' : `$${value.toFixed(4)}`;
const tokens = (value: number | null) => value === null ? '—' : value.toLocaleString('en-US');
const statuses: Record<AiActivityStatus, string> = {running: 'Running', succeeded: 'Completed', failed: 'Failed', cancelled: 'Cancelled', interrupted: 'Interrupted'};
export function AiActivityView({activity}: {activity: AiActivity}) {
  const state = useFeature(activity), [action, setAction] = useState<AiAction | ''>(''), [status, setStatus] = useState<AiActivityStatus | ''>(''), [query, setQuery] = useState(''), [page, setPage] = useState(0);
  const [today, setToday] = useState(() => new Date().toDateString());
  useEffect(() => {const timer = setInterval(() => setToday(new Date().toDateString()), 60_000); return () => clearInterval(timer);}, []);
  const filtered = useMemo(() => state.entries.filter(e => (!action || e.action === action) && (!status || e.status === status)
    && (!query.trim() || e.symbol.includes(query.trim().toUpperCase()))), [state.entries, action, status, query]);
  const total = filtered.reduce((sum, e) => sum + (e.cost ?? 0), 0), unknown = filtered.filter(e => e.cost === null).length;
  const todayCost = filtered.filter(e => new Date(e.startedAt).toDateString() === today).reduce((sum, e) => sum + (e.cost ?? 0), 0);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(filtered.length / 25) - 1)), entries = filtered.slice(currentPage * 25, (currentPage + 1) * 25);
  return <section class="ai-activity" aria-label="AI activity" aria-busy={state.loading}>
    <div class="page-heading"><div><h2>AI activity</h2><p>Analyses and reported OpenRouter costs for this account.</p></div>
      <button disabled={state.loading || !filtered.length} title="Downloads the filtered log as unencrypted JSON" onClick={() => download('paca-ai-activity.json', JSON.stringify({version: 1, entries: filtered}, null, 2))}>Export AI log</button></div>
    {state.error && <p role="alert">{state.error} <button onClick={() => void activity.retry()}>Retry saving log</button></p>}
    {state.historyWarning && <p role="alert">{state.historyWarning}</p>}
    <div class="activity-controls"><label>AI action<select aria-label="AI action" value={action} onChange={e => {setAction(e.currentTarget.value as AiAction | ''); setPage(0);}}><option value="">All actions</option>
      {Object.entries(AI_ACTIONS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>AI request status<select aria-label="AI request status" value={status} onChange={e => {setStatus(e.currentTarget.value as AiActivityStatus | ''); setPage(0);}}><option value="">All statuses</option>
        {Object.entries(statuses).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
      <label>AI symbol<input value={query} placeholder="All symbols" onInput={e => {setQuery(e.currentTarget.value); setPage(0);}}/></label></div>
    <div class="activity-totals" aria-label="AI cost totals"><div><span>Reported cost · filtered</span><strong>{cost(total)}</strong></div>
      <div><span>Reported today · local time</span><strong>{cost(todayCost)}</strong></div><div><span>Unknown cost</span><strong>{unknown} of {filtered.length} requests</strong></div></div>
    <TablePanel title="AI request log" tools={<div class="toolbar"><small>{filtered.length} requests</small><button disabled={!currentPage} onClick={() => setPage(currentPage - 1)}>Newer</button>
      <button disabled={(currentPage + 1) * 25 >= filtered.length} onClick={() => setPage(currentPage + 1)}>Older</button></div>}>
      <table><thead><tr><th>Time</th><th>Action</th><th>Symbol</th><th>Model</th><th>Status</th><th>Input / output tokens</th><th>Cost · USD</th></tr></thead><tbody>
        {entries.map(e => <tr key={e.id}><td><time dateTime={new Date(e.startedAt).toISOString()}>{new Date(e.startedAt).toLocaleString()}</time></td>
          <td><details><summary>{AI_ACTIONS[e.action]}</summary><p>{e.detail}</p>{e.summary && <p>{e.summary}</p>}
            {e.finishedAt !== null && e.source === 'request' && <p>Duration: {((e.finishedAt - e.startedAt) / 1000).toFixed(1)} seconds</p>}
            {e.generationId && <p>Provider request: {e.generationId}</p>}</details>{e.source === 'saved' && <small class="cell-detail">From saved analysis</small>}</td>
          <td>{e.symbol}</td><td class="activity-model">{e.model}</td><td>{statuses[e.status]}</td><td>{tokens(e.inputTokens)} / {tokens(e.outputTokens)}</td><td>{cost(e.cost)}</td></tr>)}
        {!entries.length && <EmptyRow columns={7}>{state.loading ? 'Loading AI activity…' : state.entries.length ? 'No requests match these filters.' : 'No AI activity recorded yet.'}</EmptyRow>}
      </tbody></table>
    </TablePanel>
    <p class="activity-note">Costs come from provider responses, including failed analyses when usage was returned. Unknown costs are excluded from totals; cancelled or interrupted requests may still be charged.
      Reusing a cached result adds no request or cost. Older saved analyses are included once where available, so this log may not contain your entire billing history.
      The log is encrypted in this browser; exports are unencrypted.</p>
  </section>;
}
