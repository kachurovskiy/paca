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
