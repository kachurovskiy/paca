import type { TradeActivity } from '../core/types';
import { compareTimes, isTimestamp } from '../core/time';
import { tradingDate } from '../core/exchange-session';

export type TaxApproach = 'us' | 'germany';
export type Instrument = 'stock' | 'exclude';
export interface TaxLot {
  id: string; symbol: string; openedAt: string; closedAt: string;
  entryId: string; exitId: string; direction: 'long' | 'short';
  qty: number; costUsd: number; proceedsUsd: number;
}
export interface TaxLedger { lots: TaxLot[]; unsupported: TradeActivity[]; unmatchedSales: { fill: TradeActivity; qty: number }[]; invalid: number }
const quantity = (value: number) => Number(value.toFixed(9));
const optionSymbol = /^[A-Z][A-Z0-9.]* *\d{6}[CP]\d{8}$/i;
const calendars = {
  us: new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }),
  germany: new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }),
};
export function taxDate(time: string, approach: TaxApproach): string {
  if (approach === 'us') return tradingDate(Date.parse(time));
  const parts = Object.fromEntries(calendars[approach].formatToParts(new Date(time)).map(part => [part.type, part.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
/** More than one calendar year; a leap-day acquisition's anniversary is February 28. */
export function longTerm(opened: string, closed: string): boolean {
  const [year, month, day] = opened.split('-').map(Number);
  const anniversary = `${year + 1}-${String(month).padStart(2, '0')}-${String(Math.min(day, new Date(Date.UTC(year + 1, month, 0)).getUTCDate())).padStart(2, '0')}`;
  return closed > anniversary;
}
/** Preserve each acquisition fill's basis and date, including partial sales and reversals. */
export function taxLedger(activities: readonly TradeActivity[]): TaxLedger {
  const result: TaxLedger = { lots: [], unsupported: [], unmatchedSales: [], invalid: 0 };
  const seen = new Map<string, TradeActivity>(), fills: TradeActivity[] = [];
  for (const fill of activities) {
    const prior = seen.get(fill.id);
    if (prior) {
      if (prior.symbol !== fill.symbol || prior.side !== fill.side || prior.qty !== fill.qty || prior.price !== fill.price || prior.transactionTime !== fill.transactionTime) result.invalid++;
      continue;
    }
    seen.set(fill.id, fill);
    if (!fill.id || !fill.symbol || !isTimestamp(fill.transactionTime) || !['buy', 'sell'].includes(fill.side)
      || !Number.isFinite(fill.qty) || quantity(fill.qty) <= 0 || !Number.isFinite(fill.price) || fill.price <= 0 || !Number.isFinite(fill.qty * fill.price)) {
      result.invalid++; continue;
    }
    if (optionSymbol.test(fill.symbol) || !/^[A-Z][A-Z0-9.-]*$/.test(fill.symbol)) result.unsupported.push(fill);
    else fills.push(fill);
  }
  fills.sort((a, b) => compareTimes(a.transactionTime, b.transactionTime) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const inventories = new Map<string, { first: number; entries: { fill: TradeActivity; qty: number }[] }>();
  for (const fill of fills) {
    let inventory = inventories.get(fill.symbol);
    if (!inventory) { inventory = { first: 0, entries: [] }; inventories.set(fill.symbol, inventory); }
    let remaining = quantity(fill.qty);
    while (remaining > 0 && inventory.first < inventory.entries.length) {
      const entry = inventory.entries[inventory.first];
      if (entry.fill.side === fill.side) break;
      const qty = Math.min(remaining, entry.qty), long = entry.fill.side === 'buy';
      result.lots.push({ id: JSON.stringify([entry.fill.id, fill.id]), symbol: fill.symbol,
        openedAt: entry.fill.transactionTime, closedAt: fill.transactionTime, entryId: entry.fill.id, exitId: fill.id,
        direction: long ? 'long' : 'short', qty, costUsd: qty * (long ? entry.fill.price : fill.price),
        proceedsUsd: qty * (long ? fill.price : entry.fill.price) });
      entry.qty = quantity(entry.qty - qty); remaining = quantity(remaining - qty);
      if (!entry.qty) inventory.first++;
    }
    if (remaining > 0) {
      inventory.entries.push({ fill, qty: remaining });
      if (fill.side === 'sell') result.unmatchedSales.push({ fill, qty: remaining });
    }
  }
  return result;
}
export interface FxRate { rate: number; date: string; source: 'ECB' | 'manual' }
export type FxRates = Record<string, FxRate>;
export interface TaxRow extends TaxLot {
  acquired: string; disposed: string; term: 'short' | 'long';
  status: string; cost: number | null; proceeds: number | null; gain: number | null;
  entryFx?: FxRate; exitFx?: FxRate;
}
export function taxRows(ledger: TaxLedger, year: number, approach: TaxApproach,
  instruments: Record<string, Instrument>, rates: FxRates): TaxRow[] {
  return ledger.lots.filter(lot => Number(taxDate(lot.closedAt, approach).slice(0, 4)) === year).map(lot => {
    const acquired = taxDate(lot.openedAt, approach), disposed = taxDate(lot.closedAt, approach);
    let status = lot.direction === 'short' ? 'Short sale — review separately'
      : instruments[lot.symbol] === 'exclude' ? 'Excluded instrument'
      : instruments[lot.symbol] !== 'stock' ? 'Classify instrument'
      : approach === 'germany' && acquired < '2009-01-01' ? 'Pre-2009 acquisition — review separately' : 'Included';
    const entryFx = approach === 'germany' ? rates[acquired] : undefined, exitFx = approach === 'germany' ? rates[disposed] : undefined;
    const validRate = (rate?: FxRate) => !!rate && Number.isFinite(rate.rate) && rate.rate > 0;
    if (status === 'Included' && approach === 'germany' && (!validRate(entryFx) || !validRate(exitFx))) status = 'Missing EUR rate';
    const cost = status === 'Included' ? lot.costUsd * (entryFx?.rate ?? 1) : null;
    const proceeds = status === 'Included' ? lot.proceedsUsd * (exitFx?.rate ?? 1) : null;
    return { ...lot, acquired, disposed, term: longTerm(acquired, disposed) ? 'long' : 'short', status,
      cost, proceeds, gain: cost === null || proceeds === null ? null : proceeds - cost, entryFx, exitFx };
  });
}
