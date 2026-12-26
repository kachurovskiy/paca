import { describe,expect,it } from 'vitest';
import { completedBars,scanContext,volumeRanking } from './analysis';
import { explorerBars } from '../../e2e/support/explorer-bars';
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
  it('excludes incomplete hours, current daily bars before close, and after-hours on early-close days',()=>{
    const {bars,sessions}=explorerBars(),early=sessions.map(s=>s.date==='2026-09-17'?{...s,close:Date.parse('2026-09-17T17:00:00Z')}:s);
    const at=Date.parse('2026-09-17T18:30:00Z'),context=scanContext(early,at);
    expect(completedBars(bars,'1Hour',context,at,early).at(-1)!.time).toBe(Date.parse('2026-09-17T16:00:00Z')/1000);
    const daily=explorerBars('1Day').bars,openAt=Date.parse('2026-09-17T16:30:00Z');
    expect(completedBars(daily,'1Day',scanContext(early,openAt),openAt,early).at(-1)!.time).toBe(Date.parse('2026-09-16T04:00:00Z')/1000);
    expect(completedBars(daily,'1Day',context,at,early).at(-1)!.time).toBe(Date.parse('2026-09-17T04:00:00Z')/1000);
  });
  it('uses the previous session before the open',()=>{
    const {sessions}=explorerBars(),at=Date.parse('2026-09-17T12:00:00Z');
    expect(scanContext(sessions,at).volume.date).toBe('2026-09-16');
  });
});
