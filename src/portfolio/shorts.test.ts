import { expect, it } from 'vitest';
import { reconstructDirectionalTrades } from './trades';
import { aggregateTickerHistory } from './tickers';
import type { TradeActivity } from '../core/types';
const fill=(side:'buy'|'sell',qty:number,price:number,i:number):TradeActivity=>({id:`f${i}`,orderId:`o${i}`,symbol:'SPY',side,qty,price,type:'fill',transactionTime:new Date(Date.UTC(2026,8,17,14,i)).toISOString()});
it('attributes profitable long and short round trips and a remaining short correctly',()=>{
  const history=reconstructDirectionalTrades([fill('buy',10,100,1),fill('sell',10,105,2),fill('sell',10,110,3),fill('buy',5,100,4)]);
  expect(history.trades).toHaveLength(2);const short=history.trades.find(t=>t.side==='short')!;
  expect(short).toMatchObject({entryPrice:110,exitPrice:100,realizedPl:50,openQty:5});
  expect(aggregateTickerHistory(history.trades,()=>100)[0]).toMatchObject({realizedPl:100,unrealizedPl:50,totalPl:150});
});
it('splits a reversal fill without counting it twice',()=>{
  const history=reconstructDirectionalTrades([fill('sell',3,100,1),fill('buy',5,110,2),fill('sell',2,120,3)]);
  expect(history.trades).toHaveLength(2);expect(history.realizedExits.reduce((sum,e)=>sum+e.realizedPl,0)).toBe(-10);
  expect(history.trades.map(t=>t.qty).sort()).toEqual([2,3]);
});

it('nets consecutive reversals in FIFO order and keeps simultaneous entries in opposite directions separate', () => {
  const opening = fill('buy',3,100,1);
  const reverse = fill('sell',6,110,2);
  const cover = {...fill('buy',5,90,3), transactionTime:reverse.transactionTime};
  const closing = fill('sell',2,80,4);
  const result = reconstructDirectionalTrades([closing, reverse, cover, opening, reverse]);
  expect(result.trades.map(t => [t.side, t.qty, t.openQty, t.realizedPl])).toEqual([
    ['long',2,0,-20], ['long',3,0,30], ['short',3,0,60]
  ]);
  expect(result.realizedExits.map(e => [e.id,e.qty,e.realizedPl])).toEqual([
    ['f2',3,30], ['f4',2,-20], ['f3',3,60]
  ]);
  for (const exit of result.realizedExits) expect(result.trades.some(trade => trade.id === exit.tradeId)).toBe(true);
});
