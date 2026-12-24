import { amount } from './calculation';
import type { Instrument } from './ledger';
import type { TaxReport } from './report';

export interface GermanFilingRow {
  id: string; label: string; field: string; amount: number | null;
}

/** Assessment year, not the year in which a return is submitted. */
export function germanFormLines(year: number) {
  if (year === 2026) return { income: 16, stockGains: 17, otherLosses: 18, stockLosses: 19, credit: 43, allowance: 14, withheld: '39–41' };
  if (year >= 2023 && year <= 2025) return { income: 19, stockGains: 20, otherLosses: 22, stockLosses: 23, credit: 41, allowance: 17, withheld: '37–39' };
  return null; // Never carry old field numbers into an unverified form year.
}

const funds = [
  { instrument: 'equity-fund', name: 'Aktienfonds', distribution: 4, sale: 14 },
  { instrument: 'mixed-fund', name: 'Mischfonds', distribution: 5, sale: 17 },
  { instrument: 'fund', name: 'Sonstige Fonds*', distribution: 8, sale: 26 },
] as const;
const isFund = (instrument: Instrument) => funds.some(fund => fund.instrument === instrument);

/** Filing components must come from individual lots, before allowance, loss
 * carryforwards and partial exemptions. The tax estimate is not a filing value.
 * Sources: ELSTER's year-specific KAP / KAP-INV instructions (returned below).
 */
export function germanFilingGuide(report: TaxReport) {
  const lines = germanFormLines(report.year);
  const ready = report.approach === 'germany' && report.completeHistory && report.cashInterest.complete
    && report.cashActivities.complete && !report.blockers.length && !report.missingExchangeRateDates?.length
    && report.cashInterest.total !== null && report.cashActivities.totals !== null
    && !report.cashActivities.totals?.missingDates.length
    && report.lots.every(lot => lot.status !== 'Missing EUR rate' && (lot.status !== 'Included' || Number.isFinite(lot.gain)))
    && report.cashActivities.rows.every(row => row.treatment !== 'Missing EUR rate');
  const rows: GermanFilingRow[] = [];
  const add = (id: string, label: string, form: 'KAP' | 'KAP-INV', line: number | string | undefined, value: number | null) =>
    rows.push({ id, label, field: lines && line !== undefined ? `Anlage ${form}\nZeile ${line}` : 'Formular prüfen', amount: ready ? value : null });
  const needsReview = (symbol: string) => !!report.classifications?.[symbol]?.filingReview;
  const includedLots = report.lots.filter(lot => lot.status === 'Included');
  const includedDividends = report.cashActivities.rows.filter(row => row.treatment === 'Included dividend');
  const lots = includedLots.filter(lot => !needsReview(lot.symbol));
  const dividends = includedDividends.filter(row => !needsReview(row.symbol));
  const nonFund = lots.filter(lot => !isFund(lot.instrument));
  const sum = (values: (number | null)[]) => values.every(value => value !== null && Number.isFinite(value))
    ? values.reduce<number>((total, value) => total + value!, 0) : null;
  add('income', 'Ausländische Erträge ohne Fonds\ninkl. Dividenden und Guthabenzinsen', 'KAP', lines?.income,
    sum([...nonFund.map(lot => lot.gain), ...dividends.filter(row => !isFund(row.instrument)).map(row => row.amount), report.cashInterest.total]));
  add('stock-gains', 'Darin: Aktiengewinne (positive Verkäufe)', 'KAP', lines?.stockGains,
    sum(nonFund.filter(lot => lot.instrument === 'stock').map(lot => Math.max(0, lot.gain!))));
  add('other-losses', 'Darin: sonstige Verluste (positiver Betrag)', 'KAP', lines?.otherLosses,
    sum(nonFund.filter(lot => lot.instrument !== 'stock').map(lot => Math.max(0, -lot.gain!))));
  add('stock-losses', 'Darin: Aktienverluste (positiver Betrag)', 'KAP', lines?.stockLosses,
    sum(nonFund.filter(lot => lot.instrument === 'stock').map(lot => Math.max(0, -lot.gain!))));
  const hasFunds = Object.values(report.instruments).some(isFund)
    || report.lots.some(lot => isFund(lot.instrument)) || dividends.some(row => isFund(row.instrument));
  for (const fund of funds) {
    const sales = lots.filter(lot => lot.instrument === fund.instrument && lot.direction === 'long');
    const payments = dividends.filter(row => row.instrument === fund.instrument);
    if (payments.length) add(`${fund.instrument}-dividends`, `Ausschüttungen: ${fund.name}`, 'KAP-INV', fund.distribution, sum(payments.map(row => row.amount)));
    if (sales.length) add(`${fund.instrument}-sales`, `Veräußerungssaldo: ${fund.name}`, 'KAP-INV', fund.sale, sum(sales.map(lot => lot.gain)));
  }
  if (hasFunds) add('advance', 'Vorabpauschalen (nicht ermittelt)', 'KAP-INV', '9–13', null);
  const dividendSymbols = new Map(includedDividends.map(row => [row.id, row.symbol]));
  const reviewCredit = report.cashActivities.rows.filter(row => needsReview(row.symbol)
    || needsReview(dividendSymbols.get(row.matchedDividendId ?? '') ?? '')).reduce((total, row) => total + row.creditCandidate, 0);
  add('credit', 'Anrechenbare ausländische Steuer\nvor jährlicher Anrechnungsgrenze', 'KAP', lines?.credit,
    report.cashActivities.totals ? Math.max(0, report.cashActivities.totals.foreignCredit - reviewCredit) : null);
  add('allowance', 'Anderweitig genutzter Sparer-Pauschbetrag', 'KAP', lines?.allowance, amount(report.inputs.allowanceUsed, 0, report.inputs.joint ? 2000 : 1000));
  const fundShorts = lots.filter(lot => isFund(lot.instrument) && lot.direction === 'short');
  const shortSymbols = [...new Set(fundShorts.map(lot => lot.symbol))].sort();
  if (fundShorts.length) rows.push({ id: 'fund-shorts', label: `Fonds-Leerverkäufe (separat zuordnen)\n${shortSymbols.join(', ')}`, field: 'Zuordnung prüfen', amount: ready ? sum(fundShorts.map(lot => lot.gain)) : null });
  const reviewSymbols = [...new Set([...includedLots, ...includedDividends].map(row => row.symbol).filter(needsReview))].sort();
  for (const symbol of reviewSymbols) rows.push({ id: `product-review-${symbol}`, label: `Sonderprodukt: ${symbol} (separat zuordnen)`, field: 'Zuordnung prüfen',
    amount: ready ? sum([...includedLots.filter(lot => lot.symbol === symbol).map(lot => lot.gain),
      ...includedDividends.filter(row => row.symbol === symbol).map(row => row.amount)]) : null });
  if (reviewCredit) rows.push({ id: 'product-credit-review', label: 'Quellensteuer auf Sonderprodukte (separat prüfen)', field: 'Zuordnung prüfen', amount: ready ? reviewCredit : null });

  // The oldest imported source limits the report even when it is exported later.
  const timestamps = [Date.parse(report.generatedAt), report.historyCheckedAt, report.cashInterest.checkedAt, report.cashActivities.checkedAt]
    .filter((time): time is number => time !== undefined && Number.isFinite(time));
  const asOf = timestamps.length ? new Date(Math.min(...timestamps)).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin' }) : 'unbekannt';
  const cutoffYear = timestamps.length ? Number(new Intl.DateTimeFormat('en', { year: 'numeric', timeZone: 'Europe/Berlin' }).format(Math.min(...timestamps))) : null;
  const interim = cutoffYear === null || cutoffYear <= report.year;
  const notes = [
    'Die Zeilen beziehen sich auf das Steuerjahr, nicht auf das Abgabejahr. Nur Beträge dieses Depots; weitere Depots und persönliche Besonderheiten ergänzen. EUR-Beträge sind auf Cent gerundet.',
    `Anlage KAP ${lines?.income ?? '(Erträge)'} enthält den Saldo ohne Fonds. Die drei Darin-Zeilen sind zusätzliche Aufschlüsselungen, keine weiteren Erträge. Gewinne und Verluste werden je verkauftem FIFO-Lot getrennt summiert, nach Handelskosten.`,
    'Verlustvorträge, Sparer-Pauschbetrag und manuelle Nettoanpassungen mindern die obigen Ertragsfelder nicht. Diese Eingaben beeinflussen nur die Steuerschätzung; das Finanzamt nimmt die Verrechnung vor.',
    `Sparer-Pauschbetrag: Der Eingabewert gehört nur dann in KAP ${lines?.allowance ?? '(Pauschbetrag)'}, wenn er bei hier nicht erklärten Erträgen bereits genutzt wurde. Bei Günstigerprüfung ist dieses Feld nicht auszufüllen; Angaben anderer Banken abgleichen.`,
    `Ausländische Steuer: geschätzter anrechenbarer Betrag nach Erstattungen und angenommener DBA-/Teilfreistellungsgrenze, vor der jährlichen deutschen Steuergrenze. Nachweise und Erstattungsansprüche prüfen. Keine deutsche Kapitalertragsteuer; die Steuerschätzung gehört nicht in KAP ${lines?.withheld ?? '(Steuerabzug)'}.`,
  ];
  if (hasFunds) notes.push('KAP-INV: Ausschüttungen einschließlich Quellensteuer und Verkaufssalden vor Teilfreistellung; das Finanzamt berücksichtigt die Teilfreistellung. Vorabpauschalen und deren Abzug bei Verkäufen sind nicht ermittelt. Frühere Vorabpauschalen, Alt-Anteile und Fondsart vor Übernahme ergänzen bzw. prüfen.');
  if (lots.some(lot => lot.instrument === 'fund') || dividends.some(row => row.instrument === 'fund')) notes.push('* Nicht näher klassifizierte Fonds werden vorläufig als sonstige Investmentfonds (0 % Teilfreistellung) zugeordnet. Dies ist eine Annahme aus der Instrumenteneinstufung, kein Nachweis der Fondsart.');
  if (fundShorts.length) notes.push(`Fonds-Leerverkäufe (${shortSymbols.join(', ')}): Verkauf vor späterer Eindeckung im FIFO-Verlauf. Sie sind in der Steuerschätzung enthalten, aber weder in KAP noch KAP-INV automatisch zugeordnet. Eine geprüfte Fondsidentität löst diese Frage nicht. Den separat ausgewiesenen Saldo steuerlich zuordnen; die Ertragsfelder sind insoweit unvollständig.`);
  if (reviewSymbols.length) notes.push(`Sonderprodukte (${reviewSymbols.join(', ')}): Identität anhand Emittentenunterlagen geprüft; die deutsche steuerliche Behandlung ist damit nicht geklärt. Die Beträge bleiben ohne Teilfreistellung in der allgemeinen Wertpapierschätzung enthalten, werden aber keinem Ertragsfeld automatisch zugeordnet. Auch die Steuerhöhe kann nach Prüfung abweichen. Manuelle Instrumenteneinstufungen ersetzen diese Annahme.`);
  if (lots.some(lot => lot.direction === 'short' && lot.instrument === 'stock')) notes.push('Geschlossene Aktien-Leerverkäufe folgen hier der Aktien-Einstufung der Schätzung. Eindeckungszeitpunkt, Leihkosten und Ausgleichszahlungen prüfen.');
  if (report.inputs.germanyAdjustment !== '0' || report.inputs.germanyOtherAdjustment !== '0') notes.push(`Manuelle Nettoanpassungen (Aktien: ${report.inputs.germanyAdjustment} EUR; sonstige: ${report.inputs.germanyOtherAdjustment} EUR) sind nicht automatisch einem Formularfeld zugeordnet. Belege auf Gewinne, Verluste und Fondsarten aufteilen und die betroffenen Felder ergänzen.`);
  if (report.excludedLots || report.unsupportedFills.length || report.salesWithoutPriorBuy.length || report.invalidFills
    || report.cashActivities.rows.some(row => /Review|Excluded|Return of capital/.test(row.treatment))) notes.push('Ausgeschlossene oder ungeklärte Vorgänge sind nicht ergänzt. Die Ausnahmen im Bericht vor Abgabe abgleichen; offene Shorts sind noch keine realisierten Gewinne.');
  if (!lines) notes.unshift('Für dieses Steuerjahr ist keine geprüfte Zeilenzuordnung hinterlegt. Formularfelder anhand der amtlichen Anleitung bestimmen.');
  return { rows, notes, ready, interim, asOf, lines,
    source: lines ? { title: `ELSTER: Anleitung ${report.year}, Anlage KAP / KAP-INV`, url: `https://www.elster.de/eportal/helpGlobal?themaGlobal=help_est_ufa_10_${report.year}` } : null };
}
