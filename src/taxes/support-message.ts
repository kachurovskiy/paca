import type { TaxReport } from './report';

type SupportContext = Pick<TaxReport, 'account' | 'year' | 'approach' | 'completeHistory' | 'historyCheckedAt'
  | 'historyError' | 'salesWithoutPriorBuy' | 'invalidFills' | 'cashInterest' | 'cashActivities'>;
const line = (value: string) => value.replace(/\s+/g, ' ').trim();
const checked = (timestamp: number | undefined) => timestamp !== undefined && Number.isFinite(timestamp)
  ? new Date(timestamp).toISOString() : 'not recorded';

/** A small, explicit selection of broker evidence. Never serialize the report,
 * raw error messages, credentials, or unrelated tax inputs into a support email.
 */
export function taxSupportMessage(report: SupportContext): string | null {
  const unmatched = report.salesWithoutPriorBuy;
  const failed = [report.historyError ? 'trading history' : '', report.cashInterest.error ? 'cash interest' : '',
    report.cashActivities.error ? 'dividends, fees and withholding' : ''].filter(Boolean);
  if (!unmatched.length && !report.invalidFills && !failed.length) return null;
  const scope = `${report.year} ${report.approach === 'germany' ? 'German' : 'US'} tax reconciliation`;
  const message = [
    `Subject: Account activity reconciliation for ${report.year} (${report.account.environment.toUpperCase()})`,
    '', 'Hello Alpaca Support,', '',
    `Could you help reconcile the following activity in account ${line(report.account.id)} (${report.account.environment})? I am preparing a ${scope} using paca's imported Alpaca activity and FIFO matching.`,
    '', `Trading history: ${report.completeHistory ? 'import marked complete' : 'import incomplete'}; last checked ${checked(report.historyCheckedAt)}.`,
  ];
  if (!report.completeHistory) message.push('The imported history is incomplete, so the discrepancies below may be due to missing local records.');
  if (failed.length) message.push(`The latest import/refresh failed for: ${failed.join('; ')}. Please help verify activity availability and access; any previously cached records may be stale.`);
  if (unmatched.length) {
    const symbols = new Set(unmatched.map(row => row.fill.symbol));
    message.push('', `${unmatched.length} sell ${unmatched.length === 1 ? 'entry has' : 'entries have'} remaining quantities without matching purchases across ${symbols.size} ${symbols.size === 1 ? 'symbol' : 'symbols'}:`,
      ...unmatched.slice(0, 5).map(({ fill, qty }) => `- ${line(fill.symbol)}: ${qty} unmatched shares; execution ${line(fill.transactionTime)}; fill ID ${line(fill.id)}.`));
    if (unmatched.length > 5) message.push(`Showing 5 of ${unmatched.length} entries; I can provide the remaining fill IDs on request.`);
    message.push('Please confirm whether these are open short positions, transferred holdings, corporate actions, or missing historical activity. Where applicable, please provide the acquisition/transfer records and cost basis needed to reconcile them.');
  }
  if (report.invalidFills) message.push('', `Across the imported trading history (not limited to ${report.year}), paca skipped ${report.invalidFills} invalid or conflicting fill records. Please advise how to obtain a complete, consistent activity export for reconciliation.`);
  message.push('', 'Thank you.');
  return message.join('\n');
}
