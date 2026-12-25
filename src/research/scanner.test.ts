import { describe, expect, it, vi } from 'vitest';
import { AiScanner } from './scanner';
import { AiIntegration } from './integration';
import { AiScanStore, type AiArchive } from './store';
import type { AiSettings, TradeIdea } from './types';
import type { ExplorerData } from '../explorer/types';
import type { BarHistoryResult } from '../core/bar-history';
import { EXPLORER_NOW, explorerBars } from '../../e2e/support/explorer-bars';

const idea: TradeIdea = {direction: 'long', pattern: 'Breakout', summary: 'A consolidation.', trigger: 'Close above 100.', invalidation: 'Below 95.', entry: 100, stop: 95, target: 110};
function setup(count = 3) {
  const fixture = explorerBars('1Day');
  let at = EXPLORER_NOW, archive: AiArchive | undefined, saved: AiSettings | undefined;
  const history: Record<string, BarHistoryResult> = Object.fromEntries(Array.from({length: 15}, (_, i) => [`S${i}`, {bars: structuredClone(fixture.bars)}]));
  const data = {
    calendar: vi.fn(async () => fixture.sessions),
    ranking: vi.fn<ExplorerData['ranking']>(async session => ({session, rankedAt: at, universe: 15, covered: 15, reused: true,
      rows: Array.from({length: 15}, (_, i) => ({symbol: `S${i}`, name: `Stock ${i}`, rank: i + 1, state: 'pending', dollarVolume: 1000 - i, snapshot: fixture.snapshot}))})),
    bars: vi.fn<ExplorerData['bars']>(async symbols => Object.fromEntries(symbols.map(symbol => [symbol, history[symbol]]))),
  };
  const provider = {review: vi.fn(), reviewPosition: vi.fn(), models: vi.fn(async () => []), analyze: vi.fn(async () => ({idea, cost: .001}))};
  const store = {load: vi.fn(async () => archive), save: vi.fn(async (value: AiArchive) => {archive = structuredClone(value);})};
  const vault = {get: vi.fn(() => saved), set: vi.fn(async (_key: string, value: unknown) => {saved = value as AiSettings | undefined;}), assertUnlocked: vi.fn()};
  const render = vi.fn(() => 'data:image/png;base64,chart');
  const integration = new AiIntegration(vault, provider, async () => {});
  const create = () => new AiScanner(data, integration, store, render, () => at);
  const scanner = create();
  const configure = () => integration.configure({apiKey: 'synthetic-key', model: 'vendor/vision', count});
  return {scanner, integration, configure, data, provider, store, vault, render, create, history, fixture, setNow: (value: number) => {at = value;}};
}
describe('optional AI scanning', () => {
  it('shares single-symbol and volume scan results across concurrent work and reloads without changing the ranked list', async () => {
    const s = setup(2); await s.configure();
    const signal = () => new AbortController().signal;
    const [first, second] = await Promise.all([s.scanner.review('S0', signal()), s.scanner.review('S0', signal()), s.scanner.start()]);
    expect(first).toEqual(second); expect(s.provider.analyze).toHaveBeenCalledTimes(2);
    expect(s.scanner.model.rows.map(r => r.symbol)).toEqual(['S0', 'S1']);
    await s.scanner.dispose(); const next = s.create();
    await next.review('S0', signal()); expect(s.provider.analyze).toHaveBeenCalledTimes(2);
    await next.review('S2', signal()); expect(s.provider.analyze).toHaveBeenCalledTimes(3);
    expect(next.model.rows.map(r => r.symbol)).toEqual(['S0', 'S1']); await next.dispose();
  });
  it('cancels a single-chart review on key removal and rejects unsupported symbols before reading data', async () => {
    const s = setup(); await s.configure();
    await expect(s.scanner.review('BTC/USD', new AbortController().signal)).rejects.toThrow('stocks and ETFs');
    expect(s.data.bars).not.toHaveBeenCalled();
    let finish!: (value: {idea: TradeIdea; cost: number}) => void;
    s.provider.analyze.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const request = s.scanner.review('S0', new AbortController().signal), rejected = expect(request).rejects.toMatchObject({name: 'AbortError'});
    await vi.waitFor(() => expect(s.provider.analyze).toHaveBeenCalledTimes(1)); await s.integration.configure({}, true);
    finish({idea, cost: .002}); await rejected; expect(s.store.save).not.toHaveBeenCalled(); await s.scanner.dispose();
  });
  it('does no market/provider work until explicitly started and never puts keys in observable state', async () => {
    const s = setup(); await vi.waitFor(() => expect(s.scanner.model.loading).toBe(false));
    expect(s.data.ranking).not.toHaveBeenCalled(); expect(s.provider.analyze).not.toHaveBeenCalled(); expect(s.provider.models).not.toHaveBeenCalled();
    await s.configure(); expect(JSON.stringify(s.scanner.model)).not.toContain('synthetic-key'); expect(s.provider.analyze).not.toHaveBeenCalled();
    expect(s.vault.set).toHaveBeenCalledWith('openrouter', {apiKey: 'synthetic-key', model: 'vendor/vision', count: 3, scanEnabled: true, opinionsEnabled: true});
  });
  it('scans only the selected top volume symbols, uses shared daily reads and persists each result', async () => {
    const s = setup(12); await s.configure(); await s.scanner.start();
    expect(s.scanner.model.phase).toBe('done'); expect(s.provider.analyze).toHaveBeenCalledTimes(12);
    expect(s.data.bars.mock.calls.map(c => [c[0].length, c[1]])).toEqual([[10,'1Day'],[2,'1Day']]);
    expect(s.data.ranking.mock.calls[0][0].date).toBe('2026-09-16'); expect(s.data.ranking.mock.calls[0][2]).toBe(false);
    expect(s.scanner.model.rows.map(r => r.symbol)).toEqual(Array.from({length: 12}, (_, i) => `S${i}`));
    expect(s.store.save).toHaveBeenCalledTimes(13); expect(JSON.stringify(s.store.save.mock.calls)).not.toContain('synthetic-key');
  });
  it('reuses results after navigation/reload and only recharges for changed candles or model', async () => {
    const s = setup(2); await s.configure(); await s.scanner.start(); await s.scanner.dispose();
    const next = s.create(); await vi.waitFor(() => expect(next.model.loading).toBe(false));
    expect(next.model.rows[0].finding?.asOf).toBe('2026-09-17'); expect(s.provider.analyze).toHaveBeenCalledTimes(2);
    await next.start(); expect(s.provider.analyze).toHaveBeenCalledTimes(2); expect(next.model.rows.every(r => r.reused)).toBe(true);
    s.history.S0.bars = s.history.S0.bars.map((bar, i) => i === 0 ? {...bar, v: bar.v + 1} : bar);
    await next.start(); expect(s.provider.analyze).toHaveBeenCalledTimes(3);
    await s.integration.configure({model: 'other/vision', count: 2}); await next.start(); expect(s.provider.analyze).toHaveBeenCalledTimes(5);
  });
  it('excludes the incomplete current session and rejects missing or stale daily history before inference', async () => {
    const s = setup(); s.setNow(EXPLORER_NOW - 3600_000); await s.configure();
    s.history.S1 = {bars: s.fixture.bars.slice(0, 20)};
    s.history.S2 = {bars: s.fixture.bars.slice(0, -2)};
    await s.scanner.start();
    expect(s.provider.analyze).toHaveBeenCalledTimes(1);
    expect(s.scanner.model.rows[0].finding?.asOf).toBe('2026-09-16');
    expect(s.scanner.model.rows.slice(1).every(r => r.state === 'error')).toBe(true);
  });
  it('does not charge for stale fallback data when the market adapter reports a refresh error', async () => {
    const s = setup(1); await s.configure(); s.history.S0.error = 'Cannot reach Alpaca.'; await s.scanner.start();
    expect(s.provider.analyze).not.toHaveBeenCalled(); expect(s.scanner.model.rows[0].error).toBe('Cannot reach Alpaca.');
  });
  it('stops at the first provider error, resumes manually and reuses earlier successes', async () => {
    const s = setup(); await s.configure();
    s.provider.analyze.mockResolvedValueOnce({idea, cost: .001}).mockRejectedValueOnce(new Error('OpenRouter rate limit reached.'));
    await s.scanner.start(); expect(s.scanner.model.phase).toBe('error'); expect(s.provider.analyze).toHaveBeenCalledTimes(2);
    await s.scanner.start(); expect(s.scanner.model.phase).toBe('done'); expect(s.provider.analyze).toHaveBeenCalledTimes(4);
  });
  it('coalesces duplicate starts and fences a late response after stop/disposal', async () => {
    const s = setup(); await s.configure(); let finish!: (value: {idea: TradeIdea; cost: number}) => void;
    s.provider.analyze.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const task = s.scanner.start(); expect(s.scanner.start()).toBe(task);
    await vi.waitFor(() => expect(s.provider.analyze).toHaveBeenCalledTimes(1));
    const disposing = s.scanner.dispose(); finish({idea, cost: .001}); await disposing;
    expect(s.scanner.model.phase).toBe('stopped'); expect(s.scanner.model.rows[0].finding).toBeUndefined(); expect(s.provider.analyze).toHaveBeenCalledTimes(1);
    expect(s.store.save).toHaveBeenCalledTimes(1);
  });
  it('removing the key disables further paid work while retaining readable results', async () => {
    const s = setup(1); await s.configure(); await s.scanner.start();
    await s.integration.configure({model: '', count: 10}, true); await s.scanner.start();
    expect(s.provider.analyze).toHaveBeenCalledTimes(1); expect(s.vault.set).toHaveBeenLastCalledWith('openrouter', undefined);
    expect(s.integration.model.configured).toBe(false);
  });
  it('does not proceed to another charged request when result persistence fails', async () => {
    const s = setup(); await s.configure(); s.store.save.mockResolvedValueOnce().mockRejectedValueOnce(new Error('Storage full'));
    await s.scanner.start(); expect(s.provider.analyze).toHaveBeenCalledTimes(1); expect(s.scanner.model.error).toBe('Storage full');
  });
});
it('isolates AI archives by account and validates saved findings', async () => {
  const rows = new Map<string, unknown>();
  const db = {get: vi.fn(async (_store: string, key: string) => rows.get(key)), put: vi.fn(async (_store: string, value: any) => {rows.set(value.key, value);})};
  const account = {broker: 'alpaca', accountId: 'one', environment: 'paper' as const};
  const first = new AiScanStore(db, account), second = new AiScanStore(db, {...account, accountId: 'two'});
  const archive: AiArchive = {symbols: ['SPY'], model: 'vendor/vision', volumeDate: '2026-09-16', findings: [{symbol: 'SPY', model: 'vendor/vision', fingerprint: 'a'.repeat(64), asOf: '2026-09-17', createdAt: EXPLORER_NOW, idea, cost: null}]};
  await first.save(archive); expect(await first.load()).toMatchObject(archive); expect(await second.load()).toBeUndefined();
  archive.findings[0].idea = {...idea, stop: 101}; await first.save(archive); expect(await first.load()).toBeUndefined();
});
