import { describe, expect, it } from 'vitest';
import { bestExit, entryGroups, entryReview, entryStats, predictionCheck, selectEntries, tradeEntries } from './entry-analysis';
import type { HistoryTrade } from './trades';

function trade(id:string, start:string, end:string | null, profit:number, symbol='SPY'): HistoryTrade {
  return {id,symbol,side:'long',buyOrderId:id,openedAt:start+'Z',closedAt:end && end+'Z',
    lastSoldAt:end && end+'Z',lastActivityAt:(end??start)+'Z',qty:100,openQty:end?0:50,soldQty:end?100:50,
    entryPrice:100,exitPrice:100+profit/100,openCostBasis:0,realizedCostBasis:10000,realizedPl:profit};
}

describe('trade characteristics',()=>{
  it('uses the exchange clock across daylight saving and midnight, even with newest fills first',()=>{
    const entries = tradeEntries([
      trade('c','2026-03-10T00:00','2026-03-10T00:10',10),
      trade('b','2026-03-09T18:00','2026-03-09T18:05',5),
      trade('a','2026-03-06T14:30','2026-03-06T15:40',-3),
    ]);
    expect(entries.map(t=>t.time)).toEqual(['09:30','14:00','20:00']);
    expect(entries.map(t=>t.traits.window)).toEqual(['09:30–10:30','14:00–16:00','20:00–04:00']);
    expect(entries[1].traits).toMatchObject({afternoon:'14:00–20:00',order:'First',previous:'Loss'});
    expect(entries[2]).toMatchObject({day:'2026-03-09',traits:{weekday:'Monday',repeat:'Repeat',previous:'Win'}});
  });

  it('counts earlier open entries for order, skips partial outcomes and nets the last completed exit minute',()=>{
    const entries = tradeEntries([
      trade('a','2026-04-07T13:00','2026-04-07T13:20:01',30),
      trade('b','2026-04-07T13:00','2026-04-07T13:20:55',-40,'QQQ'),
      trade('open','2026-04-07T13:11',null,500),
      trade('c','2026-04-07T13:20:40','2026-04-07T14:00',500),
      {...trade('short','2026-04-07T13:21','2026-04-07T14:30',-2),side:'short'},
    ]);
    expect(entries).toHaveLength(4);
    expect(entries.slice(0,2).map(t=>t.traits.order)).toEqual(['First','First']);
    expect(entries[2].traits).toMatchObject({order:'Fourth or later',previous:'Unknown'});
    expect(entries[3].traits).toMatchObject({side:'Short',previous:'Loss',repeat:'Repeat'});
  });

  it('summarizes wins, flats, medians and best exit day without changing context under filters',()=>{
    const entries = tradeEntries([
      trade('a','2026-01-02T13:00','2026-01-02T14:00',6),
      trade('b','2026-01-02T14:01','2026-01-06T15:00',-3),
      trade('c','2026-01-05T13:00','2026-01-05T15:00',1e-10),
      trade('d','2026-01-05T14:00','2026-01-05T15:00',8),
    ]);
    expect(entryStats(entries)).toMatchObject({count:4,winRate:50,median:3,profit:11,dates:2,best:8,worst:-3});
    const {bestDay,bestProfit} = bestExit(entries);
    expect(bestExit(selectEntries(entries,'before','2026-01-05')).bestDay).toBe('2026-01-02');
    expect([bestDay,bestProfit]).toEqual(['2026-01-05',8]);
    expect(selectEntries(entries,'before','2026-01-05')).toEqual([entries[0]]);
    expect(selectEntries(entries,'since','2026-01-05')).toEqual(entries.slice(2));
    const trimmed = entries.filter(t=>t.exitDay!==bestDay);
    expect(entryGroups(trimmed,'symbol')[0]).toMatchObject({label:'SPY',count:2,wins:1,median:1.5});
    expect(entryStats([])).toMatchObject({count:0,winRate:null,median:null});
  });
});

const initial = Array.from({length:20},(_,i)=>trade(String(i),'2026-01-05T14:00','2026-01-05T15:00',
  i<10 ? 1 : -1,i<10?'SPY':'QQQ'));

describe('ticket history',()=>{
  it('reproduces entry labels from the saved fills before an entry, including open positions',()=>{
    const trades = [
      trade('long','2026-04-07T13:00','2026-04-07T13:20:01',30),
      {...trade('short','2026-04-07T13:05','2026-04-07T13:20:55',-40),side:'short' as const},
      trade('open','2026-04-07T13:11',null,500,'QQQ'),
    ];
    const review = entryReview(tradeEntries(trades),trades);
    expect(review.all).toMatchObject({count:2,wins:1,median:-5});
    const sameMinute = review.preview(Date.parse('2026-04-07T13:20:59Z'),'SPY');
    expect(sameMinute.rows).toContainEqual(expect.objectContaining({key:'previous',label:'Unknown'}));
    expect(sameMinute.rows.some(r=>r.key==='side')).toBe(false);
    expect(sameMinute.ticker?.count).toBe(2);
    const next = trade('next','2026-04-07T13:21','2026-04-07T13:30',90);
    const preview = review.preview(Date.parse(next.openedAt),'SPY','long');
    const recorded = tradeEntries([...trades,next]).at(-1)!;
    expect(preview.rows).toHaveLength(8);
    for (const row of preview.rows) {
      expect(row.label).toBe(recorded.traits[row.key]);
      expect(row.skill).toBeNull();
    }
    expect(preview.ticker).toMatchObject({count:1,wins:1,median:30});
    expect(review.preview(Date.parse(next.openedAt),'SPY','short').ticker).toMatchObject({count:1,wins:0,median:-40});
    const tomorrow = review.preview(Date.parse('2026-04-08T04:00Z'),'QQQ','short');
    expect(tomorrow.ticker).toBeUndefined();
    expect(tomorrow.rows.map(r=>r.label)).toEqual(['20:00–04:00','Other times','Loss','First','First in ticker','QQQ','Short','Wednesday']);
  });

  it('keeps the property score separate from the record for a particular ticker',()=>{
    const trades = [...initial, ...Array.from({length:10},(_,i)=>trade('later'+i,
      '2026-01-0'+(6+i%2)+'T14:00','2026-01-0'+(6+i%2)+'T15:00',1))];
    const review = entryReview(tradeEntries(trades),trades);
    const now = Date.parse('2026-01-08T15:00Z');
    expect(review.tested).toBe(10);
    const qqq = review.preview(now,'QQQ');
    expect(qqq.rows[0]).toMatchObject({key:'symbol',skill:expect.any(Number),stats:{count:10,wins:0}});
    expect(qqq.rows[0].skill).toBeGreaterThan(0);
    expect(review.preview(now,'NEW').rows[0]).toMatchObject({key:'symbol',label:'NEW',stats:undefined});
  });
});

describe('win probability check',()=>{
  it('only learns from trades fully closed before the entry date, excluding overlapping and same-day exits',()=>{
    const entries = tradeEntries([...initial,
      trade('long-held','2026-01-05T13:00','2026-01-08T15:00',-20),
      trade('first','2026-01-06T14:00','2026-01-06T14:30',2),
      trade('second','2026-01-06T15:00','2026-01-06T16:00',-1,'QQQ'),
    ]);
    const result = predictionCheck(entries);
    expect([result.tested,result.dates]).toEqual([2,1]);
    // 10 wins out of 10 plus 10 observations at 50% predicts 75%. Squared error falls from .25 to .0625.
    expect(result.scores.find(s=>s.key==='symbol')).toMatchObject({skill:75,early:null,late:75});
    expect(result.scores.find(s=>s.key==='side')?.skill).toBe(0);
    expect(result.scores.map(s=>s.key)).not.toContain('duration');
    expect(result.scores).toHaveLength(8);
  });

  it('scores chronologically by date and shows worse predictions too',()=>{
    const result = predictionCheck(tradeEntries([...initial,
      trade('early','2026-01-06T14:00','2026-01-06T15:00',-1),
      trade('late','2026-01-07T14:00','2026-01-07T15:00',1,'NEW'),
    ]));
    expect(result.scores.find(s=>s.key==='symbol')).toMatchObject({early:-125,late:0});
  });

  it('does not imply skill from too little history or zero baseline error',()=>{
    const records = Array.from({length:102},(_,i)=>trade(String(i),'2026-01-05T14:00','2026-01-05T15:00',1));
    records.push(trade('end','2026-01-06T14:00','2026-01-06T15:00',1));
    const entries = tradeEntries(records);
    expect(predictionCheck(entries.slice(0,102)).tested).toBe(0);
    expect(predictionCheck(entries).scores.every(s=>s.skill===null)).toBe(true);
    expect(selectEntries(entries,'recent','')).toHaveLength(100);
    expect(selectEntries(entries,'recent','').at(-1)?.trade.id).toBe('end');
  });
});
