import type { PortfolioModel } from '../portfolio/service';
import type { TaxInstruments } from './instruments';
import type { TaxInterest } from './interest';
import type { TaxCashActivities } from './cash-activities';
import type { TaxNameChanges } from './name-change-import';
import { germanEstimate, usEstimate } from './calculation';
import { missingRateDates } from './fx';
import { taxDate, taxLedger, taxRows, type Instrument } from './ledger';
import { yearSettings, type TaxSettings } from './preferences';
import { taxAssumptions, taxSources, type TaxReport } from './report';
import { resolveInstrument } from './classification';
import { interestRows } from './interest';
import { dividendSymbol, dividendTypes } from '../core/cash-activity';
import { interestPaymentDate } from '../core/cash-interest';
import { allocateTradeFees } from './fees';
import { cashTaxRows, cashIncome, cashFeeTotals } from './cash-income';

export interface TaxReportSources {
  model: Pick<PortfolioModel,'activities'|'activitiesComplete'|'activitiesCheckedAt'|'historyProgress'>;
  classification: TaxInstruments['model'];
  interest: TaxInterest['model']; cash: TaxCashActivities['model']; nameChanges: TaxNameChanges['model'];
}
export interface TaxReportInput extends TaxReportSources {
  settings: TaxSettings; account: TaxReport['account']; generatedAt: string; fxLoading: boolean;
}
/** Expensive activity reconstruction is reusable across settings, FX and classification changes. */
export function prepareTaxActivity({model,cash,nameChanges}: Pick<TaxReportSources,'model'|'cash'|'nameChanges'>) {
  const fees = allocateTradeFees(cash.activities, model.activities);
  const ledger = taxLedger(model.activities, fees.byFill, nameChanges.activities);
  return {fees,ledger};
}

/** One pure calculation supplies both the screen and exported reports. */
export function buildTaxReport(input:TaxReportInput, prepared=prepareTaxActivity(input)) {
  const {model,classification,interest,cash,nameChanges,settings,account,generatedAt,fxLoading}=input;
  const {approach,year,instruments:manualInstruments}=settings, {inputs,rates}=yearSettings(settings);
  const currency:'USD'|'EUR'=approach==='us'?'USD':'EUR';
  const {fees,ledger}=prepared;
  const nameChangeRows = ledger.nameChanges.filter(row => row.date <= `${year}-12-31`);
  const unresolvedChanges = nameChangeRows.filter(row => row.status === 'Needs review');
  const symbols = [...new Set(ledger.lots.filter(lot => Number(taxDate(lot.closedAt, approach).slice(0, 4)) === year)
    .map(lot => lot.symbol).concat(cash.activities.filter(item => dividendTypes.has(item.type)
      && Number(interestPaymentDate(item.date)?.slice(0, 4)) === year).map(dividendSymbol).filter(Boolean)))].sort();
  const classifications = Object.fromEntries(symbols.map(symbol => [symbol, resolveInstrument(manualInstruments[symbol], classification.records[symbol], { symbol, year })]));
  const instruments = Object.fromEntries(Object.entries(classifications).flatMap(([symbol, item]) => item.treatment ? [[symbol, item.treatment]] : [])) as Record<string, Instrument>;
  const rows = taxRows(ledger, year, approach, instruments, rates);
  const payments = interestRows(interest.activities, year, approach, rates);
  const credited = payments.filter(row => row.treatment === 'Included');
  const interestIncome = credited.reduce((sum, row) => sum + row.amount!, 0);
  const pendingInterest = payments.filter(row => row.treatment === 'Missing EUR rate').length;
  const interestKnown = interest.complete && !interest.loading && !pendingInterest;
  const cashRows = cashTaxRows([...cash.activities, ...interest.activities], year, approach, instruments, rates);
  const income = cashIncome(cashRows, approach), feeTotals = cashFeeTotals(cashRows, fees.rows);
  const cashKnown = cash.complete && !cash.loading && interest.complete && !interest.loading && !income.missingDates.length;
  const lotFillIds = new Set(rows.flatMap(row => [row.entryId, row.exitId]));
  const feeEvidence = fees.rows.filter(fee => Number(interestPaymentDate(fee.date)?.slice(0, 4)) === year || fee.allocations.some(item => lotFillIds.has(item.fillId)));
  const dates = [...new Set(rows.filter(row => row.status === 'Included' || row.status === 'Missing EUR rate')
    .flatMap(row => [row.acquired, row.disposed]).concat(payments.filter(row => row.amountUsd !== 0).map(row => row.paymentDate),
      cashRows.filter(row => row.amountUsd !== 0 && row.status === 'executed' && row.treatment !== 'Excluded manually').map(row => row.paymentDate)))].sort();
  const missingDates = missingRateDates(dates, rates);
  const included = rows.filter(row => row.status === 'Included');
  const excluded = rows.filter(row => !['Included', 'Missing EUR rate'].includes(row.status));
  const unsupported = ledger.unsupported.filter(fill => Number(taxDate(fill.transactionTime, approach).slice(0, 4)) === year);
  const unmatchedSales = ledger.unmatchedSales.filter(({ fill }) => Number(taxDate(fill.transactionTime, approach).slice(0, 4)) === year);
  const missing = rows.filter(row => row.status === 'Missing EUR rate').length;
  const shortGain = included.filter(row => row.term === 'short').reduce((sum, row) => sum + row.gain!, 0);
  const longGain = included.filter(row => row.term === 'long').reduce((sum, row) => sum + row.gain!, 0);
  const stockGain = included.filter(row => row.instrument === 'stock').reduce((sum, row) => sum + row.taxableGain!, 0);
  const otherGain = included.filter(row => row.instrument !== 'stock').reduce((sum, row) => sum + row.taxableGain!, 0);
  const exemptionReduction = included.reduce((sum, row) => sum + row.gain! - row.taxableGain!, 0);
  const realizedFees = included.reduce((sum, row) => sum + (row.buyFeeUsd ?? 0) * (row.entryFx?.rate ?? 1) + (row.sellFeeUsd ?? 0) * (row.exitFx?.rate ?? 1), 0);
  const us = usEstimate(shortGain, longGain + income.capitalDistributions, inputs, interestIncome, income.ordinaryDividends, income.federalWithholding),
    germany = germanEstimate(stockGain, inputs, otherGain + interestIncome + income.taxableDividends, income.foreignCredit);
  const estimate = approach === 'us' ? us : germany;
  const remainingTax = approach === 'us' ? us?.remainingTax : germany?.tax;
  const blockers: string[] = [];
  if (!model.activitiesComplete) blockers.push('Finish importing history to establish FIFO cost basis.');
  if (!nameChanges.complete || nameChanges.loading) blockers.push(nameChanges.loading ? 'Importing name changes from Alpaca.' : 'Import name changes to establish FIFO continuity.');
  if (unresolvedChanges.length) blockers.push(`${unresolvedChanges.length} name changes need review before cost basis can be confirmed.`);
  if (!interest.complete || interest.loading) blockers.push(interest.loading ? 'Importing cash interest from Alpaca.' : 'Import cash interest to establish income coverage.');
  if (!cash.complete || cash.loading) blockers.push(cash.loading ? 'Importing dividends, fees and withholding from Alpaca.' : 'Import dividends, fees and withholding to establish coverage.');
  if (ledger.invalid) blockers.push(`${ledger.invalid} invalid or conflicting fills need review.`);
  if (missing || pendingInterest) blockers.push(`${fxLoading ? 'Loading' : 'Missing'} EUR rates for ${missingDates.length} transaction dates (${missing} matched lots${pendingInterest ? `; ${pendingInterest} interest payments` : ''}).`);
  if (income.missingDates.length) blockers.push(`Missing EUR rates for ${income.missingDates.length} dividend or withholding dates.`);
  const hasIncome = included.length > 0 || credited.length > 0 || cashRows.some(row => ['Included dividend', 'US tax-exempt distribution'].includes(row.treatment));
  if (model.activitiesComplete && interest.complete && cash.complete && !hasIncome && !missing && !pendingInterest && !income.missingDates.length) blockers.push('There are no included matched trades, dividends or interest payments for this year.');
  if (!estimate) blockers.push('Correct the calculation inputs. Rates must be 0–100%; losses and allowance used must be nonnegative and within the displayed limits. Qualified dividends cannot exceed included ordinary dividends.');
  const ready = blockers.length === 0 && hasIncome;
  const importing = !model.historyProgress || ['restoring', 'checking', 'importing'].includes(model.historyProgress.phase);
  const assumptions = taxAssumptions(approach);
  const report: TaxReport = {
    version: 1, title: 'Annual investment estimate — best effort', generatedAt,
    account: { broker: 'alpaca', id: account.id, environment: account.environment },
    approach, year, currency, basisMethod: 'FIFO', completeHistory: model.activitiesComplete,
    historyCheckedAt: model.activitiesCheckedAt, historyStatus: model.historyProgress?.phase, historyError: model.historyProgress?.error,
    nameChanges: { complete: nameChanges.complete && !nameChanges.loading, checkedAt: nameChanges.checkedAt, error: nameChanges.error, rows: nameChangeRows },
    status: ready ? 'Planning estimate' : 'Incomplete estimate',
    blockers, inputs, instruments, classifications, includedLots: included.length, excludedLots: excluded.length,
    estimate: ready ? estimate : null, grossGains: ready ? { shortTerm: shortGain, longTerm: longGain } : null,
    lots: rows, unsupportedFills: unsupported, salesWithoutPriorBuy: unmatchedSales, invalidFills: ledger.invalid,
    missingExchangeRateDates: approach === 'germany' ? missingDates : undefined,
    germanBuckets: approach === 'germany' && ready ? { stockGain, otherGain, exemptionReduction } : undefined,
    cashInterest: { complete: interest.complete && !interest.loading, checkedAt: interest.checkedAt, error: interest.error,
      total: interestKnown ? interestIncome : null, totalUsd: interest.complete && !interest.loading
        ? payments.filter(row => row.type === 'INT' && row.status === 'executed' && row.amountUsd > 0).reduce((sum, row) => sum + row.amountUsd, 0) : null, rows: payments },
    cashActivities: { complete: cash.complete && !cash.loading, checkedAt: cash.checkedAt, error: cash.error, rows: cashRows,
      fees: feeEvidence, totals: cashKnown ? { ...income, feesPaid: feeTotals } : null, realizedTradingFees: ready ? realizedFees : null },
    assumptions, sources: taxSources[approach],
  };
  return {model, classification, interest, cash, nameChanges, settings, approach, year, manualInstruments, inputs, rates, currency, fees, ledger, nameChangeRows, unresolvedChanges, symbols, classifications, instruments, rows, payments, credited, interestIncome, pendingInterest, interestKnown, cashRows, income, feeTotals, cashKnown, feeEvidence, dates, missingDates, included, excluded, unsupported, unmatchedSales, missing, shortGain, longGain, stockGain, otherGain, exemptionReduction, realizedFees, us, germany, estimate, remainingTax, blockers, ready, importing, assumptions, report};
}
