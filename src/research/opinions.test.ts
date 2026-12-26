import { describe, expect, it, vi } from 'vitest';
import { AiIntegration } from './integration';
import type { AiProvider } from './types';
import { TradeOpinions } from './opinions';
import { OpinionStore } from './opinion-store';
import { pendingTrades, parseOpinion, tradeTerms, type OpinionFinding, type PendingTrade, type TradeOpinion } from './opinion-types';
import type { Order, Position } from '../core/types';
import { EXPLORER_NOW, explorerBars } from '../../e2e/support/explorer-bars';
import { TradeEvaluation } from './evaluation';
import type { EvaluationRecord } from './evaluation-types';

const trade: PendingTrade = {symbol: 'SPY', side: 'buy', purpose: 'entry', type: 'limit', quantity: 10, limitPrice: 100,
  stopPrice: null, attachedStop: 95, takeProfit: null, timeInForce: 'day', extendedHours: false};
const opinion: TradeOpinion = {verdict: 'caution', summary: 'Wait for confirmation.', entry: 'Near resistance.', protection: 'Stop under support.',
  timing: 'Daily bars cannot show a current spread.', invalidation: 'Below support.', strengths: ['Consolidation'], concerns: ['No breakout yet']};
const order: Order = {id: 'one', symbol: 'SPY', side: 'buy', type: 'limit', status: 'new', qty: 10, filledQty: 0, submittedAt: '', limitPrice: 100, timeInForce: 'day'};
function fixture(journaling = false) {
  const history = explorerBars('1Day'); let at = EXPLORER_NOW, saved: OpinionFinding[] = [];
  const data = {calendar: vi.fn(async () => history.sessions), bars: vi.fn(async () => ({SPY: {bars: history.bars}}))};
  const provider = {models: vi.fn(async () => []), analyze: vi.fn(), reviewPosition: vi.fn(), review: vi.fn<AiProvider['review']>(async () => ({opinion, cost: .002}))};
  const vault = {get: vi.fn(), set: vi.fn(async () => {}), assertUnlocked: vi.fn()};
  const ai = new AiIntegration(vault, provider, async () => {});
  const store = {load: vi.fn(async () => saved), save: vi.fn(async (value: OpinionFinding[]) => {saved = structuredClone(value);})};
  const entries = new Map<string, EvaluationRecord>();
  const journalStore = {load: vi.fn(async () => [...entries.values()]), save: vi.fn(async (r: EvaluationRecord) => {entries.set(r.id, structuredClone(r));})};
  const journal = journaling ? new TradeEvaluation(data, journalStore, () => at) : undefined;
  const create = () => new TradeOpinions(data, ai, store, () => 'data:image/png;base64,chart', () => at, journal);
  const service = create(), enable = () => ai.configure({apiKey: 'synthetic-key', model: 'test/vision'});
  const sync = (t = trade) => service.update(new Map([['one', t]]));
  return {service, ai, provider, data, store, vault, create, enable, sync, history, journal, journalStore, entries, advance: () => {at += 16 * 60_000;}};
}
const signal = () => new AbortController().signal;
describe('forward evaluation capture', () => {
  it('durably captures inputs before the paid request and never duplicates cache hits or records exits', async () => {
    const s = fixture(true); await s.enable();
    s.provider.review.mockImplementation(async () => {
      expect(s.entries.size).toBe(1); expect([...s.entries.values()][0].state).toBe('pending'); return {opinion, cost: .002};
    });
    await s.service.review(trade, signal());
    const entry = [...s.entries.values()][0]; expect(entry.state).toBe('reviewed'); expect(entry.bars).toHaveLength(117); expect(entry.prompt).toContain('pending stock trade');
    await s.service.review(trade, signal()); expect(s.entries.size).toBe(1); expect(s.provider.review).toHaveBeenCalledTimes(1);
    s.provider.review.mockResolvedValue({opinion, cost: .002});
    await s.service.review({...trade, purpose: 'exit'}, signal()); expect(s.entries.size).toBe(1);
    await s.service.dispose(); await s.journal!.dispose();
  });
  it('will not spend credits when the pre-request snapshot cannot be saved', async () => {
    const s = fixture(true); await s.enable(); s.journalStore.save.mockRejectedValueOnce(new Error('disk full'));
    await expect(s.service.review(trade, signal())).rejects.toThrow('saved'); expect(s.provider.review).not.toHaveBeenCalled();
    await s.service.dispose(); await s.journal!.dispose();
  });
  it('retries a failed result write without repeating the paid review', async () => {
    const s = fixture(true); await s.enable();
    s.provider.review.mockImplementation(async () => {s.journalStore.save.mockRejectedValueOnce(new Error('disk full')); return {opinion, cost: .002};});
    await expect(s.service.review(trade, signal())).rejects.toThrow('saved');
    await s.service.review(trade, signal()); expect(s.provider.review).toHaveBeenCalledTimes(1);
    expect([...s.entries.values()][0].state).toBe('reviewed'); await s.service.dispose(); await s.journal!.dispose();
  });
  it('keeps cancelled and failed attempts without inventing actionable verdicts', async () => {
    const s = fixture(true); await s.enable(); const controller = new AbortController();
    s.provider.review.mockImplementation(async () => {controller.abort(); return {opinion, cost: .002};});
    await expect(s.service.review(trade, controller.signal)).rejects.toMatchObject({name: 'AbortError'});
    s.provider.review.mockRejectedValue(new Error('rate limit'));
    await expect(s.service.review(trade, signal())).rejects.toThrow('rate limit');
    expect([...s.entries.values()].map(r => r.state)).toEqual(['cancelled', 'failed']);
    expect([...s.entries.values()].every(r => !r.opinion)).toBe(true); await s.service.dispose(); await s.journal!.dispose();
  });
});
describe('trade opinions', () => {
  it('does no paid or market work without configuration, then reviews pending orders automatically', async () => {
    const s = fixture(); s.sync(); await Promise.resolve(); expect(s.data.bars).not.toHaveBeenCalled();
    await s.enable(); await vi.waitFor(() => expect(s.service.model.rows.one.state).toBe('done'));
    expect(s.provider.review).toHaveBeenCalledTimes(1); expect(s.provider.review.mock.calls[0][2]).toEqual(trade);
    expect(JSON.stringify(s.service.model)).not.toContain('synthetic-key'); await s.service.dispose();
  });
  it('reuses reviews across polling, daily checks, concurrent ticket reviews and reloads', async () => {
    const s = fixture(); await s.enable();
    const [first, second] = await Promise.all([s.service.review(trade, signal()), s.service.review(trade, signal())]);
    expect(first).toEqual(second); expect(s.provider.review).toHaveBeenCalledTimes(1);
    s.sync(); await vi.waitFor(() => expect(s.service.model.rows.one.state).toBe('done'));
    s.advance(); s.sync(); await vi.waitFor(() => expect(s.service.model.running).toBe(false));
    expect(s.provider.review).toHaveBeenCalledTimes(1); await s.service.dispose();
    const reloaded = s.create(); await reloaded.review(trade, signal()); expect(s.provider.review).toHaveBeenCalledTimes(1);
    await reloaded.review({...trade, quantity: 9}, signal()); expect(s.provider.review).toHaveBeenCalledTimes(2);
    s.history.bars = s.history.bars.map((bar, i) => i === 0 ? {...bar, v: bar.v + 1} : bar); await reloaded.review(trade, signal()); expect(s.provider.review).toHaveBeenCalledTimes(3);
    await reloaded.dispose();
  });
  it('discards a late response after an order fills or is removed', async () => {
    const s = fixture(); await s.enable(); let finish!: (value: {opinion: TradeOpinion; cost: number}) => void;
    s.provider.review.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    s.sync(); await vi.waitFor(() => expect(s.provider.review).toHaveBeenCalledTimes(1));
    s.service.update(new Map()); finish({opinion, cost: .002});
    await vi.waitFor(() => expect(s.service.model.running).toBe(false));
    expect(s.service.model.rows).toEqual({}); expect(s.store.save).not.toHaveBeenCalled(); await s.service.dispose();
  });
  it('aborts draft work and clears obsolete order opinions when settings change', async () => {
    const s = fixture(); await s.enable(); let finish!: (value: {opinion: TradeOpinion; cost: number}) => void;
    s.provider.review.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const pending = s.service.review(trade, signal()); const rejected = expect(pending).rejects.toMatchObject({name: 'AbortError'});
    await vi.waitFor(() => expect(s.provider.review).toHaveBeenCalledTimes(1));
    await s.ai.configure({opinionsEnabled: false}); finish({opinion, cost: .002}); await rejected;
    expect(s.store.save).not.toHaveBeenCalled(); expect(s.service.model.rows).toEqual({}); await s.service.dispose();
  });
  it('pauses on a provider failure until explicit retry instead of retrying on each portfolio refresh', async () => {
    const s = fixture(); await s.enable(); s.provider.review.mockRejectedValueOnce(new Error('Rate limited'));
    s.sync(); await vi.waitFor(() => expect(s.service.model.error).toBe('Rate limited'));
    s.advance(); s.sync(); await Promise.resolve(); expect(s.provider.review).toHaveBeenCalledTimes(1);
    s.service.retry(); await vi.waitFor(() => expect(s.service.model.rows.one.state).toBe('done'));
    expect(s.provider.review).toHaveBeenCalledTimes(2); await s.service.dispose();
  });
  it('retains a paid result in memory when persistence fails and retries saving before further paid requests', async () => {
    const s = fixture(); await s.enable(); s.store.save.mockRejectedValueOnce(new Error('Storage full'));
    s.sync(); await vi.waitFor(() => expect(s.service.model.error).toBe('Storage full'));
    s.service.retry(); await vi.waitFor(() => expect(s.service.model.rows.one.state).toBe('done'));
    expect(s.provider.review).toHaveBeenCalledTimes(1); await s.service.dispose();
  });
  it('rejects insufficient or out-of-date candles before a paid request', async () => {
    const s = fixture(); await s.enable(); s.history.bars.splice(-2);
    await expect(s.service.review(trade, signal())).rejects.toThrow('latest completed');
    expect(s.provider.review).not.toHaveBeenCalled(); await s.service.dispose();
  });
});
describe('order review boundary', () => {
  it('excludes broker identifiers and handles partial fills, attached stops, exits and pending transitions', () => {
    const stop = {...order, id: 'stop', side: 'sell' as const, type: 'stop', status: 'held', stopPrice: 95, parentOrderId: order.id};
    const parent = {...order, filledQty: 3, legs: [stop], clientOrderId: 'private-id'};
    const targets = pendingTrades([parent, stop, {...order, id: 'canceled', status: 'canceled'}, {...order, id: 'canceling', status: 'pending_cancel'}], []);
    expect([...targets.keys()]).toEqual(['one']); expect(targets.get('one')).toMatchObject({quantity: 7, attachedStop: 95, purpose: 'entry'});
    expect(JSON.stringify([...targets.values()])).not.toContain('private-id');
    const position = {symbol: 'SPY', side: 'long', qty: 10} as Position;
    expect(pendingTrades([{...stop, status: 'new'}], [position]).get('stop')?.purpose).toBe('protection');
    expect(pendingTrades([{...order, side: 'sell'}], [position]).get('one')?.purpose).toBe('exit');
    expect(pendingTrades([{...order, side: 'sell', qty: 20}], [position]).get('one')?.purpose).toBe('mixed');
    expect(pendingTrades([{...order, qty: null}, {...order, id: 'crypto', symbol: 'BTC/USD'}], []).size).toBe(0);
    expect(tradeTerms({...trade, accountId: 'private'} as PendingTrade)).toEqual(trade);
  });
  it.each([{verdict: 'buy_now'}, {concerns: ['x'.repeat(801)]}, {entry: ''}, {strengths: 'good'}, {summary: null}])('rejects malformed structured opinions', patch => {
    expect(() => parseOpinion({...opinion, ...patch})).toThrow('invalid trade opinion');
  });
  it('separates persisted results by account and validates their contents', async () => {
    const rows = new Map<string, unknown>();
    const db = {get: vi.fn(async (_: string, key: string) => rows.get(key)), put: vi.fn(async (_: string, value: any) => {rows.set(value.key, value);})};
    const first = new OpinionStore(db, {broker: 'alpaca', accountId: 'one', environment: 'paper'});
    const other = new OpinionStore(db, {broker: 'alpaca', accountId: 'two', environment: 'paper'});
    const findings = [{trade, opinion, fingerprint: 'a'.repeat(64), model: 'test/vision', asOf: '2026-09-17', createdAt: EXPLORER_NOW, cost: .002}];
    await first.save(findings); expect(await first.load()).toEqual(findings); expect(await other.load()).toEqual([]);
    await first.save([{...findings[0], trade: {...trade, quantity: 0}}]); await expect(first.load()).rejects.toThrow();
  });
});
