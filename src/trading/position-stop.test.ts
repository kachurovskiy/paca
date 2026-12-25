import { describe, expect, it } from 'vitest';
import type { Candle, Order, Position } from '../core/types';
import { positionStops, suggestPositionStop } from './position-stop';

const now=Date.parse('2026-09-17T15:00:00Z');
const bars:Candle[]=Array.from({length:15},(_,i)=>({time:(now-(15-i)*86400_000)/1000,open:100,high:101,low:99,close:100,volume:100}));
const position:Position={symbol:'SPY',side:'long',qty:10,avgEntryPrice:100,currentPrice:100,marketValue:1000,unrealizedPl:0,unrealizedPlpc:0};
const stop:Order={id:'stop',symbol:'SPY',side:'sell',type:'stop',qty:10,filledQty:0,status:'new',submittedAt:new Date(now).toISOString(),stopPrice:95};

describe('position stop suggestions',()=>{
  it('uses completed daily true ranges for either direction and ignores the current day',()=>{
    const incomplete={...bars[0],time:now/1000,high:500,low:1};
    expect(suggestPositionStop('long',100,[...bars,incomplete],now)).toMatchObject({price:96,basis:'atr',distance:4});
    expect(suggestPositionStop('short',100,bars,now)).toMatchObject({price:104,basis:'atr'});
    const gap=bars.map(bar=>({...bar,high:110,low:109,close:100}));
    expect(suggestPositionStop('long',100,gap,now)).toMatchObject({price:80,basis:'atr'});
  });
  it.each([[],bars.slice(1),bars.map(bar=>({...bar,time:bar.time-14*86400})),bars.map(bar=>({...bar,high:NaN})),bars.map(bar=>({...bar,high:100,low:100}))].map(history=>({history})))('labels the fallback when daily history cannot support ATR',({history})=>{
    expect(suggestPositionStop('long',100,history,now)).toMatchObject({price:95,basis:'percent'});
    expect(suggestPositionStop('short',100,history,now)).toMatchObject({price:105,basis:'percent'});
  });
  it('rounds away from price using equity ticks and never suggests a nonpositive stop',()=>{
    expect(suggestPositionStop('long',1.001,[],now)?.price).toBe(.9509);
    expect(suggestPositionStop('short',.999,[],now)?.price).toBe(1.05);
    expect(suggestPositionStop('long',1,bars,now)).toMatchObject({price:.95,basis:'percent'});
    for(const price of [0,-1,NaN,Infinity,.0001])expect(suggestPositionStop('long',price,[],now)).toBeNull();
  });
});

it('finds pending and partial protection across flat and nested orders without duplicates',()=>{
  const parent={...stop,id:'parent',side:'buy' as const,type:'market',status:'filled',legs:[stop]};
  expect(positionStops(position,[parent,stop])).toEqual([stop]);
  for(const type of ['stop','stop_limit','trailing_stop'])expect(positionStops(position,[{...stop,type,qty:3,status:'pending_cancel'}])).toHaveLength(1);
  for(const status of ['filled','canceled','expired','rejected','replaced'])expect(positionStops(position,[{...stop,status}])).toEqual([]);
  expect(positionStops(position,[{...stop,side:'buy'},{...stop,symbol:'QQQ'}])).toEqual([]);
  expect(positionStops({...position,side:'short'},[{...stop,side:'buy'}])).toHaveLength(1);
});
