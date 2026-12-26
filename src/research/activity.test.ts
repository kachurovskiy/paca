import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../core/database';
import { testCipher } from '../core/vault-test-fixtures';
import { AiActivity } from './activity';
import { activityEntry, unknownUsage, type AiActivityEntry } from './activity-types';
import { AiActivityStore } from './activity-store';
import { savedAiActivity } from './activity-history';
import { AiIntegration } from './integration';
import { OpenRouter } from './openrouter';
import type { AiProvider, AiFinding } from './types';
import type { PendingTrade, TradeOpinion } from './opinion-types';
import type { HeldPosition } from './position-types';

const at = Date.parse('2026-09-17T20:01:00Z'), fingerprint = 'a'.repeat(64);
const context = {action: 'trade' as const, model: 'test/vision', symbol: 'SPY', detail: 'buy entry · market', fingerprint};
const trade: PendingTrade = {symbol: 'SPY', side: 'buy', purpose: 'entry', type: 'market', quantity: 3, limitPrice: null, stopPrice: null, attachedStop: null, takeProfit: null, timeInForce: 'day', extendedHours: false};
const opinion: TradeOpinion = {verdict: 'supports', summary: 'Synthetic trade review.', entry: 'Near support.', protection: 'No known stop.', timing: 'Daily chart.', invalidation: 'Below support.', strengths: [], concerns: []};
const entry = (patch: Partial<AiActivityEntry> = {}): AiActivityEntry => ({...context, ...unknownUsage(), id: 'existing', startedAt: at, finishedAt: at + 1000, status: 'succeeded', source: 'request', summary: 'Synthetic trade review.', cost: .002, ...patch});
const signal = () => new AbortController().signal;
function fixture(initial: AiActivityEntry[] = []) {
  const entries = new Map(initial.map(e => [e.id, e]));
  const write = async (value: AiActivityEntry) => {entries.set(value.id, structuredClone(value));};
  const store = {load: vi.fn(async () => [...entries.values()]), save: vi.fn(write)};
  const activity = new AiActivity(store, undefined, () => at);
  const provider = {models: vi.fn(async () => []),
    analyze: vi.fn<AiProvider['analyze']>(async () => ({idea: {direction: 'none', pattern: 'No setup', summary: 'Synthetic alerts.', trigger: 'None', invalidation: 'None', entry: null, stop: null, target: null}, cost: .001})),
    review: vi.fn<AiProvider['review']>(async () => ({opinion, cost: .002})),
    reviewPosition: vi.fn<AiProvider['reviewPosition']>(async () => ({opinion: {assessment: 'caution', summary: 'Synthetic holding.', trend: 'Range.', protection: 'No stop.', invalidation: 'Support.', strengths: [], concerns: [], alerts: []}, cost: .003}))};
  const vault = {get: () => ({apiKey: 'private-api-key', model: 'test/vision'}), set: vi.fn(async () => {}), assertUnlocked: vi.fn()};
  const ai = new AiIntegration(vault, provider, async () => {}); const detach = ai.attachActivity(activity);
  return {entries, store, activity, provider, ai, write, detach};
}
describe('AI activity and costs', () => {
  it('records each provider request once with its action and allowlisted usage', async () => {
    const s = fixture();
    s.provider.review.mockImplementation(async (...args) => {
      expect(s.entries.size).toBe(1); expect([...s.entries.values()][0].status).toBe('running');
      args[6]?.({cost: .002, inputTokens: 1200, outputTokens: 99, generationId: 'gen-synthetic'}); return {opinion, cost: .002};
    });
    await s.ai.review('test/vision', trade, [], '', signal(), fingerprint);
    await s.ai.analyze('test/vision', 'AAPL', [], '', signal());
    await s.ai.reviewPosition('test/vision', {symbol: 'MSFT', side: 'long'} as HeldPosition, [], '', signal());
    const entries = [...s.entries.values()]; expect(entries.map(e => e.action)).toEqual(['trade', 'alerts', 'position']);
    expect(entries.reduce((sum, e) => sum + e.cost!, 0)).toBeCloseTo(.006);
    expect(entries[0]).toMatchObject({inputTokens: 1200, outputTokens: 99, generationId: 'gen-synthetic', summary: opinion.summary, fingerprint});
    expect(JSON.stringify(entries)).not.toContain('private-api-key'); s.ai.dispose(); await s.activity.dispose();
  });
  it('retains cost and tokens when a charged response fails schema validation', async () => {
    const s = fixture(); const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({id: 'gen-bad-json', usage: {cost: .004, prompt_tokens: 45, completion_tokens: 15},
      choices: [{finish_reason: 'stop', message: {content: 'invalid JSON'}}]})));
    const provider = new OpenRouter(request), ai = new AiIntegration({get: () => ({apiKey: 'private', model: 'test/vision'}), set: vi.fn(), assertUnlocked: vi.fn()}, provider, async () => {});
    ai.attachActivity(s.activity);
    await expect(ai.review('test/vision', trade, [], 'data:image/png;base64,synthetic', signal())).rejects.toThrow('invalid JSON');
    expect([...s.entries.values()][0]).toMatchObject({status: 'failed', cost: .004, inputTokens: 45, outputTokens: 15});
    ai.dispose(); s.ai.dispose(); await s.activity.dispose();
  });
  it('leaves network failures unknown and never persists raw error diagnostics', async () => {
    const s = fixture(); s.provider.review.mockRejectedValue(new Error('private-api-key provider diagnostic'));
    await expect(s.ai.review('test/vision', trade, [], '', signal())).rejects.toThrow();
    expect([...s.entries.values()][0]).toMatchObject({status: 'failed', cost: null, summary: ''});
    expect(JSON.stringify([...s.entries.values()])).not.toContain('private-api-key'); s.ai.dispose(); await s.activity.dispose();
  });
  it('keeps cancelled request charges and does not log requests cancelled while queued', async () => {
    const s = fixture(); let finish!: (value: {opinion: TradeOpinion; cost: number}) => void;
    s.provider.review.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const controller = new AbortController(), first = s.ai.review('test/vision', trade, [], '', controller.signal), queued = s.ai.analyze('test/vision', 'SPY', [], '', controller.signal);
    const rejected = expect(queued).rejects.toMatchObject({name: 'AbortError'});
    await vi.waitFor(() => expect(s.provider.review).toHaveBeenCalledTimes(1)); controller.abort(); finish({opinion, cost: .002});
    await first; await rejected; expect(s.entries.size).toBe(1); expect([...s.entries.values()][0]).toMatchObject({status: 'cancelled', cost: .002});
    expect(s.provider.analyze).not.toHaveBeenCalled(); s.ai.dispose(); await s.activity.dispose();
  });
  it('blocks spending on pre-request write failure and retains a zero-cost cancellation', async () => {
    const s = fixture(); await s.activity.flush(); s.store.save.mockRejectedValueOnce(new Error('disk full'));
    await expect(s.ai.review('test/vision', trade, [], '', signal())).rejects.toThrow('saved');
    expect(s.provider.review).not.toHaveBeenCalled(); await s.activity.retry();
    expect([...s.entries.values()][0]).toMatchObject({status: 'cancelled', cost: 0}); s.ai.dispose(); await s.activity.dispose();
  });
  it('returns a paid result despite a logging write failure and blocks the next spend until saved', async () => {
    const s = fixture(); s.provider.review.mockImplementation(async () => {s.store.save.mockRejectedValue(new Error('disk full')); return {opinion, cost: .002};});
    await expect(s.ai.review('test/vision', trade, [], '', signal())).resolves.toEqual({opinion, cost: .002});
    expect(s.activity.model.error).toContain('saved'); await expect(s.ai.review('test/vision', trade, [], '', signal())).rejects.toThrow('saved');
    expect(s.provider.review).toHaveBeenCalledTimes(1); s.store.save.mockImplementation(s.write); await s.activity.retry();
    expect([...s.entries.values()][0]).toMatchObject({status: 'succeeded', cost: .002}); s.ai.dispose(); await s.activity.dispose();
  });
  it('restores unfinished requests as interrupted with unknown cost and retains more than 200 records', async () => {
    const s = fixture(Array.from({length: 205}, (_, i) => entry({id: `prior-${i}`, status: 'running', cost: null, finishedAt: null})));
    await s.activity.flush(); expect(s.activity.model.entries).toHaveLength(205); expect(s.activity.model.entries.every(e => e.status === 'interrupted' && e.cost === null)).toBe(true);
    s.ai.dispose(); await s.activity.dispose();
  });
  it('keeps an in-flight request attached to its original account log', async () => {
    const first = fixture(), second = fixture(); let finish!: (value: {opinion: TradeOpinion; cost: number}) => void;
    first.provider.review.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const running = first.ai.review('test/vision', trade, [], '', signal());
    await vi.waitFor(() => expect(first.provider.review).toHaveBeenCalledTimes(1)); first.ai.attachActivity(second.activity); first.detach();
    finish({opinion, cost: .002}); await running; expect(first.entries.size).toBe(1); expect(second.entries.size).toBe(0);
    first.ai.dispose(); second.ai.dispose(); await first.activity.dispose(); await second.activity.dispose();
  });
});
describe('saved activity and encrypted storage', () => {
  it('includes retained results once and distinguishes symbols with identical chart fingerprints', async () => {
    const s = fixture([entry()]);
    const findings = ['SPY', 'AAPL'].map(symbol => ({symbol, fingerprint, model: 'test/vision', createdAt: at, cost: .001, asOf: '2026-09-17', idea: {summary: 'Old alert'}} as AiFinding));
    const source = () => savedAiActivity({load: async () => ({findings}), save: vi.fn()}, {load: async () => [], save: vi.fn()}, {load: async () => [], save: vi.fn()});
    const saved = await source(); expect(saved.entries).toHaveLength(2); expect(saved.entries[0].id).not.toBe(saved.entries[1].id);
    const log = new AiActivity(s.store, async () => ({entries: [...saved.entries, entry({id: 'saved-trade', source: 'saved'})], incomplete: false}));
    await log.flush(); expect(log.model.entries).toHaveLength(3); await log.dispose();
    const reloaded = new AiActivity(s.store, source); await reloaded.flush(); expect(reloaded.model.entries).toHaveLength(3);
    s.ai.dispose(); await s.activity.dispose(); await reloaded.dispose();
  });
  it('keeps the available history when a legacy archive fails', async () => {
    const history = await savedAiActivity({load: async () => {throw new Error('archive damaged');}, save: vi.fn()}, {load: async () => [], save: vi.fn()}, {load: async () => [], save: vi.fn()});
    expect(history.incomplete).toBe(true); expect(history.entries).toEqual([]);
  });
  it('encrypts billing data, isolates accounts, and strips unexpected fields', async () => {
    const name = `activity-${crypto.randomUUID()}`, db = await openDatabase(await testCipher(), name), raw = await openDB(name);
    const account = {broker: 'alpaca', accountId: 'private-account', environment: 'paper' as const};
    const store = new AiActivityStore(db, account);
    try {
      await store.save({...entry(), apiKey: 'never-store-this'} as AiActivityEntry);
      expect(await store.load()).toEqual([entry()]); expect(await new AiActivityStore(db, {...account, environment: 'live'}).load()).toEqual([]);
      const text = JSON.stringify(await raw.getAll('research'));
      for (const secret of ['private-account', 'SPY', 'test/vision', 'never-store-this', 'Synthetic']) expect(text).not.toContain(secret);
    } finally {db.close(); raw.close();}
  });
  it('does not convert missing or malformed usage into a reported zero', () => {
    const parsed = activityEntry({...entry(), cost: -1, inputTokens: Infinity, outputTokens: '123', generationId: '<private>'});
    expect(parsed).toMatchObject(unknownUsage()); expect(activityEntry(entry({cost: 0})).cost).toBe(0);
  });
});
