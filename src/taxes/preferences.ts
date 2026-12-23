import type { Vault } from '../core/vault';
import { defaultInputs, type TaxInputs } from './calculation';
import { validDate } from './fx';
import type { FxRates, Instrument, TaxApproach } from './ledger';
import { isInstrument } from './instrument';

export const TAX_YEARS = [2026, 2025, 2024, 2023];
export interface TaxYearSettings { inputs: TaxInputs; rates: FxRates }
export interface TaxSettings {
  classificationVersion: 2;
  approach: TaxApproach; year: number; instruments: Record<string, Instrument>; years: Record<string, TaxYearSettings>;
}
export const taxSettingsKey = (environment: string, accountId: string) => JSON.stringify(['taxes-v1', environment, accountId]);
export const yearSettings = (settings: TaxSettings): TaxYearSettings => settings.years[settings.year] ?? { inputs: defaultInputs(), rates: {} };
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function readTaxSettings(vault: Pick<Vault, 'get'>, key: string, currentYear: number): TaxSettings {
  const result: TaxSettings = { classificationVersion: 2, approach: 'us', year: TAX_YEARS.includes(currentYear) ? currentYear : TAX_YEARS[0], instruments: {}, years: {} };
  const all = vault.get('taxes'), saved = object(all) ? all[key] : undefined;
  if (!object(saved)) return result;
  if (saved.approach === 'us' || saved.approach === 'germany') result.approach = saved.approach;
  if (typeof saved.year === 'number' && TAX_YEARS.includes(saved.year)) result.year = saved.year;
  // The old stock/exclude choices described a stock-only calculator. Reclassify
  // those once so funds and other securities join the broader estimate.
  if (saved.classificationVersion === 2 && object(saved.instruments)) result.instruments = Object.fromEntries(Object.entries(saved.instruments)
    .filter(([symbol, type]) => /^[A-Z][A-Z0-9.-]*$/.test(symbol) && isInstrument(type))) as Record<string, Instrument>;
  if (object(saved.years)) for (const year of TAX_YEARS) {
    const value = saved.years[year];
    if (!object(value)) continue;
    const inputs = defaultInputs();
    if (object(value.inputs)) for (const key of Object.keys(inputs) as (keyof TaxInputs)[]) {
      const input = value.inputs[key];
      if (key === 'separate' || key === 'joint') { if (typeof input === 'boolean') inputs[key] = input; }
      else if (key === 'church') { if (input === '0' || input === '8' || input === '9') inputs[key] = input; }
      else if (typeof input === 'string' && input.length <= 40) inputs[key] = input;
    }
    const rates: FxRates = {};
    if (object(value.rates)) for (const [date, rate] of Object.entries(value.rates)) {
      if (validDate(date) && object(rate) && typeof rate.rate === 'number' && Number.isFinite(rate.rate) && rate.rate > 0
        && typeof rate.date === 'string' && validDate(rate.date) && rate.date <= date
        && Date.parse(date) - Date.parse(rate.date) <= 7 * 86400000 && (rate.source === 'ECB' || rate.source === 'manual')) {
        rates[date] = { rate: rate.rate, date: rate.date, source: rate.source };
      }
    }
    result.years[year] = { inputs, rates };
  }
  return result;
}

type PreferenceVault = Pick<Vault, 'get' | 'set'>;
const pendingSaves = new WeakMap<PreferenceVault, Promise<void>>();
/** Merge after the preceding save completes so switching accounts cannot lose another scope. */
export function saveTaxSettings(vault: PreferenceVault, key: string, settings: TaxSettings): Promise<void> {
  return saveTaxRecord(vault, key, settings);
}
/** All tax preference records share one encrypted group and one merge queue. */
export function saveTaxRecord(vault: PreferenceVault, key: string, value: unknown): Promise<void> {
  const task = (pendingSaves.get(vault) ?? Promise.resolve()).catch(() => {}).then(async () => {
    const previous = vault.get('taxes');
    await vault.set('taxes', { ...(object(previous) ? previous : {}), [key]: value });
  });
  pendingSaves.set(vault, task);
  return task;
}
