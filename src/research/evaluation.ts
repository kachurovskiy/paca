import type { Candle } from '../core/types';
import { candles } from '../core/candles';
import { nextDate } from '../core/exchange-session';
import type { ExplorerData } from '../explorer/types';
import type { PendingTrade, TradeOpinion } from './opinion-types';
import type { EvaluationStorage } from './evaluation-store';
import { EVALUATION_RULES, type EvaluationRecord } from './evaluation-types';
import { evaluateOutcome } from './evaluation-outcomes';
import { opinionInstruction, opinionSchema, OPINION_PROMPT_VERSION } from './openrouter';

export interface EvaluationState {records: EvaluationRecord[]; loading: boolean; running: boolean; error: string; progress: string; issues: Record<string, string>}
const message = (error: unknown) => error instanceof Error ? error.message : 'Evaluation unavailable.';
/** Local journal and explicit market-data refresh. Never calls AI or a broker mutation. */
export class TradeEvaluation {
  model: EvaluationState = {records: [], loading: true, running: false, error: '', progress: '', issues: {}};
  private listeners = new Set<() => void>();
  private dirty = new Map<string, EvaluationRecord>();
  private ready: Promise<void>;
  private loadError = '';
  private tail: Promise<unknown> = Promise.resolve();
  private controller?: AbortController;
  private task?: Promise<void>;
  private disposed = false;
  constructor(private readonly data: Pick<ExplorerData, 'calendar' | 'bars'>, private readonly store: EvaluationStorage, private readonly now = Date.now) {
    this.ready = store.load().then(records => this.publish({records: records.sort((a, b) => a.sequence - b.sequence), loading: false})).catch(() => {
      this.loadError = 'Evaluation journal could not be loaded. Reconnect before creating new reviews.';
      this.publish({loading: false, error: this.loadError});
    });
  }
  subscribe(listener: () => void) {this.listeners.add(listener); return () => this.listeners.delete(listener);}
  private publish(patch: Partial<EvaluationState>) {if (this.disposed) return; this.model = {...this.model, ...patch}; this.listeners.forEach(fn => fn());}
  private async save(record: EvaluationRecord) {
    this.dirty.set(record.id, record);
    const records = this.model.records.filter(r => r.id !== record.id);
    this.publish({records: [...records, record].sort((a, b) => a.sequence - b.sequence)});
    await this.flush();
  }
  async flush() {
    await this.ready;
    if (this.loadError) throw new Error(this.loadError);
    const task = this.tail.catch(() => {}).then(async () => {
      for (const [id, record] of this.dirty) {
        try {await this.store.save(record);} catch {this.publish({error: 'Evaluation journal could not be saved. Retry before requesting another review.'}); throw new Error('Evaluation journal could not be saved.');}
        if (this.dirty.get(id) === record) this.dirty.delete(id);
      }
      this.publish({error: ''});
    });
    this.tail = task;
    return task;
  }
  async begin(trade: PendingTrade, model: string, fingerprint: string, bars: readonly Candle[], asOf: string, image: string): Promise<string> {
    await this.flush();
    if (this.disposed) throw new DOMException('Evaluation closed.', 'AbortError');
    const record: EvaluationRecord = {id: crypto.randomUUID(), sequence: (this.model.records.at(-1)?.sequence ?? 0) + 1, rulesVersion: EVALUATION_RULES.version, fingerprint, model,
      promptVersion: `pending-trade-v${OPINION_PROMPT_VERSION}`, prompt: opinionInstruction, responseSchema: JSON.stringify(opinionSchema), image,
      trade: structuredClone(trade), bars: structuredClone([...bars]), asOf, startedAt: this.now(), state: 'pending', outcomes: {}};
    await this.save(record); return record.id;
  }
  async finish(id: string, result: {opinion: TradeOpinion; cost: number | null}, completedAt: number) {
    const record = this.model.records.find(r => r.id === id);
    if (record?.state === 'pending') await this.save({...record, state: 'reviewed', completedAt, ...structuredClone(result)});
  }
  async abandon(id: string, cancelled: boolean) {
    const record = this.model.records.find(r => r.id === id);
    if (record?.state === 'pending') await this.save({...record, state: cancelled ? 'cancelled' : 'failed'});
  }
  refresh(): Promise<void> {
    if (this.task || this.disposed) return this.task ?? Promise.resolve();
    this.controller = new AbortController();
    this.task = this.measure(this.controller.signal).finally(() => {this.task = undefined; this.controller = undefined; this.publish({running: false, progress: ''});});
    return this.task;
  }
  private async measure(signal: AbortSignal) {
    this.publish({running: true, error: '', issues: {}});
    try {
      await this.flush(); signal.throwIfAborted();
      const at = this.now(), records = this.model.records.filter(r => r.state === 'reviewed' && !r.outcomes[20]);
      const reads = new Map<string, ReturnType<ExplorerData['bars']>>();
      for (let i = 0; i < records.length; i++) {
        signal.throwIfAborted(); const record = records[i];
        this.publish({progress: `${i + 1} / ${records.length}`});
        try {
          const end = new Date(Math.min(at, record.completedAt! + 70 * 86400_000)).toISOString();
          const sessions = await this.data.calendar(record.asOf, end.slice(0, 10), signal); signal.throwIfAborted();
          const start = `${record.asOf}T00:00:00Z`, symbols = [...new Set([record.trade.symbol, EVALUATION_RULES.benchmark])];
          const key = JSON.stringify([symbols, start, end]);
          if (!reads.has(key)) reads.set(key, this.data.bars(symbols, '1Day', start, end, signal));
          const history = await reads.get(key)!; signal.throwIfAborted();
          if (symbols.some(s => !history[s] || history[s].error)) throw new Error('Market data incomplete; refresh again when prices are available.');
          const bars = candles(history[record.trade.symbol].bars), benchmark = candles(history[EVALUATION_RULES.benchmark].bars);
          const outcomes = {...record.outcomes};
          for (const horizon of EVALUATION_RULES.horizons) {
            if (outcomes[horizon]) continue;
            try {
              const outcome = evaluateOutcome(record, horizon, bars, benchmark, sessions, at);
              if (outcome) outcomes[horizon] = outcome;
            } catch (error) {this.publish({issues: {...this.model.issues, [record.id]: message(error)}});}
          }
          if (Object.keys(outcomes).length !== Object.keys(record.outcomes).length) await this.save({...record, outcomes});
          if (!outcomes[20] && !this.model.issues[record.id] && at > Date.parse(nextDate(record.asOf, 70)))
            this.publish({issues: {...this.model.issues, [record.id]: 'Calendar coverage incomplete; outcome remains unscored.'}});
        } catch (error) {
          if (signal.aborted) throw error;
          this.publish({issues: {...this.model.issues, [record.id]: message(error)}});
        }
      }
    } catch (error) {if (!signal.aborted) this.publish({error: message(error)});}
  }
  stop() {this.controller?.abort();}
  async dispose() {this.stop(); await this.task; await this.tail.catch(() => {}); this.disposed = true; this.listeners.clear(); this.model = {...this.model, records: []}; this.dirty.clear();}
}
