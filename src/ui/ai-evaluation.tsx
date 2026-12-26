import { useMemo, useState } from 'preact/hooks';
import type { TradeEvaluation } from '../research/evaluation';
import { evaluationReport, type EvaluationSummary } from '../research/evaluation-report';
import { EVALUATION_RULES, evaluationCohort, type EvaluationHorizon } from '../research/evaluation-types';
import { download, useFeature } from './hooks';
import { EmptyRow, TablePanel } from './controls';
import './ai-evaluation.css';

const percent = (value: number | null | undefined) => value == null ? '—' : `${(value * 100).toFixed(2)}%`;
function SummaryTable({rows}: {rows: EvaluationSummary[]}) {
  return <table><thead><tr><th>Group</th><th>Count</th><th>Acceptance</th><th>Mean net return</th><th>Versus SPY</th><th>Win rate</th><th>Mean adverse move</th></tr></thead>
    <tbody>{rows.map(row => <tr key={row.label}><td>{row.label}</td><td>{row.count}</td><td>{percent(row.acceptance)}</td><td>{percent(row.mean)}</td>
      <td>{percent(row.excess)}</td><td>{percent(row.winRate)}</td><td>{percent(row.adverse)}</td></tr>)}</tbody></table>;
}
export function AiEvaluation({service}: {service: TradeEvaluation}) {
  const state = useFeature(service), [chosen, setChosen] = useState(''), [horizon, setHorizon] = useState<EvaluationHorizon>(5), [page, setPage] = useState(0);
  const cohorts = useMemo(() => [...new Map(state.records.map(r => [evaluationCohort(r), `${r.model} · ${r.promptVersion} · rules ${r.rulesVersion}`])).entries()].reverse(), [state.records]);
  const cohort = cohorts.some(([key]) => key === chosen) ? chosen : cohorts[0]?.[0];
  const records = useMemo(() => state.records.filter(r => evaluationCohort(r) === cohort), [state.records, cohort]);
  const report = useMemo(() => evaluationReport(records, horizon), [records, horizon]);
  const currentPage = Math.min(page, Math.max(0, Math.ceil(records.length / 25) - 1));
  const visible = [...records].reverse().slice(currentPage * 25, (currentPage + 1) * 25);
  const unique = new Set(report.unique.map(r => r.id));
  return <section class="ai-evaluation" aria-label="AI trade evaluation" aria-busy={state.loading || state.running}>
    <div class="page-heading"><div><h2>AI trade evaluation</h2><p>Forward outcomes of new-entry reviews, independent of whether you placed the trade.</p></div>
      <div class="toolbar">{state.running ? <button type="button" onClick={() => service.stop()}>Stop refresh</button>
        : <button type="button" disabled={state.loading} onClick={() => void service.refresh()}>Refresh outcomes</button>}
        <button disabled={state.loading || !state.records.length} title="Downloads unencrypted review inputs and outcomes for this account"
          onClick={() => download('paca-ai-evaluation.json', JSON.stringify({version: 1, rules: EVALUATION_RULES, records: state.records}, null, 2))}>Export evaluation</button></div>
    </div>
    {state.error && <p role="alert">{state.error}</p>}
    {state.running && <p role="status">Refreshing daily prices {state.progress}…</p>}
    {!state.records.length ? <div class="panel evaluation-empty">{state.loading ? 'Loading evaluation journal…' : <>
      <strong>No new-entry reviews recorded yet.</strong><p>Review a long or short entry ticket, or let AI review a working entry order. Fresh reviews are recorded automatically.
        Previously cached reviews cannot be backfilled because their original candle snapshots were not saved.</p></>}</div> : <>
      <div class="evaluation-controls"><label>Model / prompt cohort<select value={cohort} onChange={e => {setChosen(e.currentTarget.value); setPage(0);}}>
        {cohorts.map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></label>
        <label>Evaluation horizon<select value={horizon} onChange={e => setHorizon(Number(e.currentTarget.value) as EvaluationHorizon)}>
          <option value="5">5 sessions · primary</option><option value="1">1 session · exploratory</option><option value="20">20 sessions · exploratory</option></select></label></div>
      <div class="panel evaluation-summary"><h3>{report.conclusion}</h3>
        <p>AI lift over matched random: <strong>{percent(report.lift)}</strong>. 95% block-bootstrap interval: <strong>{report.interval ? `${percent(report.interval[0])} to ${percent(report.interval[1])}` : 'Not enough observations'}</strong>.</p>
        <p>{report.samples.length} scored · {report.waiting} waiting or missing prices · {report.duplicates} repeated reviews excluded · {report.incomplete} failed, cancelled or incomplete attempts.</p>
        <small>Lift uses returns relative to a same-direction SPY position. Random selection matches AI acceptance within each 28-day period and trade side.
          Intervals resample {report.blockDays}-day blocks together across symbols; they require at least 20 supported and 20 other candidates spanning {report.blockDays * 3} days. These minimums do not guarantee reliable evidence.</small>
      </div>
      <TablePanel title="Entry signal baselines"><SummaryTable rows={report.baselines}/></TablePanel>
      <details class="evaluation-details"><summary>Results by AI verdict</summary><TablePanel title="Verdict outcomes"><SummaryTable rows={report.groups}/></TablePanel></details>
      <div class="panel evaluation-summary"><h3>Order-term simulation</h3>
        <p>{report.paper.filled} filled · {report.paper.unfilled} unfilled · {report.paper.ambiguous} ambiguous · {report.paper.unsupported} unsupported.</p>
        <p>Mean net return among simulated fills: {percent(report.paper.mean)}. AI supports: {percent(report.paper.supportedMean)} ({report.paper.supportedFilled} fills).</p>
        <small>Illustrative daily-bar replay from the same future session. Day orders expire after that session; GTC entries expire at the horizon.
          Stop gaps use the daily open. Unknown same-bar sequencing is excluded. No actual executions, liquidity, partial fills or borrow availability are inferred.</small>
      </div>
      <TablePanel title="Evaluation journal" tools={<div class="toolbar"><small>{records.length} attempts</small><button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)}>Newer</button>
        <button disabled={(currentPage + 1) * 25 >= records.length} onClick={() => setPage(currentPage + 1)}>Older</button></div>}>
        <table><thead><tr><th>Review</th><th>Entry</th><th>Verdict</th><th>Net signal return</th><th>Order simulation</th><th>Status</th></tr></thead><tbody>
          {visible.map(r => {const o = r.outcomes[horizon], duplicate = r.state === 'reviewed' && !unique.has(r.id); return <tr key={r.id}>
            <td><details><summary>{new Date(r.startedAt).toLocaleString()}</summary><p>Candles through {r.asOf}. {r.bars.length} candles saved.</p>
              <p>{r.trade.quantity} shares · {r.trade.type} · {r.trade.timeInForce}{r.trade.limitPrice !== null && ` · limit $${r.trade.limitPrice}`}{r.trade.stopPrice !== null && ` · trigger $${r.trade.stopPrice}`}</p>
              {r.opinion && <p>{r.opinion.summary}</p>}{o && <p>Measured {o.entryDate} to {o.exitDate}. {o.paper.reason}</p>}</details></td>
            <td>{r.trade.side === 'buy' ? 'Long' : 'Short'} {r.trade.symbol}</td><td>{r.opinion?.verdict.replaceAll('_', ' ') ?? '—'}</td>
            <td>{duplicate ? 'Excluded' : percent(o?.netReturn)}</td><td>{o ? o.paper.state === 'filled' ? percent(o.paper.netReturn) : o.paper.state : '—'}</td>
            <td>{state.issues[r.id] ?? (duplicate ? 'Repeated opportunity' : r.state === 'reviewed' ? o ? 'Scored' : 'Waiting / refresh prices' : r.state === 'pending' ? 'Pending / interrupted' : r.state)}</td></tr>;})}
          {!visible.length && <EmptyRow columns={6}>No reviews in this cohort.</EmptyRow>}</tbody></table>
      </TablePanel>
    </>}
    <details class="evaluation-details"><summary>Evaluation rules and limitations</summary><p>The primary result is five sessions. One and twenty sessions are exploratory.
      Each model, prompt version and rule version is evaluated separately. Only the first completed review per symbol, side and candle date counts; repeats remain in the journal.</p>
      <p>Signal returns use the first daily open on an exchange date after the review was completed, and the horizon's daily close. Outcomes wait until the entire exchange date ends.
        Each candidate has equal notional weight. All returns subtract a fixed 0.20% round-trip cost allowance. Prices are split-adjusted; dividends, financing and stock-borrow costs are excluded.
        This daily-chart test does not measure intraday trading performance or portfolio returns.</p>
      <p>The momentum baseline accepts trades aligned with the previous 20-session price change. SPY adjustment controls broad market direction, not sector or factor exposures.
        Missing prices, including unavailable delisted symbols, remain unscored and may bias the available sample. Changing models or choosing a horizon after seeing results weakens the evidence.
        Use dated model IDs where available; providers can change models behind an alias.</p>
      <p>Snapshots are encrypted in this browser for this account and retained separately from the review cache. Exports contain unencrypted inputs and results.
        Refresh fetches market prices without requesting AI reviews. Late or cancelled AI responses do not count as actionable verdicts.</p></details>
  </section>;
}
