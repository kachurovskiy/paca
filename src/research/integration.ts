import type { Candle } from '../core/types';
import type { Vault } from '../core/vault';
import type { AiModel, AiProvider, AiSettings } from './types';
import type { PendingTrade } from './opinion-types';
import type { HeldPosition } from './position-types';

export const AI_DEFAULTS: AiSettings = {apiKey: '', model: 'anthropic/claude-opus-5.5', count: 10, scanEnabled: true, opinionsEnabled: true};
export interface AiIntegrationState extends Omit<AiSettings, 'apiKey'> {
  configured: boolean; saving: boolean; models: AiModel[]; loadingModels: boolean; error: string; revision: number;
}
const pause = (signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  signal.throwIfAborted();
  const abort = () => {clearTimeout(timer); reject(new DOMException('AI request cancelled.', 'AbortError'));};
  const timer = setTimeout(() => {signal.removeEventListener('abort', abort); resolve();}, 750);
  signal.addEventListener('abort', abort, {once: true});
});

/** Workspace-wide credentials, feature policy and one paid-request queue. Keys never enter observable state. */
export class AiIntegration {
  model: AiIntegrationState;
  private settings: AiSettings;
  private listeners = new Set<() => void>();
  private lifecycle = new AbortController();
  private catalog?: AbortController;
  private tail: Promise<unknown> = Promise.resolve();
  private disposed = false;
  constructor(private readonly vault: Pick<Vault, 'get' | 'set' | 'assertUnlocked'>, private readonly provider: AiProvider,
    private readonly wait = pause) {
    const saved = vault.get('openrouter') as Partial<AiSettings> | undefined;
    this.settings = {...AI_DEFAULTS};
    if (saved && typeof saved.apiKey === 'string' && typeof saved.model === 'string' && Number.isInteger(saved.count) && saved.count! >= 1 && saved.count! <= 100) {
      this.settings = {...AI_DEFAULTS, apiKey: saved.apiKey, model: saved.model, count: saved.count!,
        scanEnabled: saved.scanEnabled !== false, opinionsEnabled: saved.opinionsEnabled !== false};
    }
    const {apiKey, ...publicSettings} = this.settings;
    this.model = {...publicSettings, configured: !!apiKey, saving: false, models: [], loadingModels: false, error: '', revision: 0};
  }
  subscribe(listener: () => void) {this.listeners.add(listener); return () => this.listeners.delete(listener);}
  private publish(patch: Partial<AiIntegrationState>) {if (this.disposed) return; this.model = {...this.model, ...patch}; for (const listener of this.listeners) listener();}
  async configure(value: Partial<Omit<AiSettings, 'apiKey'>> & {apiKey?: string}, forget = false) {
    if (this.disposed || this.model.saving) return;
    const next = forget ? {...AI_DEFAULTS} : {...this.settings, ...value, apiKey: value.apiKey?.trim() || this.settings.apiKey, model: (value.model ?? this.settings.model).trim()};
    if (!forget && (!next.apiKey || next.apiKey.length > 512 || /\s/.test(next.apiKey) || !/^[\w./:@-]{1,200}$/.test(next.model)
      || !Number.isInteger(next.count) || next.count < 1 || next.count > 100 || typeof next.scanEnabled !== 'boolean' || typeof next.opinionsEnabled !== 'boolean'))
      throw new Error('Enter an OpenRouter key, a model ID, and a stock count from 1 to 100.');
    this.lifecycle.abort(); this.lifecycle = new AbortController();
    this.publish({saving: true, revision: this.model.revision + 1});
    try {
      this.vault.assertUnlocked(); await this.vault.set('openrouter', forget ? undefined : next);
      if (this.disposed) return;
      this.settings = next;
      const {apiKey, ...publicSettings} = next;
      this.publish({...publicSettings, configured: !!apiKey, error: ''});
    } finally {this.publish({saving: false});}
  }
  async loadModels() {
    if (this.disposed || this.catalog) return;
    const controller = new AbortController(); this.catalog = controller; this.publish({loadingModels: true, error: ''});
    try {
      const models = await this.provider.models(controller.signal);
      if (!controller.signal.aborted) this.publish({models, error: models.length ? '' : 'No compatible vision models were returned.'});
    } catch (error) {if (!controller.signal.aborted) this.publish({error: error instanceof Error ? error.message : 'Model catalog unavailable.'});}
    finally {if (this.catalog === controller) this.catalog = undefined; this.publish({loadingModels: false});}
  }
  private queued<T>(feature: 'scanEnabled' | 'opinionsEnabled', model: string, signal: AbortSignal,
    work: (apiKey: string, signal: AbortSignal) => Promise<T>): Promise<T> {
    const lifecycle = this.lifecycle.signal, combined = new AbortController(), abort = () => combined.abort();
    const check = () => {
      signal.throwIfAborted(); lifecycle.throwIfAborted();
      if (this.disposed || this.model.saving || !this.settings[feature] || !this.settings.apiKey || model !== this.settings.model)
        throw new DOMException('AI settings changed or the feature is disabled.', 'AbortError');
      this.vault.assertUnlocked();
    };
    signal.addEventListener('abort', abort, {once: true}); lifecycle.addEventListener('abort', abort, {once: true});
    const task = this.tail.catch(() => {}).then(async () => {check(); return work(this.settings.apiKey, combined.signal);});
    this.tail = task.then(() => this.wait(combined.signal), () => {}).catch(() => {}).finally(() => {
      signal.removeEventListener('abort', abort); lifecycle.removeEventListener('abort', abort);
    });
    return task;
  }
  analyze(model: string, symbol: string, bars: readonly Candle[], image: string, signal: AbortSignal) {
    return this.queued('scanEnabled', model, signal, (key, active) => this.provider.analyze(key, model, symbol, bars, image, active));
  }
  review(model: string, trade: PendingTrade, bars: readonly Candle[], image: string, signal: AbortSignal) {
    return this.queued('opinionsEnabled', model, signal, (key, active) => this.provider.review(key, model, trade, bars, image, active));
  }
  reviewPosition(model: string, position: HeldPosition, bars: readonly Candle[], image: string, signal: AbortSignal) {
    return this.queued('opinionsEnabled', model, signal, (key, active) => this.provider.reviewPosition(key, model, position, bars, image, active));
  }
  dispose() {
    this.disposed = true; this.lifecycle.abort(); this.catalog?.abort(); this.listeners.clear(); this.settings = {...AI_DEFAULTS};
  }
}
