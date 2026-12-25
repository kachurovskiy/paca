import type { Candle } from '../core/types';

/** Estimate volume at price from OHLCV. Allocate each bar uniformly across its high-low range. */
export function volumeProfile(bars: readonly Candle[], from:number, to:number, rows=24) {
  let low=Infinity,high=-Infinity;
  for(let i=from;i<=to;i++){
    low=Math.min(bars[i].low,low);high=Math.max(bars[i].high,high);
  }
  if(low===high){low-=.005;high+=.005;}
  const step=(high-low)/rows;
  const bins=Array.from({length:rows},(_,i)=>({low:low+i*step,high:low+(i+1)*step,up:0,down:0}));
  const index=(price:number)=>Math.max(0,Math.min(rows-1,Math.floor((price-low)/step)));
  for(let i=from;i<=to;i++){
    const bar=bars[i], side=bar.close>=bar.open?'up':'down';
    const end=index(bar.high), span=bar.high-bar.low;
    for(let j=index(bar.low);j<=end;j++){
      const bin=bins[j];
      const overlap=Math.max(0,Math.min(bar.high,bin.high)-Math.max(bar.low,bin.low));
      bin[side]+=span?bar.volume*overlap/span:bar.volume;
    }
  }
  return bins;
}
