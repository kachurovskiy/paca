import type { CashTaxRow, cashFeeTotals, cashIncome } from '../taxes/cash-income';
import type { FeeEvidence } from '../taxes/fees';

export function TaxCashReview({ rows, fees, income, costs, realizedFees, complete, loading, checkedAt, error, currency, money, refresh }: {
  rows: CashTaxRow[]; fees: FeeEvidence[]; income: ReturnType<typeof cashIncome>; costs: ReturnType<typeof cashFeeTotals>; realizedFees: number | null;
  complete: boolean; loading: boolean; checkedAt?: number; error: string; currency: 'USD' | 'EUR';
  money: (value: number | null) => string; refresh: () => void;
}) {
  const known = complete && !loading && !income.missingDates.length;
  const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
  const byId = new Map(fees.map(fee => [fee.id, fee]));
  return <section class="panel tax-settings tax-cash" aria-label="Dividends, fees and withholding">
    <div class="tax-section-heading"><div><h2>Dividends, fees and withholding</h2><p>Gross income, cash expenses and tax already paid.</p></div>
      <button disabled={loading} onClick={refresh}>{loading ? 'Importing cash activities…' : 'Refresh dividends and fees'}</button></div>
    <p class="tax-help" role="status">{loading ? 'Importing all cash activity pages…' : complete ? 'Cash activity history imported.' : 'Cash activity history not imported.'}
      {checkedAt ? ` Last checked: ${new Date(checkedAt).toLocaleString()}.` : ''}</p>
    {error && <p class="notice" role="alert">{error}</p>}
    <dl class="tax-breakdown"><div><dt>Gross dividends / distributions</dt><dd>{known ? money(income.grossDividends) : '—'}</dd></div>
      <div><dt>Tax withheld, net of refunds</dt><dd>{known ? money(income.withholding) : '—'}</dd></div>
      <div><dt>Trading fees paid this year</dt><dd>{complete && !loading ? money(costs.trading) : '—'}</dd></div>
      <div><dt>Trading fees in included realized lots</dt><dd>{complete && !loading ? money(realizedFees) : '—'}</dd></div>
      <div><dt>Transfer / conversion fees paid</dt><dd>{complete && !loading ? money(costs.transfer) : '—'}</dd></div>
      <div><dt>Other cash fees paid</dt><dd>{complete && !loading ? money(costs.other) : '—'}</dd></div></dl>
    <p class="tax-help">Trading fees enter buy cost basis or reduce sale proceeds; fees on open positions wait until realization. Daily charges are allocated across matching trades. Transfer, conversion and other account fees are recorded as cash costs, without an automatic tax deduction. Deposits and withdrawals themselves are not income or losses.</p>
    <p class="tax-help">Dividends stay gross before withholding. Germany estimates a credit for matched US dividend withholding, capped at 15% and reduced for selected fund exemptions and the available German tax. US federal withholding reduces estimated tax remaining. Other taxes and unmatched entries remain visible for review; no automatic refund is claimed.</p>
    {rows.length ? <details><summary>Review {rows.length} cash activities</summary><div class="table-scroll" tabIndex={0} role="region" aria-label="Cash activities">
      <table><thead><tr><th>Date / symbol</th><th>Activity / description</th><th>Amount · USD</th><th>Amount · {currency}</th><th>Treatment / evidence</th><th>Activity ID</th></tr></thead>
        <tbody>{rows.map(row => <tr key={row.id}><td>{row.paymentDate}<small class="cell-detail">{row.symbol}</small></td>
          <td>{row.type}{row.subtype ? ` / ${row.subtype}` : ''}<small class="cell-detail">{row.description}</small></td>
          <td>{usd.format(row.amountUsd)}</td><td>{money(row.amount)}</td><td>{byId.get(row.id)?.category ?? row.treatment}
            <small class="cell-detail">{byId.get(row.id)?.method ?? row.creditReason}</small>
            {row.creditCandidate > 0 && <small class="cell-detail">Credit candidate: {money(row.creditCandidate)}</small>}
            {row.exemption > 0 && row.taxableDividend !== null && <small class="cell-detail">After exemption: {money(row.taxableDividend)}</small>}</td><td>{row.id}</td></tr>)}</tbody>
      </table></div></details> : complete && !loading && <p class="tax-help">No dividend, fee or withholding activities returned for this year.</p>}
    {fees.some(fee => fee.allocations.length) && <details><summary>Review trading-fee allocation</summary><div class="table-scroll" tabIndex={0} role="region" aria-label="Fee allocation">
      <table><thead><tr><th>Fee ID / trade date</th><th>Fill ID</th><th>Symbol / side</th><th>Allocated cost · USD</th></tr></thead><tbody>
        {fees.flatMap(fee => fee.allocations.map(item => <tr key={`${fee.id}:${item.fillId}`}><td>{fee.id}<small class="cell-detail">{fee.tradeDate}</small></td><td>{item.fillId}</td><td>{item.symbol} / {item.side}</td><td>{item.amountUsd.toLocaleString('en-US', { maximumFractionDigits: 8 })}</td></tr>))}
      </tbody></table></div></details>}
  </section>;
}
