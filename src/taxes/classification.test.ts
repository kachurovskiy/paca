import { expect, it } from 'vitest';
import type { AssetReference } from '../core/types';
import { classifyInstruments, resolveInstrument } from './classification';

const asset = (name: string, extra: Partial<AssetReference> = {}): AssetReference => ({
  symbol: 'EXM', name, assetClass: 'us_equity', status: 'active', attributes: [], ...extra,
});
const classify = (name: string, extra?: Partial<AssetReference>) => classifyInstruments([asset(name, extra)], ['EXM'], 123).EXM;

it.each(['Example Inc. Common Stock', 'Example Corporation Class A common shares', 'Example Ltd. Ordinary Shares', 'Example AG Registered Shares'])(
  'includes explicit ordinary shares: %s', name => {
    expect(classify(name)).toMatchObject({ treatment: 'stock', name, checkedAt: 123 });
    expect(classify(name, { status: 'inactive' }).treatment).toBe('stock');
  });
it.each(['Example Fund Common Stock', 'Example ETF', 'Example UCITS', 'Example Exchange–Traded Product', 'Example Bond ETF',
  'iShares Example Trust', 'SPDR Example Trust', 'ProShares Example', 'Direxion Example', 'OFS Credit Company Inc. Common Stock'])(
  'includes a fund without assuming an exemption: %s', name => expect(classify(name).treatment).toBe('fund'));
it.each(['Example ETN', 'Example ETC', 'Example Common Stock Warrants',
  'Example Rights', 'Example Units', 'Example Preferred Shares', 'Example Preference Shares', 'Example 5.25% Notes', 'Example Bonds',
  'Example Debentures', 'Example Limited Partnership Common Stock', 'Example Royalty Trust', 'Example Trust Common Shares'])(
  'includes other securities using an explicit approximation: %s', name => expect(classify(name).treatment).toBe('other'));
it.each(['Example Inc.', 'Example American Depositary Shares representing Ordinary Shares', 'Example ADR', 'Example Depository Receipt'])(
  'assumes share treatment for companies and depositary receipts: %s', name => expect(classify(name).treatment).toBe('stock'));
it('distinguishes ADR ownership wording from subscription rights and does not infer a fund from beneficial interest', () => {
  expect(classify('Waterdrop Inc. American Depositary Shares (each representing the right to receive 10 Class A Ordinary Shares)').treatment).toBe('stock');
  expect(classify('Example Inc. Rights to Subscribe for Ordinary Shares').treatment).toBe('other');
  expect(classify('Example Shares of Beneficial Interest').treatment).toBeNull();
  expect(classify('Service Properties Trust Common Shares of Beneficial Interest').treatment).toBe('other');
});
it('uses asset class and broker attributes before ordinary-share descriptions', () => {
  expect(classify('Example Common Stock', { assetClass: 'crypto' }).treatment).toBe('other');
  expect(classify('Example Common Stock', { assetClass: '' }).treatment).toBeNull();
  expect(classify('Example Common Stock', { attributes: ['ptp_no_exception'] }).treatment).toBe('other');
  expect(classify('Example Common Stock', { attributes: ['ptp_with_exception'] }).treatment).toBe('other');
});
it('reviews missing and conflicting historical symbols without guessing from tickers', () => {
  const rows = [asset('Example Common Stock'), asset('Example Preferred Stock', { status: 'inactive' })];
  const result = classifyInstruments(rows, ['EXM', 'EXM', 'MISSING'], 456);
  expect(Object.keys(result)).toEqual(['EXM', 'MISSING']);
  expect(result.EXM.treatment).toBeNull(); expect(result.EXM.reason).toContain('Conflicting');
  expect(result.MISSING).toMatchObject({ name: '', treatment: null, checkedAt: 456 });
  expect(classifyInstruments([rows[0], { ...rows[0], status: 'inactive' }], ['EXM'], 789).EXM.treatment).toBe('stock');
});
it('preserves explicit choices over automatic results and restores automatic when cleared', () => {
  const automatic = classify('Example ETF');
  expect(resolveInstrument('stock', automatic)).toMatchObject({ treatment: 'stock', source: 'manual', name: automatic.name });
  expect(resolveInstrument('exclude', undefined).treatment).toBe('exclude');
  expect(resolveInstrument(undefined, automatic)).toMatchObject({ treatment: 'fund', source: 'Alpaca asset catalog' });
  expect(resolveInstrument(undefined, undefined)).toMatchObject({ treatment: 'other', source: 'best-effort assumption' });
  expect(resolveInstrument(undefined, classify(''))).toMatchObject({ treatment: 'other', source: 'best-effort assumption' });
});
