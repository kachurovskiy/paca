import { describe, expect, it } from 'vitest';
import { drawingAtInterval } from './drawing-time';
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
