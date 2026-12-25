import type { Candle } from '../core/types';
import { nextDate, tradingDate } from '../core/exchange-session';
import { completedBars, scanContext } from '../explorer/analysis';
import type { ExplorerData } from '../explorer/types';
import { AI_SCAN_BARS, AI_SCAN_VERSION, type AiFinding, type AiScanRow, type AiScanState } from './types';
import type { AiStorage } from './store';
import type { AiIntegration } from './integration';
import { validSymbol } from '../core/stock';
import { chartOnly } from '../core/chart-symbol';
import { dailyHistory, researchFingerprint } from './daily-history';

const message = (error: unknown) => error instanceof Error ? error.message : 'AI scan unavailable.';

/** Session-owned manual research. No timers start scans, no execution capabilities, no automatic paid retries. */
export class AiScanner {
  model: AiScanState;
  private cache: AiFinding[] = [];
  private listeners = new Set<() => void>();
  private controller?: AbortController;
  private task?: Promise<void>;
  private requests = new Set<AbortController>();
  private tail: Promise<unknown> = Promise.resolve();
  private writes: Promise<unknown> = Promise.resolve();
  private unsaved = false;
  private scanModel = '';
  private loadError = '';
  private disposed = false;
  private readonly ready: Promise<void>;
  private readonly unwatch: () => void;
  constructor(private readonly data: Pick<ExplorerData, 'calendar' | 'ranking' | 'bars'>, readonly integration: AiIntegration,
    private readonly store: AiStorage, private readonly render: (symbol: string, bars: readonly Candle[]) => string, private readonly now = Date.now) {
    this.model = {loading: true, phase: 'idle', rows: [], volumeDate: '', error: ''};
    this.unwatch = integration.subscribe(() => {
      if (integration.model.saving || !integration.model.scanEnabled || !integration.model.configured) {
        this.stop(); for (const request of this.requests) request.abort();
      }
    });
    this.ready = this.restore();
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(patch: Partial<AiScanState>) { if (this.disposed) return; this.model = {...this.model, ...patch}; for (const listener of this.listeners) listener(); }
  private async restore() {
    try {
      const saved = await this.store.load();
      if (this.disposed) return;
      if (saved) {
        this.scanModel = saved.model;
        this.cache = saved.findings;
        const rows: AiScanRow[] = saved.symbols.map((symbol, i) => {
          const finding = this.cache.find(f => f.symbol === symbol && f.model === saved.model);
          return {symbol, rank: i + 1, state: finding ? 'done' : 'pending', finding, reused: !!finding};
        });
        this.publish({rows, volumeDate: saved.volumeDate, phase: rows.length ? 'stopped' : 'idle'});
      }
    } catch {
      this.loadError = 'Saved AI results could not be loaded. Reconnect before trying again.';
      this.publish({error: this.loadError});
    }
    finally { this.publish({loading: false}); }
  }
  stop() {
    this.controller?.abort();
    if (this.model.phase === 'running') this.publish({phase: 'stopped', rows: this.model.rows.map(row => row.state === 'loading' ? {...row, state: 'pending'} : row)});
  }
  async dispose() {
    this.stop(); this.unwatch(); this.disposed = true; for (const request of this.requests) request.abort(); this.listeners.clear();
    await this.task; await this.tail.catch(() => {}); await this.writes.catch(() => {}); await this.ready; this.cache = [];
  }
  start(): Promise<void> {
    if (this.disposed || this.integration.model.saving || this.task) return this.task ?? Promise.resolve();
    const controller = new AbortController(); this.controller = controller;
    this.task = this.run(controller).finally(() => { if (this.controller === controller) this.controller = undefined; this.task = undefined; });
    return this.task;
  }
  private save() {
    const task = this.writes.catch(() => {}).then(() => this.store.save({findings: this.cache,
      symbols: this.model.rows.map(r => r.symbol), volumeDate: this.model.volumeDate, model: this.scanModel}));
    this.writes = task; return task;
  }
  /** Single-chart suggestions and volume scans share paid results, including concurrent requests. */
  async review(symbol: string, signal: AbortSignal): Promise<AiFinding> {
    if (!validSymbol(symbol) || chartOnly(symbol)) throw new Error('AI daily scans support stocks and ETFs.');
    const controller = new AbortController(), abort = () => controller.abort(), model = this.integration.model.model;
    signal.addEventListener('abort', abort, {once: true}); if (signal.aborted) abort(); this.requests.add(controller);
    try {
      await this.ready; this.active(model, controller.signal);
      const {bars, asOf} = await dailyHistory(this.data, symbol, controller.signal, this.now());
      return (await this.finding(model, symbol, bars, asOf, controller.signal)).finding;
    } finally {signal.removeEventListener('abort', abort); this.requests.delete(controller);}
  }
  private active(model: string, signal: AbortSignal) {
    signal.throwIfAborted(); const s = this.integration.model;
    if (this.disposed || s.saving || !s.configured || !s.scanEnabled || s.model !== model)
      throw new DOMException('AI scan cancelled.', 'AbortError');
    if (this.loadError) throw new Error(this.loadError);
  }
  private async finding(model: string, symbol: string, bars: readonly Candle[], asOf: string, signal: AbortSignal) {
    const fingerprint = await researchFingerprint([AI_SCAN_VERSION, model, bars]); this.active(model, signal);
    const task = this.tail.catch(() => {}).then(async () => {
      this.active(model, signal);
      if (this.unsaved) {await this.save(); this.unsaved = false; this.active(model, signal);}
      let finding = this.cache.find(f => f.symbol === symbol && f.model === model && f.fingerprint === fingerprint);
      const reused = !!finding;
      if (!finding) {
        const result = await this.integration.analyze(model, symbol, bars, this.render(symbol, bars), signal); this.active(model, signal);
        finding = {...result, symbol, model, fingerprint, asOf, createdAt: this.now()};
        this.cache = [finding, ...this.cache.filter(f => f.symbol !== symbol || f.model !== model)].slice(0, 200);
        this.unsaved = true; await this.save(); this.unsaved = false;
      }
      this.active(model, signal); return {finding, reused};
    });
    this.tail = task; return task;
  }
  private update(symbol: string, patch: Partial<AiScanRow>) { this.publish({rows: this.model.rows.map(row => row.symbol === symbol ? {...row, ...patch} : row)}); }
  private async run(controller: AbortController) {
    const {signal} = controller;
    try {
      await this.ready; signal.throwIfAborted();
      const settings = this.integration.model;
      if (!settings.configured || !settings.model || !settings.scanEnabled) throw new Error('Enable daily chart scanning in Settings before starting an AI scan.');
      this.active(settings.model, signal); this.scanModel = settings.model;
      this.publish({phase: 'running', error: '', rows: []});
      const at = this.now(), start = new Date(at - 550 * 86400_000).toISOString(), end = new Date(at).toISOString();
      const sessions = await this.data.calendar(nextDate(start.slice(0, 10), -14), tradingDate(at), signal);
      signal.throwIfAborted();
      const context = scanContext(sessions, at);
      const ranked = await this.data.ranking(context.volume, signal, false, () => {});
      signal.throwIfAborted();
      const rows: AiScanRow[] = ranked.rows.slice(0, settings.count).map(row => ({symbol: row.symbol, rank: row.rank, state: 'pending'}));
      this.publish({rows, volumeDate: context.volume.date});
      await this.save();
      for (let offset = 0; offset < rows.length; offset += 10) {
        signal.throwIfAborted();
        const group = rows.slice(offset, offset + 10);
        const history = await this.data.bars(group.map(r => r.symbol), '1Day', start, end, signal);
        for (const row of group) {
          signal.throwIfAborted();
          const raw = history[row.symbol];
          const bars = completedBars(raw?.bars ?? [], '1Day', context, at, sessions).slice(-AI_SCAN_BARS);
          const asOf = bars.length ? new Date(bars.at(-1)!.time * 1000).toISOString().slice(0, 10) : '';
          if (raw?.error || bars.length < 60 || asOf !== context.closed.date) {
            this.update(row.symbol, {state: 'error', error: raw?.error || (bars.length < 60 ? 'Need at least 60 completed daily candles.' : 'Awaiting the latest completed daily candle.')});
            continue;
          }
          this.update(row.symbol, {state: 'loading'});
          try {
            const result = await this.finding(settings.model, row.symbol, bars, asOf, signal);
            signal.throwIfAborted();
            this.update(row.symbol, {state: 'done', ...result});
          } catch (error) { if (!signal.aborted) this.update(row.symbol, {state: 'error', error: message(error)}); throw error; }
        }
      }
      signal.throwIfAborted();
      this.publish({phase: 'done'});
    } catch (error) {
      if (!signal.aborted) this.publish({phase: 'error', error: message(error)});
    }
  }
}
