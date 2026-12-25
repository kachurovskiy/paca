import { describe, expect, it } from 'vitest';
import { autoTrendlines, autoTrendlineStart, AUTO_TRENDLINE_BARS, preserveEditedTrendlines } from './auto-trendlines';
import { longTrendline } from '../../e2e/support/long-trendline';
import { recentTrendline } from '../../e2e/support/recent-trendline';
import { decliningTrend } from '../../e2e/support/declining-trend';
import type { Candle } from './types';
import type { Drawing } from './workspace';

/** Four descending resistance touches, with an optional sustained upside break. */
function channel(broken = false, count = 140): Candle[] {
  return Array.from({length:count},(_,i) => {
    const ceiling=120-i*.04, high=ceiling-3*(1-Math.cos((i-12)*Math.PI*2/30));
    const close=broken&&i>=112?ceiling+1+(i-112)*.04:high-.4;
    return {time:1700000000+i*3600,open:close-.1,close,high:broken&&i>=112?close+.4:high,low:close-.6,volume:1000};
  });
}

describe('automatic trendlines',()=>{
  it('merges slightly different fits of the same descending channel',()=>{
    const bars:Candle[]=Array.from({length:600},(_,i)=>{
      const high=120-i*.04+Math.sin(i/50)-3*(1-Math.cos((i-12)*Math.PI*2/30));
      return {time:1700000000+i*3600,open:high-.5,close:high-.4,high,low:high-1,volume:1000};
    });
    expect(autoTrendlines(bars).filter(line=>line.kind==='resistance')).toHaveLength(1);
  });
  it('finds rounded rebound highs between the local and broad pivot scales',()=>{
    const bars:Candle[]=Array.from({length:762},(_,i)=>{
      const high=i<570?70+Math.sin(i/9):100-.04*(i-589)-18*(1-Math.cos((i-589)*Math.PI*2/150));
      return {time:1700000000+i*3600,open:high-.2,high,low:high-.4,close:high-.15,volume:1000};
    });
    const line=autoTrendlines(bars).find(line=>line.kind==='resistance'&&line.points[0].time>=bars[580].time&&
      line.points[0].time<=bars[590].time&&line.points[1].time>=bars[730].time);
    expect(line).toBeDefined();
    expect(line!.points[1].price).toBeLessThan(line!.points[0].price);
  });
  it.each([false,true])('keeps one resistance when alternate older highs converge on the same rebound high (broken: %s)',broken=>{
    const turns=[[0,120],[100,140],[110,130],[125,138],[200,115],[400,130],[450,105],[650,117],[800,106],[1000,120],[1030,116],[1099,118]];
    const bars:Candle[]=Array.from({length:1100},(_,i)=>{
      const right=turns.findIndex(([index])=>index>=i),b=turns[right],a=turns[Math.max(0,right-1)];
      const high=a[1]+(b[1]-a[1])*(i-a[0])/Math.max(1,b[0]-a[0]);
      return {time:1700000000+i*3600,open:high-.2,high,low:high-.4,close:high-.15,volume:1000};
    });
    if(broken)for(let i=1096;i<bars.length;i++)bars[i]={...bars[i],open:123.9,high:124.2,low:123.6,close:124};
    for(const logarithmic of [false,true]){
      const lines=autoTrendlines(bars,{logarithmic});
      const ceiling=lines.filter(line=>line.kind===(broken?'upside-break':'resistance')&&line.points[1].time===bars[1000].time);
      expect(ceiling).toHaveLength(1);
    }
  });
  it('retains the broad descending ceiling when the latest candles form a small rising rebound',()=>{
    const bars=decliningTrend(),lines=autoTrendlines(bars,{logarithmic:true});
    const broad=lines.find(line=>line.kind==='resistance'&&line.points[0].time<=bars[1100].time&&line.points[1].time>=bars[1800].time);
    expect(broad).toBeDefined();
    expect(broad!.points[1].price).toBeLessThan(broad!.points[0].price);
    expect(lines[0]).toBe(broad);
    expect(lines.filter(line=>['support','downside-break'].includes(line.kind)).length).toBeLessThanOrEqual(1);
    expect(lines.length).toBeLessThanOrEqual(3);
  });
  it('keeps a fresh local upside break alongside the broader unbroken ceiling',()=>{
    const bars=decliningTrend(),recent=channel(true,116);
    for(let i=0;i<recent.length;i++){
      const source=recent[i],index=bars.length-recent.length+i;
      const price=(value:number)=>10.5*Math.exp((value-116)/100);
      bars[index]={...bars[index],open:price(source.open),high:price(source.high),low:price(source.low),close:price(source.close)};
    }
    const lines=autoTrendlines(bars,{logarithmic:true});
    expect(lines.some(line=>line.kind==='resistance'&&line.points[0].time<=bars[1100].time)).toBe(true);
    expect(lines.some(line=>line.kind==='upside-break'&&line.points[0].time>=bars.at(-recent.length)!.time)).toBe(true);
    expect(lines.length).toBeLessThanOrEqual(3);
  });
  it.each([false,true])('finds a month of daily lower highs within a long history (broken: %s)',broken=>{
    const bars=recentTrendline(undefined,broken),kind=broken?'upside-break':'resistance';
    for(const logarithmic of [false,true]){
      const input=logarithmic?bars.map(b=>({...b,open:Math.exp(b.open/30),high:Math.exp(b.high/30),low:Math.exp(b.low/30),close:Math.exp(b.close/30)})):bars;
      const recent=autoTrendlines(input,{logarithmic}).find(line=>line.kind===kind&&line.points[0].time>=bars.at(-22)!.time);
      expect(recent).toBeDefined();expect(recent!.touches).toBeGreaterThanOrEqual(2);
      expect(recent!.points[1].price).toBeLessThan(recent!.points[0].price);
      if(broken)expect(recent!.brokenAt).toBe(bars.at(-1)!.time);
    }
  });
  it('does not relabel an old failed break as fresh after price crosses back and forth',()=>{
    const bars=channel(true,200),intact=channel(false,200);
    for(let i=140;i<171;i++)bars[i]=intact[i];
    expect(autoTrendlines(bars).some(line=>line.kind==='upside-break'&&line.points[0].time<bars[112].time)).toBe(false);
  });
  it('rejects a line that repeatedly cuts through later wicks even without a confirmed close break',()=>{
    const bars=channel(false,170);
    for(let i=112;i<bars.length;i++){
      const ceiling=120-i*.04;
      bars[i]={...bars[i],open:ceiling-.3,close:ceiling-.2,high:ceiling+.9,low:ceiling-.8};
    }
    expect(autoTrendlines(bars).some(line=>line.kind==='resistance'&&line.points[0].time<bars[112].time)).toBe(false);
  });
  it('finds broad resistance from months before the old 1,500-candle cutoff',()=>{
    const bars=longTrendline(),lines=autoTrendlines(bars),cutoff=bars[bars.length-1500].time;
    expect(lines).toContainEqual(expect.objectContaining({kind:'upside-break',touches:4,
      points:[expect.objectContaining({time:expect.any(Number)}),expect.anything()]}));
    const broad=lines.find(line=>line.kind==='upside-break'&&line.points[0].time<cutoff)!;
    expect(broad).toBeDefined();expect(broad.brokenAt).toBe(bars[2596].time);
    expect(broad.points[1].time-broad.points[0].time).toBeGreaterThan(90*86400);
    expect(lines.length).toBeLessThanOrEqual(3);
    for(const point of broad.points)expect(point.price).toBe(bars.find(bar=>bar.time===point.time)!.high);
    const logged=bars.map(b=>({...b,open:Math.exp(b.open/30)-1,close:Math.exp(b.close/30)-1,high:Math.exp(b.high/30)-1,low:Math.exp(b.low/30)-1}));
    expect(autoTrendlines(logged,{logarithmic:true,logOffset:1}).some(line=>line.kind==='upside-break'&&line.points[0].time<cutoff)).toBe(true);
  });
  it('uses calendar months for longer context and clamps month ends',()=>{
    expect(new Date(autoTrendlineStart(Date.parse('2026-08-31T19:00:00Z')/1000,3600)*1000).toISOString()).toBe('2026-02-28T19:00:00.000Z');
    expect(new Date(autoTrendlineStart(Date.parse('2024-02-29T05:00:00Z')/1000,86400)*1000).toISOString()).toBe('2023-02-28T05:00:00.000Z');
  });
  it('still finds recent small swings when several thousand older candles are loaded',()=>{
    const recent=channel(true),prefix=Array.from({length:4000},(_,i)=>({time:recent[0].time-(4000-i)*3600,
      open:100,close:100,high:100.2,low:99.8,volume:1000}));
    const lines=autoTrendlines([...prefix,...recent]);
    expect(lines).toContainEqual(expect.objectContaining({kind:'upside-break',touches:4,brokenAt:recent[113].time}));
    expect(lines.length).toBeLessThanOrEqual(3);
  });
  it('prioritizes an upside resistance break and collapses collinear anchor pairs',()=>{
    const bars=channel(true), lines=autoTrendlines(bars);
    expect(lines[0]).toMatchObject({kind:'upside-break',touches:4,brokenAt:bars[113].time});
    expect(lines.filter(line=>line.kind==='upside-break')).toHaveLength(1);
    for(const point of lines[0].points)expect(point.price).toBe(bars.find(bar=>bar.time===point.time)!.high);
  });
  it('also finds unbroken resistance and support, including rising lines',()=>{
    const bars=channel(), lines=autoTrendlines(bars);
    expect(lines.map(line=>line.kind)).toEqual(['resistance','support']);
    const rising=bars.map(bar=>({...bar,open:240-bar.open,close:240-bar.close,high:240-bar.low,low:240-bar.high}));
    expect(autoTrendlines(rising).map(line=>line.kind)).toEqual(['resistance','support']);
    expect(autoTrendlines(rising).every(line=>line.points[1].price>line.points[0].price)).toBe(true);
  });
  it('requires two closes, rather than a wick or one close, to call a break',()=>{
    const bars=channel(false,114), ceiling=(i:number)=>120-i*.04;
    bars[112]={...bars[112],high:ceiling(112)+2};
    bars[113]={...bars[113],open:ceiling(113)+1,close:ceiling(113)+1,high:ceiling(113)+1.4};
    expect(autoTrendlines(bars).some(line=>line.kind==='upside-break')).toBe(false);
    bars.push({...bars[113],time:bars[113].time+3600});
    expect(autoTrendlines(bars)[0].kind).toBe('upside-break');
  });
  it('rejects failed breaks and lines that cut through prices during formation',()=>{
    const failed=channel(true);
    for(let i=135;i<failed.length;i++)failed[i]={...channel()[i]};
    expect(autoTrendlines(failed).some(line=>line.kind==='upside-break')).toBe(false);
    const crossed=channel(true);
    for(const i of [25,55,85])crossed[i]={...crossed[i],open:123,close:123,high:124};
    expect(autoTrendlines(crossed).some(line=>line.touches===4&&line.kind==='upside-break')).toBe(false);
  });
  it('detects downside support breaks symmetrically',()=>{
    const bars=channel(true).map(bar=>({...bar,open:240-bar.open,close:240-bar.close,high:240-bar.low,low:240-bar.high}));
    expect(autoTrendlines(bars)).toContainEqual(expect.objectContaining({kind:'downside-break',touches:4,brokenAt:bars[113].time}));
  });
  it('fits log charts in their price transform and respects compressed gaps',()=>{
    const bars=channel(true), positions=bars.map((_,i)=>i*2);
    const nonlinear=bars.map((bar,i)=>({...bar,time:bar.time+(i>60?3*86400:0),
      open:Math.exp(bar.open/20)-1,close:Math.exp(bar.close/20)-1,high:Math.exp(bar.high/20)-1,low:Math.exp(bar.low/20)-1}));
    const lines=autoTrendlines(nonlinear,{logarithmic:true,logOffset:1,positions});
    expect(lines[0]).toMatchObject({kind:'upside-break',touches:4,brokenAt:nonlinear[113].time});
    const indices=lines[0].points.map(point=>nonlinear.findIndex(bar=>bar.time===point.time));
    expect(indices).toEqual(autoTrendlines(bars)[0].points.map(point=>bars.findIndex(bar=>bar.time===point.time)));
  });
  it('returns no forced lines for flat, insufficient, or invalid data',()=>{
    expect(autoTrendlines(channel().slice(0,29))).toEqual([]);
    expect(autoTrendlines(channel().map(bar=>({...bar,open:100,high:100,low:100,close:100})))).toEqual([]);
    expect(autoTrendlines(channel().map(bar=>({...bar,close:NaN})))).toEqual([]);
    expect(autoTrendlines(channel(),{positions:[1,2]})).toEqual([]);
  });
  it('bounds both output clutter and the history scanned',()=>{
    const long=channel(false,10_000);
    // Keep this long synthetic series positive and vary the trend between cycles.
    for(let i=0;i<long.length;i++){
      const shift=400+Math.sin(i/90)*4;
      const b=long[i];long[i]={...b,open:b.open+shift,high:b.high+shift,low:b.low+shift,close:b.close+shift};
    }
    const found=autoTrendlines(long);
    expect(found.length).toBeGreaterThan(0);
    expect(found).toEqual(autoTrendlines(long.slice(-AUTO_TRENDLINE_BARS)));
    expect(found.length).toBeLessThanOrEqual(3);
    expect(found.filter(line=>['resistance','upside-break'].includes(line.kind)).length).toBeLessThanOrEqual(2);
    expect(found.filter(line=>['support','downside-break'].includes(line.kind)).length).toBeLessThanOrEqual(1);
  });
  it('keeps moved generated lines as manual drawings and clears their stale break labels',()=>{
    const line:Drawing={id:'auto',symbol:'SPY',tool:'Ray',points:[{time:1,price:120},{time:2,price:118}],
      color:'#00897b',autoTrendline:'upside-break',scale:'linear',text:'Resistance · upside break'};
    const recolored={...line,color:'#123456'};
    expect(preserveEditedTrendlines([line],[recolored])[0]).toBe(recolored);
    for(const changed of [{...line,points:[line.points[0],{time:3,price:117}]},{...line,scale:'log' as const}]){
      const [manual]=preserveEditedTrendlines([line],[changed]);
      expect(manual.autoTrendline).toBeUndefined();expect(manual.text).toBeUndefined();
      expect(manual.points).toEqual(changed.points);
    }
    expect(preserveEditedTrendlines([line],[{...line,id:'new'}])[0].autoTrendline).toBe('upside-break');
  });
});
