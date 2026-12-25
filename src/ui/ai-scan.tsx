import { useState } from 'preact/hooks';
import type { AiScanner } from '../research/scanner';
import { rewardRisk } from '../research/types';
import { useFeature } from './hooks';
import './ai-scan.css';

const usd = (value: number) => value.toLocaleString('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 4});
export function AiScanPanel({scanner, openChart}: {scanner: AiScanner; openChart: (symbol: string) => void}) {
  const state = useFeature(scanner), [apiKey, setKey] = useState(''), [model, setModel] = useState(state.model), [count, setCount] = useState(state.count);
  const [error, setError] = useState(''), [onlySetups, setOnlySetups] = useState(false);
  const running = state.phase === 'running', dirty = !!apiKey || model !== state.model || count !== state.count;
  const done = state.rows.filter(r => r.state === 'done').length;
  const ideas = state.rows.filter(r => r.finding && r.finding.idea.direction !== 'none').length;
  const setupCount = `${ideas} potential ${ideas === 1 ? 'setup' : 'setups'}`;
  const selectedModel = state.models.find(m => m.id === model);
  const configure = async (forget = false) => {
    setError('');
    try { await scanner.configure({apiKey, model, count}, forget); setKey(''); if (forget) {setModel(''); setCount(10);} }
    catch (e) { setError(e instanceof Error ? e.message : 'AI settings could not be saved.'); }
  };
  return <details class="ai-scan" aria-label="AI daily chart scanner">
    <summary>AI daily chart scan <span>{running ? `${done} / ${state.rows.length || '…'} reviewed` : state.rows.length ? `${setupCount} · ${done} reviewed` : 'Optional · OpenRouter'}</span></summary>
    <p>Review the top stocks in Explore’s previous trading day USD-volume ranking using up to 120 completed daily candles. Each uncached stock sends a chart image and OHLCV data to your chosen OpenRouter model. Account data is excluded.</p>
    <details class="ai-settings" open={!state.configured}>
      <summary>OpenRouter settings{state.configured ? ` · ${state.model}` : ''}</summary>
      <form class="ai-controls" onSubmit={e => {e.preventDefault(); void configure();}}>
        <label>OpenRouter API key<input type="password" autoComplete="off" spellcheck={false} aria-label="OpenRouter API key" value={apiKey} required={!state.configured}
          placeholder={state.configured ? 'Saved securely · leave blank to keep' : 'sk-or-…'} disabled={running || state.saving} onInput={e => setKey(e.currentTarget.value)}/></label>
        <label>Vision model<input aria-label="OpenRouter model" list="openrouter-models" value={model} placeholder="Choose or enter a model ID" required disabled={running || state.saving} onInput={e => setModel(e.currentTarget.value)}/>
          <datalist id="openrouter-models">{state.models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</datalist></label>
        <button type="button" disabled={state.loadingModels} onClick={() => void scanner.loadModels()}>{state.loadingModels ? 'Loading models…' : 'Load vision models'}</button>
        <label>Top stocks<input aria-label="AI stock count" type="number" min="1" max="100" step="1" required value={count} disabled={running || state.saving} onInput={e => setCount(Number(e.currentTarget.value))}/></label>
        <button disabled={running || state.saving}>{state.saving ? 'Saving…' : 'Save AI settings'}</button>
        {state.configured && <button type="button" disabled={running || state.saving} onClick={() => void configure(true)}>Remove API key</button>}
      </form>
      <p class="muted">The key is encrypted with your workspace password. Use a vision model that supports structured output. <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer">Manage OpenRouter keys and spending limits</a>.</p>
      {selectedModel && <p class="muted">Catalog pricing per million tokens: input {selectedModel.inputPrice === null ? 'unavailable' : usd(selectedModel.inputPrice * 1e6)}, output {selectedModel.outputPrice === null ? 'unavailable' : usd(selectedModel.outputPrice * 1e6)}. Image and provider charges may vary.</p>}
    </details>
    <div class="ai-controls">
      {running ? <button onClick={() => scanner.stop()}>Stop AI scan</button> : <button class="primary" disabled={!state.configured || state.loading || state.saving || dirty} onClick={() => void scanner.start()}>Scan daily charts</button>}
      <span>{state.configured ? `Top ${state.count} · ${state.model}` : 'Add a key and model to enable scanning.'}</span>
      {dirty && state.configured && <span>Save settings to scan.</span>}
      <label class="checkbox"><input type="checkbox" checked={onlySetups} onChange={e => setOnlySetups(e.currentTarget.checked)}/>Potential setups only</label>
    </div>
    <p class="muted">Scans use OpenRouter credits. Unchanged candles and the same model reuse saved results. One request at a time; no automatic scans or retries. Stopping cannot undo provider charges already incurred. AI findings need your review and never place orders.</p>
    {(error || state.error) && <p class="notice" role="alert">{error || state.error}</p>}
    <p role="status">{state.loading ? 'Loading saved AI results…' : `${state.phase === 'running' ? 'Scanning' : state.phase === 'done' ? 'Scan complete' : state.phase === 'stopped' ? 'Stopped / saved results' : state.phase === 'error' ? 'Scan paused' : 'Ready'} · ${done} reviewed · ${setupCount}`}
      {state.volumeDate && ` · Volume ranking: ${state.volumeDate}`}</p>
    <div class="ai-results">{state.rows.filter(row => !onlySetups || row.finding && row.finding.idea.direction !== 'none').map(row => {
      const finding = row.finding, idea = finding?.idea, ratio = idea ? rewardRisk(idea) : null;
      return <article class="ai-result" key={row.symbol} aria-label={`${row.symbol} AI review`}>
        <header><button class="explorer-symbol" onClick={() => openChart(row.symbol)}>#{row.rank} {row.symbol}</button><strong>{idea ? idea.direction === 'none' ? 'No setup' : `${idea.direction === 'long' ? 'Long' : 'Short'} candidate` : row.state === 'loading' ? 'Reviewing…' : row.state === 'error' ? 'Unavailable' : 'Waiting'}</strong></header>
        {row.error && <p class="notice">{row.error}</p>}
        {finding && idea && <>
          <small>Daily candles through {finding.asOf} · {row.reused ? 'Saved result' : 'New result'}<br/>{finding.model} · {new Date(finding.createdAt).toLocaleString()}{finding.cost !== null ? ` · Reported cost ${usd(finding.cost)}` : ''}</small>
          <h3>{idea.pattern}</h3><p>{idea.summary}</p>
          {ratio !== null && <p class="ai-levels">Entry {usd(idea.entry!)} · Stop {usd(idea.stop!)} · Target {usd(idea.target!)}<br/><strong>{ratio.toFixed(2)}:1 reward/risk</strong></p>}
          <p><b>Trigger:</b> {idea.trigger}</p><p><b>Invalidation:</b> {idea.invalidation}</p>
        </>}
        <button onClick={() => openChart(row.symbol)} aria-label={`Review ${row.symbol} daily chart`}>Review daily chart</button>
      </article>;
    })}</div>
  </details>;
}
