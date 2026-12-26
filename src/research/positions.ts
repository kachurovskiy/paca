import type { Candle } from '../core/types';
import type { ExplorerData } from '../explorer/types';
import type { AiIntegration } from './integration';
import { dailyHistory, researchFingerprint } from './daily-history';
import { positionTerms, type HeldPosition, type PositionFinding, type PositionReview } from './position-types';
import type { PositionResearchStorage } from './position-store';

/** Manual existing-position reviews. Shares the integration's paid queue; has no broker capabilities. */
export class PositionReviews {
  private cache: PositionFinding[] = [];
  private unsaved = false;
  private loadError = '';
  private readonly ready: Promise<void>;
  private tail: Promise<unknown> = Promise.resolve();
  private requests = new Set<AbortController>();
  private disposed = false;
  private readonly unwatch: () => void;
  constructor(private readonly data: Pick<ExplorerData, 'calendar' | 'bars'>, readonly integration: AiIntegration,
    private readonly store: PositionResearchStorage, private readonly render: (symbol: string, bars: readonly Candle[]) => string, private readonly now = Date.now) {
    this.ready = store.load().then(saved => {this.cache = saved;}).catch(() => {
      this.loadError = 'Saved position reviews could not be loaded. Reconnect before trying again.';
    });
    this.unwatch = integration.subscribe(() => {if (integration.model.saving) for (const request of this.requests) request.abort();});
  }
  /** Read retained research without market-data requests or a paid AI call. */
  async saved(symbol: string): Promise<PositionFinding | undefined> {
    await this.ready;
    if (this.disposed) return;
    if (this.loadError) throw new Error(this.loadError);
    if (this.unsaved) throw new Error('The latest review could not be saved. Refresh analysis to retry saving without another model call.');
    return structuredClone(this.cache.find(f => f.position.symbol === symbol));
  }
  async review(input: HeldPosition, signal: AbortSignal): Promise<PositionReview> {
    const position = positionTerms(input), model = this.integration.model.model, revision = this.integration.model.revision;
    const controller = new AbortController(), abort = () => controller.abort();
    signal.addEventListener('abort', abort, {once: true}); if (signal.aborted) abort(); this.requests.add(controller);
    const active = () => {
      controller.signal.throwIfAborted(); const s = this.integration.model;
      if (this.disposed || s.saving || s.revision !== revision || !s.configured || !s.opinionsEnabled)
        throw new DOMException('AI position review cancelled.', 'AbortError');
    };
    try {
      await this.ready; active(); if (this.loadError) throw new Error(this.loadError);
      const {bars, asOf} = await dailyHistory(this.data, position.symbol, controller.signal, this.now()); active();
      const fingerprint = await researchFingerprint([4, model, position, bars]); active();
      const task = this.tail.catch(() => {}).then(async () => {
        active();
        if (this.unsaved) {await this.store.save(this.cache); this.unsaved = false; active();}
        let finding = this.cache.find(f => f.fingerprint === fingerprint);
        if (!finding) {
          const result = await this.integration.reviewPosition(model, position, bars, this.render(position.symbol, bars), controller.signal, fingerprint); active();
          finding = {...result, position, fingerprint, model, asOf, createdAt: this.now(), bars};
          this.cache = [finding, ...this.cache].slice(0, 200); this.unsaved = true;
          await this.store.save(this.cache); this.unsaved = false;
        } else if (this.cache[0] !== finding) {
          // Reopening must restore the last requested review, including a reused older result.
          this.cache = [finding, ...this.cache.filter(f => f !== finding)]; this.unsaved = true;
          await this.store.save(this.cache); this.unsaved = false;
        }
        active(); return {...finding, bars};
      });
      this.tail = task;
      return await task;
    } finally {signal.removeEventListener('abort', abort); this.requests.delete(controller);}
  }
  async dispose() {
    this.disposed = true; this.unwatch(); for (const request of this.requests) request.abort();
    await this.tail.catch(() => {}); await this.ready; this.cache = [];
  }
}
