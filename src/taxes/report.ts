import type { TradeActivity } from '../core/types';
import type { germanEstimate, TaxInputs, usEstimate } from './calculation';
import type { Instrument, TaxApproach, TaxRow } from './ledger';
import type { ResolvedInstrument } from './classification';
import type { InterestRow } from './interest';
import type { CashTaxRow, cashIncome, cashFeeTotals } from './cash-income';
import type { FeeEvidence } from './fees';
import type { NameChangeEvidence } from './name-changes';

export interface TaxReport {
  version: 1; title: string; generatedAt: string;
  account: { broker: string; id: string; environment: 'paper' | 'live' };
  approach: TaxApproach; year: number; currency: 'USD' | 'EUR'; basisMethod: 'FIFO';
  completeHistory: boolean; historyCheckedAt?: number; historyStatus?: string; historyError?: string;
  status: 'Planning estimate' | 'Incomplete estimate'; blockers: string[];
  inputs: TaxInputs; instruments: Record<string, Instrument>; includedLots: number; excludedLots: number;
  classifications?: Record<string, ResolvedInstrument>;
  nameChanges?: { complete: boolean; checkedAt?: number; error: string; rows: NameChangeEvidence[] };
  missingExchangeRateDates?: string[];
  germanBuckets?: { stockGain: number; otherGain: number; exemptionReduction: number };
  cashInterest: { complete: boolean; checkedAt?: number; error: string; total: number | null; totalUsd: number | null; rows: InterestRow[] };
  cashActivities: { complete: boolean; checkedAt?: number; error: string; rows: CashTaxRow[]; fees: FeeEvidence[];
    totals: (ReturnType<typeof cashIncome> & { feesPaid: ReturnType<typeof cashFeeTotals> }) | null; realizedTradingFees: number | null };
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
    { title: 'Alpaca: regulatory fees and allocation basis', url: 'https://alpaca.markets/support/regulatory-fees' },
    { title: 'IRS: dividends and capital distributions', url: 'https://www.irs.gov/taxtopics/tc404' },
    { title: 'IRS: backup withholding payments', url: 'https://www.irs.gov/taxtopics/tc307' },
    { title: 'IRS: interest income', url: 'https://www.irs.gov/taxtopics/tc403' },
    { title: 'Alpaca: account activities and interest payments', url: 'https://docs.alpaca.markets/us/docs/account-activities' },
    { title: 'Alpaca: cash-sweep interest payment format', url: 'https://alpaca.markets/learn/getting-started-with-high-yield-cash-for-broker-api' },
    { title: 'IRS: capital gains and losses', url: 'https://www.irs.gov/taxtopics/tc409' },
    { title: 'IRS Publication 550: basis, holding periods and wash sales', url: 'https://www.irs.gov/publications/p550' },
    { title: 'Alpaca: overnight trade dates', url: 'https://docs.alpaca.markets/us/docs/245-trading-for-trading-api' },
    { title: 'Alpaca: instrument reference catalog', url: 'https://docs.alpaca.markets/us/reference/get-v2-assets-1' },
  ],
  germany: [
    { title: 'Alpaca: regulatory fees and allocation basis', url: 'https://alpaca.markets/support/regulatory-fees' },
    { title: 'IRS: US-Germany dividend treaty ceiling', url: 'https://www.irs.gov/pub/irs-wd/24-0011.pdf' },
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
    'Best-effort estimate for matched shares, funds, other listed securities, closed shorts, dividends and paid cash interest, including allocated trading fees and applicable withholding credits. Not a tax return or total account tax liability.',
    'FIFO across all imported fills in this account. Confirm cost basis against broker statements, including transfers, splits and other corporate actions.',
    'Paired NC/SC name changes move the matching open position to the new ticker before fills on the broker effective date, preserving original acquisition dates, prices and fees. Both executed legs must have equal and opposite quantities and no cash movement. Ambiguous changes require review; splits and mergers are not inferred.',
    'Posted positive Alpaca INT payments use the broker payment date, without the overnight trade-date shift. SWEEPFDIC INT entries with zero net_amount use credited qty; otherwise net_amount is used once. Negative INT entries and unposted entries need review. Interest withholding is reported separately from gross income. No income is inferred from balances or unpaid accruals.',
    'REG, TAF, CAT and identifiable commission charges are allocated across matching fills on the date stated in the description, otherwise the broker activity date. REG/commissions use trade notional, TAF share quantity and CAT executed equivalent shares on buys and sells. Allocations are estimates; per-order caps and rounding can differ from broker confirmations. Buy fees enter basis; sell fees reduce proceeds. Open/unmatched and excluded positions retain their portion. Unmatched fees, transfer/conversion charges and other account expenses are cash costs without automatic tax deductions. Deposits/withdrawals are not income or losses.',
    'DIV and ordinary cash distributions are counted gross before withholding. DIVCGL/CGD are long-term capital distributions for the US estimate. DIVROC requires cost-basis reconciliation; return-of-capital basis changes are not automated. US tax-exempt distributions are not assumed exempt in Germany. Final statement reclassifications can change treatment.',
    'Options, crypto, foreign cash gains and other accounts remain outside this calculation. Unmatched sales/open shorts have no invented cost basis or gain.',
    'Instrument categories use broker descriptions supplemented by dated issuer/SEC references for selected 2026 securities. Reference URLs, review dates and reasons are retained in JSON. ADRs and company-style names use share treatment; unclear products use general securities treatment. Manual overrides take precedence. Current descriptions may differ from historical securities; reference matches are restricted by year and available identity metadata.',
    'Sell-before-buy quantities with later matching purchases are treated as closed short trades, realized on the cover date. US short-term treatment is assumed. Borrow costs, substitute dividends and special holding-period rules are not modeled.',
    approach === 'us'
      ? 'Alpaca trade dates: executions from 8 PM New York time belong to the next date. Gains held more than one calendar year are long-term. User-supplied flat rates are scenarios; brackets, state taxes and NIIT are not calculated.'
      : 'Berlin trade dates. Purchase cost and sale proceeds use separate EUR-per-USD daily rates. Review settlement-year differences against statements; ECB rates are reference estimates.',
    approach === 'us'
      ? 'Wash-sale adjustments and inherited holding periods are not automated. Review replacement purchases within 30 days before/after a loss, including January of the next year and other accounts. Enter verified net adjustments.'
      : 'Share losses offset share gains only. General investment losses may offset remaining gains, dividends and interest. The allowance applies once after netting. German tax = (taxable income - 4 times eligible foreign credit) / (4 + church-tax rate). Solidarity/church tax use that reduced tax; lower-rate assessment is not modeled.',
    approach === 'us'
      ? 'Funds and other listed products use ordinary capital-gain scenario rates. Collectibles rates, section 1256, PFIC and partnership/K-1 rules are not modeled; refine the estimate using verified adjustments.'
      : 'Funds default to no partial exemption. Selected equity/mixed-fund categories apply 30%/15% to long fund gains/losses and fund distributions. For automatic form reporting, closed fund shorts and other securities use general capital-income treatment in Anlage KAP without partial exemption; their losses also enter the other-loss detail. This is a planning assumption, not a product-specific tax determination. Prior advance-tax corrections, special product rules, grandfathering and transitional basis rules are not modeled.',
    approach === 'us'
      ? 'Ordinary dividends use the editable dividend rate. Only a user-verified qualified portion uses the long-term rate; reconcile Form 1099-DIV. Identified US NRA/backup/federal withholding is a tax payment, not an income deduction. Foreign/state or ambiguous withholding needs review. Excess payments are shown separately, not claimed as a refund; residency and treaty filing rules are not determined here.'
      : 'Matched DIVNRA withholding uses a best-effort US dividend treaty ceiling of 15% of gross income, reduced for selected fund exemptions. Matching requires the same payment date and a unique dividend based on symbol and/or the gross amount in the description. Refunds reduce credits. The annual credit is limited to available German tax before church-tax adjustment. Unmatched withholding, taxes potentially reclaimable abroad and withholding on cash interest are not automatically credited; review treaty eligibility and statements. Foreign withholding is not subtracted a second time from the remaining tax.',
    approach === 'us'
      ? 'Cash interest uses its separate ordinary-income scenario rate; it is not a short-term capital gain. Potential capital-loss deduction is capped at $3,000 ($1,500 married filing separately); no deduction tax benefit is subtracted. Actual deduction and carryforward depend on the Schedule D worksheet and other income.'
      : 'Cash interest uses EUR per USD on the broker payment date and joins general investment income without fund exemptions. Share losses cannot offset it. Allowance is €1,000 individual / €2,000 joint for the supported 2023–2026 years, applied once to gains and interest together. Enter the portion already used elsewhere; no automatic pooling with other accounts.',
  ];
}

/** Short reader-facing method; the JSON retains taxAssumptions() in full. */
export function pdfTaxMethod(approach: TaxApproach): string[] {
  return [
    'FIFO matching of imported trades, including supported ticker changes. Trading fees adjust purchase costs and sale proceeds. Dividends and paid cash interest are included; withholding is counted separately.',
    'Manual instrument choices take precedence over dated issuer references and broker descriptions. Unclear products use the stated estimate. Amounts are rounded only for display and final tax components.',
    approach === 'germany'
      ? 'Germany: purchases and sales are converted separately at their transaction-date EUR rates. Stock losses stay in their own pool. The €1,000/€2,000 allowance and prior losses affect the estimate, not the gross form-entry figures. Funds default to no exemption; verified equity/mixed-fund choices apply 30%/15% to long fund gains and distributions.'
      : 'United States: short- and long-term gains, dividends and interest use the selected scenario rates, with applicable withholding deducted. Brackets, state taxes and NIIT are not modeled. Wash-sale adjustments require reconciliation against replacement trades across all accounts.',
    approach === 'germany'
      ? 'Form amounts follow the stated automatic instrument assumptions. Prior fund advance-tax amounts, corporate-action basis adjustments and special-product rules are not modeled. The complete assumptions and evidence are retained in JSON.'
      : 'Corporate-action basis adjustments, qualified-dividend eligibility and special-product rules (including collectibles, partnerships and PFICs) require reconciliation. Closed shorts use the cover date; borrow costs and substitute dividends are not modeled.',
    'The PDF and JSON use the same calculation snapshot. The JSON contains the full assumptions, source references, classifications, transaction records, fee allocations and individual exchange rates.',
  ];
}
