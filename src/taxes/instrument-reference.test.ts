import { expect, it } from 'vitest';
import { classifyInstruments, resolveInstrument } from './classification';
import { instrumentReference, instrumentReferences, REFERENCE_YEAR } from './instrument-reference';
import type { AssetReference } from '../core/types';

const resolve = (symbol: string, name = '', extra: Partial<AssetReference> = {}, year = 2026) => {
  const automatic = classifyInstruments(name ? [{ symbol, name, assetClass: 'us_equity', status: 'active', attributes: [], ...extra }] : [], [symbol], 123)[symbol];
  return resolveInstrument(undefined, automatic, { symbol, year });
};

it('resolves delisted shares, fund trusts and real-estate shares with traceable sources', () => {
  expect(resolve('NINEQ')).toMatchObject({ treatment: 'stock', name: 'Nine Energy Service', source: 'curated reference' });
  expect(resolve('QQQ', 'Invesco QQQ Trust, Series 1')).toMatchObject({ treatment: 'fund', source: 'curated reference' });
  expect(resolve('ASG', 'LIBERTY ALL-STAR GROWTH FD').treatment).toBe('fund');
  expect(resolve('SRG', 'Seritage Growth Properties Class A common shares of beneficial interest, par value $0.01').treatment).toBe('stock');
  expect(resolve('SVC', 'Service Properties Trust Common Shares of Beneficial Interest').treatment).toBe('stock');
  expect(resolve('CHMI')).toMatchObject({ treatment: 'stock', name: 'Cherry Hill Mortgage Investment Corporation' });
  expect(resolve('SPY', 'State Street SPDR S&P 500 ETF Trust').reference).toMatchObject({ taxYear: 2026, reviewedOn: '2026-12-24' });
});

it('does not apply references outside the verified year or to a reused ticker with a different issuer', () => {
  expect(resolve('ACH')).toMatchObject({ name: 'Accendra Health', treatment: 'stock' });
  expect(resolve('ACH', '', {}, 2025).source).toBe('best-effort assumption');
  expect(resolve('ACH', '', {}, 2027).source).toBe('best-effort assumption');
  expect(resolve('ACH', 'Aluminum Corporation of China Limited').source).not.toBe('curated reference');
  expect(resolve('ACH', 'Accendra Healthcare Unrelated Fund').source).not.toBe('curated reference');
});

it('rejects conflicting catalog identities, product classes and partnership attributes', () => {
  for (const extra of [{ assetClass: 'crypto' }, { attributes: ['ptp_no_exception'] }, { attributes: ['ptp_with_exception'] }])
    expect(resolve('QQQ', 'Invesco QQQ Trust', extra).source).not.toBe('curated reference');
  const assets = ['Accendra Health Common Stock', 'Another Issuer Common Stock'].map(name => ({ symbol: 'ACH', name, assetClass: 'us_equity', attributes: [], status: 'active' }));
  const automatic = classifyInstruments(assets, ['ACH'], 123).ACH;
  expect(resolveInstrument(undefined, automatic, { symbol: 'ACH', year: 2026 }).source).not.toBe('curated reference');
});

it.each(['Preferred Shares', 'Warrant', 'Units', 'Rights', '6.5% Notes', 'Leveraged ETF', 'Funds', 'Exchange–Traded Product'])(
  'does not apply an issuer match to a related %s', suffix => {
    expect(resolve('CHMI', `Cherry Hill Mortgage Investment Corporation ${suffix}`).source).not.toBe('curated reference');
  });

it('uses references without a broker response and preserves manual decisions, including exclusions', () => {
  const context = { symbol: 'IBIT', year: 2026 };
  expect(resolveInstrument(undefined, undefined, context)).toMatchObject({ treatment: 'other', filingReview: expect.stringContaining('Spot bitcoin') });
  const manual = resolveInstrument('fund', undefined, context);
  expect(manual).toMatchObject({ source: 'manual', treatment: 'fund', name: 'iShares Bitcoin Trust' });
  expect(manual.filingReview).toBeUndefined();
  expect(resolveInstrument('exclude', undefined, context).treatment).toBe('exclude');
  expect(resolveInstrument(undefined, undefined, context).filingReview).toBeDefined();
});

it('retains explicit product-review reasons instead of assuming bullion and bitcoin trusts are ordinary funds', () => {
  for (const symbol of ['IBIT', 'GLD', 'SLV']) {
    const item = resolve(symbol);
    expect(item.treatment).toBe('other'); expect(item.filingReview).toBeTruthy();
    expect(item.reference?.url).toMatch(/^https:\/\//);
  }
});

it('has unique, source-linked records that match their canonical names without granting exemptions', () => {
  expect(new Set(instrumentReferences.map(item => item.symbol)).size).toBe(instrumentReferences.length);
  for (const reference of instrumentReferences) {
    expect(instrumentReference(reference.symbol, REFERENCE_YEAR, reference.name)).toBe(reference);
    expect(new URL(reference.url).protocol).toBe('https:');
    expect(['stock', 'fund', 'other']).toContain(reference.treatment);
  }
});
