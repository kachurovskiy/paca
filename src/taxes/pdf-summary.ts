import type { TaxReport } from './report';
import { dividendTypes, withholdingTypes } from '../core/cash-activity';

/** Summarize the existing calculation without rounding or changing its tax treatment. */
function groups<T>(rows: readonly T[], key: (row: T) => string[]): T[][] {
  const grouped = new Map<string, T[]>();
  for (const row of rows) {
    const name = JSON.stringify(key(row)), group = grouped.get(name) ?? [];
    group.push(row); grouped.set(name, group);
  }
  return [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([, rows]) => rows);
}
function sum<T>(rows: readonly T[], value: (row: T) => number | null): number | null {
  let total = 0;
  for (const row of rows) { const amount = value(row); if (amount === null || !Number.isFinite(amount)) return null; total += amount; }
  return total;
}

export function pdfSummary(report: TaxReport) {
  const trades = groups(report.lots, row => [row.symbol, row.instrument, row.direction, report.approach === 'us' ? row.term : '', row.status])
    .map(rows => ({ symbol: rows[0].symbol, instrument: rows[0].instrument, direction: rows[0].direction, term: rows[0].term,
      status: rows[0].status, count: rows.length, qty: sum(rows, row => row.qty)!,
      cost: sum(rows, row => row.cost), proceeds: sum(rows, row => row.proceeds), gain: sum(rows, row => row.gain),
      taxableGain: sum(rows, row => row.taxableGain) }));
  const interest = groups(report.cashInterest.rows, row => [row.paymentDate.slice(0, 7), row.treatment])
    .map(rows => ({ month: rows[0].paymentDate.slice(0, 7), treatment: rows[0].treatment, count: rows.length,
      usd: sum(rows, row => row.amountUsd)!, amount: sum(rows, row => row.amount) }));
  const dividends = groups(report.cashActivities.rows.filter(row => dividendTypes.has(row.type) || row.type === 'DIVROC'),
    row => [row.symbol, row.type, row.instrument, row.treatment])
    .map(rows => ({ symbol: rows[0].symbol || 'Unspecified', type: rows[0].type, instrument: rows[0].instrument, treatment: rows[0].treatment,
      count: rows.length, usd: sum(rows, row => row.amountUsd)!, amount: sum(rows, row => row.amount), taxable: sum(rows, row => row.taxableDividend) }));
  const withholding = groups(report.cashActivities.rows.filter(row => withholdingTypes.has(row.type)),
    row => [row.paymentDate.slice(0, 7), row.type, row.status])
    .map(rows => ({ month: rows[0].paymentDate.slice(0, 7), type: rows[0].type, status: rows[0].status, count: rows.length,
      usd: -sum(rows, row => row.amountUsd)!, amount: sum(rows, row => row.amount === null ? null : -row.amount),
      candidate: rows.some(row => row.amount === null) ? null : sum(rows, row => row.creditCandidate),
      review: rows.filter(row => row.status !== 'executed' || (report.approach === 'germany' ? !row.matchedDividendId : !row.creditReason.startsWith('US withholding payment'))).length }));
  const feeEvidence = new Map(report.cashActivities.fees.map(fee => [fee.id, fee]));
  const feeTreatment = (id: string) => {
    const fee = feeEvidence.get(id);
    return fee?.allocations.length ? 'Allocated to trades' : fee?.category === 'Trading fee' ? 'Unallocated; review' : 'No automatic deduction';
  };
  const fees = groups(report.cashActivities.rows.filter(row => row.type === 'FEE' || row.type === 'DIVFEE'),
    row => [row.paymentDate.slice(0, 7), feeEvidence.get(row.id)?.category ?? 'Other fee', row.status, feeTreatment(row.id)])
    .map(rows => ({ month: rows[0].paymentDate.slice(0, 7), category: feeEvidence.get(rows[0].id)?.category ?? 'Other fee',
      status: rows[0].status, treatment: feeTreatment(rows[0].id), count: rows.length,
      usd: -sum(rows, row => row.amountUsd)!, amount: sum(rows, row => row.amount === null ? null : -row.amount) }));
  const unsupported = groups(report.unsupportedFills, row => [row.symbol, row.side])
    .map(rows => ({ symbol: rows[0].symbol, side: rows[0].side, count: rows.length, qty: sum(rows, row => row.qty)! }));
  const unmatched = groups(report.salesWithoutPriorBuy, row => [row.fill.symbol])
    .map(rows => ({ symbol: rows[0].fill.symbol, count: rows.length, qty: sum(rows, row => row.qty)! }));
  return { trades, interest, dividends, withholding, fees, unsupported, unmatched };
}
