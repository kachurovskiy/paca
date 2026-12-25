import type { Candle } from '../core/types';
import type { Vault } from '../core/vault';
import { nextDate, tradingDate } from '../core/exchange-session';
import { completedBars, scanContext } from '../explorer/analysis';
import type { ExplorerData } from '../explorer/types';
import { AI_SCAN_BARS, AI_SCAN_VERSION, type AiFinding, type AiProvider, type AiScanRow, type AiScanState, type AiSettings } from './types';
import type { AiStorage } from './store';

const settingsKey = 'openrouter';
const defaults: AiSettings = {apiKey: '', model: '', count: 10};
const message = (error: unknown) => error instanceof Error ? error.message : 'AI scan unavailable.';
const pause = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted();
  const abort = () => { clearTimeout(timer); reject(new DOMException('Scan stopped.', 'AbortError')); };
  const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, 750);
  signal.addEventListener('abort', abort, {once: true});
});
async function fingerprint(model: string, bars: readonly Candle[]) {
  const bytes = new TextEncoder().encode(JSON.stringify([AI_SCAN_VERSION, model, bars]));
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
}

/** Session-owned manual research. No timers start scans, no execution capabilities, no automatic paid retries. */
export class AiScanner {
  model: AiScanState;
  private settings: AiSettings;
  private cache: AiFinding[] = [];
  private listeners = new Set<() => void>();
  private controller?: AbortController;
  private catalog?: AbortController;
  private task?: Promise<void>;
  private disposed = false;
  private readonly ready: Promise<void>;
  constructor(private readonly data: Pick<ExplorerData, 'calendar' | 'ranking' | 'bars'>, private readonly provider: AiProvider,
    private readonly store: AiStorage, private readonly vault: Pick<Vault, 'get' | 'set' | 'assertUnlocked'>,
    private readonly render: (symbol: string, bars: readonly Candle[]) => string, private readonly now = Date.now,
    private readonly wait = pause) {
    const saved = vault.get(settingsKey) as AiSettings | undefined;
    this.settings = saved && typeof saved.apiKey === 'string' && typeof saved.model === 'string' && Number.isInteger(saved.count) && saved.count >= 1 && saved.count <= 100
      ? {...saved} : {...defaults};
    this.model = {configured: !!this.settings.apiKey, model: this.settings.model, count: this.settings.count, loading: true, saving: false,
      phase: 'idle', rows: [], volumeDate: '', error: '', models: [], loadingModels: false};
    this.ready = this.restore();
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(patch: Partial<AiScanState>) { if (this.disposed) return; this.model = {...this.model, ...patch}; for (const listener of this.listeners) listener(); }
  private async restore() {
    try {
      const saved = await this.store.load();
      if (this.disposed) return;
      if (saved) {
        this.cache = saved.findings;
        const rows: AiScanRow[] = saved.symbols.map((symbol, i) => {
          const finding = this.cache.find(f => f.symbol === symbol && f.model === saved.model);
          return {symbol, rank: i + 1, state: finding ? 'done' : 'pending', finding, reused: !!finding};
        });
        this.publish({rows, volumeDate: saved.volumeDate, phase: rows.length ? 'stopped' : 'idle'});
      }
    } catch { this.publish({error: 'Saved AI results could not be loaded. A new scan may repeat previously charged requests.'}); }
    finally { this.publish({loading: false}); }
  }
  async configure(value: Omit<AiSettings, 'apiKey'> & {apiKey?: string}, forget = false) {
    if (this.disposed || this.model.saving) return;
    if (this.task) throw new Error('Stop the scan before changing AI settings.');
    const next = forget ? {...defaults} : {apiKey: value.apiKey?.trim() || this.settings.apiKey, model: value.model.trim(), count: value.count};
    if (!forget && (!next.apiKey || next.apiKey.length > 512 || /\s/.test(next.apiKey) || !/^[\w./:@-]{1,200}$/.test(next.model)
      || !Number.isInteger(next.count) || next.count < 1 || next.count > 100)) throw new Error('Enter an OpenRouter key, a model ID, and a stock count from 1 to 100.');
    this.publish({saving: true});
    try {
      this.vault.assertUnlocked(); await this.vault.set(settingsKey, forget ? undefined : next);
      if (this.disposed) return;
      this.settings = next;
      this.publish({configured: !!next.apiKey, model: next.model, count: next.count, error: ''});
    } finally { this.publish({saving: false}); }
  }
  async loadModels() {
    if (this.disposed || this.catalog) return;
    const controller = new AbortController(); this.catalog = controller; this.publish({loadingModels: true, error: ''});
    try {
      const models = await this.provider.models(controller.signal);
      if (!controller.signal.aborted) this.publish({models, error: models.length ? '' : 'No compatible vision models were returned.'});
    } catch (error) { if (!controller.signal.aborted) this.publish({error: message(error)}); }
    finally { if (this.catalog === controller) this.catalog = undefined; this.publish({loadingModels: false}); }
  }
  stop() {
    this.controller?.abort();
    if (this.model.phase === 'running') this.publish({phase: 'stopped', rows: this.model.rows.map(row => row.state === 'loading' ? {...row, state: 'pending'} : row)});
  }
  async dispose() { this.stop(); this.catalog?.abort(); this.disposed = true; this.listeners.clear(); await this.task; await this.ready; this.settings = {...defaults}; this.cache = []; }
  start(): Promise<void> {
    if (this.disposed || this.model.saving || this.task) return this.task ?? Promise.resolve();
    const controller = new AbortController(); this.controller = controller;
    this.task = this.run(controller).finally(() => { if (this.controller === controller) this.controller = undefined; this.task = undefined; });
    return this.task;
  }
  private save(model: string) {
    return this.store.save({findings: this.cache, symbols: this.model.rows.map(r => r.symbol), volumeDate: this.model.volumeDate, model});
  }
  private update(symbol: string, patch: Partial<AiScanRow>) { this.publish({rows: this.model.rows.map(row => row.symbol === symbol ? {...row, ...patch} : row)}); }
  private async run(controller: AbortController) {
    const {signal} = controller;
    try {
      await this.ready; signal.throwIfAborted(); this.vault.assertUnlocked();
      const settings = {...this.settings};
      if (!settings.apiKey || !settings.model) throw new Error('Configure OpenRouter before starting an AI scan.');
      this.publish({phase: 'running', error: '', rows: []});
      const at = this.now(), start = new Date(at - 550 * 86400_000).toISOString(), end = new Date(at).toISOString();
      const sessions = await this.data.calendar(nextDate(start.slice(0, 10), -14), tradingDate(at), signal);
      signal.throwIfAborted();
      const context = scanContext(sessions, at);
      const ranked = await this.data.ranking(context.volume, signal, false, () => {});
      signal.throwIfAborted();
      const rows: AiScanRow[] = ranked.rows.slice(0, settings.count).map(row => ({symbol: row.symbol, rank: row.rank, state: 'pending'}));
      this.publish({rows, volumeDate: context.volume.date});
      await this.save(settings.model);
      for (let offset = 0; offset < rows.length; offset += 10) {
        signal.throwIfAborted();
        const group = rows.slice(offset, offset + 10);
        const history = await this.data.bars(group.map(r => r.symbol), '1Day', start, end, signal);
        for (const row of group) {
          signal.throwIfAborted(); this.vault.assertUnlocked();
          const raw = history[row.symbol];
          const bars = completedBars(raw?.bars ?? [], '1Day', context, at, sessions).slice(-AI_SCAN_BARS);
          const asOf = bars.length ? new Date(bars.at(-1)!.time * 1000).toISOString().slice(0, 10) : '';
          if (raw?.error || bars.length < 60 || asOf !== context.closed.date) {
            this.update(row.symbol, {state: 'error', error: raw?.error || (bars.length < 60 ? 'Need at least 60 completed daily candles.' : 'Awaiting the latest completed daily candle.')});
            continue;
          }
          const key = await fingerprint(settings.model, bars); signal.throwIfAborted();
          const cached = this.cache.find(f => f.symbol === row.symbol && f.model === settings.model && f.fingerprint === key);
          if (cached) { this.update(row.symbol, {state: 'done', finding: cached, reused: true}); continue; }
          this.update(row.symbol, {state: 'loading'});
          try {
            const result = await this.provider.analyze(settings.apiKey, settings.model, row.symbol, bars, this.render(row.symbol, bars), signal);
            signal.throwIfAborted();
            const finding: AiFinding = {...result, symbol: row.symbol, model: settings.model, fingerprint: key, asOf, createdAt: this.now()};
            this.cache = [finding, ...this.cache.filter(f => f.symbol !== row.symbol || f.model !== settings.model)].slice(0, 200);
            this.update(row.symbol, {state: 'done', finding, reused: false});
            // Persist each paid result before starting another request, including navigation/lock races.
            await this.save(settings.model);
          } catch (error) { if (!signal.aborted) this.update(row.symbol, {state: 'error', error: message(error)}); throw error; }
          await this.wait(signal);
        }
      }
      signal.throwIfAborted();
      this.publish({phase: 'done'});
    } catch (error) {
      if (!signal.aborted) this.publish({phase: 'error', error: message(error)});
    }
  }
}
