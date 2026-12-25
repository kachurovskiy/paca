import type { Candle } from '../core/types';
import { nextDate, tradingDate } from '../core/exchange-session';
import { completedBars, scanContext } from '../explorer/analysis';
import type { ExplorerData } from '../explorer/types';
import type { AiIntegration } from './integration';
import { AI_SCAN_BARS } from './types';
import { tradeTerms, type OpinionFinding, type PendingTrade } from './opinion-types';
import type { OpinionStorage } from './opinion-store';

export interface OpinionRow {trade: PendingTrade; state: 'pending' | 'loading' | 'done' | 'error'; finding?: OpinionFinding; error?: string}
export interface OpinionState {rows: Record<string, OpinionRow>; error: string; running: boolean}
const message = (e: unknown) => e instanceof Error ? e.message : 'AI trade review unavailable.';

/** Observes sanitized terms only. No account reads, execution or UI capabilities. */
export class TradeOpinions {
  model: OpinionState = {rows: {}, error: '', running: false};
  private listeners = new Set<() => void>();
  private targets = new Map<string, PendingTrade>();
  private signature = '';
  private lastCheck = 0;
  private cache: OpinionFinding[] = [];
  private unsaved = false;
  private ready: Promise<void>;
  private loadError = '';
  private controller?: AbortController;
  private requests = new Set<AbortController>();
  private tail: Promise<unknown> = Promise.resolve();
  private task?: Promise<void>;
  private dirty = false;
  private disposed = false;
  private unwatch: () => void;
  constructor(private readonly data: Pick<ExplorerData, 'calendar' | 'bars'>, readonly integration: AiIntegration,
    private readonly store: OpinionStorage, private readonly render: (symbol: string, bars: readonly Candle[]) => string, private readonly now = Date.now) {
    this.ready = store.load().then(saved => {this.cache = saved;}).catch(() => {
      this.loadError = 'Saved opinions could not be loaded. Retry may repeat previously charged requests.';
      this.publish({error: this.loadError});
    });
    let revision = integration.model.revision, saving = integration.model.saving;
    this.unwatch = integration.subscribe(() => {
      if (revision === integration.model.revision && saving === integration.model.saving) return;
      revision = integration.model.revision; saving = integration.model.saving;
      this.controller?.abort(); for (const request of this.requests) request.abort();
      this.publish({rows: {}, error: this.loadError}); this.dirty = true; this.schedule();
    });
  }
  subscribe(listener: () => void) {this.listeners.add(listener); return () => this.listeners.delete(listener);}
  private publish(patch: Partial<OpinionState>) {if (this.disposed) return; this.model = {...this.model, ...patch}; for (const listener of this.listeners) listener();}
  private get enabled() {const s = this.integration.model; return !this.disposed && s.configured && !!s.model && s.opinionsEnabled && !s.saving;}
  update(targets: Map<string, PendingTrade>) {
    if (this.disposed) return;
    const signature = JSON.stringify([...targets].sort(([a], [b]) => a.localeCompare(b)));
    if (signature === this.signature && (this.task || this.now() - this.lastCheck < 15 * 60_000 || this.model.error)) return;
    this.signature = signature; this.targets = targets; this.lastCheck = this.now(); this.controller?.abort();
    const rows = Object.fromEntries([...targets].map(([id, trade]) => [id, JSON.stringify(this.model.rows[id]?.trade) === JSON.stringify(trade)
      ? this.model.rows[id] : {trade, state: 'pending' as const}]));
    this.publish({rows}); this.dirty = true; this.schedule();
  }
  retry() {this.loadError = ''; this.publish({error: ''}); this.dirty = true; this.schedule();}
  private schedule() {
    if (!this.enabled || this.task || this.model.error || !this.dirty) return;
    this.task = this.run().finally(() => {this.task = undefined; this.schedule();});
  }
  private async run() {
    this.dirty = false; const controller = new AbortController(); this.controller = controller;
    this.publish({running: true});
    try {
      await this.ready; controller.signal.throwIfAborted();
      if (this.loadError) throw new Error(this.loadError);
      for (const [id, trade] of this.targets) {
        controller.signal.throwIfAborted();
        this.publish({rows: {...this.model.rows, [id]: {trade, state: 'loading', finding: this.model.rows[id]?.finding}}});
        try {
          const finding = await this.review(trade, controller.signal); controller.signal.throwIfAborted();
          this.publish({rows: {...this.model.rows, [id]: {trade, state: 'done', finding}}});
        } catch (error) {
          if (!controller.signal.aborted) this.publish({rows: {...this.model.rows, [id]: {trade, state: 'error', error: message(error)}}});
          throw error;
        }
      }
    } catch (error) {if (!controller.signal.aborted) this.publish({error: message(error)});}
    finally {if (this.controller === controller) this.controller = undefined; this.publish({running: false});}
  }
  async review(input: PendingTrade, signal: AbortSignal): Promise<OpinionFinding> {
    const trade = tradeTerms(input), model = this.integration.model.model, controller = new AbortController();
    const abort = () => controller.abort(); signal.addEventListener('abort', abort, {once: true});
    if (signal.aborted) abort(); this.requests.add(controller);
    const active = () => {controller.signal.throwIfAborted(); if (!this.enabled) throw new DOMException('AI trade opinions are disabled.', 'AbortError');};
    try {
      await this.ready; active(); if (this.loadError) throw new Error(this.loadError);
      const at = this.now(), start = new Date(at - 550 * 86400_000).toISOString(), end = new Date(at).toISOString();
      const sessions = await this.data.calendar(nextDate(start.slice(0, 10), -14), tradingDate(at), controller.signal); active();
      const context = scanContext(sessions, at);
      const history = (await this.data.bars([trade.symbol], '1Day', start, end, controller.signal))[trade.symbol]; active();
      const bars = completedBars(history?.bars ?? [], '1Day', context, at, sessions).slice(-AI_SCAN_BARS);
      const asOf = bars.length ? new Date(bars.at(-1)!.time * 1000).toISOString().slice(0, 10) : '';
      if (history?.error || bars.length < 60 || asOf !== context.closed.date)
        throw new Error(history?.error || 'Review needs at least 60 daily candles through the latest completed session.');
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify([1, model, trade, bars])));
      const fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join(''); active();
      // Recheck the cache inside the queue: a ticket and working order can have identical terms.
      const task = this.tail.catch(() => {}).then(async () => {
        active();
        // A failed write must be retried before another request can spend credits.
        if (this.unsaved) {await this.store.save(this.cache); this.unsaved = false; active();}
        let finding = this.cache.find(f => f.fingerprint === fingerprint);
        if (!finding) {
          const result = await this.integration.review(model, trade, bars, this.render(trade.symbol, bars), controller.signal); active();
          finding = {...result, trade, fingerprint, model, asOf, createdAt: this.now()};
          this.cache = [finding, ...this.cache].slice(0, 200);
          this.unsaved = true;
          await this.store.save(this.cache); this.unsaved = false;
        }
        active(); return finding;
      });
      this.tail = task;
      return await task;
    } finally {signal.removeEventListener('abort', abort); this.requests.delete(controller);}
  }
  async dispose() {
    this.disposed = true; this.unwatch(); this.controller?.abort(); for (const request of this.requests) request.abort(); this.listeners.clear();
    await this.task; await this.tail.catch(() => {}); await this.ready; this.cache = [];
  }
}
