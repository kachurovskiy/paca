import { describe, expect, it } from 'vitest';
import { drawingAtInterval, drawingInSession, drawingPoint } from './drawing-time';
import { initialWorkspace, readWorkspace, workspaceForStorage, type ChartPoint, type Drawing } from './workspace';

const minute=60, hour=3600, day=86400;
const utc=(date:string)=>Date.parse(date+'Z')/1000;
const candle=(date:string, high=15, low=9)=>({time:utc(date),open:10,high,low,close:12,volume:1});
const line=(points:ChartPoint[],symbol='SPY'):Drawing=>({id:'line',symbol,tool:'Trend line',points,color:'#123456'});
const point=(date:string,interval?:number,price=11,snap?:ChartPoint['snap'])=>({time:utc(date),price,interval,snap});
const times=(drawing:Drawing)=>drawing.points.map(p=>p.time);
const hours=[
  candle('2026-03-06T05:00',60,1), candle('2026-03-06T14:00'), candle('2026-03-06T17:00',20,8),
  candle('2026-03-06T20:00'), candle('2026-03-06T21:00',50,1),
  candle('2026-03-09T04:00'), candle('2026-03-09T13:00'), candle('2026-03-09T17:00',18,3),
  candle('2026-03-09T19:00'), candle('2026-03-09T20:00',60,1),
];
const daily=[candle('2026-03-06T05:00',20,8),candle('2026-03-09T04:00',18,3)];

describe('drawing times across chart intervals',()=>{
  it('uses the same regular-session wicks with or without overnight data across DST',()=>{
    const d=line([point('2026-03-06T05:00',day,20,'high'),point('2026-03-09T04:00',day,3.01,'low')]);
    const saved=structuredClone(d);
    for(const bars of [hours,[...hours.slice(1,4),...hours.slice(6,9)]]) {
      const shown=drawingAtInterval(d,bars,hour);
      expect(times(shown)).toEqual([hours[2].time,hours[7].time]);
      expect(shown.points.map(p=>p.price)).toEqual([20,3.01]);
    }
    expect(drawingAtInterval(d,daily,day)).toBe(d);
    expect(d).toEqual(saved);
  });

  it('recovers saved daily endpoints and keeps explicitly drawn midnight hourly points intact',()=>{
    const old=line([point('2026-03-06T05:00',undefined,20),point('2026-03-09T04:00')]);
    expect(times(drawingAtInterval(old,hours,hour))).toEqual([hours[2].time,hours[6].time]);
    const overnight=line([point('2026-03-06T05:00',hour)]);
    expect(drawingAtInterval(overnight,hours,hour)).toBe(overnight);
    expect(drawingAtInterval(overnight,hours,minute)).toBe(overnight);
  });

  it('restores anchor metadata across saved and synchronized panes, including unmagnetized prices',()=>{
    const workspace=initialWorkspace(['SPY']);
    const d=line([point('2026-03-06T05:00',day,19.92,'high'),point('2026-03-09T04:00',day,12,'close')]);
    workspace.syncDrawings=true;
    workspace.charts[0].drawings=[d];
    const saved=JSON.parse(JSON.stringify(workspaceForStorage(workspace)));
    const pane=readWorkspace({get:()=>saved},[]).charts[1];
    expect(pane.drawings).toEqual([d]);
    const shown=drawingAtInterval(pane.drawings[0],hours,hour);
    expect(times(shown)).toEqual([hours[2].time,hours[8].time]);
    expect(shown.points[0].price).toBe(19.92);
  });

  it('maps intraday and Sunday overnight timestamps to their trading date',()=>{
    const d=line([point('2026-03-06T19:24',minute),point('2026-03-09T00:15',minute)]);
    expect(times(drawingAtInterval(d,daily,day))).toEqual(daily.map(b=>b.time));
    expect(drawingAtInterval(d,hours,minute)).toBe(d);
  });

  it('uses the enclosing intraday bar and leaves missing periods and future points alone',()=>{
    const d=line([point('2026-03-06T17:45',minute),point('2026-03-06T18:55',minute),
      point('2026-02-02T05:00',day),point('2026-04-03T04:00',day)]);
    expect(times(drawingAtInterval(d,hours,hour))).toEqual([hours[2].time,...times(d).slice(1)]);
    const snap=line([point('2026-03-06T17:00',hour,20,'high')]);
    const minutes=[candle('2026-03-06T17:00'),candle('2026-03-06T17:38',20),candle('2026-03-06T18:00',30)];
    expect(times(drawingAtInterval(snap,minutes,minute))).toEqual([minutes[1].time]);
  });

  it('keeps weekends and all hours for continuous symbols',()=>{
    const d=line([point('2026-03-07T00:00',day,17,'high')],'ETH/USD');
    const weekend=[candle('2026-03-07T00:00'),candle('2026-03-07T02:00',17),candle('2026-03-07T16:00')];
    expect(times(drawingAtInterval(d,weekend,hour))).toEqual([weekend[1].time]);
  });

  it('uses calendar weeks and months, including weekend starts and the last regular close',()=>{
    const d=line([point('2026-03-02T05:00',7*day,12,'close'),point('2026-03-01T05:00',30*day,3,'low')]);
    expect(times(drawingAtInterval(d,hours,hour))).toEqual([hours[3].time,hours[7].time]);
    const weeks=[candle('2026-03-02T05:00'),candle('2026-03-09T04:00')];
    expect(times(drawingAtInterval(line([point('2026-03-06T05:00',day)]),weeks,7*day))).toEqual([weeks[0].time]);
  });

  it('does not split position boundaries or quantize freehand strokes',()=>{
    const d=line([point('2026-03-06T05:00'),point('2026-03-09T04:00',undefined,18),point('2026-03-09T04:00',undefined,3)]);
    expect(times(drawingAtInterval({...d,tool:'Long position'},hours,hour))).toEqual([hours[1].time,hours[6].time,hours[6].time]);
    const brush:Drawing={...d,tool:'Brush'};
    expect(drawingAtInterval(brush,hours,hour)).toBe(brush);
  });
});

describe('intraday drawing sessions',()=>{
  it('keeps regular-session whitespace anchors visible after completion, reload and later history',()=>{
    const future=point('2026-03-09T22:00',hour),marked=drawingPoint(future,'SPY',hour,false);
    expect(marked).toEqual({...future,regularSpace:true});
    const d=line([point('2026-03-09T19:00',hour),marked]);
    const workspace=initialWorkspace(['SPY']);workspace.syncDrawings=true;workspace.charts[0].drawings=[d];
    const restored=readWorkspace({get:()=>JSON.parse(JSON.stringify(workspaceForStorage(workspace)))},[]);
    for(const chart of restored.charts){
      expect(chart.drawings).toEqual([d]);
      for(const data of [hours,[...hours,candle('2026-03-09T22:00')]]){
        expect(drawingInSession(chart.drawings[0],data,hour,false)).toBe(true);
        expect(drawingAtInterval(chart.drawings[0],data,hour)).toEqual(d);
      }
    }
    // Genuine extended-session anchors still follow the existing visibility rules.
    expect(drawingInSession(line([future]),hours,hour,false)).toBe(false);
    expect(drawingInSession({...d,session:'extended'},hours,hour,false)).toBe(false);
  });
  it('updates whitespace context when moving an anchor and leaves daily and continuous instruments alone',()=>{
    const future=point('2026-03-09T22:00',hour),marked=drawingPoint(future,'SPY',hour,false);
    expect(drawingPoint(marked,'SPY',hour,true)).toEqual(future);
    expect(drawingPoint({...marked,time:utc('2026-03-09T19:00')},'SPY',hour,false).regularSpace).toBeUndefined();
    expect(drawingPoint(future,'SPY',day,false)).toBe(future);
    for(const symbol of ['ETH/USD','SPX','US10Y'])expect(drawingPoint(future,symbol,hour,false)).toBe(future);
    const regular=point('2026-03-09T19:00',hour);
    expect(drawingPoint(regular,'SPY',hour,false)).toBe(regular);
    expect(drawingPoint({time:future.time,price:11},'SPY',hour,false).regularSpace).toBe(true);
  });
  it('keeps regular anchors and prices unchanged through Ext round trips across DST',()=>{
    const d=line([point('2026-03-06T17:00',hour,20,'high'),point('2026-03-09T19:00',hour,12,'close')]);
    const saved=structuredClone(d);
    for (const extended of [true,false,true,false]) {
      expect(drawingInSession(d,hours,hour,extended)).toBe(true);
      expect(drawingAtInterval(d,hours,hour)).toBe(d);
    }
    expect(d).toEqual(saved);
  });

  it('hides an overnight endpoint instead of moving it into a regular candle, including on coarser intervals',()=>{
    for (const date of ['2026-03-06T05:00','2026-03-06T14:29','2026-03-06T21:00',
      '2026-03-09T04:00','2026-03-09T13:29','2026-03-09T20:00']) {
      const d=line([point(date,minute),point('2026-03-09T19:00',minute)]);
      const saved=structuredClone(d);
      for (const interval of [minute,5*minute,hour,4*hour,6*hour]) {
        expect(drawingInSession(d,hours,interval,false)).toBe(false);
        expect(drawingInSession(d,hours,interval,true)).toBe(true);
      }
      expect(d).toEqual(saved);
    }
  });

  it('retains the unfiltered wick anchor instead of choosing a different candle when Ext hides its bucket',()=>{
    const d=line([point('2026-03-06T05:00',day,30,'high'),point('2026-03-09T04:00',day,3,'low')]);
    const data=hours.map((bar,i)=>i===1?{...bar,high:30}:bar);
    expect(times(drawingAtInterval(d,data,hour))).toEqual([data[1].time,data[7].time]);
    expect(drawingInSession(d,data,hour,true)).toBe(true);
    expect(drawingInSession(d,data,hour,false)).toBe(false);
    // At minute resolution, a candle at the actual open remains visible.
    const minutes=[candle('2026-03-06T14:30',30),candle('2026-03-09T13:30',18,3)];
    expect(drawingInSession(d,minutes,minute,false)).toBe(true);
    expect(times(drawingAtInterval(d,minutes,minute))).toEqual(minutes.map(b=>b.time));
  });

  it('keeps price levels shared, but hides time-dependent rays, strokes, patterns and positions',()=>{
    const d=line([point('2026-03-06T05:00',hour),point('2026-03-09T19:00',hour)]);
    expect(drawingInSession({...d,tool:'Horizontal'},hours,hour,false)).toBe(true);
    for (const tool of ['Horizontal ray','Brush','Highlighter','Bars pattern','Long position','Short position'] as const) {
      expect(drawingInSession({...d,tool},hours,hour,false)).toBe(false);
    }
    // Legacy freehand vertices at midnight are not daily candle anchors.
    const brush={...d,tool:'Brush' as const,points:d.points.map(({time,price})=>({time,price}))};
    expect(drawingInSession(brush,hours,hour,false)).toBe(false);
  });

  it('applies explicit session visibility only to intraday stocks, including price levels',()=>{
    const d=line([point('2026-03-06T17:00',hour),point('2026-03-09T19:00',hour)]);
    for (const session of [undefined,'both','extended','regular'] as const) {
      const scoped={...d,session};
      for (const extended of [false,true]) {
        expect(drawingInSession(scoped,hours,hour,extended)).toBe(!session||session==='both'||session===(extended?'extended':'regular'));
        expect(drawingInSession({...scoped,tool:'Horizontal'},hours,hour,extended)).toBe(drawingInSession(scoped,hours,hour,extended));
        for (const interval of [day,7*day,30*day]) expect(drawingInSession(scoped,daily,interval,extended)).toBe(true);
        for (const symbol of ['ETH/USD','SPX','US10Y']) expect(drawingInSession({...scoped,symbol},hours,hour,extended)).toBe(true);
      }
    }
  });

  it('keeps daily and legacy dates visible when their history is missing, while hiding future overnight anchors',()=>{
    for (const interval of [undefined,day,7*day,30*day]) {
      const d=line([point('2026-02-02T05:00',interval),point('2026-04-03T04:00',interval)]);
      expect(drawingInSession(d,hours,hour,false)).toBe(true);
    }
    const d=line([point('2026-04-03T12:00',hour),point('2026-04-03T17:00',hour)]);
    expect(drawingInSession(d,hours,hour,false)).toBe(false);
    expect(drawingInSession(d,hours,hour,true)).toBe(true);
  });

  it('does not throw when old drawings contain timestamps outside the calendar range',()=>{
    for (const interval of [undefined,hour,day]) {
      const d=line([{time:1e15,price:11,interval},point('2026-03-09T19:00',hour)]);
      expect(drawingInSession(d,hours,hour,false)).toBe(false);
    }
  });

  it('round-trips session choices through storage and synced panes without duplicating drawings',()=>{
    const workspace=initialWorkspace(['SPY']);
    workspace.syncDrawings=true;
    workspace.charts[0].drawings=[undefined,'both','extended','regular'].map((session,i)=>({
      ...line([point('2026-03-06T17:00',hour),point('2026-03-09T19:00',hour)]),id:String(i),session:session as Drawing['session'],
    }));
    const saved=JSON.parse(JSON.stringify(workspaceForStorage(workspace)));
    const restored=readWorkspace({get:()=>saved},[]);
    for (const chart of restored.charts) expect(chart.drawings).toEqual(workspace.charts[0].drawings);
    expect(workspaceForStorage(restored).charts.flatMap(c=>c.drawings)).toHaveLength(4);
    saved.charts[0].drawings[0].session='invalid';
    expect(readWorkspace({get:()=>saved},[]).charts[0].drawings[0].session).toBe('both');
  });
});
