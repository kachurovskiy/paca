import type { FxRates } from './ledger';

export const validDate = (date: string) => /^\d{4}-\d{2}-\d{2}$/.test(date)
  && Number.isFinite(Date.parse(date)) && new Date(date).toISOString().slice(0, 10) === date;

export const missingRateDates = (dates: readonly string[], rates: FxRates): string[] =>
  dates.filter(date => !rates[date] || !Number.isFinite(rates[date].rate) || rates[date].rate <= 0);

/** Use only the requested day's fixing or a recent preceding business-day fixing. */
export function dailyRates(value: unknown, dates: readonly string[]): FxRates {
  if (!Array.isArray(value)) throw new Error('The exchange-rate provider returned an invalid response.');
  const observations = new Map<string, number>();
  for (const row of value) {
    if (!row || row.base !== 'USD' || row.quote !== 'EUR' || typeof row.date !== 'string'
      || !validDate(row.date) || !Number.isFinite(row.rate) || row.rate <= 0) continue;
    if (observations.has(row.date) && observations.get(row.date) !== row.rate) throw new Error('Conflicting exchange rates. Enter a verified rate manually.');
    observations.set(row.date, row.rate);
  }
  const available = [...observations.keys()].sort(), result: FxRates = {};
  let index = 0;
  for (const date of [...new Set(dates)].sort()) {
    if (!validDate(date)) continue;
    while (index < available.length && available[index] <= date) index++;
    const observed = available[index - 1];
    if (observed && Date.parse(date) - Date.parse(observed) <= 7 * 86400000) {
      result[date] = { rate: observations.get(observed)!, date: observed, source: 'ECB' };
    }
  }
  return result;
}

export async function fetchTaxRates(dates: readonly string[], signal: AbortSignal): Promise<FxRates> {
  const sorted = [...new Set(dates.filter(validDate))].sort();
  if (!sorted.length) return {};
  const from = new Date(Date.parse(sorted[0]) - 7 * 86400000).toISOString().slice(0, 10);
  // Public reference data only: no symbols, quantities, credentials or account IDs.
  const url = `https://api.frankfurter.dev/v2/providers/ecb/rates?base=USD&quotes=EUR&from=${from}&to=${sorted.at(-1)}`;
  const response = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(30000)]) });
  if (!response.ok) throw new Error(`Exchange rates unavailable (HTTP ${response.status}). Retry or enter rates manually.`);
  const rates = dailyRates(await response.json(), sorted);
  if (!Object.keys(rates).length) throw new Error('No matching ECB rates returned. Enter rates manually or retry later.');
  return rates;
}
