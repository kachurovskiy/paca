import type { Candle } from '../core/types';
import type { ExplorerData } from '../explorer/types';
import { AI_SCAN_VERSION, type AiFinding } from './types';
import type { AiStorage } from './store';
import type { AiIntegration } from './integration';
import { validSymbol } from '../core/stock';
import { chartOnly } from '../core/chart-symbol';
import { dailyHistory, researchFingerprint } from './daily-history';

/** Session-owned manual research. No timers start reviews, no execution capabilities, no automatic paid retries. */
export class AiAlertResearch {
  private cache: AiFinding[] = [];
  private requests = new Set<AbortController>();
  private tail: Promise<unknown> = Promise.resolve();
  private writes: Promise<unknown> = Promise.resolve();
  private unsaved = false;
  private loadError = '';
  private disposed = false;
  private readonly ready: Promise<void>;
  private readonly unwatch: () => void;
  constructor(private readonly data: Pick<ExplorerData, 'calendar' | 'bars'>, readonly integration: AiIntegration,
    private readonly store: AiStorage, private readonly render: (symbol: string, bars: readonly Candle[]) => string, private readonly now = Date.now) {
    this.unwatch = integration.subscribe(() => {
      if (integration.model.saving || !integration.model.scanEnabled || !integration.model.configured) {
        for (const request of this.requests) request.abort();
      }
    });
    this.ready = this.restore();
  }
  private async restore() {
    try {
      const saved = await this.store.load();
      if (this.disposed) return;
      if (saved) this.cache = saved.findings;
    } catch {
      this.loadError = 'Saved AI results could not be loaded. Reconnect before trying again.';
    }
  }
  async dispose() {
    this.unwatch(); this.disposed = true; for (const request of this.requests) request.abort();
    await this.tail.catch(() => {}); await this.writes.catch(() => {}); await this.ready; this.cache = [];
  }
  private save() {
    const task = this.writes.catch(() => {}).then(() => this.store.save({findings: this.cache}));
    this.writes = task; return task;
  }
  /** Single-chart suggestions reuse saved results, including concurrent requests. */
  async review(symbol: string, signal: AbortSignal): Promise<AiFinding> {
    if (!validSymbol(symbol) || chartOnly(symbol)) throw new Error('AI alert suggestions support stocks and ETFs.');
    const controller = new AbortController(), abort = () => controller.abort(), model = this.integration.model.model;
    signal.addEventListener('abort', abort, {once: true}); if (signal.aborted) abort(); this.requests.add(controller);
    try {
      await this.ready; this.active(model, controller.signal);
      const {bars, asOf} = await dailyHistory(this.data, symbol, controller.signal, this.now());
      return await this.finding(model, symbol, bars, asOf, controller.signal);
    } finally {signal.removeEventListener('abort', abort); this.requests.delete(controller);}
  }
  private active(model: string, signal: AbortSignal) {
    signal.throwIfAborted(); const s = this.integration.model;
    if (this.disposed || s.saving || !s.configured || !s.scanEnabled || s.model !== model)
      throw new DOMException('AI alert suggestions cancelled.', 'AbortError');
    if (this.loadError) throw new Error(this.loadError);
  }
  private async finding(model: string, symbol: string, bars: readonly Candle[], asOf: string, signal: AbortSignal) {
    const fingerprint = await researchFingerprint([AI_SCAN_VERSION, model, bars]); this.active(model, signal);
    const task = this.tail.catch(() => {}).then(async () => {
      this.active(model, signal);
      if (this.unsaved) {await this.save(); this.unsaved = false; this.active(model, signal);}
      let finding = this.cache.find(f => f.symbol === symbol && f.model === model && f.fingerprint === fingerprint);
      if (!finding) {
        const result = await this.integration.analyze(model, symbol, bars, this.render(symbol, bars), signal, fingerprint); this.active(model, signal);
        finding = {...result, symbol, model, fingerprint, asOf, createdAt: this.now()};
        this.cache = [finding, ...this.cache.filter(f => f.symbol !== symbol || f.model !== model)].slice(0, 200);
        this.unsaved = true; await this.save(); this.unsaved = false;
      }
      this.active(model, signal); return finding;
    });
    this.tail = task; return task;
  }
}
