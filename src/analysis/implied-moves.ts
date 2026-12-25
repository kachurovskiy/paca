import type { OptionSnapshot } from '../core/option-snapshot';
import { nextDate } from '../core/exchange-session';

export const IMPLIED_PERIODS = {
  '1D': {label:'Daily', days:1, color:'#147c8d'},
  '1W': {label:'Weekly', days:7, color:'#7251b5'},
  '1M': {label:'Monthly', days:30, color:'#ac650c'},
  '3M': {label:'Quarterly', days:90, color:'#b24475'},
} as const;
export type ImpliedPeriod = keyof typeof IMPLIED_PERIODS;
export const impliedPeriods = Object.keys(IMPLIED_PERIODS) as ImpliedPeriod[];
export interface ImpliedInputs { price: number; priceTime: number; fetchedAt: number; options: OptionSnapshot[] }
export interface ImpliedMove {
  period: ImpliedPeriod; iv: number; move: number; percent: number; low: number; high: number;
  expiration: string; strike: number; quoteTime: number;
}
const day = 86_400_000;
const nyDate = new Intl.DateTimeFormat('en-CA', {timeZone:'America/New_York', year:'numeric', month:'2-digit', day:'2-digit'});
export const optionsDate = (at: number) => nyDate.format(at);

/** A rolling one-sigma estimate, using the nearest available expiry at/after each horizon. */
export function impliedMoves(inputs: ImpliedInputs, periods: readonly ImpliedPeriod[]): ImpliedMove[] {
  const {price, priceTime, fetchedAt, options} = inputs;
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(fetchedAt) || !Number.isFinite(priceTime)
    || fetchedAt - priceTime > 7 * day || priceTime > fetchedAt + 60_000) return [];
  const pairs = new Map<string, {call?: OptionSnapshot; put?: OptionSnapshot}>();
  for (const option of options) {
    if (option.quoteTime > fetchedAt + 60_000 || fetchedAt - option.quoteTime > 7 * day
      || option.strike < price * .9 || option.strike > price * 1.1) continue;
    const key = `${option.expiration}/${option.strike}`, pair = pairs.get(key) ?? {};
    pair[option.type] = option; pairs.set(key, pair);
  }
  const result: ImpliedMove[] = [];
  for (const period of periods) {
    const {days} = IMPLIED_PERIODS[period], target = nextDate(optionsDate(fetchedAt), days);
    const candidates = [...pairs.values()].filter((p): p is {call:OptionSnapshot; put:OptionSnapshot} =>
      !!p.call && !!p.put && p.call.expiration >= target && p.call.expiration <= nextDate(target, 35));
    candidates.sort((a, b) => a.call.expiration.localeCompare(b.call.expiration)
      || Math.abs(a.call.strike - price) - Math.abs(b.call.strike - price) || a.call.strike - b.call.strike);
    const pair = candidates[0];
    if (!pair) continue;
    const iv = (pair.call.iv + pair.put.iv) / 2, fraction = iv * Math.sqrt(days / 365);
    const move = price * fraction, high = price + move;
    if (!Number.isFinite(high) || !Number.isFinite(fraction)) continue;
    result.push({period, iv, move, percent:100 * fraction, low:Math.max(0, price - move), high,
      expiration:pair.call.expiration, strike:pair.call.strike, quoteTime:Math.min(pair.call.quoteTime, pair.put.quoteTime)});
  }
  return result;
}
