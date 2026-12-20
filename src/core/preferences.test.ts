import { expect, it } from 'vitest';
import { watchlist } from './preferences';
import type { Vault } from './vault';

it('merges old Bitcoin aliases without changing the ETF ticker',()=>{
  const vault={get:()=>['BTC','BTCUSD','SPY','BTC/USD']} as unknown as Vault;
  expect(watchlist(vault)).toEqual(['BTC','BTC/USD','SPY']);
});

it('restores a large watchlist without truncating saved tickers',()=>{
  const symbols=Array.from({length:450},(_,i)=>`S${i}`);
  const vault={get:()=>[...symbols,symbols[0]]} as unknown as Vault;
  expect(watchlist(vault)).toEqual(symbols);
});
