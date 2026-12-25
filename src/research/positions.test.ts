import { describe, expect, it, vi } from 'vitest';
import type { Order, Position } from '../core/types';
import type { AiProvider } from './types';
import { AiIntegration } from './integration';
import { PositionReviews } from './positions';
import { PositionResearchStore } from './position-store';
import { heldPosition, parsePositionOpinion, positionTerms, type HeldPosition, type PositionFinding, type PositionOpinion } from './position-types';
import { EXPLORER_NOW, explorerBars } from '../../e2e/support/explorer-bars';

const position: HeldPosition = {symbol: 'SPY', side: 'long', quantity: 10, averageEntry: 100, stops: []};
const opinion: PositionOpinion = {assessment: 'caution', summary: 'Near resistance.', trend: 'Range bound.', protection: 'No known stops.',
  invalidation: 'Below support.', strengths: [], concerns: ['Unconfirmed breakout'],
  alerts: [{price: 105, direction: 'up', label: 'Resistance', reason: 'Prior high.'}]};
const signal = () => new AbortController().signal;
function fixture() {
  const history = explorerBars('1Day'); let saved: PositionFinding[] = [];
  const data = {calendar: vi.fn(async () => history.sessions), bars: vi.fn(async () => ({SPY: {bars: history.bars}}))};
  const provider = {models: vi.fn(), analyze: vi.fn(), review: vi.fn(), reviewPosition: vi.fn<AiProvider['reviewPosition']>(async () => ({opinion, cost: .002}))};
  const ai = new AiIntegration({get: vi.fn(), set: vi.fn(async () => {}), assertUnlocked: vi.fn()}, provider, async () => {});
  const store = {load: vi.fn(async () => saved), save: vi.fn(async (value: PositionFinding[]) => {saved = structuredClone(value);})};
  const create = () => new PositionReviews(data, ai, store, () => 'data:image/png;base64,chart', () => EXPLORER_NOW);
  const service = create(), enable = () => ai.configure({apiKey: 'synthetic-key', model: 'test/vision'});
  return {service, ai, provider, data, store, create, enable, history};
}
describe('manual existing-position reviews', () => {
  it('stays manual and disabled without a key, coalesces identical reviews and reuses encrypted findings after reload', async () => {
    const s = fixture(); await Promise.resolve();
    expect(s.data.bars).not.toHaveBeenCalled();
    await expect(s.service.review(position, signal())).rejects.toMatchObject({name: 'AbortError'});
    await s.enable(); expect(s.provider.reviewPosition).not.toHaveBeenCalled();
    const [a, b] = await Promise.all([s.service.review(position, signal()), s.service.review(position, signal())]);
    expect(a).toEqual(b); expect(s.provider.reviewPosition).toHaveBeenCalledTimes(1); expect(a.asOf).toBe('2026-09-17');
    expect(a.bars).toEqual(s.provider.reviewPosition.mock.calls[0][3]);
    expect(new Date(a.bars.at(-1)!.time * 1000).toISOString().slice(0, 10)).toBe(a.asOf);
    expect(s.store.save.mock.calls[0][0][0].bars).toEqual(a.bars);
    expect(s.provider.review).not.toHaveBeenCalled(); expect(JSON.stringify(s.store.save.mock.calls)).not.toContain('synthetic-key');
    await s.service.dispose(); const next = s.create();
    s.data.bars.mockClear(); const restored = await next.saved('SPY');
    expect(s.data.bars).not.toHaveBeenCalled();
    expect(restored).toEqual(a);
    expect(await next.saved('QQQ')).toBeUndefined();
    expect(restored?.bars).toEqual(a.bars);
    expect(s.provider.reviewPosition).toHaveBeenCalledTimes(1);
    await next.review({...position, quantity: 11}, signal());
    await next.review({...position, side: 'short'}, signal());
    await next.review({...position, stops: [{type: 'stop', quantity: 10, stopPrice: 95, limitPrice: null, status: 'new'}]}, signal());
    expect(s.provider.reviewPosition).toHaveBeenCalledTimes(4);
    await s.ai.configure({model: 'other/vision'}); await next.review(position, signal()); expect(s.provider.reviewPosition).toHaveBeenCalledTimes(5);
    s.history.bars[0] = {...s.history.bars[0], v: s.history.bars[0].v + 1};
    await next.review(position, signal()); expect(s.provider.reviewPosition).toHaveBeenCalledTimes(6); await next.dispose();
  });
  it.each(['cancel', 'settings', 'dispose'] as const)('rejects late position results after %s', async mode => {
    const s = fixture(); await s.enable(); let finish!: (value: {opinion: PositionOpinion; cost: number}) => void;
    s.provider.reviewPosition.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const controller = new AbortController(), task = s.service.review(position, controller.signal), rejected = expect(task).rejects.toMatchObject({name: 'AbortError'});
    await vi.waitFor(() => expect(s.provider.reviewPosition).toHaveBeenCalledTimes(1));
    let disposed: Promise<void> | undefined;
    if (mode === 'cancel') controller.abort(); else if (mode === 'settings') await s.ai.configure({opinionsEnabled: false}); else disposed = s.service.dispose();
    finish({opinion, cost: .002}); await rejected; await disposed;
    expect(s.store.save).not.toHaveBeenCalled(); await s.service.dispose();
  });
  it('rejects stale data before spending and never automatically retries provider errors', async () => {
    const s = fixture(); await s.enable(); const last = s.history.bars.pop()!;
    await expect(s.service.review(position, signal())).rejects.toThrow('latest completed');
    expect(s.provider.reviewPosition).not.toHaveBeenCalled(); s.history.bars.push(last);
    s.provider.reviewPosition.mockRejectedValueOnce(new Error('Rate limited'));
    await expect(s.service.review(position, signal())).rejects.toThrow('Rate limited');
    expect(s.provider.reviewPosition).toHaveBeenCalledTimes(1); await s.service.review(position, signal());
    expect(s.provider.reviewPosition).toHaveBeenCalledTimes(2); await s.service.dispose();
  });
  it('retries persistence before spending again after storage failure', async () => {
    const s = fixture(); await s.enable(); s.store.save.mockRejectedValueOnce(new Error('Storage full'));
    await expect(s.service.review(position, signal())).rejects.toThrow('Storage full');
    await expect(s.service.saved('SPY')).rejects.toThrow('could not be saved');
    await s.service.review(position, signal()); expect(s.provider.reviewPosition).toHaveBeenCalledTimes(1); expect(s.store.save).toHaveBeenCalledTimes(2);
    await s.service.dispose();
  });
  it('restores the last explicitly requested review even when it reused an older cached result, without needing AI enabled', async () => {
    const s = fixture(); await s.enable();
    const first = await s.service.review(position, signal());
    await s.service.review({...position, quantity: 9}, signal());
    expect((await s.service.saved('SPY'))?.position.quantity).toBe(9);
    await s.service.review(position, signal());
    expect(s.provider.reviewPosition).toHaveBeenCalledTimes(2);
    await s.service.dispose(); await s.ai.configure({opinionsEnabled: false});
    const next = s.create(); s.data.bars.mockClear();
    expect(await next.saved('SPY')).toEqual(first);
    expect(s.data.bars).not.toHaveBeenCalled();
    await next.dispose(); expect(await next.saved('SPY')).toBeUndefined();
  });
});
describe('position research boundary', () => {
  it('uses the held side and remaining quantities, preserving uncertain stop states without disclosing broker identifiers', () => {
    const holding = {symbol: 'SPY', side: 'short', qty: -10, avgEntryPrice: 100, currentPrice: 90, marketValue: -900, unrealizedPl: 100, unrealizedPlpc: .1} as Position;
    const stop: Order = {id: 'private-stop', clientOrderId: 'private-order', symbol: 'SPY', side: 'buy', type: 'stop_limit',
      qty: 6, filledQty: 1, stopPrice: 105, limitPrice: 106, status: 'pending_cancel', submittedAt: ''};
    const terms = heldPosition(holding, [stop, {...stop, id: 'finished', status: 'filled'}, {...stop, id: 'wrong-side', side: 'sell'}]);
    expect(terms).toEqual({...position, side: 'short', stops: [{type: 'stop_limit', quantity: 5, stopPrice: 105, limitPrice: 106, status: 'pending_cancel'}]});
    expect(JSON.stringify(terms)).not.toContain('private-'); expect(terms).not.toHaveProperty('unrealizedPl');
    expect(positionTerms({...terms, accountId: 'private-account'} as HeldPosition)).toEqual(terms);
    expect(() => heldPosition({...holding, assetClass: 'crypto'}, [])).toThrow('stocks and ETFs');
  });
  it.each([{assessment: 'sell_now'}, {summary: ''}, {strengths: 'great'}, {alerts: [{price: -1}]}, {alerts: [{price: 100, direction: 'buy', label: 'Bad', reason: 'Bad'}]}, {alerts: undefined}])('rejects invalid structured research', patch => {
    expect(() => parsePositionOpinion({...opinion, ...patch})).toThrow();
  });
  it('isolates archives by account and environment and validates restored suggestions', async () => {
    const rows = new Map<string, unknown>();
    const db = {get: vi.fn(async (_: string, key: string) => rows.get(key)), put: vi.fn(async (_: string, value: any) => {rows.set(value.key, value);})};
    const account = {broker: 'alpaca', accountId: 'one', environment: 'paper' as const};
    const store = new PositionResearchStore(db, account), other = new PositionResearchStore(db, {...account, accountId: 'two'}), live = new PositionResearchStore(db, {...account, environment: 'live'});
    const findings = [{position, opinion, fingerprint: 'a'.repeat(64), model: 'test/vision', asOf: '2026-09-17', createdAt: EXPLORER_NOW, cost: .002}];
    await store.save(findings); expect(await store.load()).toEqual(findings); expect(await other.load()).toEqual([]); expect(await live.load()).toEqual([]);
    await store.save([{...findings[0], opinion: {...opinion, alerts: [{...opinion.alerts[0], price: NaN}]}}]); await expect(store.load()).rejects.toThrow();
  });
  it('round-trips exact chart evidence and rejects damaged, unordered or mismatched snapshots', async () => {
    const s = fixture(); await s.enable(); const finding = await s.service.review(position, signal());
    let row: unknown;
    const db = {get: vi.fn(async () => row), put: vi.fn(async (_: string, value: unknown) => {row = structuredClone(value);})};
    const store = new PositionResearchStore(db, {broker: 'alpaca', accountId: 'snapshot', environment: 'paper'});
    await store.save([finding]); expect(await store.load()).toEqual([finding]);
    for (const patch of [{bars: []}, {asOf: '2026-09-16'}, {bars: [...finding.bars].reverse()},
      {bars: finding.bars.map((b, i) => i ? b : {...b, low: b.high + 1})}]) {
      await store.save([{...finding, ...patch}]); await expect(store.load()).rejects.toThrow('Invalid saved position candles');
    }
    await s.service.dispose();
  });
});
