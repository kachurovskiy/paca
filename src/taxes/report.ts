import type { TradeActivity } from '../core/types';
import type { germanEstimate, TaxInputs, usEstimate } from './calculation';
import type { Instrument, TaxApproach, TaxRow } from './ledger';
import type { ResolvedInstrument } from './classification';

export interface TaxReport {
  version: 1; title: string; generatedAt: string;
  account: { broker: string; id: string; environment: 'paper' | 'live' };
  approach: TaxApproach; year: number; currency: 'USD' | 'EUR'; basisMethod: 'FIFO';
  completeHistory: boolean; historyCheckedAt?: number; historyStatus?: string; historyError?: string;
  status: 'Planning estimate' | 'Incomplete estimate'; blockers: string[];
  inputs: TaxInputs; instruments: Record<string, Instrument>; includedLots: number; excludedLots: number;
  classifications?: Record<string, ResolvedInstrument>;
  estimate: ReturnType<typeof usEstimate> | ReturnType<typeof germanEstimate>;
  grossGains: { shortTerm: number; longTerm: number } | null;
  lots: TaxRow[]; unsupportedFills: TradeActivity[];
  salesWithoutPriorBuy: { fill: TradeActivity; qty: number }[]; invalidFills: number;
  assumptions: string[]; sources: { title: string; url: string }[];
}
export const reportFilename = (report: TaxReport, extension: 'json' | 'pdf') =>
  `paca-taxes-${report.approach}-${report.year}-${report.account.environment}.${extension}`;

export const taxSources = {
  us: [
    { title: 'IRS: capital gains and losses', url: 'https://www.irs.gov/taxtopics/tc409' },
    { title: 'IRS Publication 550: basis, holding periods and wash sales', url: 'https://www.irs.gov/publications/p550' },
    { title: 'Alpaca: overnight trade dates', url: 'https://docs.alpaca.markets/us/docs/245-trading-for-trading-api' },
    { title: 'Alpaca: instrument reference catalog', url: 'https://docs.alpaca.markets/us/reference/get-v2-assets-1' },
  ],
  germany: [
    { title: 'EStG §20: gains, losses and allowance', url: 'https://www.gesetze-im-internet.de/estg/__20.html' },
    { title: 'EStG §32d: capital-income and church tax', url: 'https://www.gesetze-im-internet.de/estg/__32d.html' },
    { title: 'SolzG 1995 §4: solidarity surcharge', url: 'https://www.gesetze-im-internet.de/solzg_1995/__4.html' },
    { title: 'Frankfurter: ECB reference exchange rates', url: 'https://frankfurter.dev/' },
    { title: 'Alpaca: instrument reference catalog', url: 'https://docs.alpaca.markets/us/reference/get-v2-assets-1' },
  ],
};
export function taxAssumptions(approach: TaxApproach): string[] {
  return [
    'Planning estimate for included long stock sales only, before fees. Not a tax return or total account tax liability.',
    'FIFO across all imported fills in this account. Confirm cost basis against broker statements, including transfers, splits and other corporate actions.',
    'Short sales, options, funds/ETFs, crypto, dividends, interest, foreign cash gains, withholding and other accounts are outside this calculation.',
    'Instrument types are suggested from Alpaca asset names and attributes. Ambiguous names require review; manual overrides take precedence. Current broker descriptions may differ from historical securities.',
    approach === 'us'
      ? 'Alpaca trade dates: executions from 8 PM New York time belong to the next date. Gains held more than one calendar year are long-term. User-supplied flat rates are scenarios; brackets, state taxes and NIIT are not calculated.'
      : 'Berlin trade dates. Purchase cost and sale proceeds use separate EUR-per-USD daily rates. Review settlement-year differences against statements; ECB rates are reference estimates.',
    approach === 'us'
      ? 'Wash-sale adjustments and inherited holding periods are not automated. Review replacement purchases within 30 days before/after a loss, including January of the next year and other accounts. Enter verified net adjustments.'
      : 'Private ordinary shares acquired from 2009. Stock losses offset stock gains only. The remaining annual allowance is applied after losses. Church-tax deductibility is included; foreign tax credits and lower-rate assessment are not.',
    approach === 'us'
      ? 'Potential ordinary-income deduction is capped at $3,000 ($1,500 married filing separately). Actual deduction and carryforward depend on the Schedule D worksheet and other income.'
      : 'Allowance is €1,000 individual / €2,000 joint for the supported 2023–2026 years. Enter the portion already used elsewhere; no automatic pooling with other accounts.',
  ];
}
