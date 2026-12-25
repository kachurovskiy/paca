import { afterEach, expect, it, vi } from 'vitest';
import { chartFeed, chartOnly, chartSymbol, isCryptoPair, validChartSymbol } from '../core/chart-symbol';
import { availableInterval, references } from '../core/reference';
import { ChartHistory } from './chart-history';
import { dollarIndex, parseM2, ReferenceData, resample } from './reference-data';
import { matchPeriods } from '../charting/data';
import { candles } from '../core/candles';

const now = Date.parse('2026-01-05T00:00:00Z');
const ok = (body:unknown) => new Response(JSON.stringify(body));
const signal = new AbortController().signal;
afterEach(()=>vi.unstubAllGlobals());

it('routes chart-only symbols and keeps forex separate from dollar-quoted crypto',()=>{
  for(const name of Object.keys(references)) {
    const symbol = chartSymbol(name.toLowerCase().replace('/',''));
    expect(symbol).toBe(name);
    expect(isCryptoPair(symbol)).toBe(false);
    expect(validChartSymbol(symbol)).toBe(true);
    expect(chartOnly(symbol)).toBe(true);
    expect(['index','reference']).toContain(chartFeed(symbol,'boats'));
  }
  expect(chartSymbol('us2y')).toBe('US02Y');
  expect(isCryptoPair(chartSymbol('ETHUSD'))).toBe(true);
  expect(availableInterval('SPY','DXY','1Min')).toBe('1Day');
  expect(availableInterval('CPI','DXY','1Week')).toBe('1Month');
  expect(availableInterval('NDX','','1Hour')).toBe('1Hour');
});

it('derives DXY only on complete fixing dates and shares the public request without Alpaca credentials',async()=>{
  const values = {EUR:.5,GBP:.25,JPY:128,CHF:1,CAD:2,SEK:8};
  expect(dollarIndex(values)).toBeCloseTo(50.14348112*2**(-.576-.119*2+.136*7+.091+.042*3),9);
  const rows = Object.entries(values).map(([quote,rate])=>({date:'2020-02-03',base:'USD',quote,rate}));
  const request = vi.fn(async (_url:string,_options:RequestInit)=>ok([...rows,...rows.slice(1).map(r=>({...r,date:'2020-02-04'}))]));
  vi.stubGlobal('fetch',request);
  const source = new ReferenceData();
  const [dxy,eur,gbp,jpy] = await Promise.all(['DXY','EUR/USD','GBP/USD','USD/JPY'].map(s=>source.load(s,now,signal)));
  expect(dxy).toHaveLength(1);
  expect(dxy[0].c).toBeCloseTo(dollarIndex(values));
  expect(eur[0].c).toBe(2);
  expect(gbp[0].c).toBe(4);
  expect(jpy[1].c).toBe(128);
  await source.load('DXY',now+120_000,signal);
  expect(request).toHaveBeenCalledOnce();
  const [url,options] = request.mock.calls[0];
  expect(new URL(url).searchParams.get('providers')).toBe('ECB');
  expect(options.credentials).toBe('omit');
  expect(options.headers).toBeUndefined();
});

it('keeps reference caches through stock session changes and refreshes revisions after an hour',async()=>{
  let clock = now;
  const fetcher = vi.fn(async()=>ok([['2026-01-02',3],['2026-01-01',2],['2025-12-31',null],['2025-12-30',1]]));
  vi.stubGlobal('fetch',fetcher);
  const read = vi.fn();
  const charts = new ChartHistory(read,()=>clock);
  const bars = await charts.getBars('US10Y','1Day');
  expect(bars.map(b=>b.c)).toEqual([1,2,3]);
  expect(resample(bars,'1Month').map(b=>b.c)).toEqual([1,3]);
  charts.clear(true);
  await charts.getBars('US10Y','1Day',{feed:'boats'});
  expect(fetcher).toHaveBeenCalledOnce();
  const compared = candles(bars), primary = compared.map(b=>({...b,time:b.time+18000}));
  expect(matchPeriods(primary,compared,'1Day').map(c=>c.time)).toEqual(primary.map(c=>c.time));
  clock += 3600_001;
  fetcher.mockImplementationOnce(async()=>ok([['2026-01-02',4],['2025-12-30',5]]));
  expect((await charts.getBars('US10Y','1Day')).map(b=>b.c)).toEqual([5,4]);
  expect(read).not.toHaveBeenCalled();
  await charts.clearSymbol('US10Y');
  await charts.getBars('US10Y','1Day');
  expect(fetcher).toHaveBeenCalledTimes(3);
});

it('normalizes monthly CPI releases and ignores annual-average rows',async()=>{
  const fetcher = vi.fn(async(url:string)=>{
    const year = new URL(url).searchParams.get('endyear');
    return ok({status:'REQUEST_SUCCEEDED',Results:{series:[{seriesID:'CUSR0000SA0',data:[
      {year,period:'M02',value:'42.123'},{year,period:'M13',value:'999'}
    ]}]}});
  });
  vi.stubGlobal('fetch',fetcher);
  const bars = await new ReferenceData().load('CPI',now,signal);
  expect(bars.map(b=>b.t.slice(0,10))).toEqual(['2006-02-01','2016-02-01','2026-02-01']);
});

it('validates M2 imports and keeps the local series when a remote release is older',async()=>{
  expect(()=>parseM2('DATE,OTHER\n2026-01-01,2')).toThrow('M2SL');
  expect(()=>parseM2('DATE,M2SL\n2026-13-01,2\n2026-02-01,5')).toThrow();
  let clock = now;
  const charts = new ChartHistory(vi.fn(),()=>clock);
  const fetcher = vi.fn(async()=>ok({series:{docs:[{series_code:'M2.M',period:['2020-01','2020-02'],value:[1,2]}]}}));
  vi.stubGlobal('fetch',fetcher);
  expect((await charts.getBars('M2','1Month')).map(b=>b.c)).toEqual([1,2]);
  const imported = await charts.importM2('observation_date,M2SL\r\n2020-02-01,4\r\n2020-03-01,5\r\n');
  expect(await charts.getBars('M2','1Month')).toEqual(imported);
  clock += 12*3600_000+1;
  const show = vi.fn();
  await expect(charts.getBars('M2','1Month',{onCached:show})).rejects.toThrow('M2 update');
  expect(show).toHaveBeenCalledWith(imported);
});
