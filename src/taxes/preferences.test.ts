import { expect, it } from 'vitest';
import { defaultInputs } from './calculation';
import { readTaxSettings, saveTaxSettings, taxSettingsKey, yearSettings } from './preferences';

it('separates account/environment scopes and keeps per-year values', () => {
  const key = taxSettingsKey('paper', 'one');
  const values = new Map<string, unknown>([[key, { approach: 'germany', year: 2025, instruments: { AAPL: 'stock' }, years: {
    2025: { inputs: { ...defaultInputs(), stockLoss: '500' }, rates: { '2025-01-04': { date: '2025-01-03', rate: .9, source: 'ECB' } } },
    2026: { inputs: { ...defaultInputs(), stockLoss: '25' }, rates: {} },
  } }]]);
  const vault = { get: () => Object.fromEntries(values) };
  const saved = readTaxSettings(vault, key, 2026);
  expect(yearSettings(saved).inputs.stockLoss).toBe('500');
  expect(yearSettings({ ...saved, year: 2026 }).inputs.stockLoss).toBe('25');
  expect(readTaxSettings(vault, taxSettingsKey('live', 'one'), 2026).instruments).toEqual({});
  expect(readTaxSettings(vault, taxSettingsKey('paper', 'two'), 2026).approach).toBe('us');
});
it('validates stored shape and rates, while preserving invalid numeric drafts for visible correction', () => {
  const saved = readTaxSettings({ get: () => ({ key: { classificationVersion: 2, year: 2099, approach: 'unknown', instruments: { AAPL: 'stock', SPY: 'fund', BAD: 'invalid' }, years: {
    2026: { inputs: { shortRate: '', church: '20', joint: 'yes' }, rates: {
      '2026-01-01': { rate: .9, source: 'ECB', date: '2026-01-02' },
      '2026-01-02': { rate: -1, source: 'manual', date: '2026-01-02' },
      '2026-01-03': { rate: .8, source: 'manual', date: '2026-01-03' },
      '2026-01-20': { rate: .8, source: 'ECB', date: '2026-01-03' },
    } },
  } } }) }, 'key', 2026);
  expect(saved).toMatchObject({ year: 2026, approach: 'us', instruments: { AAPL: 'stock', SPY: 'fund' } });
  expect(yearSettings(saved).inputs).toMatchObject({ shortRate: '', church: '0', joint: false });
  expect(Object.keys(yearSettings(saved).rates)).toEqual(['2026-01-03']);
});

it('resets the legacy stock-only choices once, retaining rates and inputs, while new explicit exclusions survive', async () => {
  const old = { approach: 'germany', year: 2026, instruments: { FUND: 'exclude', SHARE: 'stock' }, years: {
    2026: { inputs: { ...defaultInputs(), stockLoss: '345' }, rates: { '2026-01-03': { date: '2026-01-03', rate: .8, source: 'manual' } } },
  } };
  let saved: unknown = { key: old };
  const vault = { get: () => saved, set: async (_key: string, value: unknown) => { saved = value; } };
  const migrated = readTaxSettings(vault, 'key', 2026);
  expect(migrated.instruments).toEqual({}); expect(migrated.classificationVersion).toBe(2);
  expect(yearSettings(migrated).inputs.stockLoss).toBe('345'); expect(yearSettings(migrated).rates['2026-01-03'].rate).toBe(.8);
  await saveTaxSettings(vault, 'key', { ...migrated, instruments: { FUND: 'equity-fund', SHARE: 'exclude' } });
  expect(readTaxSettings(vault, 'key', 2026).instruments).toEqual({ FUND: 'equity-fund', SHARE: 'exclude' });
});

it('serializes scope merges and recovers after a failed storage write', async () => {
  let saved: unknown, fail = false;
  const vault = { get: () => saved, set: async (_key: string, value: unknown) => {
    await Promise.resolve(); if (fail) { fail = false; throw new Error('Storage unavailable'); } saved = value;
  } };
  const defaults = readTaxSettings(vault, 'one', 2026);
  await Promise.all([saveTaxSettings(vault, 'one', defaults), saveTaxSettings(vault, 'two', { ...defaults, approach: 'germany' })]);
  expect(saved).toMatchObject({ one: { approach: 'us' }, two: { approach: 'germany' } });
  fail = true;
  const first = saveTaxSettings(vault, 'one', { ...defaults, year: 2025 });
  const second = saveTaxSettings(vault, 'two', { ...defaults, year: 2024 });
  await expect(first).rejects.toThrow('Storage unavailable'); await second;
  expect(saved).toMatchObject({ one: { year: 2026 }, two: { year: 2024 } });
});
