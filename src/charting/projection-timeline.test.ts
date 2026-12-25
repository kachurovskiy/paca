import { expect, it } from 'vitest';
import { calendarTimeToUtc } from '../core/exchange-session';
import { projectionDate, projectionDates, projectionSpec, projectionWindow, historyThroughCandle } from '../analysis/projection';
import { projectionTimeline, ProjectionView, sessionOffsets } from './projection-timeline';

const hour = 3600;
const at = (date:string, time:string) => calendarTimeToUtc(date,time)/1000;
const bars = (day:string, start:number, count:number) =>
  Array.from({length:count}, (_,i)=>({time:at(day,'00:00')+(start+i)*hour,open:10,high:11,low:9,close:10,volume:1}));

it('gives each future session the width of a typical completed session, skipping short days and partial edges',()=>{
  const history = [...bars('2026-03-02',18,2), ...bars('2026-03-03',4,16), ...bars('2026-03-04',4,9),
    ...bars('2026-03-05',4,16), ...bars('2026-03-06',4,6)];
  const offsets=sessionOffsets(history,hour,true);
  expect(offsets).toEqual(Array.from({length:16},(_,i)=>(i+4)*hour));
  const {times}=projectionDates('2026-03-06','daily',3,['2026-03-09','2026-03-10','2026-03-12']);
  const slots=projectionTimeline(times,offsets,2);
  expect(slots).toHaveLength(32);
  expect(slots[0]).toBe(at('2026-03-09','04:00'));
  expect(slots[15]).toBe(at('2026-03-09','19:00'));
  expect(slots.at(-1)).toBe(at('2026-03-10','19:00'));
});

it('retains the actual bar alignment and skips the closed weekend across a clock change',()=>{
  const history = ['2026-10-28','2026-10-29','2026-10-30'].flatMap(day=>bars(day,9.5,7));
  const offsets=sessionOffsets(history,hour,false);
  const {times}=projectionDates('2026-10-30','daily',2,[]);
  const slots=projectionTimeline(times,offsets,2);
  expect(slots).toHaveLength(14);
  expect(slots[0]).toBe(Date.parse('2026-11-02T14:30:00Z')/1000);
  expect(slots[7]).toBe(at('2026-11-03','09:30'));
  expect(slots.at(-1)).toBe(at('2026-11-03','15:30'));
});

it('spaces overnight slots relative to the trading date without creating weekend sessions',()=>{
  const history = ['2026-09-15','2026-09-16','2026-09-17'].flatMap(day=>bars(day,-4,24));
  const offsets=sessionOffsets(history,hour,true);
  const {times}=projectionDates('2026-09-17','daily',2,[]);
  const slots=projectionTimeline(times,offsets,2);
  expect(slots).toHaveLength(48);
  expect(slots[23]).toBe(at('2026-09-18','19:00'));
  expect(slots[24]).toBe(at('2026-09-20','20:00'));
  expect(slots[47]).toBe(at('2026-09-21','19:00'));
});

it('uses interval-aligned fallback slots with too little history and leaves daily or completed forecasts alone',()=>{
  const partial=bars('2026-09-17',10,1);
  expect(sessionOffsets(partial,hour,true)).toHaveLength(16);
  expect(sessionOffsets(partial,hour,false)).toHaveLength(6);
  expect(sessionOffsets(partial,300,true)).toHaveLength(192);
  expect(sessionOffsets(partial,60,false)).toHaveLength(390);
  expect(projectionTimeline([1,2,3],[0],3)).toEqual([1,2,3]);
  expect(projectionTimeline([1,2,3],[4,5],0)).toEqual([]);
});

it('projects continuous UTC days through the weekend and daylight saving change',()=>{
  const friday=Date.parse('2026-03-06T23:00:00Z')/1000;
  const {steps}=projectionSpec('1Hour','6M',true);
  expect(steps).toBe(183);
  const {times,estimated}=projectionDates(projectionDate(friday,true),'daily',steps,[],true);
  expect(estimated).toBe(false);
  const offsets=sessionOffsets([{...bars('2026-03-06',4,1)[0],time:friday}],hour,false,true);
  const slots=projectionTimeline(times,offsets,steps);
  expect(slots).toHaveLength(183*24);
  expect(slots.every((t,i)=>t===friday+(i+1)*hour)).toBe(true);
  const prices=[friday,...slots.slice(0,48)].map(time=>({time,open:11,high:12,low:10,close:11,volume:1}));
  expect(projectionWindow(prices,friday,2,true,true)?.actual).toEqual([prices[24],prices[48]]);
  expect(historyThroughCandle([prices[1],prices[25]],prices[26],true)).toEqual([prices[1],prices[26]]);
});

it('preserves the original zoom and margin through horizon changes and new candles, respecting manual zoom',()=>{
  const view=new ProjectionView();
  const prior={from:1900,to:2010};
  const long=view.range(2000,2016,hour,prior);
  expect(long).toEqual({from:0,to:4020});
  expect(view.observed(long,2000,2016)).toEqual(prior);
  const short=view.range(2000,336,hour,view.observed(long,2000,2016));
  expect(short).toEqual({from:1664,to:2340});
  const moved=view.observed({from:short.from+1,to:short.to+1},2001,336);
  expect(view.range(2001,0,hour,moved)).toEqual({from:1901,to:2011});
  view.range(2000,336,hour,prior);
  const zoomed=view.observed({from:1780,to:2340},2000,336);
  expect(view.range(2000,0,hour,zoomed)).toEqual({from:1780,to:2004});
});
