import 'fake-indexeddb/auto';
import { openDB } from 'idb';
import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../core/database';
import { testCipher } from '../core/vault-test-fixtures';
import { calendarTimeToUtc, nextDate } from '../core/exchange-session';
import { candles } from '../core/candles';
import type { Candle, MarketSession } from '../core/types';
import { explorerBars, EXPLORER_NOW } from '../../e2e/support/explorer-bars';
import { EvaluationStore } from './evaluation-store';
import { TradeEvaluation } from './evaluation';
import { evaluateOutcome, paperOutcome } from './evaluation-outcomes';
import { evaluationReport, liftInterval } from './evaluation-report';
import { evaluationRecord, type EvaluationRecord } from './evaluation-types';

const opinion = {verdict: 'supports' as const, summary: 'Synthetic evidence.', entry: 'Near support.', protection: 'Known stop.', timing: 'Daily horizon.',
  invalidation: 'Below support.', strengths: ['Trend'], concerns: []};
const capturedBars = candles(explorerBars('1Day', true).bars);
function record(): EvaluationRecord {
  return {id: 'review-one', sequence: 1, fingerprint: 'a'.repeat(64), model: 'test/vision', promptVersion: 'pending-trade-v1', prompt: 'Synthetic prompt', image: 'data:image/png;base64,synthetic', responseSchema: '{}', rulesVersion: 1,
    trade: {symbol: 'XYZ', side: 'buy', purpose: 'entry', type: 'market', quantity: 3, limitPrice: null, stopPrice: null,
      attachedStop: null, takeProfit: null, timeInForce: 'day', extendedHours: false},
    bars: structuredClone(capturedBars), asOf: '2026-09-17', startedAt: EXPLORER_NOW, completedAt: EXPLORER_NOW + 1000,
    state: 'reviewed', opinion, cost: .002, outcomes: {}};
}
const bar = (date: string, open = 100, close = 102, low = 99, high = 103): Candle => ({time: calendarTimeToUtc(date, '00:00') / 1000, open, close, low, high, volume: 1000});
const futureFixture = (() => {
  const sessions: MarketSession[] = [];
  for (let date = '2026-09-18'; sessions.length < 25; date = nextDate(date, 1)) {
    if ([0, 6].includes(new Date(date).getUTCDay())) continue;
    sessions.push({date, open: calendarTimeToUtc(date, '09:30'), close: calendarTimeToUtc(date, '16:00')});
  }
  const bars = sessions.map(s => bar(s.date)), benchmark = sessions.map(s => bar(s.date, 100, 101));
  return {sessions, bars, benchmark, now: Date.parse('2026-11-01T12:00:00Z')};
})();
const future = () => structuredClone(futureFixture);
describe('forward trade outcomes', () => {
  it('uses the next exchange date, completed sessions, fixed costs and same-direction benchmark', () => {
    const r = record(), f = future(), o = evaluateOutcome(r, 5, f.bars, f.benchmark, f.sessions, f.now)!;
    expect(o).toMatchObject({entryDate: '2026-09-18', exitDate: '2026-09-24', entry: 100, exit: 102});
    expect(o.netReturn).toBeCloseTo(.018); expect(o.benchmarkReturn).toBeCloseTo(.008); expect(o.adverse).toBeCloseTo(.01);
    expect(o.bars).toHaveLength(5);
    r.trade.side = 'sell'; const short = evaluateOutcome(r, 5, f.bars, f.benchmark, f.sessions, f.now)!;
    expect(short.netReturn).toBeCloseTo(-.022); expect(short.benchmarkReturn).toBeCloseTo(-.012); expect(short.adverse).toBeCloseTo(.03);
  });
  it('never scores a daily open before the verdict, even if the request started earlier', () => {
    const r = record(), f = future(); r.completedAt = calendarTimeToUtc('2026-09-18', '10:00');
    expect(evaluateOutcome(r, 1, f.bars, f.benchmark, f.sessions, f.now)?.entryDate).toBe('2026-09-21');
    r.completedAt = calendarTimeToUtc('2026-09-18', '08:00');
    expect(evaluateOutcome(r, 1, f.bars, f.benchmark, f.sessions, f.now)?.entryDate).toBe('2026-09-21');
  });
  it('waits for the entire exchange date, skips holidays and does not compress missing bars into a shorter horizon', () => {
    const r = record(), f = future();
    expect(evaluateOutcome(r, 1, f.bars, f.benchmark, f.sessions, calendarTimeToUtc('2026-09-18', '17:00'))).toBeNull();
    expect(evaluateOutcome(r, 5, f.bars, f.benchmark, f.sessions.slice(0, 4), f.now)).toBeNull();
    expect(() => evaluateOutcome(r, 5, f.bars.filter((_, i) => i !== 2), f.benchmark, f.sessions, f.now)).toThrow('Missing');
    expect(evaluateOutcome(r, 5, f.bars, f.benchmark, f.sessions.filter((_, i) => i !== 2), f.now)?.exitDate).toBe('2026-09-25');
  });
  it('leaves unavailable benchmark and invalid prices unscored', () => {
    const r = record(), f = future();
    expect(() => evaluateOutcome(r, 1, f.bars, [], f.sessions, f.now)).toThrow('Missing');
    expect(() => evaluateOutcome(r, 1, [{...f.bars[0], low: 0}], f.benchmark, f.sessions, f.now)).toThrow('invalid');
    expect(evaluateOutcome({...r, state: 'cancelled'}, 1, f.bars, f.benchmark, f.sessions, f.now)).toBeNull();
  });
});
describe('order-term replay', () => {
  const anchor = record().bars.at(-1)!;
  it('does not fill an untouched limit; day orders expire while GTC can enter later', () => {
    const r = record(); r.trade = {...r.trade, type: 'limit', limitPrice: 98};
    const bars = [bar('2026-09-18'), bar('2026-09-21', 97, 100, 96, 101)];
    expect(paperOutcome(r, bars, anchor).state).toBe('unfilled'); r.trade.timeInForce = 'gtc';
    expect(paperOutcome(r, bars, anchor)).toMatchObject({state: 'filled', entry: 97, exit: 100});
  });
  it('fills gap stop entries at the open and attached stop gaps at the worse open', () => {
    const r = record(); r.trade = {...r.trade, type: 'stop', stopPrice: 105, attachedStop: 99};
    const result = paperOutcome(r, [bar('2026-09-18', 110, 111, 109, 112), bar('2026-09-21', 95, 98, 94, 99)], anchor);
    expect(result).toMatchObject({state: 'filled', entry: 110, exit: 95}); expect(result.netReturn).toBeCloseTo(95 / 110 - 1 - .002);
  });
  it('excludes unknown entry/exit ordering and simultaneous stop/target touches', () => {
    const r = record(); r.trade = {...r.trade, type: 'limit', limitPrice: 100, attachedStop: 95};
    expect(paperOutcome(r, [bar('2026-09-18', 102, 101, 94, 103)], anchor).state).toBe('ambiguous');
    r.trade = {...r.trade, type: 'market', limitPrice: null, takeProfit: 110};
    expect(paperOutcome(r, [bar('2026-09-18', 100, 102, 94, 111)], anchor).state).toBe('ambiguous');
  });
  it('handles short limits and profit targets', () => {
    const r = record(); r.trade = {...r.trade, side: 'sell', type: 'limit', limitPrice: 100, takeProfit: 95};
    const o = paperOutcome(r, [bar('2026-09-18', 101, 96, 94, 102)], anchor);
    expect(o).toMatchObject({state: 'filled', entry: 101, exit: 95}); expect(o.netReturn).toBeGreaterThan(0);
  });
  it('adjusts historical order prices consistently across a split', () => {
    const r = record(); r.trade = {...r.trade, type: 'limit', limitPrice: 100};
    const adjusted = {...anchor, open: anchor.open / 2, high: anchor.high / 2, low: anchor.low / 2, close: anchor.close / 2};
    expect(paperOutcome(r, [bar('2026-09-18', 51, 52, 50.5, 53)], adjusted).state).toBe('unfilled');
    expect(paperOutcome(r, [bar('2026-09-18')], {...anchor, high: 999}).state).toBe('unsupported');
  });
  it.each([{type: 'stop_limit', stopPrice: 101, limitPrice: 102}, {extendedHours: true}, {timeInForce: 'ioc'}])('declines unsupported order semantics %j', patch => {
    const r = record(); Object.assign(r.trade, patch); expect(paperOutcome(r, [bar('2026-09-18')], anchor).state).toBe('unsupported');
  });
});
describe('evaluation reports', () => {
  function scored(id: string, verdict: 'supports' | 'opposes', entryDate: string, value: number): EvaluationRecord {
    const r = record(), f = future(); r.id = id; r.trade.symbol = id.toUpperCase(); r.opinion = {...opinion, verdict};
    r.outcomes[5] = {...evaluateOutcome(r, 5, f.bars, f.benchmark, f.sessions, f.now)!, entryDate, netReturn: value, benchmarkReturn: 0}; return r;
  }
  it('counts the first completed opportunity only, keeping failures and repeats visible', () => {
    const one = scored('abc', 'opposes', '2026-09-18', -.02), duplicate = {...one, id: 'later', sequence: 2, opinion};
    const report = evaluationReport([duplicate, one, {...record(), id: 'failed', state: 'failed'}], 5);
    expect(report.samples).toHaveLength(1); expect(report.samples[0].record.id).toBe('abc');
    expect(report.duplicates).toBe(1); expect(report.incomplete).toBe(1); expect(report.conclusion).toBe('Inconclusive');
  });
  it('matches random acceptance by date block and side instead of comparing different market exposures', () => {
    const one = scored('abc', 'supports', '2026-09-18', .04), two = scored('def', 'opposes', '2026-09-18', .02), short = scored('ghi', 'opposes', '2026-09-18', -.5);
    short.trade.side = 'sell'; const report = evaluationReport([one, two, short], 5);
    expect(report.baselines[2].count).toBe(1); expect(report.baselines[2].mean).toBeCloseTo(.03); expect(report.lift).toBeCloseTo(.01);
    expect(report.interval).toBeNull();
  });
  it('requires time coverage and both accepted/rejected observations before estimating uncertainty', () => {
    const rows = Array.from({length: 80}, (_, i) => scored(`sym${i}`, i % 2 ? 'supports' : 'opposes', '2026-09-18', .01));
    expect(evaluationReport(rows, 5).interval).toBeNull();
    rows.forEach((r, i) => {r.outcomes[5]!.entryDate = nextDate('2026-01-01', Math.floor(i / 2) * 4);});
    const report = evaluationReport(rows, 5); expect(report.interval).toEqual([0, 0]); expect(report.conclusion).toBe('Inconclusive');
    expect(liftInterval(report.samples)).toEqual(report.interval);
  });
  it.each([1, -1])('detects a consistent synthetic lift of sign %s without mixing date or side exposure', sign => {
    const rows = Array.from({length: 100}, (_, i) => scored(`sym${i}`, i % 2 ? 'supports' : 'opposes', nextDate('2026-01-01', Math.floor(i / 2) * 4), sign * (i % 2 ? .01 : -.01)));
    const report = evaluationReport(rows, 5);
    expect(report.lift).toBeCloseTo(sign * .01); expect(report.interval![0]).toBeCloseTo(sign * .01); expect(report.interval![1]).toBeCloseTo(sign * .01);
    expect(report.conclusion).toContain(sign > 0 ? 'Positive estimated lift' : 'Negative estimated lift');
  });
});
describe('encrypted evaluation journal', () => {
  it('survives reopening, separates accounts, keeps immutable evidence and encrypts all inputs', async () => {
    const name = `evaluation-${crypto.randomUUID()}`, cipher = await testCipher(); let db = await openDatabase(cipher, name);
    const account = {broker: 'alpaca', accountId: 'private-account', environment: 'paper' as const};
    const r = record(), store = new EvaluationStore(db, account); await store.save(r);
    await expect(store.save({...r, prompt: 'Changed prompt'})).rejects.toThrow('immutable');
    await expect(store.save({...r, opinion: {...opinion, verdict: 'opposes'}})).rejects.toThrow('immutable');
    db.close(); db = await openDatabase(cipher, name); const raw = await openDB(name);
    try {
      expect(await new EvaluationStore(db, account).load()).toEqual([r]);
      expect(await new EvaluationStore(db, {...account, accountId: 'different'}).load()).toEqual([]);
      const text = JSON.stringify(await raw.getAll('research'));
      for (const secret of ['private-account', 'Synthetic prompt', 'XYZ', 'test/vision']) expect(text).not.toContain(secret);
    } finally {db.close(); raw.close();}
  });
  it('rejects malformed snapshots and results', () => {
    expect(() => evaluationRecord({...record(), bars: []})).toThrow();
    expect(() => evaluationRecord({...record(), completedAt: 0})).toThrow();
    expect(() => evaluationRecord({...record(), trade: {...record().trade, purpose: 'exit'}})).toThrow();
  });
  function service() {
    const r = record(), f = future(), saved = new Map<string, EvaluationRecord>(); let at = EXPLORER_NOW;
    const raw = (b: Candle) => ({t: new Date(b.time * 1000).toISOString(), o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume});
    const data = {calendar: vi.fn(async () => f.sessions), bars: vi.fn(async () => ({XYZ: {bars: [...r.bars, ...f.bars].map(raw)}, SPY: {bars: f.benchmark.map(raw)}}))};
    const store = {load: vi.fn(async () => [...saved.values()]), save: vi.fn(async (value: EvaluationRecord) => {saved.set(value.id, structuredClone(value));})};
    const journal = new TradeEvaluation(data, store, () => at);
    return {r, f, data, store, journal, saved, advance: () => {at = f.now;}};
  }
  it('records before outcomes, refreshes all horizons without AI, and preserves settled evidence', async () => {
    const s = service(), id = await s.journal.begin(s.r.trade, s.r.model, s.r.fingerprint, s.r.bars, s.r.asOf, s.r.image);
    expect(s.saved.get(id)?.state).toBe('pending'); expect(s.data.bars).not.toHaveBeenCalled();
    await s.journal.finish(id, {opinion, cost: .002}, s.r.completedAt!); s.advance(); await s.journal.refresh();
    expect(Object.keys(s.saved.get(id)!.outcomes)).toEqual(['1', '5', '20']);
    await s.journal.refresh(); expect(s.data.bars).toHaveBeenCalledTimes(1); await s.journal.dispose();
  });
  it('retains failed and cancelled attempts and does not evict records at the opinion-cache limit', async () => {
    const s = service();
    for (let i = 0; i < 201; i++) {
      const id = await s.journal.begin(s.r.trade, s.r.model, s.r.fingerprint, s.r.bars, s.r.asOf, s.r.image); await s.journal.abandon(id, i % 2 === 0);
    }
    expect(s.saved.size).toBe(201); expect(s.journal.model.records.filter(r => r.state === 'cancelled')).toHaveLength(101);
    await s.journal.refresh(); expect(s.data.bars).not.toHaveBeenCalled(); await s.journal.dispose();
  });
  it('keeps unsaved results available for retry without changing their timestamp or verdict', async () => {
    const s = service(), id = await s.journal.begin(s.r.trade, s.r.model, s.r.fingerprint, s.r.bars, s.r.asOf, s.r.image);
    s.store.save.mockRejectedValueOnce(new Error('disk full'));
    await expect(s.journal.finish(id, {opinion, cost: .002}, s.r.completedAt!)).rejects.toThrow('saved');
    expect(s.journal.model.records[0].state).toBe('reviewed'); await s.journal.flush();
    expect(s.saved.get(id)?.completedAt).toBe(s.r.completedAt); await s.journal.dispose();
  });
  it('surfaces missing prices and permits a later retry without assigning a fabricated return', async () => {
    const s = service(), id = await s.journal.begin(s.r.trade, s.r.model, s.r.fingerprint, s.r.bars, s.r.asOf, s.r.image);
    await s.journal.finish(id, {opinion, cost: .002}, s.r.completedAt!); s.advance();
    s.data.bars.mockRejectedValueOnce(new Error('offline')); await s.journal.refresh();
    expect(s.journal.model.issues[id]).toBe('offline'); expect(s.saved.get(id)?.outcomes).toEqual({});
    await s.journal.refresh(); expect(s.saved.get(id)?.outcomes[5]).toBeDefined(); await s.journal.dispose();
  });
  it('saves complete short horizons even when later prices are missing', async () => {
    const s = service(), id = await s.journal.begin(s.r.trade, s.r.model, s.r.fingerprint, s.r.bars, s.r.asOf, s.r.image);
    await s.journal.finish(id, {opinion, cost: .002}, s.r.completedAt!); s.advance();
    const history = await s.data.bars(); history.XYZ.bars = history.XYZ.bars.filter(b => b.t.slice(0, 10) !== s.f.sessions[2].date);
    s.data.bars.mockResolvedValueOnce(history); await s.journal.refresh();
    expect(s.saved.get(id)?.outcomes[1]).toBeDefined(); expect(s.saved.get(id)?.outcomes[5]).toBeUndefined();
    expect(s.journal.model.issues[id]).toContain('Missing'); await s.journal.dispose();
  });
  it('cancels outcome refresh without saving a late response', async () => {
    const s = service(), id = await s.journal.begin(s.r.trade, s.r.model, s.r.fingerprint, s.r.bars, s.r.asOf, s.r.image);
    await s.journal.finish(id, {opinion, cost: .002}, s.r.completedAt!); s.advance();
    const history = await s.data.bars(); let finish!: (value: typeof history) => void;
    s.data.bars.mockClear(); s.data.bars.mockImplementationOnce(() => new Promise(resolve => {finish = resolve;}));
    const running = s.journal.refresh(); await vi.waitFor(() => expect(s.data.bars).toHaveBeenCalledTimes(1));
    s.journal.stop(); finish(history); await running;
    expect(s.saved.get(id)?.outcomes).toEqual({}); expect(s.journal.model.running).toBe(false); await s.journal.dispose();
  });
});
