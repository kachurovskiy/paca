import { expect, test, vi } from 'vitest';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { MouseEventParams, SeriesAttachedParameter } from 'lightweight-charts';
import { AlertLayer, alertPoint } from './alert-layer';
import { trendlineData as sourceData } from './trendline-alerts';
import { SessionCalendar } from '../core/session-calendar';
const calendar = new SessionCalendar(['2026-09-11','2026-09-14'].map(date=>({date,open:Date.parse(date+'T13:30Z'),close:Date.parse(date+'T20:00Z')})));
const trendlineData = (alert: TrendlineAlert, bars: Candle[], comparison: Candle[]) => sourceData(alert,bars,comparison,calendar.regularCandle);
import type { Candle } from './types';
import type { ChartAlert, TrendlineAlert } from './workspace';

const at=(iso:string)=>Date.parse(iso)/1000;
const times=['2026-09-11T19:00:00Z','2026-09-14T14:00:00Z','2026-09-14T15:00:00Z','2026-09-14T16:00:00Z'].map(at);
const alert:TrendlineAlert={kind:'trendline',id:'line',symbol:'SPY',direction:'up',createdAt:'2026-09-14T15:00:00Z',line:{
  points:[{time:times[0],price:100},{time:times[2],price:144}],timeframe:'1Hour',scale:'log',extended:false,compare:'',future:[],
}};
const candle=(time:number):Candle=>({time,open:100,high:101,low:99,close:100,volume:10});
const timeline={times,latest:times.at(-1)!};

test('alert markers keep source session spacing and log prices on another chart timeframe',()=>{
  const source=trendlineData(alert,times.map(candle),[]);
  expect(source.times).toEqual(times);
  const displayed=[times[0],times[1],times[1]+1800,times[2],times[3]];
  const point=(to:number)=>alertPoint(alert,{times:source.times,latest:source.bars.at(-1)!.time},displayed,1800,times[3],{from:0,to});
  expect(point(1)?.price).toBeCloseTo(120);
  expect(point(2)?.price).toBeCloseTo(Math.sqrt(120*144));
  expect(point(10)?.index).toBe(4);
  expect(point(10)?.price).toBeCloseTo(172.8);
  // Refitting just the two anchors to this chart would incorrectly yield 112.92 at index 1.
});

test('source spacing retains comparison slots and future anchors but excludes extended-only candles',()=>{
  const before=at('2026-09-14T12:00:00Z'),between=times[2]+1800,future=times[3]+3600;
  const condition={...alert,line:{...alert.line,compare:'QQQ',future:[times[1],future]}};
  const source=trendlineData(condition,[times[0],before,...times.slice(1)].map(candle),[before,between,times[3]+7200].map(candle));
  expect(source.times).toEqual([times[0],times[1],times[2],between,times[3],future]);
  expect(trendlineData({...condition,line:{...condition.line,extended:true}},[times[0],before,...times.slice(1)].map(candle),[]).times).toContain(before);
});

test('markers stay within visible history and never extend across future whitespace',()=>{
  const display=[...times,times[3]+3600,times[3]+7200];
  expect(alertPoint(alert,timeline,display,3600,times[3],{from:1,to:50})?.index).toBe(3);
  expect(alertPoint(alert,undefined,display,3600,times[3],{from:0,to:50})).toBeUndefined();
  expect(alertPoint(alert,timeline,display,3600,times[3],{from:4,to:50})).toBeUndefined();
});

test('intraday alerts remain visible inside a daily candle and keep the live source level on finer charts',()=>{
  const base=at('2026-09-14T04:00:00Z'),source=[base+10*3600,base+11*3600,base+12*3600];
  const short={...alert,line:{...alert.line,points:[{time:source[0],price:100},{time:source[1],price:120}] as TrendlineAlert['line']['points']}};
  const point=alertPoint(short,{times:source,latest:source[2]},[base-86400,base],86400,base,{from:0,to:10});
  expect(point?.index).toBe(1.5);
  expect(point?.price).toBeCloseTo(144);
  const fine=[source[0],source[1],source[2],source[2]+900];
  expect(alertPoint(short,{times:source,latest:source[2]},fine,900,fine.at(-1)!,{from:0,to:10})?.price).toBeCloseTo(144);
});

test('a line with future anchors still shows its currently monitored level',()=>{
  const future={...alert,line:{...alert.line,scale:'linear' as const,points:[
    {time:times[3]+3600,price:100},{time:times[3]+7200,price:110},
  ] as TrendlineAlert['line']['points']}};
  expect(alertPoint(future,timeline,times,3600,times[3],{from:0,to:10})).toEqual({index:3,price:90});
});

function renderHarness(coordinate=(n:number)=>n*60,priceY=(price:number)=>300-price,range={from:0,to:5},width=400,height=300){
  const text=vi.fn(),rect=vi.fn(),dash=vi.fn(),move=vi.fn();
  const ctx=new Proxy({measureText:(value:string)=>({width:value.length*6}),fillText:text,roundRect:rect,setLineDash:dash,moveTo:move},
    {get:(target,key)=>Reflect.get(target,key)??vi.fn()});
  const subscribe=vi.fn(),unsubscribe=vi.fn(),update=vi.fn();
  const layer=new AlertLayer();
  layer.attached({chart:{timeScale:()=>({getVisibleLogicalRange:()=>range,logicalToCoordinate:coordinate}),subscribeCrosshairMove:subscribe,unsubscribeCrosshairMove:unsubscribe},
    series:{priceToCoordinate:priceY,getPane:()=>({paneIndex:()=>0})},requestUpdate:update} as unknown as SeriesAttachedParameter);
  const target={useMediaCoordinateSpace:(draw:(scope:unknown)=>void)=>draw({context:ctx,mediaSize:{width,height}})} as CanvasRenderingTarget2D;
  const draw=()=>layer.paneViews()[0].renderer()!.draw(target);
  const hover=(x:number,y:number,paneIndex=0)=>subscribe.mock.calls[0][0]({point:{x,y:0},paneIndex,sourceEvent:{localX:x,localY:y}} as MouseEventParams);
  return {layer,draw,text,rect,dash,move,hover,subscribe,unsubscribe,update};
}

test('only active matching alerts render; bells show details on hover without duplicating trendlines',()=>{
  const {layer,draw,text,dash,hover,rect,subscribe,unsubscribe,update:refresh}=renderHarness();
  const level:ChartAlert={id:'price',symbol:'SPY',price:130,direction:'down',createdAt:alert.createdAt};
  const update=(alerts:ChartAlert[])=>layer.update(alerts,'SPY',{line:timeline},times,3600,times.at(-1)!,p=>'$'+p.toFixed(2));
  update([alert,level,{...level,id:'other',symbol:'QQQ',price:150},{...level,id:'fired',price:160,triggeredAt:alert.createdAt}]);draw();
  expect(text.mock.calls.map(c=>c[0])).toEqual(['Alert ↓ $130.00']);
  expect(dash.mock.calls.filter(([value])=>value.length)).toEqual([[[6,4]]]); // Only the fixed price level is dashed.
  const bell=rect.mock.calls.find(([, ,w,h])=>w===20&&h===20)!;
  expect(bell).toBeDefined();
  const x=bell[0]+10,y=bell[1]+10;
  expect(layer.hitTest(x,y)?.externalId).toBe('alert:line');
  text.mockClear();hover(x,y);draw();
  expect(text.mock.calls.map(c=>c[0])).toContain('Alert 1h Log ↑ $172.80 · Ext off');
  refresh.mockClear();hover(x+1,y);expect(refresh).not.toHaveBeenCalled();
  text.mockClear();hover(x,y,1);draw();expect(text.mock.calls.map(c=>c[0])).toEqual(['Alert ↓ $130.00']);
  expect('autoscaleInfo' in layer).toBe(false);
  text.mockClear();update([]);draw();expect(text).not.toHaveBeenCalled();
  expect(layer.hitTest(x,y)).toBeNull();
  update([alert]);draw();expect(layer.hitTest(x,y)?.externalId).toBe('alert:line');
  layer.detached();expect(unsubscribe).toHaveBeenCalledWith(subscribe.mock.calls[0][0]);expect(layer.hitTest(x,y)).toBeNull();
});

test('a dense log alert bell stays at the correct price when its endpoint falls between displayed candles',()=>{
  const display=Array.from({length:20_000},(_,i)=>times[0]+i*3600),latest=display.at(-1)!+1800;
  const dense:TrendlineAlert={...alert,line:{...alert.line,points:[{time:display[15_000],price:650},{time:latest,price:429.18}]}};
  const source={times:[...display,latest],latest},range={from:0,to:20_005},width=1000,height=600;
  const coordinate=vi.fn((index:number)=>Number.isInteger(index)?index/20:0),priceY=(price:number)=>800-price;
  const {layer,draw,text,rect,move,dash,hover}=renderHarness(coordinate,priceY,range,width,height);
  layer.update([dense],'SPY',{line:source},display,3600,display.at(-1)!,p=>'$'+p.toFixed(2));
  draw();
  expect(coordinate.mock.calls.every(([index])=>Number.isInteger(index))).toBe(true);
  expect(coordinate).toHaveBeenCalledTimes(2);
  expect(move.mock.calls[0][0]).toBeCloseTo(999.975);
  expect(move.mock.calls[0][1]).toBeCloseTo(priceY(429.18));
  expect(rect.mock.calls[0]).toEqual([width-24,priceY(429.18)-10,20,20,5]);
  expect(dash.mock.calls.filter(([value])=>value.length)).toEqual([]);
  expect(text).not.toHaveBeenCalled();
  hover(width-14,priceY(429.18));draw();
  expect(text.mock.calls[0][0]).toBe('Alert 1h Log ↑ $429.18 · Ext off');
});

test('nearby alert bells are separated and each retains its own hover details',()=>{
  const {layer,draw,rect,text,hover}=renderHarness();
  layer.update([alert,{...alert,id:'second',direction:'down'}],'SPY',{line:timeline,second:timeline},times,3600,times.at(-1)!,p=>'$'+p.toFixed(2));
  draw();
  const [a,b]=rect.mock.calls;
  expect(Math.abs(a[1]-b[1])).toBeGreaterThanOrEqual(24);
  expect(layer.hitTest(a[0]+10,a[1]+10)?.externalId).toBe('alert:line');
  expect(layer.hitTest(b[0]+10,b[1]+10)?.externalId).toBe('alert:second');
  hover(b[0]+10,b[1]+10);draw();expect(text.mock.calls[0][0]).toContain('↓');
});
