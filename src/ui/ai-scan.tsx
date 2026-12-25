import { useState } from 'preact/hooks';
import type { AiScanner } from '../research/scanner';
import { rewardRisk } from '../research/types';
import { useFeature } from './hooks';
import { AiAlertSuggestions } from './ai-alert-suggestions';
import './ai-scan.css';

const usd = (value: number) => value.toLocaleString('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 4});
export function AiScanPanel({scanner, openChart}: {scanner: AiScanner; openChart: (symbol: string) => void}) {
  const state = useFeature(scanner), settings = useFeature(scanner.integration), [onlySetups, setOnlySetups] = useState(false);
  const running = state.phase === 'running';
  const done = state.rows.filter(r => r.state === 'done').length;
  const ideas = state.rows.filter(r => r.finding && r.finding.idea.direction !== 'none').length;
  const setupCount = `${ideas} potential ${ideas === 1 ? 'setup' : 'setups'}`;
  return <details class="ai-scan" aria-label="AI daily chart scanner">
    <summary>AI daily chart scan <span>{running ? `${done} / ${state.rows.length || '…'} reviewed` : state.rows.length ? `${setupCount} · ${done} reviewed` : 'Optional · OpenRouter'}</span></summary>
    <p>Review the top stocks in Explore’s previous trading day USD-volume ranking using up to 120 completed daily candles. Each uncached stock sends a chart image and OHLCV data to your chosen OpenRouter model. Account data is excluded.</p>
    <p><a href="#settings">AI settings</a> · Manage the key, model and optional features.</p>
    <div class="ai-controls">
      {running ? <button onClick={() => scanner.stop()}>Stop AI scan</button> : <button class="primary" disabled={!settings.configured || !settings.scanEnabled || state.loading || settings.saving} onClick={() => void scanner.start()}>Scan daily charts</button>}
      <span>{!settings.configured ? 'Add a key and model in Settings.' : !settings.scanEnabled ? 'Daily scanning is disabled in Settings.' : `Top ${settings.count} · ${settings.model}`}</span>
      <label class="checkbox"><input type="checkbox" checked={onlySetups} onChange={e => setOnlySetups(e.currentTarget.checked)}/>Potential setups only</label>
    </div>
    <p class="muted">Scans use OpenRouter credits. Unchanged candles and the same model reuse saved results. One request at a time; no automatic scans or retries. Stopping cannot undo provider charges already incurred. AI findings need your review and never place orders. Verify quoted levels and dates against the chart.</p>
    {state.error && <p class="notice" role="alert">{state.error}</p>}
    <p role="status">{state.loading ? 'Loading saved AI results…' : `${state.phase === 'running' ? 'Scanning' : state.phase === 'done' ? 'Scan complete' : state.phase === 'stopped' ? 'Stopped / saved results' : state.phase === 'error' ? 'Scan paused' : 'Ready'} · ${done} reviewed · ${setupCount}`}
      {state.volumeDate && ` · Volume ranking: ${state.volumeDate}`}</p>
    <div class="ai-results">{state.rows.filter(row => !onlySetups || row.finding && row.finding.idea.direction !== 'none').map(row => {
      const finding = row.finding, idea = finding?.idea, ratio = idea ? rewardRisk(idea) : null;
      return <article class="ai-result" key={row.symbol} aria-label={`${row.symbol} AI review`}>
        <header><button class="explorer-symbol" onClick={() => openChart(row.symbol)}>#{row.rank} {row.symbol}</button><strong>{idea ? idea.direction === 'none' ? 'No setup' : `${idea.direction === 'long' ? 'Long' : 'Short'} candidate` : row.state === 'loading' ? 'Reviewing…' : row.state === 'error' ? 'Unavailable' : 'Waiting'}</strong></header>
        {row.error && <p class="notice">{row.error}</p>}
        {finding && idea && <>
          <small>Daily candles through {finding.asOf} · {row.reused ? 'Saved result' : 'New result'}<br/>{finding.model} · {new Date(finding.createdAt).toLocaleString()}{finding.cost !== null ? ` · Reported cost ${usd(finding.cost)}` : ''}</small>
          <h3>{idea.pattern.length <= 100 ? idea.pattern : 'Chart pattern'}</h3>
          {idea.pattern.length > 100 && <p>{idea.pattern}</p>}<p>{idea.summary}</p>
          {ratio !== null && <p class="ai-levels">Entry {usd(idea.entry!)} · Stop {usd(idea.stop!)} · Target {usd(idea.target!)}<br/><strong>{ratio.toFixed(2)}:1 reward/risk</strong></p>}
          <p><b>Trigger:</b> {idea.trigger}</p><p><b>Invalidation:</b> {idea.invalidation}</p>
          <AiAlertSuggestions key={finding.fingerprint} symbol={row.symbol} suggestions={idea.alerts}/>
        </>}
        <button onClick={() => openChart(row.symbol)} aria-label={`Review ${row.symbol} daily chart`}>Review daily chart</button>
      </article>;
    })}</div>
  </details>;
}
