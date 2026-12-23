import { expect, test } from 'vitest';
import type { Quote } from '../core/types';
import type { Candle } from './types';
import { alertBarTime, canAlertOnDrawing, freshAlertQuote, logarithmicOffset, snapshotTrendline, trendlinePrice, TrendlineCrossings } from './trendline-alerts';
import { initialWorkspace, readWorkspace, workspaceForStorage, type Drawing, type TrendlineAlert, type TrendlineCondition } from './workspace';

const at=(iso:string)=>Date.parse(iso)/1000;
const times=['2026-09-11T14:00:00Z','2026-09-14T14:00:00Z','2026-09-15T14:00:00Z'].map(at);
const line:TrendlineCondition={points:[{time:times[0],price:100},{time:times[2],price:200}],timeframe:'1Hour',scale:'linear',extended:false,compare:'',future:[]};
const alert:TrendlineAlert={kind:'trendline',id:'trend',symbol:'SPY',line,direction:'crossing',createdAt:'2026-09-15T14:00:00Z'};
const now=Date.parse(alert.createdAt);
const quote=(price:number,time=now):Quote=>({symbol:'SPY',price,timestamp:new Date(time).toISOString(),previousClose:null,change:null,changePercent:null,bid:null,ask:null,volume:null,high:null,low:null});
const candle=(time:number):Candle=>({time,open:100,close:100,high:101,low:99,volume:100});

test('trendline levels use compressed bar spacing and the saved linear or log scale',()=>{
  expect(trendlinePrice(line,times,times[1])).toBe(150);
  expect(trendlinePrice({...line,scale:'log'},times,times[1])).toBeCloseTo(Math.sqrt(100*200));
  expect(trendlinePrice(line,times,times[2]+3600)).toBe(250);
  expect(trendlinePrice({...line,points:[...line.points].reverse() as TrendlineCondition['points']},times,times[1])).toBe(150);
  expect(trendlinePrice(line,[],times[1])).toBeUndefined();
  expect(trendlinePrice(line,times.slice(1),times[2])).toBeUndefined();
  expect(trendlinePrice({...line,points:[line.points[0],line.points[0]]},times,times[1])).toBeUndefined();
  expect(trendlinePrice({...line,points:[{time:times[0],price:100},{time:times[1],price:20}]},times,times[2])).toBeUndefined();
  expect(trendlinePrice({...line,scale:'log',points:[line.points[0],{time:times[2],price:100}]},times,times[1])).toBe(100);
  expect(trendlinePrice({...line,scale:'log'},times,times[0])).toBe(100);
  expect(trendlinePrice({...line,scale:'log'},times,times[2])).toBe(200);
});

test('a saved future calendar and comparison slots affect slope just as on the chart',()=>{
  const future=times[2]+2*3600,source={...line,points:[line.points[0],{time:future,price:200}] as TrendlineCondition['points'],future:[future]};
  expect(trendlinePrice(source,[...times,...source.future],times[2])).toBeCloseTo(100+200/3);
  const comparison=times[0]+3600;
  expect(trendlinePrice(line,[times[0],comparison,...times.slice(1)],times[1])).toBeCloseTo(100+200/3);
});

test('log alerts preserve the chart transform near zero, including inverted and tiny price scales',()=>{
  for (const [price,offset] of [[100,.0001],[.00001,.000001],[.00000001,.000000001]]) for(const invert of [-1,1]) {
    const priceY=(p:number)=>invert*120*Math.log10(p+offset)+500;
    const coordinatePrice=(y:number)=>10**((y-500)/(invert*120))-offset;
    const captured=logarithmicOffset(price,priceY,coordinatePrice);
    expect(captured/offset).toBeCloseTo(1,5);
    const source={...line,scale:'log' as const,logOffset:captured,points:[{time:times[0],price},{time:times[2],price:price*4}] as TrendlineCondition['points']};
    const onChart=coordinatePrice((priceY(price)+priceY(price*4))/2);
    expect(trendlinePrice(source,times,times[1])!/onChart).toBeCloseTo(1,10);
  }
});

test('alert snapshots retain displayed anchors and settings independently of drawing edits',()=>{
  const chart=initialWorkspace(['SPY']).charts[0];chart.scale='log';chart.timeframe='1Hour';chart.compare='QQQ';
  const drawing:Drawing={id:'a',symbol:'SPY',tool:'Trend line',color:'#123456',points:line.points.map(p=>({...p}))};
  expect(canAlertOnDrawing(drawing)).toBe(true);
  expect(canAlertOnDrawing({...drawing,tool:'Rectangle'})).toBe(false);
  expect(canAlertOnDrawing({...drawing,points:[drawing.points[0],drawing.points[0]]})).toBe(false);
  const future=[times[2]+3600],snapshot=snapshotTrendline(drawing,chart,future);
  drawing.points[0].price=50;chart.scale='normal';future.push(times[2]+7200);
  expect(snapshot).toEqual({...line,scale:'log',extended:true,compare:'QQQ',future:[times[2]+3600]});
});

test.each(['up','down','crossing'] as const)('live %s alerts establish a baseline and trigger once until rearmed',direction=>{
  const tracker=new TrendlineCrossings(),condition={...alert,direction};
  const from=direction==='down'?101:99,to=direction==='down'?99:101;
  expect(tracker.update(condition,quote(from),()=>100,now)).toBe(false);
  expect(tracker.update(condition,quote(to,now+1000),()=>100,now+1000)).toBe(true);
  expect(tracker.update(condition,quote(from,now+2000),()=>100,now+2000)).toBe(false);
  const rearmed={...condition};
  expect(tracker.update(rearmed,quote(from,now+2000),()=>100,now+2000)).toBe(false);
  expect(tracker.update(rearmed,quote(to,now+3000),()=>100,now+3000)).toBe(true);
});

test('directional alerts ignore the opposite crossing and notice a moving line at the next bar',()=>{
  const tracker=new TrendlineCrossings(),up={...alert,direction:'up' as const};
  const priceAt=(sample:Quote)=>Date.parse(sample.timestamp)<now+60_000?100:98;
  expect(tracker.update(up,quote(101),priceAt,now)).toBe(false);
  expect(tracker.update(up,quote(99,now+1000),priceAt,now+1000)).toBe(false);
  expect(tracker.update(up,quote(99,now+60_000),priceAt,now+60_000)).toBe(true);
});

test('stale, invalid, future and out-of-order prices cannot create a break',()=>{
  const tracker=new TrendlineCrossings();
  expect(tracker.update(alert,quote(99),()=>100,now)).toBe(false);
  expect(tracker.update(alert,quote(101,now-1000),()=>100,now)).toBe(false);
  expect(tracker.update(alert,quote(99,now+1000),()=>100,now+1000)).toBe(false);
  expect(tracker.update(alert,quote(101,now+62_000),()=>100,now+62_000)).toBe(false);
  expect(tracker.update(alert,quote(99,now+63_000),()=>100,now+63_000)).toBe(true);
  for(const [price,time] of [[NaN,now],[0,now],[100,now-61_000],[100,now+6000]])expect(freshAlertQuote(quote(price,time),now)).toBe(false);
  expect(freshAlertQuote({...quote(100),timestamp:'invalid'},now)).toBe(false);
  tracker.reset(alert.id);
  expect(tracker.update(alert,quote(99),()=>100,now)).toBe(false);
});

test('correcting geometry without a new trade resets the comparison distance',()=>{
  const tracker=new TrendlineCrossings();
  expect(tracker.update(alert,quote(99),()=>100,now)).toBe(false);
  expect(tracker.update(alert,quote(99),()=>98,now)).toBe(false);
  expect(tracker.update(alert,quote(100,now+1000),()=>98,now+1000)).toBe(false);
});

test('a history correction arriving with a new trade cannot manufacture a crossing',()=>{
  const tracker=new TrendlineCrossings(),end=now/1000;
  const condition={...alert,line:{...line,timeframe:'1Min' as const,points:[{time:end-180,price:98},{time:end-60,price:100}] as TrendlineCondition['points']}};
  let times=[end-180,end-60,end];
  const priceAt=(sample:Quote)=>{
    const time=alertBarTime(sample,'1Min',times.map(candle));
    return time===undefined?undefined:trendlinePrice(condition.line,times,time);
  };
  expect(priceAt(quote(101.8))).toBe(102);
  expect(tracker.update(condition,quote(101.8),priceAt,now)).toBe(false);
  times=[end-180,end-120,end-60,end];
  expect(priceAt(quote(101.7,now+1000))).toBe(101);
  expect(tracker.update(condition,quote(101.7,now+1000),priceAt,now+1000)).toBe(false);
  expect(tracker.update(condition,quote(100.9,now+2000),priceAt,now+2000)).toBe(true);
});

test('live prices stay on candle centers and wait for history in a new daily period',()=>{
  const time=at('2026-09-17T14:30:00Z'),q=quote(100,(time+59)*1000);
  expect(alertBarTime(q,'1Min',[candle(time)])).toBe(time);
  expect(alertBarTime(q,'1Min',[candle(time),candle(time+60)])).toBe(time);
  expect(alertBarTime({...q,timestamp:new Date((time+61)*1000).toISOString()},'1Min',[candle(time)])).toBeUndefined();
  const day=at('2026-09-17T04:00:00Z');
  expect(alertBarTime(q,'1Day',[candle(day)])).toBe(day);
  expect(alertBarTime(q,'1Day',[candle(day-86400)])).toBeUndefined();
  const monday=at('2026-09-14T04:00:00Z');
  expect(alertBarTime(q,'1Week',[candle(monday)])).toBe(monday);
  const month=at('2026-09-01T04:00:00Z');
  expect(alertBarTime(q,'1Month',[candle(month)])).toBe(month);
});

test('saved trendline and legacy price alerts round-trip while malformed conditions are rejected',()=>{
  const workspace=initialWorkspace(['SPY']),price={id:'price',symbol:'SPY',price:100,direction:'up' as const,createdAt:alert.createdAt};
  workspace.alerts=[price,alert];
  expect(readWorkspace({get:()=>workspaceForStorage(workspace)},[]).alerts).toEqual([price,alert]);
  for(const patch of [{points:[]},{points:[line.points[0],line.points[0]]},{points:[{time:Infinity,price:100},line.points[1]]},
    {scale:'normal'},{logOffset:-1},{logOffset:Infinity},{extended:'true'},{timeframe:'bad'},{compare:'<script>'},{future:[2,1]},{future:[NaN]}]) {
    const saved={...workspace,alerts:[price,{...alert,line:{...line,...patch}}]};
    expect(readWorkspace({get:()=>saved},[]).alerts).toEqual([price]);
  }
  expect(readWorkspace({get:()=>({...workspace,alerts:[{...alert,line:{...line,compare:'BTCUSD'}}]})},[]).alerts[0])
    .toMatchObject({line:{compare:'BTC/USD'}});
});
