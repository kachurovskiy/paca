import { useState } from 'preact/hooks';
import type { AiIntegration } from '../research/integration';
import { useFeature } from './hooks';
import './settings.css';

const price = (value: number | null) => value === null ? 'unavailable' : (value * 1e6).toLocaleString('en-US', {style: 'currency', currency: 'USD', maximumFractionDigits: 4});
export function SettingsView({ai}: {ai: AiIntegration}) {
  const state = useFeature(ai), [apiKey, setKey] = useState(''), [model, setModel] = useState(state.model), [count, setCount] = useState(state.count);
  const [scanEnabled, setScan] = useState(state.scanEnabled), [opinionsEnabled, setOpinions] = useState(state.opinionsEnabled);
  const [error, setError] = useState(''), [notice, setNotice] = useState('');
  const selected = state.models.find(m => m.id === model);
  const save = async (forget = false) => {
    setError(''); setNotice('');
    try {
      await ai.configure({apiKey, model, count, scanEnabled, opinionsEnabled}, forget); setKey('');
      if (forget) {setModel(ai.model.model); setCount(ai.model.count); setScan(ai.model.scanEnabled); setOpinions(ai.model.opinionsEnabled);}
      setNotice(forget ? 'OpenRouter key removed. AI features are inactive.' : 'AI settings saved.');
    } catch (e) {setError(e instanceof Error ? e.message : 'Settings could not be saved.');}
  };
  return <section class="feature-page settings-page" aria-label="Settings">
    <div class="page-heading"><div><h1>Settings</h1><p>Optional integrations and features</p></div></div>
    <section class="panel settings-panel" aria-labelledby="ai-settings-heading">
      <h2 id="ai-settings-heading">OpenRouter</h2><p>Use your own key and vision model for chart research and structured trade opinions.</p>
      <form onSubmit={e => {e.preventDefault(); void save();}}>
        <div class="settings-fields">
          <label>OpenRouter API key<input type="password" autoComplete="off" spellcheck={false} aria-label="OpenRouter API key" value={apiKey} required={!state.configured}
            placeholder={state.configured ? 'Saved securely · leave blank to keep' : 'sk-or-…'} disabled={state.saving} onInput={e => setKey(e.currentTarget.value)}/></label>
          <label>Vision model<input aria-label="OpenRouter model" list="openrouter-models" value={model} placeholder="Choose or enter a model ID" required disabled={state.saving} onInput={e => setModel(e.currentTarget.value)}/>
            <datalist id="openrouter-models">{state.models.map(m => <option key={m.id} value={m.id}>{m.name}</option>)}</datalist></label>
          <button type="button" disabled={state.loadingModels} onClick={() => void ai.loadModels()}>{state.loadingModels ? 'Loading models…' : 'Load vision models'}</button>
        </div>
        <p class="muted">The key is encrypted with your workspace password. <a href="https://openrouter.ai/settings/keys" target="_blank" rel="noreferrer">Manage OpenRouter keys and spending limits</a>.</p>
        {selected && <p class="muted">Catalog pricing per million tokens: input {price(selected.inputPrice)}, output {price(selected.outputPrice)}. Image and provider charges may vary.</p>}
        <div class="settings-features">
          <div><label class="checkbox"><input type="checkbox" checked={scanEnabled} disabled={state.saving} onChange={e => setScan(e.currentTarget.checked)}/>Daily chart scanning</label>
            <p>Enable the manual AI scanner in Explore and alert-level suggestions on charts. They share saved results and send public daily charts and OHLCV data on request.</p>
            <label>Top stocks<input aria-label="AI stock count" type="number" min="1" max="100" step="1" required value={count} disabled={state.saving} onInput={e => setCount(Number(e.currentTarget.value))}/></label></div>
          <div><label class="checkbox"><input type="checkbox" checked={opinionsEnabled} disabled={state.saving} onChange={e => setOpinions(e.currentTarget.checked)}/>AI trade opinions</label>
            <p>Automatically review working stock orders while connected, and review a prepared ticket or existing position on request. Sends order terms or the position’s side, size, average entry and known stops with daily chart data; account IDs, balances and credentials are excluded.</p></div>
        </div>
        <p class="muted">Enabled trade opinions can use credits when you connect or change an order. Unchanged inputs reuse encrypted results. AI never submits, cancels or changes an order. Changing these settings stops in-flight AI work; a submitted request may still incur a charge.</p>
        <div class="settings-actions"><button class="primary" disabled={state.saving}>{state.saving ? 'Saving…' : 'Save AI settings'}</button>
          {state.configured && <button type="button" disabled={state.saving} onClick={() => void save(true)}>Remove API key</button>}</div>
      </form>
      {(error || state.error) && <p class="notice" role="alert">{error || state.error}</p>}
      {notice && <p role="status">{notice}</p>}
    </section>
  </section>;
}
