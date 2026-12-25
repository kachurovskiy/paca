import { expect, it, vi } from 'vitest';
import { Market } from './service';
import { ScanData } from '../explorer/scan-data';
import type { MarketReads, MarketStream } from '../broker/reads';
import type { StreamHandlers } from '../core/stream';
import type { Quote } from '../core/types';
import { EXPLORER_NOW, explorerBars } from '../../e2e/support/explorer-bars';

it('subscribes every watched ticker and fetches quotes in bounded batches',async()=>{
  const symbols=Array.from({length:450},(_,i)=>`S${i}`);
  const reads:MarketReads={getBars:vi.fn(),getTradingDates:vi.fn(),getPortfolioHistory:vi.fn(),getSnapshots:vi.fn(async (batch:string[])=>Object.fromEntries(batch.map(symbol=>[symbol,{
    symbol,price:100,previousClose:99,change:1,changePercent:1,bid:99,ask:101,volume:100,high:101,low:99,timestamp:'2026-09-17T14:30:00Z',
  } satisfies Quote]))) };
  const stream:MarketStream={addListener:()=>()=>{},setOwnerSubscriptions:vi.fn(),removeOwner:vi.fn()};
  const market=new Market(reads,stream,()=>{},()=>Date.parse('2026-09-17T14:30:00Z'));
  try{
    market.watch(symbols);
    expect(stream.setOwnerSubscriptions).toHaveBeenCalledWith('market',{trades:[...symbols].sort(),quotes:[...symbols].sort()});
    await vi.waitFor(()=>expect(Object.keys(market.model.quotes)).toHaveLength(450));
    expect(vi.mocked(reads.getSnapshots).mock.calls.map(([batch])=>batch.length)).toEqual([100,100,100,100,50]);
    expect(market.model.quotes.S449.price).toBe(100);
    expect(market.lastTrade('S449')).toEqual({price:100,timestamp:'2026-09-17T14:30:00Z'});
    expect(market.quote('S449')).toBeNull();
    expect(market.ready()).toBe(false);
  }finally{market.dispose();}
});

const now = Date.parse('2026-09-17T14:30:00Z');
const snapshot = (symbol: string): Quote => ({symbol, price:100, previousClose:80, change:20, changePercent:25,
  bid:99, ask:101, volume:500, high:106, low:98, timestamp:new Date(now - 1000).toISOString()});

it('keeps scan candles when the live quote feed changes and shares calendar reads with future chart dates',async()=>{
  vi.useFakeTimers();
  let at=EXPLORER_NOW;
  const fixture=explorerBars(),getTradingDates=vi.fn(),routeFeed=vi.fn();
  const reads={assets:vi.fn(async()=>[]),snapshots:vi.fn(async()=>({})),calendar:vi.fn(async()=>fixture.sessions),
    bars:vi.fn(async()=>({AAA:fixture.bars}))};
  const market=new Market({getSnapshots:vi.fn(async()=>({})),getBars:vi.fn(),getTradingDates,getPortfolioHistory:vi.fn()},
    {addListener:()=>()=>{},setOwnerSubscriptions:vi.fn(),removeOwner:vi.fn()},routeFeed,()=>at,undefined,reads);
  const scans=new ScanData(reads,market.history,market.calendar!,()=>at);
  try {
    const from='2026-03-17T20:01:00.000Z',end=new Date(at).toISOString(),signal=new AbortController().signal;
    await scans.bars(['AAA'],'1Hour',from,end,signal);
    at=Date.parse('2026-09-18T00:01:00Z');await vi.advanceTimersByTimeAsync(15_000);
    expect(routeFeed).toHaveBeenCalledWith('boats');
    at=EXPLORER_NOW; // Query the same completed scan after the live feed switch.
    await scans.bars(['AAA'],'1Hour',from,end,signal);
    expect(reads.bars).toHaveBeenCalledOnce();
    await market.calendar!.get('2026-09-18','2027-04-15',signal);
    const calls=reads.calendar.mock.calls.length;
    await market.futureSessions('2026-09-17',signal);
    expect(reads.calendar).toHaveBeenCalledTimes(calls);expect(getTradingDates).not.toHaveBeenCalled();
  } finally {scans.dispose();market.dispose();vi.useRealTimers();}
});

it('keeps crypto subscriptions, snapshots and reconnects out of stock execution quotes', async () => {
  const spot = 'BTC/USD', stop = vi.fn(), update = vi.fn();
  const stocks: Partial<StreamHandlers> = {};
  let crypto!: Pick<StreamHandlers,'onTrade'|'onStatus'>;
  const stream: MarketStream = {
    addListener(listener) { Object.assign(stocks,listener); return () => {}; },
    setOwnerSubscriptions:vi.fn(), removeOwner:vi.fn(),
    watchCrypto(pairs,listener) { expect(pairs).toEqual([spot, 'ETH/USD']); crypto=listener; return {stop, update}; },
  };
  const getSnapshots=vi.fn(async (symbols:string[])=>Object.fromEntries(symbols.map(symbol=>[symbol,snapshot(symbol)])));
  const market=new Market({getSnapshots,getBars:vi.fn(),getTradingDates:vi.fn(),getPortfolioHistory:vi.fn()},
    stream,()=>{},()=>now);
  try {
    market.watch(['BTC','BTCUSD',spot,'ETHUSD','ETH/USD']);
    expect(stream.setOwnerSubscriptions).toHaveBeenCalledWith('market',{trades:['BTC'],quotes:['BTC']});
    stocks.onStatus!('ready','');
    crypto.onStatus('error','unavailable');
    await vi.waitFor(()=>expect(market.model.quotes[spot]?.price).toBe(100));
    expect(market.model.status).toBe('ready');
    expect(market.model.error).toBe('');
    crypto.onStatus('ready','');
    crypto.onTrade({symbol:spot,price:60000,timestamp:new Date(now).toISOString()});
    await market.refresh();
    await vi.waitFor(()=>expect(market.model.quotes[spot]?.price).toBe(60000));
    expect(market.model.quotes.BTC.price).toBe(100);
    expect(market.quote(spot)).toBeNull();
    expect(market.lastTrade(spot)).toBeNull();
    expect(market.model.quotes['ETH/USD'].price).toBe(100);
    market.watch(['BTC','ETHUSD','DOGE/USD']);
    expect(update).toHaveBeenCalledWith(['ETH/USD','DOGE/USD']);
    expect(stop).not.toHaveBeenCalled();
    crypto.onTrade({symbol:spot,price:63000,timestamp:new Date(now+1).toISOString()});
    crypto.onTrade({symbol:'DOGE/USD',price:.12345,timestamp:new Date(now+1).toISOString()});
    await vi.waitFor(()=>expect(market.model.quotes['DOGE/USD']?.price).toBe(.12345));
    expect(market.quote('DOGE/USD')).toBeNull();
    expect(market.model.quotes[spot]).toBeUndefined();
    market.watch(['BTC']);
    expect(stop).toHaveBeenCalledOnce();
    await vi.waitFor(()=>expect(market.model.quotes['DOGE/USD']).toBeUndefined());
  } finally {market.dispose();}
});

function marketFixture(getSnapshots: MarketReads['getSnapshots']) {
  const events: Partial<StreamHandlers> = {};
  const stream: MarketStream = {
    addListener(listener) { Object.assign(events,listener); return () => {}; },
    setOwnerSubscriptions:vi.fn(), removeOwner:vi.fn()
  };
  const market = new Market({getSnapshots, getBars:vi.fn(), getTradingDates:vi.fn(), getPortfolioHistory:vi.fn()},
    stream, () => {}, () => now);
  return {market,events};
}

it('merges daily statistics into newer stream prices without replacing the live book or execution facts', async () => {
  const {market,events} = marketFixture(async () => ({SPY:snapshot('SPY')}));
  try {
    market.watch(['SPY']);
    const timestamp = new Date(now).toISOString();
    events.onQuote!({symbol:'SPY',bid:103,ask:105,bidSize:10,askSize:10,timestamp});
    events.onTrade!({symbol:'SPY',price:104,timestamp});
    await vi.waitFor(() => expect(market.model.quotes.SPY).toMatchObject({
      price:104, previousClose:80, change:24, changePercent:30, bid:103, ask:105, volume:500, high:106, low:98, timestamp
    }));
    expect(market.quote('SPY')).toMatchObject({price:104, bid:103, ask:105});
  } finally {market.dispose();}
});

it('queues newly watched symbols behind pending snapshots without downloading the old list again', async () => {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const snapshots = vi.fn(async (symbols: string[]) => {
    await wait;
    return Object.fromEntries(symbols.map(symbol => [symbol, snapshot(symbol)]));
  });
  const {market} = marketFixture(snapshots);
  try {
    market.watch(['SPY','QQQ']);
    market.watch(['SPY','AMD']);
    market.watch(['SPY','AMD','NVDA']);
    release();
    await vi.waitFor(() => expect(Object.keys(market.model.quotes).sort()).toEqual(['AMD','NVDA','SPY']));
    expect(snapshots.mock.calls.map(([symbols]) => symbols)).toEqual([['QQQ','SPY'],['AMD','NVDA']]);
    market.watch(['SPY']);
    await vi.waitFor(() => expect(Object.keys(market.model.quotes)).toEqual(['SPY']));
    expect(snapshots).toHaveBeenCalledTimes(2);
  } finally {market.dispose();}
});

it.each(['failure','missing'] as const)('retries only the unavailable stock after a closed-market snapshot %s',async failure=>{
  vi.useFakeTimers(); vi.setSystemTime(Date.parse('2026-09-19T12:00Z'));
  let attempts=0;
  const getSnapshots=vi.fn(async (symbols:string[])=>{
    if(symbols.includes('QQQ') && ++attempts===1){
      if(failure==='failure')throw new Error('Temporary outage');
      return {};
    }
    return Object.fromEntries(symbols.map(symbol=>[symbol,snapshot(symbol)]));
  });
  const sessions=['2026-09-18','2026-09-21'].map(date=>({date,open:Date.parse(date+'T13:30Z'),close:Date.parse(date+'T20:00Z')}));
  const market=new Market({getSnapshots,getBars:vi.fn(),getTradingDates:vi.fn(),getPortfolioHistory:vi.fn()},
    {addListener:()=>()=>{},setOwnerSubscriptions:vi.fn(),removeOwner:vi.fn()},()=>{},Date.now,undefined,
    {assets:vi.fn(),snapshots:vi.fn(),bars:vi.fn(),calendar:vi.fn(async()=>sessions)});
  try{
    market.model={...market.model,status:'ready'};
    await market.calendar!.get('2026-09-18','2026-09-21',new AbortController().signal);
    market.watch(['SPY']);await vi.advanceTimersByTimeAsync(250);
    market.watch(['SPY','QQQ']);await vi.advanceTimersByTimeAsync(250);
    expect(market.model.quotes.SPY).toBeDefined();expect(market.model.quotes.QQQ).toBeUndefined();
    expect(market.model.error).not.toBe('');
    await market.refresh();await vi.advanceTimersByTimeAsync(15_000);
    expect(getSnapshots).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(45_000);
    expect(market.model.quotes.QQQ).toBeDefined();expect(market.model.error).toBe('');
    expect(getSnapshots.mock.calls.map(([symbols])=>symbols)).toEqual([['SPY'],['QQQ'],['QQQ']]);
    await vi.advanceTimersByTimeAsync(120_000);expect(getSnapshots).toHaveBeenCalledTimes(3);
  }finally{market.dispose();vi.useRealTimers();}
});

it('continues independent snapshot batches after a failure and drops removed symbols from retries',async()=>{
  vi.useFakeTimers();
  const getSnapshots=vi.fn(async (symbols:string[])=>{
    if(symbols.includes('S000'))throw new Error('Temporary outage');
    return Object.fromEntries(symbols.map(symbol=>[symbol,snapshot(symbol)]));
  });
  const {market}=marketFixture(getSnapshots);
  try{
    market.watch(Array.from({length:101},(_,i)=>`S${String(i).padStart(3,'0')}`));
    await vi.advanceTimersByTimeAsync(250);
    expect(getSnapshots).toHaveBeenCalledTimes(2);expect(market.model.quotes.S100).toBeDefined();
    market.watch(['S100']);await market.refresh();await vi.advanceTimersByTimeAsync(30_000);
    expect(getSnapshots.mock.calls.slice(2).every(([symbols])=>symbols.join(',')==='S100')).toBe(true);
  }finally{market.dispose();vi.useRealTimers();}
});
