import { describe, expect, it } from 'vitest';
import { INDICATORS, PALETTE, plotColor, defaultParams, sma, ema, rsi, bb, macd, vwap, heikinAshi, highest, lowest } from './indicators';
import type { Candle } from './types';

const bars:Candle[]=Array.from({length:600},(_,i)=>{const open=100+i*.03+Math.sin(i*.19)*2,close=open+Math.sin(i*.8)*.8;
  return{time:1700000000+i*300,open,high:Math.max(open,close)+.5,low:Math.min(open,close)-.5,close,volume:i%97===0?0:1000+i*7};});
describe('Wickline TypeScript indicator port',()=>{
  it('keeps all 100 built-in studies',()=>expect(Object.keys(INDICATORS)).toHaveLength(100));
  for(const [key,def] of Object.entries(INDICATORS))it(`${key}: every plot aligns with candles, including short histories`,()=>{
    for(const input of [[],bars.slice(0,1),bars.slice(0,10),bars,bars.map(b=>({...b,open:100,high:100,low:100,close:100,volume:0}))]){
      const values=def.calc(input,defaultParams(key),{tfSec:300});
      for(const plot of def.plots){expect(values[plot.key],plot.key).toHaveLength(input.length);expect(values[plot.key].every(n=>typeof n==='number')).toBe(true);}
    }
  });
  it('uses the study palette until a plot has a saved custom color',()=>{
    const instance={id:'a',type:'sma',params:defaultParams('sma')};
    const plot=INDICATORS.sma.plots[0];
    expect(plotColor(plot,instance,PALETTE.length+1)).toBe(PALETTE[1]);
    expect(plotColor({...plot,color:'#123456'},instance,1)).toBe('#123456');
    expect(plotColor(plot,{...instance,colors:{[plot.key]:'#abcdef'}},1)).toBe('#abcdef');
  });
  it('matches independent SMA, EMA, RSI and Bollinger values',()=>{
    expect(sma([1,2,3,4,5],3)).toEqual([NaN,NaN,2,3,4]);
    expect(ema([1,2,3,4,5],3)).toEqual([NaN,NaN,2,3,4]);
    expect(rsi(Array.from({length:30},(_,i)=>i+1),14).at(-1)).toBe(100);
    const band=bb([1,2,3,4,5],5,2);expect(band.basis[4]).toBe(3);expect(band.upper[4]).toBeCloseTo(3+2*Math.sqrt(2));
    const m=macd(Array(80).fill(100));expect(m.macd.at(-1)).toBe(0);expect(m.hist.at(-1)).toBe(0);
  });
  it('uses volume for VWAP and actual OHLC for Heikin Ashi',()=>{
    const data=[{time:86400,open:10,high:12,low:8,close:10,volume:100},{time:86700,open:10,high:16,low:8,close:12,volume:300}];
    expect(vwap(data)).toEqual([10,11.5]);
    expect(heikinAshi(data)[1]).toMatchObject({open:10,close:11.5,high:16,low:8,volume:300});
  });
  it('retains gaps and correct rolling extrema',()=>{
    expect(highest([1,5,3,2],2)).toEqual([NaN,5,5,3]);expect(lowest([1,5,3,2],2)).toEqual([NaN,1,3,2]);
    expect(sma([1,2,NaN,4,5,6],3)).toEqual([NaN,NaN,NaN,NaN,NaN,5]);
  });
});
