import { describe,expect,it } from 'vitest';
import { analyzeBreakout,completedBars,scanContext,volumeRanking } from './analysis';
import { DEFAULT_EXPLORER } from './types';
import { EXPLORER_NOW,explorerBars } from '../../e2e/support/explorer-bars';
import { longTrendline } from '../../e2e/support/long-trendline';
import { recentTrendline } from '../../e2e/support/recent-trendline';
import { calendarTimeToUtc } from '../core/exchange-session';

describe('volume explorer analysis',()=>{
  it('keeps yesterday’s volume through regular and extended hours, then skips holidays and weekends',()=>{
    const sessions=['2026-12-23','2026-12-24','2026-12-28'].map(date=>({date,open:calendarTimeToUtc(date,'09:30'),close:calendarTimeToUtc(date,date==='2026-12-24'?'13:00':'16:00')}));
    for(const [date,time,volume,closed,open] of [
      ['2026-12-24','08:00','2026-12-23','2026-12-23',false],
      ['2026-12-24','10:00','2026-12-23','2026-12-23',true],
      ['2026-12-24','13:01','2026-12-23','2026-12-24',false],
      ['2026-12-24','19:59','2026-12-23','2026-12-24',false],
      ['2026-12-24','20:00','2026-12-24','2026-12-24',false],
      ['2026-12-25','12:00','2026-12-24','2026-12-24',false],
      ['2026-12-27','12:00','2026-12-24','2026-12-24',false],
      ['2026-12-28','10:00','2026-12-24','2026-12-24',true],
      ['2026-12-28','16:01','2026-12-24','2026-12-28',false],
      ['2026-12-28','20:00','2026-12-28','2026-12-28',false],
    ] as const){
      expect(scanContext(sessions,calendarTimeToUtc(date,time)),`${date} ${time}`).toMatchObject({volume:{date:volume},closed:{date:closed},open});
    }
  });
  it('uses the recent daily resistance in Explorer too, without forcing a qualifying reward/risk',()=>{
    const {snapshot,sessions}=explorerBars(),history=recentTrendline(),price=history.at(-1)!.close;
    const bars=history.map(b=>({t:new Date(b.time*1000).toISOString(),o:b.open,h:b.high,l:b.low,c:b.close,v:b.volume}));
    const result=analyzeBreakout(bars,{...snapshot,price,bid:price-.01,ask:price+.01},
      {...DEFAULT_EXPLORER,timeframe:'1Day',minRewardRisk:10},sessions,EXPLORER_NOW);
    expect(result.line?.kind).toBe('upside-break');expect(result.line!.points[0].time).toBeGreaterThanOrEqual(history.at(-22)!.time);
    expect(result.qualifies).toBe(false);expect(result.barsAgo).toBe(0);
  });
  it('considers a months-long hourly resistance after regular-session filtering',()=>{
    const {snapshot,sessions}=explorerBars(),history=longTrendline(undefined,true),price=history.at(-1)!.close;
    const bars=history.map(b=>({t:new Date(b.time*1000).toISOString(),o:b.open,h:b.high,l:b.low,c:b.close,v:b.volume}));
    const result=analyzeBreakout(bars,{...snapshot,price,bid:price-.01,ask:price+.01},
      {...DEFAULT_EXPLORER,recentBars:5},sessions,EXPLORER_NOW);
    expect(result.line?.kind,JSON.stringify(result)).toBe('upside-break');
    expect(result.line!.points[0].time).toBeLessThan(EXPLORER_NOW/1000-90*86400);
  });
  it('ranks hundreds by comparable session USD volume, with stable ties and no mixing of dates',()=>{
    const {snapshot}=explorerBars(),assets=Array.from({length:250},(_,i)=>({symbol:'S'+i,name:'Instrument '+i}));
    const snapshots=Object.fromEntries(assets.map((a,i)=>[a.symbol,{...snapshot,daily:{...snapshot.daily!,v:i+1}}]));
    snapshots.S249={...snapshot,daily:{...snapshot.daily!,t:'2026-09-16T04:00:00Z'}};
    const rows=volumeRanking(assets,snapshots,'2026-09-17',200);
    expect(rows).toHaveLength(200);expect(rows[0]).toMatchObject({symbol:'S248',rank:1,dollarVolume:249*snapshot.daily!.c});
    expect(rows.some(row=>row.symbol==='S249')).toBe(false);
    const previous=volumeRanking(assets,snapshots,'2026-09-16',200);
    expect(previous[0]).toMatchObject({symbol:'S249',dollarVolume:500000*snapshot.daily!.c});
    expect(previous[1]).toMatchObject({symbol:'S0',dollarVolume:400000*snapshot.previous!.c});
  });
  it('chooses USD leaders using the matching session VWAP, not share count, closing price or latest trade',()=>{
    const {snapshot}=explorerBars(),assets=['CHEAP','COSTLY'].map(symbol=>({symbol,name:symbol}));
    const snapshots={
      CHEAP:{...snapshot,price:900,daily:{...snapshot.daily!,v:1000,vw:2,c:100},previous:{...snapshot.previous!,v:1000,vw:10}},
      COSTLY:{...snapshot,price:1,daily:{...snapshot.daily!,v:100,vw:50,c:1},previous:{...snapshot.previous!,v:100,vw:5}},
    };
    expect(volumeRanking(assets,snapshots,'2026-09-17',1)).toMatchObject([{symbol:'COSTLY',rank:1,dollarVolume:5000}]);
    expect(volumeRanking(assets,snapshots,'2026-09-16',1)).toMatchObject([{symbol:'CHEAP',rank:1,dollarVolume:10000}]);
  });
  it.each([undefined,null,0,-1,NaN,Infinity])('uses the same session close when VWAP is invalid or missing (%s)',vw=>{
    const {snapshot}=explorerBars();
    const snapshots={AAA:{...snapshot,price:1000,daily:{...snapshot.daily!,v:200,c:25,vw}}};
    expect(volumeRanking([{symbol:'AAA',name:'Alpha'}],snapshots,'2026-09-17',1)).toMatchObject([{dollarVolume:5000}]);
  });
  it('excludes missing, nonpositive and nonfinite session turnover',()=>{
    const {snapshot}=explorerBars();
    const values=[{v:0},{v:-1},{v:NaN},{v:Infinity},{c:0},{c:-1},{c:NaN},{c:Infinity},{v:Number.MAX_VALUE,c:Number.MAX_VALUE}];
    const assets=values.map((_,i)=>({symbol:'S'+i,name:'Invalid '+i}));
    const snapshots=Object.fromEntries(assets.map((asset,i)=>[asset.symbol,{...snapshot,daily:{...snapshot.daily!,...values[i]}}]));
    expect(volumeRanking([...assets,{symbol:'MISSING',name:'Missing'}],snapshots,'2026-09-17',100)).toEqual([]);
  });
  it('filters unknown and out-of-range prices before choosing the volume leaders, including both boundaries',()=>{
    const {snapshot}=explorerBars(),prices=[.9999,1000.0001,null,NaN,Infinity,-5,1,1000,25];
    const assets=prices.map((_,i)=>({symbol:'P'+i,name:'Price '+i}));
    const snapshots=Object.fromEntries(assets.map((asset,i)=>[asset.symbol,{...snapshot,price:prices[i],daily:{...snapshot.daily!,v:100-i}}]));
    const rows=volumeRanking(assets,snapshots,'2026-09-17',2);
    expect(rows.map(row=>({symbol:row.symbol,rank:row.rank,price:row.snapshot.price}))).toEqual([
      {symbol:'P6',rank:1,price:1},{symbol:'P7',rank:2,price:1000},
    ]);
  });
  it.each(['1Hour','1Day'] as const)('finds a fresh %s break with an independently observed target',timeframe=>{
    const {bars,sessions,snapshot}=explorerBars(timeframe),result=analyzeBreakout(bars,snapshot,{...DEFAULT_EXPLORER,timeframe},sessions,EXPLORER_NOW);
    expect(result).toMatchObject({qualifies:true,barsAgo:3,line:{kind:'upside-break'},plan:{entryBasis:'ask'}});
    expect(result.plan!.rewardRisk).toBeGreaterThanOrEqual(2);
    expect(bars.some(bar=>bar.h===result.plan!.target)).toBe(true);
    expect(result.plan!.stop).toBeLessThan(result.plan!.entry);
    expect(result.plan!.rewardRisk).toBeCloseTo((result.plan!.target-result.plan!.entry)/(result.plan!.entry-result.plan!.stop));
    const strict=analyzeBreakout(bars,snapshot,{...DEFAULT_EXPLORER,timeframe,minRewardRisk:10},sessions,EXPLORER_NOW);
    expect(strict.qualifies).toBe(false);expect(strict.plan).toEqual(result.plan);
  });
  it('does not highlight stale prices, failed breaks, wide spreads, or old signals',()=>{
    const {bars,sessions,snapshot}=explorerBars();
    const analyze=(quote= snapshot,options=DEFAULT_EXPLORER)=>analyzeBreakout(bars,quote,options,sessions,EXPLORER_NOW);
    expect(analyze({...snapshot,priceAt:EXPLORER_NOW-86400_000}).reason).toContain('stale');
    expect(analyze({...snapshot,price:50,ask:null,bid:null}).reason).toContain('below resistance');
    expect(analyze({...snapshot,ask:105,bid:95}).reason).toContain('Spread');
    expect(analyze(snapshot,{...DEFAULT_EXPLORER,recentBars:1}).qualifies).toBe(false);
    expect(analyze({...snapshot,price:120,ask:null,bid:null}).reason).toContain('2 ATR');
  });
  it('excludes incomplete hours, current daily bars before close, and after-hours on early-close days',()=>{
    const {bars,sessions}=explorerBars(),early=sessions.map(s=>s.date==='2026-09-17'?{...s,close:Date.parse('2026-09-17T17:00:00Z')}:s);
    const at=Date.parse('2026-09-17T18:30:00Z'),context=scanContext(early,at);
    expect(completedBars(bars,'1Hour',context,at,early).at(-1)!.time).toBe(Date.parse('2026-09-17T16:00:00Z')/1000);
    const daily=explorerBars('1Day').bars,openAt=Date.parse('2026-09-17T16:30:00Z');
    expect(completedBars(daily,'1Day',scanContext(early,openAt),openAt,early).at(-1)!.time).toBe(Date.parse('2026-09-16T04:00:00Z')/1000);
    expect(completedBars(daily,'1Day',context,at,early).at(-1)!.time).toBe(Date.parse('2026-09-17T04:00:00Z')/1000);
  });
  it('uses the previous session before the open and rejects missing recent history',()=>{
    const {bars,sessions,snapshot}=explorerBars(),at=Date.parse('2026-09-17T12:00:00Z');
    expect(scanContext(sessions,at).volume.date).toBe('2026-09-16');
    expect(analyzeBreakout(bars.slice(0,-1),snapshot,DEFAULT_EXPLORER,sessions,EXPLORER_NOW).reason).toContain('current candles');
    expect(analyzeBreakout(bars.slice(-10),snapshot,DEFAULT_EXPLORER,sessions,EXPLORER_NOW).reason).toContain('Not enough');
  });
});
