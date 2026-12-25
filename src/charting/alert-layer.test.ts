import { expect, test, vi } from 'vitest';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { SeriesAttachedParameter } from 'lightweight-charts';
import { AlertLayer, alertPath } from './alert-layer';
import { trendlineData } from './trendline-alerts';
import type { Candle } from './types';
import type { ChartAlert, TrendlineAlert } from './workspace';

const at=(iso:string)=>Date.parse(iso)/1000;
const times=['2026-09-11T19:00:00Z','2026-09-14T14:00:00Z','2026-09-14T15:00:00Z','2026-09-14T16:00:00Z'].map(at);
const alert:TrendlineAlert={kind:'trendline',id:'line',symbol:'SPY',direction:'up',createdAt:'2026-09-14T15:00:00Z',line:{
  points:[{time:times[0],price:100},{time:times[2],price:144}],timeframe:'1Hour',scale:'log',extended:false,compare:'',future:[],
}};
const candle=(time:number):Candle=>({time,open:100,high:101,low:99,close:100,volume:10});
const timeline={times,latest:times.at(-1)!};

test('alert paths keep source session spacing and log curvature on another chart timeframe',()=>{
  const source=trendlineData(alert,times.map(candle),[]);
  expect(source.times).toEqual(times);
  const displayed=[times[0],times[1],times[1]+1800,times[2],times[3]];
  const path=alertPath(alert,{times:source.times,latest:source.bars.at(-1)!.time},displayed,1800,times[3],{from:0,to:10},100);
  expect(path.map(p=>p.index)).toEqual([0,1,2,3,4]);
  expect(path[1].price).toBeCloseTo(120);
  expect(path[2].price).toBeCloseTo(Math.sqrt(120*144));
  expect(path.at(-1)?.price).toBeCloseTo(172.8);
  // Refitting just the two anchors to this chart would incorrectly yield 112.92 at index 1.
});

test('source spacing retains comparison slots and future anchors but excludes extended-only candles',()=>{
  const before=at('2026-09-14T12:00:00Z'),between=times[2]+1800,future=times[3]+3600;
  const condition={...alert,line:{...alert.line,compare:'QQQ',future:[times[1],future]}};
  const source=trendlineData(condition,[times[0],before,...times.slice(1)].map(candle),[before,between,times[3]+7200].map(candle));
  expect(source.times).toEqual([times[0],times[1],times[2],between,times[3],future]);
  expect(trendlineData({...condition,line:{...condition.line,extended:true}},[times[0],before,...times.slice(1)].map(candle),[]).times).toContain(before);
});

test('paths stay within the visible history and never extend across future whitespace',()=>{
  const display=[...times,times[3]+3600,times[3]+7200];
  const path=alertPath(alert,timeline,display,3600,times[3],{from:1,to:50},2);
  expect(path.map(p=>p.index)).toEqual([1,2,3]);
  expect(alertPath(alert,undefined,display,3600,times[3],{from:0,to:50},100)).toEqual([]);
  expect(alertPath(alert,timeline,display,3600,times[3],{from:4,to:50},100)).toEqual([]);
  const dense=Array.from({length:10_000},(_,i)=>times[0]+i*60);
  expect(alertPath(alert,timeline,dense,60,dense.at(-1)!,{from:0,to:10_000},500).length).toBeLessThanOrEqual(501);
});

test('intraday alerts remain visible inside a daily candle and keep the live source level on finer charts',()=>{
  const base=at('2026-09-14T04:00:00Z'),source=[base+10*3600,base+11*3600,base+12*3600];
  const short={...alert,line:{...alert.line,points:[{time:source[0],price:100},{time:source[1],price:120}] as TrendlineAlert['line']['points']}};
  const path=alertPath(short,{times:source,latest:source[2]},[base-86400,base],86400,base,{from:0,to:10},100);
  expect(path.length).toBeGreaterThan(1);
  expect(path.at(-1)?.index).toBe(1.5);
  expect(path.at(-1)?.price).toBeCloseTo(144);
  const fine=[source[0],source[1],source[2],source[2]+900];
  expect(alertPath(short,{times:source,latest:source[2]},fine,900,fine.at(-1)!,{from:0,to:10},100).at(-1)?.price).toBeCloseTo(144);
});

test('a line with future anchors still shows its currently monitored level',()=>{
  const future={...alert,line:{...alert.line,scale:'linear' as const,points:[
    {time:times[3]+3600,price:100},{time:times[3]+7200,price:110},
  ] as TrendlineAlert['line']['points']}};
  expect(alertPath(future,timeline,times,3600,times[3],{from:0,to:10},100)).toEqual([{index:3,price:90}]);
});

test('overlays show only matching active alerts, disappear on clear, and do not affect autoscale',()=>{
  const text=vi.fn(),ctx=new Proxy({measureText:(value:string)=>({width:value.length*6}),fillText:text},{get:(target,key)=>Reflect.get(target,key)??vi.fn()});
  const layer=new AlertLayer();
  layer.attached({chart:{timeScale:()=>({getVisibleLogicalRange:()=>({from:0,to:5}),logicalToCoordinate:(n:number)=>n*60})},
    series:{priceToCoordinate:(price:number)=>300-price},requestUpdate:vi.fn()} as unknown as SeriesAttachedParameter);
  const target={useMediaCoordinateSpace:(draw:(scope:unknown)=>void)=>draw({context:ctx,mediaSize:{width:400,height:300}})} as CanvasRenderingTarget2D;
  const level:ChartAlert={id:'price',symbol:'SPY',price:130,direction:'down',createdAt:alert.createdAt};
  const draw=()=>layer.paneViews()[0].renderer()!.draw(target);
  const update=(alerts:ChartAlert[])=>layer.update(alerts,'SPY',{line:timeline},times,3600,times.at(-1)!,p=>'$'+p.toFixed(2));
  update([alert,level,{...level,id:'other',symbol:'QQQ',price:150},{...level,id:'fired',price:160,triggeredAt:alert.createdAt}]);draw();
  expect(text.mock.calls.map(c=>c[0]).sort()).toEqual(['Alert 1h Log ↑ $172.80','Alert ↓ $130.00'].sort());
  expect('autoscaleInfo' in layer).toBe(false);
  text.mockClear();update([]);draw();expect(text).not.toHaveBeenCalled();
});

test('a dense log alert stays on its curve and labels the correct price when its endpoint falls between displayed candles',()=>{
  const display=Array.from({length:20_000},(_,i)=>times[0]+i*3600),latest=display.at(-1)!+1800;
  const dense:TrendlineAlert={...alert,line:{...alert.line,points:[{time:display[15_000],price:650},{time:latest,price:429.18}]}};
  const source={times:[...display,latest],latest},range={from:0,to:20_005},width=1000,height=600;
  const coordinate=vi.fn((index:number)=>Number.isInteger(index)?index/20:0),priceY=(price:number)=>800-price;
  const lines=vi.fn(),moves=vi.fn(),text=vi.fn();
  const ctx=new Proxy({measureText:(value:string)=>({width:value.length*6}),fillText:text,moveTo:moves,lineTo:lines},
    {get:(target,key)=>Reflect.get(target,key)??vi.fn()});
  const layer=new AlertLayer();
  layer.attached({chart:{timeScale:()=>({getVisibleLogicalRange:()=>range,logicalToCoordinate:coordinate})},
    series:{priceToCoordinate:priceY},requestUpdate:vi.fn()} as unknown as SeriesAttachedParameter);
  layer.update([dense],'SPY',{line:source},display,3600,display.at(-1)!,p=>'$'+p.toFixed(2));
  const target={useMediaCoordinateSpace:(draw:(scope:unknown)=>void)=>draw({context:ctx,mediaSize:{width,height}})} as CanvasRenderingTarget2D;
  layer.paneViews()[0].renderer()!.draw(target);
  const expected=alertPath(dense,source,display,3600,display.at(-1)!,range,width);
  expect(coordinate.mock.calls.every(([index])=>Number.isInteger(index))).toBe(true);
  expect(moves.mock.calls[0]).toEqual([750,150]);
  const curve=lines.mock.calls.slice(0,expected.length-1);
  expect(curve.length).toBeGreaterThan(100);
  curve.forEach(([x,y],i)=>{
    expect(x).toBeCloseTo(expected[i+1].index/20);
    expect(y).toBeCloseTo(priceY(expected[i+1].price!));
    expect(x).toBeGreaterThan(i?curve[i-1][0]:750);
  });
  expect(moves.mock.calls.at(-1)?.[0]).toBeCloseTo(999.975);
  expect(moves.mock.calls.at(-1)?.[1]).toBeCloseTo(priceY(429.18));
  expect(text.mock.calls[0][0]).toBe('Alert 1h Log ↑ $429.18');
  expect(text.mock.calls[0][1]).toBeGreaterThan(750);
  expect(text.mock.calls[0][2]).toBeCloseTo(priceY(429.18));
});
