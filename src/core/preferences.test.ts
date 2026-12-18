import { expect, it } from 'vitest';
import { watchlist } from './preferences';
import type { Vault } from './vault';

it('restores a large watchlist without truncating saved tickers',()=>{
  const symbols=Array.from({length:450},(_,i)=>`S${i}`);
  const vault={get:()=>[...symbols,symbols[0]]} as unknown as Vault;
  expect(watchlist(vault)).toEqual(symbols);
});
