import type { TradeActivity } from '../core/types';
import type { germanEstimate, TaxInputs, usEstimate } from './calculation';
import type { Instrument, TaxApproach, TaxRow } from './ledger';
import type { ResolvedInstrument } from './classification';
import type { InterestRow } from './interest';

export interface TaxReport {
  version: 1; title: string; generatedAt: string;
  account: { broker: string; id: string; environment: 'paper' | 'live' };
  approach: TaxApproach; year: number; currency: 'USD' | 'EUR'; basisMethod: 'FIFO';
  completeHistory: boolean; historyCheckedAt?: number; historyStatus?: string; historyError?: string;
  status: 'Planning estimate' | 'Incomplete estimate'; blockers: string[];
  inputs: TaxInputs; instruments: Record<string, Instrument>; includedLots: number; excludedLots: number;
  classifications?: Record<string, ResolvedInstrument>;
  missingExchangeRateDates?: string[];
  germanBuckets?: { stockGain: number; otherGain: number; exemptionReduction: number };
  cashInterest: { complete: boolean; checkedAt?: number; error: string; total: number | null; totalUsd: number | null; rows: InterestRow[] };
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
    { title: 'IRS: interest income', url: 'https://www.irs.gov/taxtopics/tc403' },
    { title: 'Alpaca: account activities and interest payments', url: 'https://docs.alpaca.markets/us/docs/account-activities' },
    { title: 'Alpaca: cash-sweep interest payment format', url: 'https://alpaca.markets/learn/getting-started-with-high-yield-cash-for-broker-api' },
    { title: 'IRS: capital gains and losses', url: 'https://www.irs.gov/taxtopics/tc409' },
    { title: 'IRS Publication 550: basis, holding periods and wash sales', url: 'https://www.irs.gov/publications/p550' },
    { title: 'Alpaca: overnight trade dates', url: 'https://docs.alpaca.markets/us/docs/245-trading-for-trading-api' },
    { title: 'Alpaca: instrument reference catalog', url: 'https://docs.alpaca.markets/us/reference/get-v2-assets-1' },
  ],
  germany: [
    { title: 'Alpaca: account activities and interest payments', url: 'https://docs.alpaca.markets/us/docs/account-activities' },
    { title: 'Alpaca: cash-sweep interest payment format', url: 'https://alpaca.markets/learn/getting-started-with-high-yield-cash-for-broker-api' },
    { title: 'EStG §20: gains, losses and allowance', url: 'https://www.gesetze-im-internet.de/estg/__20.html' },
    { title: 'EStG §32d: capital-income and church tax', url: 'https://www.gesetze-im-internet.de/estg/__32d.html' },
    { title: 'InvStG §19: fund-sale gains and advance-tax adjustments', url: 'https://www.gesetze-im-internet.de/invstg_2018/__19.html' },
    { title: 'InvStG §20: fund partial exemptions', url: 'https://www.gesetze-im-internet.de/invstg_2018/__20.html' },
    { title: 'SolzG 1995 §4: solidarity surcharge', url: 'https://www.gesetze-im-internet.de/solzg_1995/__4.html' },
    { title: 'Frankfurter: ECB reference exchange rates', url: 'https://frankfurter.dev/' },
    { title: 'Alpaca: instrument reference catalog', url: 'https://docs.alpaca.markets/us/reference/get-v2-assets-1' },
  ],
};
export function taxAssumptions(approach: TaxApproach): string[] {
  return [
    'Best-effort estimate for matched shares, funds, other listed securities, closed shorts and paid cash interest, before fees. Not a tax return or total account tax liability.',
    'FIFO across all imported fills in this account. Confirm cost basis against broker statements, including transfers, splits and other corporate actions.',
    'Posted positive Alpaca INT payments are included on the broker payment date, without the overnight trade-date shift. For SWEEPFDIC INT entries with zero net_amount, qty represents paid interest retained in the sweep; otherwise net_amount is used once. Negative INT entries (possible margin charges or corrections), INTNRA/INTTW withholding adjustments and unposted entries are shown for review, not deducted from income or tax automatically. Reconcile against statements; no income is inferred from cash balances or unpaid accruals.',
    'Options, crypto, dividends, foreign cash gains and other accounts are outside this calculation. Withholding credits are not calculated. Unmatched sales/open shorts have no invented cost basis or gain.',
    'Instrument categories are inferred from broker descriptions. ADRs and company-style names use share treatment; unclear products use general securities treatment. Manual overrides take precedence. Current descriptions may differ from historical securities.',
    'Sell-before-buy quantities with later matching purchases are treated as closed short trades, realized on the cover date. US short-term treatment is assumed. Borrow costs, substitute dividends and special holding-period rules are not modeled.',
    approach === 'us'
      ? 'Alpaca trade dates: executions from 8 PM New York time belong to the next date. Gains held more than one calendar year are long-term. User-supplied flat rates are scenarios; brackets, state taxes and NIIT are not calculated.'
      : 'Berlin trade dates. Purchase cost and sale proceeds use separate EUR-per-USD daily rates. Review settlement-year differences against statements; ECB rates are reference estimates.',
    approach === 'us'
      ? 'Wash-sale adjustments and inherited holding periods are not automated. Review replacement purchases within 30 days before/after a loss, including January of the next year and other accounts. Enter verified net adjustments.'
      : 'Share losses offset share gains only. General investment losses can offset remaining share gains; apply the annual allowance once after netting. Church-tax deductibility is included; foreign tax credits and lower-rate assessment are not.',
    approach === 'us'
      ? 'Funds and other listed products use ordinary capital-gain scenario rates. Collectibles rates, section 1256, PFIC and partnership/K-1 rules are not modeled; refine the estimate using verified adjustments.'
      : 'Funds default to no partial exemption. Selected equity/mixed-fund categories apply 30%/15% to gains and losses on long fund sales only. Verify eligibility and deduct previously assessed advance-tax amounts through the adjustment inputs. Special product rules, grandfathering and transitional basis rules are not modeled.',
    approach === 'us'
      ? 'Cash interest uses its separate ordinary-income scenario rate; it is not a short-term capital gain. Potential capital-loss deduction is capped at $3,000 ($1,500 married filing separately); no deduction tax benefit is subtracted. Actual deduction and carryforward depend on the Schedule D worksheet and other income.'
      : 'Cash interest uses EUR per USD on the broker payment date and joins general investment income without fund exemptions. Share losses cannot offset it. Allowance is €1,000 individual / €2,000 joint for the supported 2023–2026 years, applied once to gains and interest together. Enter the portion already used elsewhere; no automatic pooling with other accounts.',
  ];
}
