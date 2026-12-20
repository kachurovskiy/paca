import { reference } from '../core/reference';
import type { Bar, Timeframe } from '../core/types';

// Public observations are fetched directly. Never pass the broker client or account details here.
async function json(url: string, signal: AbortSignal) {
  const response = await fetch(url, {credentials:'omit', referrerPolicy:'no-referrer', redirect:'error',
    signal:AbortSignal.any([signal, AbortSignal.timeout(30_000)])});
  if (!response.ok) throw new Error('Public data unavailable (HTTP ' + response.status + ').');
  return response.json();
}

function points(rows: Iterable<[string, number]>): Bar[] {
  const dates = new Map<string, number>();
  for (const [date, value] of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(value) || value <= 0) continue;
    const time = Date.parse(date);
    if (!Number.isFinite(time) || new Date(time).toISOString().slice(0,10) !== date) continue;
    dates.set(date, value);
  }
  if (!dates.size) throw new Error('The provider returned no observations.');
  // A single published value is a line point. Keep the existing candle cache and indicator interface.
  return [...dates.keys()].sort().map(date => {
    const c = dates.get(date)!;
    return {t:date+'T00:00:00.000Z',o:c,h:c,l:c,c,v:0};
  });
}

type Rates = Record<string, number>;
// ICE's basket weights, expressed as foreign currency per USD. Use only a complete same-day fixing.
export function dollarIndex(r: Rates) {
  return 50.14348112 * r.EUR**.576 * r.JPY**.136 * r.GBP**.119 * r.CAD**.091 * r.SEK**.042 * r.CHF**.036;
}

async function rates(signal: AbortSignal) {
  const rows = await json('https://api.frankfurter.dev/v2/rates?from=1999-01-01&providers=ECB&base=USD&quotes=EUR,GBP,SEK,CHF,CAD,JPY', signal);
  const days = new Map<string,Rates>();
  for (const row of rows) {
    if (row?.base !== 'USD' || !['EUR','GBP','JPY','SEK','CHF','CAD'].includes(row.quote) ||
        !Number.isFinite(row.rate) || row.rate <= 0) continue;
    const day = days.get(row.date) ?? {};
    day[row.quote] = row.rate;
    days.set(row.date, day);
  }
  return days;
}

async function cpi(year: number, signal: AbortSignal) {
  const values: [string,number][] = [];
  // The keyless BLS API accepts up to ten years per request.
  for (const end of [year, year-10, year-20]) {
    const data = await json('https://api.bls.gov/publicAPI/v2/timeseries/data/CUSR0000SA0?startyear='+(end-9)+'&endyear='+end, signal);
    const series = data?.Results?.series?.[0];
    if (data?.status !== 'REQUEST_SUCCEEDED' || series?.seriesID !== 'CUSR0000SA0') throw new Error('BLS CPI unavailable.');
    for (const {year,period,value} of series.data) {
      if (/^M(0[1-9]|1[0-2])$/.test(period)) values.push([year+'-'+period.slice(1)+'-01', Number(value)]);
    }
  }
  return points(values);
}

export function parseM2(csv: string): Bar[] {
  const [header,...lines] = csv.trim().split(/\r?\n/);
  const error = new Error('Choose a FRED M2SL CSV with dates and monthly values.');
  if (!/^(observation_date|DATE),M2SL$/.test(header)) throw error;
  const rows: [string,number][] = [];
  for (const line of lines) {
    if (!/^\d{4}-\d{2}-01,\d+(\.\d+)?$/.test(line)) throw error;
    const [date, value] = line.split(',');
    rows.push([date,Number(value)]);
  }
  const bars = points(rows);
  if (bars.length !== rows.length || bars.length < 2) throw error;
  return bars;
}

export class ReferenceData {
  private fx?: Promise<Map<string,Rates>>;
  private fxCheckedAt = 0;
  private lifetime = new AbortController();
  clearFX() {
    this.lifetime.abort();
    this.lifetime = new AbortController();
    this.fx = undefined;
  }
  async load(symbol: string, now: number, signal: AbortSignal): Promise<Bar[]> {
    const ref = reference(symbol);
    if (ref?.source === 'ECB') {
      // The four charts can open concurrently. The shared request belongs to the session.
      if (!this.fx || now < this.fxCheckedAt || now-this.fxCheckedAt >= 3600_000) {
        this.fx = rates(this.lifetime.signal);
        this.fxCheckedAt = now;
      }
      const current = this.fx;
      try {
        const days = await current;
        const values: [string,number][] = [];
        for (const [date,r] of days) values.push([date, symbol === 'DXY' ? dollarIndex(r)
          : symbol === 'USD/JPY' ? r.JPY : 1/r[symbol.slice(0,3)]]);
        return points(values);
      } catch (error) {
        if (this.fx === current) this.fx = undefined;
        throw error;
      }
    }
    if (ref?.source === 'OFR') {
      const rows = await json('https://data.financialresearch.gov/v1/series/timeseries?mnemonic='+ref.series, signal);
      return points(rows);
    }
    if (symbol === 'CPI') return cpi(new Date(now).getUTCFullYear(), signal);
    if (symbol === 'M2') {
      const result = await json('https://api.db.nomics.world/v22/series/FED/H6_H6_M2/M2.M?observations=1&metadata=0', signal);
      const series = result?.series?.docs?.[0];
      if (series?.series_code !== 'M2.M' || !Array.isArray(series.period) || series.period.length !== series.value?.length)
        throw new Error('Invalid M2 series.');
      return points(series.period.map((period:string,i:number) => [period.slice(0,7)+'-01',series.value[i]]));
    }
    throw new Error('Unknown reference symbol.');
  }
}

// Each weekly or monthly point is the last available observation of the period.
export function resample(bars: Bar[], timeframe: Timeframe): Bar[] {
  if (timeframe !== '1Month' && timeframe !== '1Week') return bars;
  const groups = new Map<string | number, Bar>();
  for (const bar of bars) {
    const period = timeframe === '1Month' ? bar.t.slice(0,7) : Math.floor((Date.parse(bar.t)/86400000 + 3)/7);
    groups.set(period, bar);
  }
  return [...groups.values()];
}
