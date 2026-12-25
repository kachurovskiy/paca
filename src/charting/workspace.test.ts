import { describe, expect, it } from 'vitest';
import { crossed, initialWorkspace, readWorkspace, newIndicator } from './workspace';
import { exchangeCalendarBars } from './data';
import { estimatedRegularCandle } from '../core/session-calendar';
import { candles, liveCandle } from '../core/candles';
import type { Quote } from '../core/types';

describe('chart workspace',()=>{
  it('retains automatic trendline identity across saves without treating invalid metadata as automatic',()=>{
    const saved=initialWorkspace(['SPY']);
    const drawing={id:'auto',symbol:'SPY',tool:'Ray' as const,color:'#00897b',autoTrendline:'upside-break' as const,
      points:[{time:1000,price:110,interval:3600,snap:'high' as const},{time:2000,price:105,interval:3600,snap:'high' as const}]};
    saved.charts[0].drawings=[drawing];
    expect(readWorkspace({get:()=>saved},[]).charts[0].drawings).toEqual([drawing]);
    const invalid={...saved,charts:[{...saved.charts[0],drawings:[{...drawing,autoTrendline:'unknown'}]}]};
    expect(readWorkspace({get:()=>invalid},[]).charts[0].drawings[0].autoTrendline).toBeUndefined();
  });
  it('keeps implied moves off by default and restores only supported unique periods per chart', () => {
    const saved = initialWorkspace(['SPY']);
    expect(saved.charts.every(chart => chart.impliedMoves === undefined)).toBe(true);
    const restored = readWorkspace({get:() => ({...saved, charts:[
      {...saved.charts[0], impliedMoves:['1W', '1D', '1W', 'constructor', 2, null]},
      {...saved.charts[1], impliedMoves:'1M'},
      {...saved.charts[2], impliedMoves:['3M']},
    ]})}, []);
    expect(restored.charts.map(chart => chart.impliedMoves)).toEqual([['1D','1W'], undefined, ['3M'], undefined, undefined, undefined]);
  });
  it('migrates the spot Bitcoin alias across saved charts, comparisons, drawings and alerts',()=>{
    const saved=initialWorkspace(['BTCUSD','BTC']);
    const chart=saved.charts[0];
    chart.symbol='BTCUSD';
    chart.projectionPreferences={BTCUSD:{showPast:true}};
    chart.drawings=[{id:'one',symbol:'BTCUSD',tool:'Horizontal',points:[{price:60000,time:1}],color:'#eeeeee'}];
    saved.charts[1].compare='BTCUSD';
    saved.alerts=[{id:'alert',symbol:'BTCUSD',price:60000,direction:'crossing',createdAt:'2026-09-10'}];
    const {charts,alerts}=readWorkspace({get:()=>saved},[]);
    expect(charts[0].symbol).toBe('BTC/USD');
    expect(charts[0].projectionPreferences?.['BTC/USD']?.showPast).toBe(true);
    expect(charts[0].drawings[0].symbol).toBe('BTC/USD');
    expect(charts[1].compare).toBe('BTC/USD');
    expect(alerts[0].symbol).toBe('BTC/USD');
  });
  it('keeps projections off by default and restores only supported per-pane horizons', () => {
    const saved = initialWorkspace(['SPY']);
    const restore = (projection: unknown) => readWorkspace({ get: () => ({ ...saved,
      charts: [{...saved.charts[0], projection}, saved.charts[1]] }) }, []).charts;
    expect(restore('auto')[0].projection).toBe('auto');
    expect(restore('3M').map(c => c.projection)).toEqual(['3M', undefined, undefined, undefined, undefined, undefined]);
    for (const value of [undefined, 21, '1Y', 'constructor']) expect(restore(value)[0].projection).toBeUndefined();
  });
  it('restores projection preferences only for their own ticker and chart', () => {
    const saved = initialWorkspace(['SPY']);
    const projectionPreferences = {MSTR:{showPast:true}, IREN:{showPast:'true',adjustVolatility:false}, QQQ:{showPast:false}, '*':{showPast:true}, SPY:null};
    const charts = readWorkspace({get: () => ({...saved, charts:[{...saved.charts[0], projectionPreferences}, saved.charts[1]]})}, []).charts;
    expect(charts[0].projectionPreferences).toEqual({MSTR:{showPast:true,adjustVolatility:true},IREN:{showPast:false,adjustVolatility:false}});
    expect(charts[1].projectionPreferences).toBeUndefined();
  });

  it('stores the risk target and defaults old or invalid workspaces to one percent', () => {
    const saved = initialWorkspace(['SPY']);
    const restore = (riskPercent: unknown) => readWorkspace({ get: () => ({ ...saved, riskPercent }) }, []).riskPercent;
    expect(restore(0.75)).toBe(0.75);
    for (const value of [undefined, '5', 0, -1, 0.001, 101, Infinity, NaN]) expect(restore(value)).toBe(1);
  });
  it('restores studies, drawings and alerts beyond the former workspace caps',()=>{
    const saved=initialWorkspace(['SPY']);
    saved.charts[0].indicators=Array.from({length:20},()=>newIndicator('sma'));
    saved.charts[0].drawings=Array.from({length:150},(_,i)=>({id:`line-${i}`,symbol:'SPY',tool:'Horizontal',points:[{time:1000,price:i+1}],color:'#2962ff'}));
    saved.alerts=Array.from({length:150},(_,i)=>({id:`alert-${i}`,symbol:'SPY',price:i+1,direction:'crossing',createdAt:'2026-09-17T13:30:00Z'}));
    const restored=readWorkspace({get:()=>saved},['SPY']);
    expect(restored.charts[0].indicators).toEqual(saved.charts[0].indicators.map(i=>({...i,hidden:false,colors:{}})));
    expect(restored.charts[0].drawings).toEqual(saved.charts[0].drawings);
    expect(restored.alerts).toEqual(saved.alerts);
  });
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
  it('reuses unchanged candles and recalculates exchange bars for corrections at the same time',()=>{
    const first={t:'2026-09-17T14:30:00Z',o:100,h:102,l:99,c:101,v:100};
    const last={...first,t:'2026-09-17T14:35:00Z'};
    const original=candles([first,last]), local=exchangeCalendarBars(original);
    const updated=candles([first,{...last,c:102,v:215}]), next=exchangeCalendarBars(updated);
    expect(updated[0]).toBe(original[0]);
    expect(next[0]).toBe(local[0]);
    expect(next[1]).toMatchObject({time:local[1].time,close:102,volume:215});
    expect(local[1]).toMatchObject({close:101,volume:100});
  });
  it('daily study boundaries follow New York through UTC midnight and DST',()=>{
    const dates=['2026-09-17T23:55:00Z','2026-09-18T00:05:00Z','2026-09-18T04:05:00Z','2026-12-18T04:05:00Z'];
    const bars=dates.map(t=>({time:Date.parse(t)/1000,open:1,high:1,low:1,close:1,volume:1}));const local=exchangeCalendarBars(bars);
    expect(local.map(b=>new Date(b.time*1000).toISOString().slice(0,10))).toEqual(['2026-09-17','2026-09-17','2026-09-18','2026-12-17']);
  });
  it('unchanged trades and bid/ask changes reuse candles but still open a new time bucket',()=>{
    const bars=candles([{t:'2026-09-17T14:30:00Z',o:100,h:103,l:99,c:101,v:100}]);
    const quote={price:101,timestamp:'2026-09-17T14:31:00Z',bid:100.99,ask:101.01} as Quote;
    expect(liveCandle(bars,quote,'5Min')).toBe(bars);
    expect(liveCandle(bars,{...quote,bid:100.98,ask:101.02,timestamp:'2026-09-17T14:34:00Z'},'5Min')).toBe(bars);
    const next=liveCandle(bars,{...quote,timestamp:'2026-09-17T14:35:00Z'},'5Min');
    expect(next).toHaveLength(2);expect(next[1]).toMatchObject({open:101,high:101,low:101,close:101,volume:0});
  });
  it('geometry-only session estimates respect open, close and daylight savings',()=>{
    for(const [date,expected] of [
      ['2026-09-17T13:29:00Z',false],['2026-09-17T13:30:00Z',true],['2026-09-17T19:59:00Z',true],['2026-09-17T20:00:00Z',false],
      ['2026-12-17T14:29:00Z',false],['2026-12-17T14:30:00Z',true],['2026-12-17T20:59:00Z',true],['2026-12-17T21:00:00Z',false],
    ] as const){
      const bar={time:Date.parse(date)/1000,open:1,high:1,low:1,close:1,volume:1};
      expect(estimatedRegularCandle(bar)).toBe(expected);
      expect(estimatedRegularCandle(bar)).toBe(expected);
    }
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
