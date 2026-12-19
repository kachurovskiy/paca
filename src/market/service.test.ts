import { expect, it, vi } from 'vitest';
import { Market } from './service';
import type { MarketReads, MarketStream } from '../broker/reads';
import type { Quote } from '../core/types';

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
  }finally{market.dispose();}
});
