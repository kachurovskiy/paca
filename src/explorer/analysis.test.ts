import { describe,expect,it } from 'vitest';
import { analyzeBreakout,completedBars,scanContext,volumeRanking } from './analysis';
import { DEFAULT_EXPLORER } from './types';
import { EXPLORER_NOW,explorerBars } from '../../e2e/support/explorer-bars';

describe('volume explorer analysis',()=>{
  it('ranks hundreds by comparable session volume, with stable ties and no mixing of dates',()=>{
    const {snapshot}=explorerBars(),assets=Array.from({length:250},(_,i)=>({symbol:'S'+i,name:'Instrument '+i}));
    const snapshots=Object.fromEntries(assets.map((a,i)=>[a.symbol,{...snapshot,daily:{...snapshot.daily!,v:i+1}}]));
    snapshots.S249={...snapshot,daily:{...snapshot.daily!,t:'2026-09-16T04:00:00Z'}};
    const rows=volumeRanking(assets,snapshots,'2026-09-17',200);
    expect(rows).toHaveLength(200);expect(rows[0]).toMatchObject({symbol:'S248',rank:1,volume:249});
    expect(rows.some(row=>row.symbol==='S249')).toBe(false);
    const previous=volumeRanking(assets,snapshots,'2026-09-16',200);
    expect(previous[0]).toMatchObject({symbol:'S249',volume:500000});
    expect(previous[1].volume).toBe(400000);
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
