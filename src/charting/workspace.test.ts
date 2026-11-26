import { describe, expect, it } from 'vitest';
import { crossed, initialWorkspace, readWorkspace } from './workspace';
import { candles, liveCandle, exchangeCalendarBars } from './data';
import type { Quote } from '../core/types';

describe('chart workspace',()=>{
  it('enables view syncing for new and existing workspaces and remembers an explicit opt-out',()=>{
    const saved=initialWorkspace(['SPY']);expect(saved.syncViewRange).toBe(true);
    const {syncViewRange:_removed,...legacy}=saved;
    expect(readWorkspace({get:()=>legacy},['SPY']).syncViewRange).toBe(true);
    expect(readWorkspace({get:()=>({...saved,syncViewRange:false})},['SPY']).syncViewRange).toBe(false);
  });
  it('restores six independent charts and rejects corrupt settings',()=>{
    const saved=initialWorkspace(['SPY']);saved.count=6;saved.charts[1].symbol='NVDA';saved.charts[1].timeframe='1Min';
    const result=readWorkspace({get:()=>saved},['SPY']);expect(result.count).toBe(6);expect(result.charts[1]).toMatchObject({symbol:'NVDA',timeframe:'1Min'});
    const invalid={...saved,count:10,charts:[{symbol:'<script>',indicators:[{type:'constructor'},{type:'sma',params:{length:-1}}],drawings:[{id:'bad'}]}]};
    const repaired=readWorkspace({get:()=>invalid},['SPY']);expect(repaired.count).toBe(4);expect(repaired.charts[0].symbol).toBe('SPY');expect(repaired.charts[0].indicators).toHaveLength(1);expect(repaired.charts[0].indicators[0].params.length).toBe(20);expect(repaired.charts[0].drawings).toEqual([]);
  });
  it('alerts trigger only on the requested crossing',()=>{
    expect(crossed({price:100,direction:'up'},99,100)).toBe(true);expect(crossed({price:100,direction:'up'},101,99)).toBe(false);
    expect(crossed({price:100,direction:'down'},101,100)).toBe(true);expect(crossed({price:100,direction:'crossing'},99,98)).toBe(false);
  });
  it('cleans history and never invents candles across gaps',()=>{
    const b={t:'2026-09-17T14:30:00Z',o:100,h:102,l:99,c:101,v:100};const data=candles([b,b,{...b,h:90}]);expect(data).toHaveLength(1);
    const quote={price:103,timestamp:'2026-09-17T14:45:00Z'} as Quote;const updated=liveCandle(data,quote,'5Min');expect(updated).toHaveLength(2);expect(updated[1].volume).toBe(0);
    expect(liveCandle(data,{...quote,timestamp:'2026-09-17T14:00:00Z'},'5Min')).toBe(data);
    const retrace=liveCandle(updated,{...quote,price:101,timestamp:'2026-09-17T14:46:00Z'},'5Min');expect(retrace[1]).toMatchObject({high:103,low:101,close:101});
  });
  it('daily study boundaries follow New York through UTC midnight and DST',()=>{
    const dates=['2026-09-17T23:55:00Z','2026-09-18T00:05:00Z','2026-09-18T04:05:00Z','2026-12-18T04:05:00Z'];
    const bars=dates.map(t=>({time:Date.parse(t)/1000,open:1,high:1,low:1,close:1,volume:1}));const local=exchangeCalendarBars(bars);
    expect(local.map(b=>new Date(b.time*1000).toISOString().slice(0,10))).toEqual(['2026-09-17','2026-09-17','2026-09-18','2026-12-17']);
  });
  it('live multi-hour bars retain their broker aggregation origin',()=>{
    const time=Date.parse('2026-12-17T13:00:00Z')/1000;
    const bars=[{time,open:100,high:102,low:99,close:101,volume:200}];
    const quote={price:103,timestamp:'2026-12-17T15:45:00Z'} as Quote;
    expect(liveCandle(bars,quote,'4Hour')).toEqual([{...bars[0],high:103,close:103}]);
    expect(liveCandle(bars,{...quote,timestamp:'2026-12-17T17:10:00Z'},'4Hour')[1].time).toBe(time+14400);
    expect(liveCandle(bars,{...quote,timestamp:'2026-12-18T14:00:00Z'},'4Hour')).toBe(bars);
  });
});
