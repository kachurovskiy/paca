import { describe, expect, it, vi } from 'vitest';
import { ViewRangeLink, candleAt, candleIndex, coordinateAtIndex, defaultViewRange, indexAtTime, timeAtIndex, type ViewRange } from './view-range';

it('maps fractional candle positions without passing them to the integer-only chart API',()=>{
  const coordinate=vi.fn((index:number)=>Number.isInteger(index)?80+index*20:0);
  for(const index of [-3.75,-.5,0,1.25,10,20.875])expect(coordinateAtIndex(index,coordinate)).toBeCloseTo(80+index*20);
  expect(coordinate.mock.calls.every(([index])=>Number.isInteger(index))).toBe(true);
  expect(coordinateAtIndex(NaN,coordinate)).toBeNull();
  expect(coordinateAtIndex(2,()=>null)).toBeNull();
  expect(coordinateAtIndex(2.5,index=>index===2?100:null)).toBeNull();
});

describe('default chart windows',()=>{
  const time=(date:string)=>Date.parse(date)/1000;
  it.each([
    {interval:86400,end:'2026-09-17T14:00:00Z',start:'2025-09-17T14:00:00Z'},
    {interval:3600,end:'2026-09-17T14:00:00Z',start:'2026-06-17T14:00:00Z'},
    {interval:86400,end:'2024-02-29T14:00:00Z',start:'2023-02-28T14:00:00Z'},
    {interval:3600,end:'2026-05-31T14:00:00Z',start:'2026-02-28T14:00:00Z'},
  ])('uses calendar dates with gaps and month ends: $end / $interval',({interval,end,start})=>{
    const last=time(end),first=time(start);
    // Missing sessions and uneven bar spacing must not change the calendar window.
    const times=[first-86400*20,first-86400,first+86400,last-interval,last];
    const range=defaultViewRange(times,interval);
    expect(timeAtIndex(range.from,times,interval)).toBe(first);
    expect(range.to).toBe(times.length+4);
  });
  it('fits short listings and keeps the existing 100-bar default for other timeframes',()=>{
    for(const interval of [3600,86400]){
      expect(defaultViewRange([1000,1000+interval],interval)).toEqual({from:0,to:6});
      expect(defaultViewRange([],interval)).toEqual({from:0,to:4});
    }
    expect(defaultViewRange(Array.from({length:400},(_,i)=>i*300),300)).toEqual({from:300,to:404});
  });
});

describe('linked time windows',()=>{
  it('clamps drawing anchors but only shows the crosshair on exact candle times',()=>{
    const bars=[100,120,190].map(time=>({time,open:1,high:1,low:1,close:1,volume:1}));
    expect([70,100,120,121,190,250].map(time=>candleIndex(bars,time))).toEqual([0,0,1,2,2,2]);
    for(const bar of bars)expect(candleAt(bars,bar.time)).toBe(bar);
    for(const time of [70,121,250])expect(candleAt(bars,time)).toBeUndefined();
    expect(candleAt([],100)).toBeUndefined();
  });
  it('matches timestamps across different histories and candle intervals, retaining whitespace',()=>{
    const five=Array.from({length:100},(_,i)=>10000+i*300),one=Array.from({length:600},(_,i)=>4000+i*60);
    for(const index of [-3.5,0,12.25,99,104.5]){
      const time=timeAtIndex(index,five,300);
      expect(timeAtIndex(indexAtTime(time,one,60),one,60)).toBeCloseTo(time,6);
      expect(indexAtTime(time,five,300)).toBeCloseTo(index,6);
    }
    expect(indexAtTime(13000,five,300)).toBe(10);
    expect(indexAtTime(13000,one,60)).toBe(150);
  });
  it('interpolates through actual gaps and supports a single candle without inventing data',()=>{
    const times=[1000,1300,4900];
    expect(timeAtIndex(1.5,times,300)).toBe(3100);
    expect(indexAtTime(3100,times,300)).toBe(1.5);
    expect(timeAtIndex(4,[1000],300)).toBe(2200);
    expect(indexAtTime(2200,[1000],300)).toBe(4);
    expect(Number.isNaN(timeAtIndex(0,[],300))).toBe(true);
  });
  it('only the last interacted chart broadcasts, including delayed follower callbacks',async()=>{
    const link=new ViewRangeLink(),values:Record<string,ViewRange>={a:{from:100,to:500},b:{from:10,to:50},c:{from:1,to:5}};
    const applied=vi.fn((id:string,range:ViewRange)=>{values[id]={...range};queueMicrotask(()=>link.changed(id));});
    for(const id of Object.keys(values))link.attach(id,{read:()=>values[id],apply:range=>applied(id,range)});
    link.changed('a');await Promise.resolve();expect(values.b).toEqual(values.a);expect(values.c).toEqual(values.a);expect(applied).toHaveBeenCalledTimes(2);
    link.lead('b');values.b={from:200,to:400};link.changed('b');await Promise.resolve();
    expect(values.a).toEqual(values.b);expect(values.c).toEqual(values.b);expect(applied).toHaveBeenCalledTimes(4);
    link.changed('b');expect(applied).toHaveBeenCalledTimes(4);
  });
  it('restores late panes to the shared window and reenables from the selected chart',()=>{
    const link=new ViewRangeLink(),a={from:100,to:500},b={from:20,to:60},apply=vi.fn();
    link.attach('a',{read:()=>a,apply});link.changed('a');
    const detach=link.attach('b',{read:()=>b,apply});expect(link.align('b')).toBe(true);expect(apply).toHaveBeenLastCalledWith(a);
    link.configure(false,'b');a.from=200;link.changed('a');expect(link.align('b')).toBe(false);
    link.configure(true,'b');expect(apply).toHaveBeenLastCalledWith(b);
    detach();expect(link.follows('a')).toBe(false);
    link.silence('a',()=>{a.from=300;link.changed('a');});expect(apply).toHaveBeenLastCalledWith(b);
  });
});
