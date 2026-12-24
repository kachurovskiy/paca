import type { TradeActivity } from '../core/types';
import { compareTimes, isTimestamp } from '../core/time';
import { tradingDate } from '../core/exchange-session';
import type { Instrument } from './instrument';
import type { NameChangeActivity } from '../core/name-change';
import { nameChangeEvidence, type NameChangeEvidence } from './name-changes';
export type { Instrument } from './instrument';

export type TaxApproach = 'us' | 'germany';
export interface TaxLot {
  id: string; symbol: string; openedAt: string; closedAt: string;
  entryId: string; exitId: string; direction: 'long' | 'short';
  entrySymbol?: string; exitSymbol?: string;
  qty: number; costUsd: number; proceedsUsd: number;
  buyFeeUsd?: number; sellFeeUsd?: number;
}
export interface TaxLedger { lots: TaxLot[]; unsupported: TradeActivity[]; unmatchedSales: { fill: TradeActivity; qty: number }[]; invalid: number; nameChanges: NameChangeEvidence[] }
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
export function taxLedger(activities: readonly TradeActivity[], feesByFill: Readonly<Record<string, number>> = {}, changes: readonly NameChangeActivity[] = []): TaxLedger {
  const fee = (id: string) => Object.hasOwn(feesByFill, id) ? feesByFill[id] : 0;
  const result: TaxLedger = { lots: [], unsupported: [], unmatchedSales: [], invalid: 0, nameChanges: nameChangeEvidence(changes) };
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
  const compareFills = (a: TradeActivity, b: TradeActivity) => compareTimes(a.transactionTime, b.transactionTime) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  fills.sort(compareFills);
  const inventories = new Map<string, { first: number; entries: { fill: TradeActivity; qty: number }[] }>();
  const tradedDates = new Set(changes.length ? fills.map(fill => JSON.stringify([taxDate(fill.transactionTime, 'us'), fill.symbol])) : []);
  const applyChange = (change: NameChangeEvidence) => {
    if (change.status !== 'Pending') return;
    const source = inventories.get(change.from), destination = inventories.get(change.to);
    const entries = source?.entries.slice(source.first) ?? [], existing = destination?.entries.slice(destination.first) ?? [];
    const side = change.qty > 0 ? 'buy' : 'sell';
    if (tradedDates.has(JSON.stringify([change.date, change.from]))) change.reason = 'Old-ticker fills on the change date make the event order ambiguous.';
    else if (!entries.length || entries.some(entry => entry.fill.side !== side)
      || quantity(entries.reduce((sum, entry) => sum + entry.qty, 0)) !== quantity(Math.abs(change.qty))) {
      change.reason = 'The name-change quantity does not match the open FIFO position; reconcile acquisition history.';
    } else if (existing.some(entry => entry.fill.side !== side)) change.reason = 'The new ticker already has an opposing position; reconcile the holdings.';
    if (change.reason) { change.status = 'Needs review'; return; }
    // Move the existing entries, preserving original fills, fees and acquisition
    // dates. Never rewrite historical symbols or alias future ticker reuse.
    inventories.delete(change.from);
    inventories.set(change.to, { first: 0, entries: [...existing, ...entries].sort((a, b) => compareFills(a.fill, b.fill)) });
    change.status = 'Applied';
  };
  let nextChange = 0;
  for (const fill of fills) {
    if (nextChange < result.nameChanges.length) {
      const date = taxDate(fill.transactionTime, 'us');
      while (nextChange < result.nameChanges.length && result.nameChanges[nextChange].date <= date) applyChange(result.nameChanges[nextChange++]);
    }
    let inventory = inventories.get(fill.symbol);
    if (!inventory) { inventory = { first: 0, entries: [] }; inventories.set(fill.symbol, inventory); }
    let remaining = quantity(fill.qty);
    while (remaining > 0 && inventory.first < inventory.entries.length) {
      const entry = inventory.entries[inventory.first];
      if (entry.fill.side === fill.side) break;
      const qty = Math.min(remaining, entry.qty), long = entry.fill.side === 'buy';
      result.lots.push({ id: JSON.stringify([entry.fill.id, fill.id]), symbol: fill.symbol,
        openedAt: entry.fill.transactionTime, closedAt: fill.transactionTime, entryId: entry.fill.id, exitId: fill.id,
        entrySymbol: entry.fill.symbol, exitSymbol: fill.symbol,
        direction: long ? 'long' : 'short', qty, costUsd: qty * (long ? entry.fill.price : fill.price),
        proceedsUsd: qty * (long ? fill.price : entry.fill.price),
        buyFeeUsd: qty * fee(long ? entry.fill.id : fill.id) / (long ? entry.fill.qty : fill.qty),
        sellFeeUsd: qty * fee(long ? fill.id : entry.fill.id) / (long ? fill.qty : entry.fill.qty) });
      entry.qty = quantity(entry.qty - qty); remaining = quantity(remaining - qty);
      if (!entry.qty) inventory.first++;
    }
    if (remaining > 0) {
      inventory.entries.push({ fill, qty: remaining });
      if (fill.side === 'sell') result.unmatchedSales.push({ fill, qty: remaining });
    }
  }
  while (nextChange < result.nameChanges.length) applyChange(result.nameChanges[nextChange++]);
  // Covered sell-first quantities are included as estimated short trades. Only
  // quantities with no later matching purchase remain unresolved/open.
  const covered = new Map<string, number>();
  for (const lot of result.lots) if (lot.direction === 'short') covered.set(lot.entryId, (covered.get(lot.entryId) ?? 0) + lot.qty);
  result.unmatchedSales = result.unmatchedSales.map(({ fill, qty }) => ({ fill, qty: quantity(qty - (covered.get(fill.id) ?? 0)) })).filter(row => row.qty > 0);
  return result;
}
export interface FxRate { rate: number; date: string; source: 'ECB' | 'manual' }
export type FxRates = Record<string, FxRate>;
export interface TaxRow extends TaxLot {
  acquired: string; disposed: string; realized: string; term: 'short' | 'long';
  instrument: Instrument; exemption: number; taxableGain: number | null; assumptions: string[];
  status: string; cost: number | null; proceeds: number | null; gain: number | null;
  entryFx?: FxRate; exitFx?: FxRate;
}
export function taxRows(ledger: TaxLedger, year: number, approach: TaxApproach,
  instruments: Record<string, Instrument>, rates: FxRates): TaxRow[] {
  return ledger.lots.filter(lot => Number(taxDate(lot.closedAt, approach).slice(0, 4)) === year).map(lot => {
    const short = lot.direction === 'short', realized = taxDate(lot.closedAt, approach);
    const acquired = taxDate(short ? lot.closedAt : lot.openedAt, approach), disposed = taxDate(short ? lot.openedAt : lot.closedAt, approach);
    const instrument = instruments[lot.symbol] ?? 'other';
    let status = instrument === 'exclude' ? 'Excluded manually' : 'Included';
    const exemption = approach === 'germany' && !short ? instrument === 'equity-fund' ? .3 : instrument === 'mixed-fund' ? .15 : 0 : 0;
    const assumptions: string[] = [];
    if (instrument === 'other') assumptions.push('General securities treatment assumed; special product rules are not modeled.');
    if (instrument === 'fund') assumptions.push('No fund partial exemption assumed.');
    if (exemption) assumptions.push(`${exemption * 100}% fund exemption selected; eligibility and prior advance-tax adjustments require reconciliation.`);
    if (short) assumptions.push('Sell-before-buy matched as a closed short; realized on the cover date, US short-term treatment assumed.');
    if (approach === 'germany' && acquired < '2009-01-01') assumptions.push('Pre-2009 acquisition: grandfathering and transitional basis rules are not modeled.');
    const entryFx = approach === 'germany' ? rates[acquired] : undefined, exitFx = approach === 'germany' ? rates[disposed] : undefined;
    const validRate = (rate?: FxRate) => !!rate && Number.isFinite(rate.rate) && rate.rate > 0;
    if (status === 'Included' && approach === 'germany' && (!validRate(entryFx) || !validRate(exitFx))) status = 'Missing EUR rate';
    const cost = status === 'Included' ? (lot.costUsd + (lot.buyFeeUsd ?? 0)) * (entryFx?.rate ?? 1) : null;
    const proceeds = status === 'Included' ? (lot.proceedsUsd - (lot.sellFeeUsd ?? 0)) * (exitFx?.rate ?? 1) : null;
    const gain = cost === null || proceeds === null ? null : proceeds - cost;
    return { ...lot, acquired, disposed, realized, instrument, exemption, assumptions,
      term: !short && longTerm(acquired, disposed) ? 'long' : 'short', status,
      cost, proceeds, gain, taxableGain: gain === null ? null : gain * (1 - exemption), entryFx, exitFx };
  });
}
