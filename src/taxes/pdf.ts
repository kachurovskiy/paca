import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { TaxReport } from './report';
import { instrumentLabels } from './instrument';
import { pdfSummary } from './pdf-summary';

const portraitWidth = 595.28, portraitHeight = 841.89, margin = 40, bottom = 48;
const ink = rgb(.075, .09, .13), muted = rgb(.35, .39, .44), accent = rgb(.12, .29, .72);
const pale = rgb(.95, .96, .98), line = rgb(.85, .87, .91);
const decimal = (value: number | null) => value === null ? 'Unavailable' : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Local, text-based PDF. No browser printing, external fonts, uploads or remote rendering. */
export async function taxReportPdf(report: TaxReport, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted();
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  // PDF's simple Tj text operator does not apply the font's kerning pairs.
  // Measure the glyph advances that readers actually use, including right-aligned headers.
  const advances = new Map<string, number>();
  const textWidth = (text: string, size: number, font: PDFFont) => [...text].reduce((sum, char) => {
    const key = font.name + char;
    let advance = advances.get(key);
    if (advance === undefined) { advance = font.widthOfTextAtSize(char, 1); advances.set(key, advance); }
    return sum + advance * size;
  }, 0);
  const supported = new Set(regular.getCharacterSet());
  // Keep unusual broker messages/IDs lossless and printable with the built-in font.
  // Standard Latin, German umlauts, euro, and punctuation are rendered directly.
  const printable = (value: string) => [...value.replace(/\r\n?/g, '\n')].map(char => char === '\n' || supported.has(char.codePointAt(0)!)
    ? char : `[U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}]`).join('');
  const title = `${report.approach === 'us' ? 'United States' : 'Germany'} | ${report.year}`;
  pdf.setTitle(`Paca tax calculation - ${title}`); pdf.setAuthor('paca'); pdf.setCreator('paca'); pdf.setLanguage('en-US');
  pdf.setSubject(`${report.status}; ${report.account.environment} account; best-effort investment estimate`);
  pdf.setCreationDate(new Date(report.generatedAt)); pdf.setModificationDate(new Date(report.generatedAt));
  let page!: PDFPage, y = 0; // Assigned by nextPage() before any drawing.
  let landscape = false, width = portraitWidth, height = portraitHeight, contentWidth = width - 2 * margin;
  const draw = (text: string, x: number, top: number, size: number, font = regular, color = ink) =>
    page.drawText(text, { x, y: top - size, size, font, color });
  const nextPage = (wide = landscape) => {
    landscape = wide; width = wide ? portraitHeight : portraitWidth; height = wide ? portraitWidth : portraitHeight;
    contentWidth = width - 2 * margin;
    signal?.throwIfAborted(); page = pdf.addPage([width, height]); y = height - 76;
    draw('paca / TAX CALCULATION', margin, height - 27, 9, bold, accent);
    const tag = `${title} / ${report.account.environment === 'paper' ? 'PAPER SIMULATION' : 'LIVE ACCOUNT'}`;
    draw(tag, width - margin - textWidth(tag, 8, regular), height - 28, 8, regular, muted);
    page.drawLine({ start: { x: margin, y: height - 47 }, end: { x: width - margin, y: height - 47 }, thickness: .6, color: line });
  };
  const ensure = (space: number) => { if (y - space < bottom) nextPage(); };
  const wrap = (value: string, available: number, size: number, font: PDFFont): string[] => {
    const result: string[] = [];
    for (const paragraph of printable(value).split('\n')) {
      let current = '';
      for (const word of paragraph.split(/ +/)) {
        const joined = current ? current + ' ' + word : word;
        if (textWidth(joined, size, font) <= available) { current = joined; continue; }
        if (current) { result.push(current); current = ''; }
        // Wrap even long IDs/URLs without truncating them or extending beyond a cell.
        for (const char of word) {
          if (current && textWidth(current + char, size, font) > available) { result.push(current); current = ''; }
          current += char;
        }
      }
      result.push(current);
    }
    return result;
  };
  const paragraph = (text: string, size = 10, font = regular, color = ink) => {
    for (const value of wrap(text, contentWidth, size, font)) { ensure(size * 1.45); draw(value, margin, y, size, font, color); y -= size * 1.45; }
    y -= 6;
  };
  const heading = (text: string) => { ensure(65); y -= 10; paragraph(text, 13, bold, accent); };
  const table = async (label: string, headers: string[], proportions: number[], rows: Iterable<string[]>, keepTogether = false, compact = false) => {
    const widths = proportions.map(value => contentWidth * value / proportions.reduce((sum, item) => sum + item, 0));
    const size = 9, leading = compact ? 11 : 12, padding = compact ? 6 : 12;
    const header = () => {
      const cells = headers.map((value, i) => wrap(value, widths[i] - 12, size, bold));
      const space = Math.max(...cells.map(cell => cell.length)) * leading + padding;
      ensure(space + 24);
      page.drawRectangle({ x: margin, y: y - space, width: contentWidth, height: space, color: pale });
      let x = margin;
      cells.forEach((cell, i) => { cell.forEach((value, n) => draw(value, x + 6, y - padding / 2 - n * leading, size, bold, muted)); x += widths[i]; });
      y -= space;
    };
    const records = keepTogether ? [...rows] : rows;
    if (keepTogether) {
      const required = 100 + [...records].reduce((sum, row) => sum + padding
        + Math.max(...row.map((value, i) => wrap(value, widths[i] - 12, size, regular).length)) * leading, 0);
      if (required < height - 160) ensure(required);
    }
    ensure(120); heading(label); header();
    const continueTable = () => { nextPage(); paragraph(`${label} (continued)`, 11, bold, accent); header(); };
    let rowIndex = 0;
    for (const row of records) {
      const cells = row.map((value, i) => wrap(value, widths[i] - 12, size, regular));
      const count = Math.max(...cells.map(cell => cell.length));
      const space = count * leading + padding;
      if (space <= height - 160 && y - space < bottom) continueTable();
      let offset = 0;
      while (offset < count) {
        const capacity = Math.floor((y - bottom - padding) / leading);
        if (capacity < 1) { continueTable(); continue; }
        const take = Math.min(capacity, count - offset), used = take * leading + padding;
        if (rowIndex % 2) page.drawRectangle({ x: margin, y: y - used, width: contentWidth, height: used, color: pale });
        let x = margin;
        cells.forEach((cell, i) => { cell.slice(offset, offset + take).forEach((value, n) => draw(value, x + 6, y - padding / 2 - n * leading, size)); x += widths[i]; });
        y -= used; page.drawLine({ start: { x: margin, y }, end: { x: width - margin, y }, thickness: .3, color: line });
        offset += take;
        if (offset < count) continueTable();
      }
      // Permit cancellation, account switching and the progress label to paint on large reports.
      if (++rowIndex % 25 === 0) { await new Promise(resolve => setTimeout(resolve, 0)); signal?.throwIfAborted(); }
    }
    if (!rowIndex) paragraph('None.', 9, regular, muted);
    y -= 10;
  };
  const money = (value: number | null) => `${report.currency} ${decimal(value)}`;
  const cash = report.cashActivities, totals = cash.totals;
  const summary = pdfSummary(report);
  nextPage();
  if (report.approach === 'germany') {
    const estimate = report.completeHistory && report.cashInterest.complete && cash.complete && !report.blockers.length && report.estimate && 'capital' in report.estimate ? report.estimate : null;
    const euro = (value: number | undefined) => value === undefined ? 'Nicht verfügbar'
      : `${value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Euro`;
    paragraph(`Steuerübersicht ${report.year}`, 22, bold);
    paragraph('BEST EFFORT · SCHÄTZUNG', 10, bold, accent);
    paragraph('Jahresübersicht im Stil einer Steuerbescheinigung', 11, regular, muted);
    if (report.account.environment === 'paper') paragraph('PAPER-KONTO: simulierte Trades ohne steuerliche Wirkung.', 10, bold);
    paragraph(estimate ? 'Berechnete Beträge für Trades, Dividenden und Guthabenzinsen dieses Depots.'
      : 'Unvollständige Berechnung. Beträge sind noch nicht verfügbar; offene Punkte folgen in den Berechnungsdetails.', 10);
    y -= 10;
    // Keep the five familiar certificate rows on the cover, ahead of variable-length
    // account IDs, import errors and the detailed audit trail. These are modeled
    // amounts, not evidence of tax withheld or direct Anlage KAP field mappings.
    const rows: [string, string, number | undefined][] = [
      ['Höhe der Kapitalerträge', 'Erträge nach Transaktionskosten, Verlustverrechnung und Teilfreistellungen, vor Sparer-Pauschbetrag.', estimate ? Math.max(0, estimate.net) : undefined],
      ['Höhe des in Anspruch genommenen Sparer-Pauschbetrages', 'In dieser Berechnung berücksichtigt; anderweitig genutzte Beträge sind bereits abgezogen.', estimate?.allowanceApplied],
      ['Kapitalertragsteuer', 'Berechnet nach anrechenbarer ausländischer Steuer; kein bescheinigter Steuerabzug.', estimate?.capital],
      ['Solidaritätszuschlag', 'Berechneter Zuschlag zur Kapitalertragsteuer.', estimate?.solidarity],
      ['Kirchensteuer zur Kapitalertragsteuer', 'Berechnet mit dem gewählten Kirchensteuersatz.', estimate?.church],
    ];
    if (totals && totals.withholding !== 0) rows.push(
      ['Ausländischer Steuerabzug laut Alpaca', 'Importierte Einbehalte abzüglich Erstattungen; kein deutscher Steuerabzug.', totals.withholding],
      ['Angerechnete ausländische Steuer', 'Geschätzte Anrechnung unter Beachtung der angesetzten Grenzen.', estimate?.foreignTaxCredit]);
    const amountWidth = 135, divider = width - margin - amountWidth;
    for (const [label, note, value] of rows) {
      const labels = wrap(label, contentWidth - amountWidth - 16, 10, regular);
      const notes = wrap(note, contentWidth - amountWidth - 16, 8, regular);
      const amounts = wrap(euro(value), amountWidth - 16, 10, regular);
      const space = Math.max(labels.length * 14 + 4 + notes.length * 11, amounts.length * 14) + 18;
      page.drawRectangle({ x: margin, y: y - space, width: contentWidth, height: space, borderColor: line, borderWidth: .6 });
      page.drawLine({ start: { x: divider, y }, end: { x: divider, y: y - space }, thickness: .6, color: line });
      labels.forEach((value, i) => draw(value, margin + 8, y - 9 - i * 14, 10));
      notes.forEach((value, i) => draw(value, margin + 8, y - 13 - labels.length * 14 - i * 11, 8, regular, muted));
      amounts.forEach((value, i) => draw(value, width - margin - 8 - textWidth(value, 10, regular), y - 9 - i * 14, 10));
      y -= space;
    }
    y -= 18;
    paragraph(`Geschätzte Steuerbelastung insgesamt: ${euro(estimate?.tax)}`, 12, bold);
    paragraph('Keine amtliche Steuerbescheinigung. Die Steuerbeträge sind Schätzungen und kein Nachweis einbehaltener oder gezahlter Steuern.', 9, regular, muted);
    paragraph('Importierte Dividenden, Guthabenzinsen, Handelskosten und anrechenbare Quellensteuer sind berücksichtigt. Transfergebühren sind separat ausgewiesen. Details und offene Positionen folgen.', 9, regular, muted);
    nextPage();
  }
  paragraph('Annual investment estimate', 22, bold);
  paragraph('BEST EFFORT', 10, bold, accent);
  paragraph(title, 14, regular, muted);
  paragraph(report.status.toUpperCase(), 10, bold, accent);
  if (report.account.environment === 'paper') paragraph('PAPER ACCOUNT: simulated trades, not taxable activity.', 10, bold);
  paragraph(report.assumptions[0]);
  paragraph(report.estimate ? money('remainingTax' in report.estimate ? report.estimate.remainingTax : report.estimate.tax) : 'Tax estimate unavailable', 26, bold);
  paragraph('Estimated tax remaining after applicable withholding / credits. No automatic refund is claimed.', 9, regular, muted);
  paragraph(`Account: ${report.account.broker} / ${report.account.id} / ${report.account.environment}`, 9);
  paragraph('Annual tax summary. Download JSON for the complete transaction records, broker identifiers, fee allocations and individual exchange rates.', 9, regular, muted);
  paragraph(`Generated: ${report.generatedAt}\nHistory checked: ${report.historyCheckedAt === undefined ? 'Not checked' : new Date(report.historyCheckedAt).toISOString()}
Import: ${report.completeHistory ? 'Complete' : 'Incomplete'}; status: ${report.historyStatus ?? 'Unknown'}; basis: ${report.basisMethod}; currency: ${report.currency}`, 9);
  if (report.historyError) paragraph(`History refresh error: ${report.historyError}`, 9);
  const pending = report.lots.length - report.includedLots - report.excludedLots;
  paragraph(`${report.lots.length} matched lots: ${report.includedLots} included / ${report.excludedLots} excluded / ${pending} pending.
${report.unsupportedFills.length} unsupported fills; ${report.salesWithoutPriorBuy.length} sales without prior buys; ${report.invalidFills} invalid or conflicting fills.`, 9);
  if (report.blockers.length) { heading('Items requiring review'); report.blockers.forEach(value => paragraph(value, 9)); }
  if (report.estimate) {
    const estimate = report.estimate;
    const totals = [['Realized trading gain after fees', money(report.grossGains!.shortTerm + report.grossGains!.longTerm)],
      ['Cash interest income', money(report.cashInterest.total)], ['Taxable income after inputs', money(estimate.taxable)]];
    if ('shortNet' in estimate) totals.push(['Short-term gain after netting', money(estimate.shortNet)], ['Long-term gain after netting', money(estimate.longNet)],
      ['Tax on interest income', money(estimate.interestTax)], ['Tax on dividends', money(estimate.dividendTax)], ['Federal withholding applied', money(estimate.withholdingApplied)],
      ['Estimated tax remaining', money(estimate.remainingTax)], ['Excess withholding (review, not a claimed refund)', money(estimate.excessWithholding)],
      ['Potential ordinary-income deduction, up to', money(estimate.deduction)], ['Loss after maximum deduction (before carryover worksheet)', money(estimate.remainingLoss)]);
    else totals.push(['Shares after stock-loss inputs', money(estimate.stockNet)], ['Other investments and interest after general-loss inputs', money(estimate.otherNet)],
      ['Allowance applied', money(estimate.allowanceApplied)], ['Capital-income tax', money(estimate.capital)],
      ['Solidarity surcharge', money(estimate.solidarity)], ['Church tax', money(estimate.church)],
      ['German tax before foreign credit', money(estimate.taxBeforeCredit)], ['Foreign tax credit applied', money(estimate.foreignTaxCredit)], ['Unused foreign credit (review)', money(estimate.unusedForeignTax)],
      ['Remaining stock loss', money(estimate.remainingLoss)], ['Remaining general loss', money(estimate.remainingOtherLoss)]);
    totals.push(['Estimated tax', money(estimate.tax)]);
    await table('Calculation summary', ['Item', 'Amount'], [3, 1], totals, true);
  }
  if (report.germanBuckets) await table('German investment categories', ['Category', 'EUR'], [3, 1], [
    ['Share gains before loss inputs', money(report.germanBuckets.stockGain)], ['Other gains after fund exemptions', money(report.germanBuckets.otherGain)],
    ['Fund exemption adjustment', money(report.germanBuckets.exemptionReduction)],
    ['Cash interest in general income (no fund exemption)', money(report.cashInterest.total)],
  ]);
  const input = report.inputs;
  const inputs = report.approach === 'us' ? [
    ['Short-term scenario rate (%)', input.shortRate], ['Long-term scenario rate (%)', input.longRate],
    ['Interest income scenario rate (%)', input.interestRate],
    ['Ordinary dividend rate (%)', input.dividendRate], ['Verified qualified dividends (USD)', input.qualifiedDividends],
    ['Short-term loss carryforward (USD)', input.shortLoss], ['Long-term loss carryforward (USD)', input.longLoss],
    ['Short-term net adjustment (USD)', input.shortAdjustment], ['Long-term net adjustment (USD)', input.longAdjustment],
    ['Married filing separately', input.separate ? 'Yes' : 'No'],
  ] : [
    ['Joint assessment', input.joint ? 'Yes' : 'No'], ['Annual allowance (EUR)', input.joint ? '2000' : '1000'],
    ['Allowance already used (EUR)', input.allowanceUsed], ['Stock-loss carryforward (EUR)', input.stockLoss],
    ['Net stock-gain adjustment (EUR)', input.germanyAdjustment], ['Church tax (%)', input.church],
    ['General investment-loss carryforward (EUR)', input.otherLoss], ['Net other-investment adjustment (EUR)', input.germanyOtherAdjustment],
  ];
  await table('Calculation inputs', ['Setting', 'Value'], [3, 1], inputs.map(([label, value]) => [label, value || '(empty)']), true);
  paragraph(report.approach === 'us'
    ? 'Net capital-gain categories including capital distributions, then apply scenario rates. Add interest and dividends, then subtract applicable federal withholding. No tax benefit is subtracted for a net capital loss.'
    : 'Capital-income tax = (taxable income - 4 x eligible foreign tax credit) / (4 + church-tax rate as a decimal). Solidarity and church tax use that reduced tax.', 9);
  if (report.missingExchangeRateDates?.length) {
    heading('Missing EUR rates'); paragraph(report.missingExchangeRateDates.join(', '), 9);
  }
  heading('Cash interest');
  const interest = report.cashInterest;
  paragraph(`Interest import: ${interest.complete ? 'complete' : 'incomplete'}; checked: ${interest.checkedAt ? new Date(interest.checkedAt).toISOString() : 'Not checked'}.`, 9);
  if (interest.error) paragraph(interest.error, 9);
  paragraph(`Included positive INT payments: USD ${decimal(interest.totalUsd)}; report currency: ${money(interest.total)}.`, 9);
  paragraph('Negative INT entries are retained for review. Interest withholding also appears in the tax-paid overview; it does not reduce gross interest. Broker payment dates are used; reconcile corrections and withholding against statements.', 9);
  if (summary.interest.length) await table('Monthly interest summary', ['Month', 'Treatment', 'Entries', 'USD', report.currency], [70, 180, 55, 105, 105],
    summary.interest.map(row => [row.month, row.treatment, String(row.count), decimal(row.usd), decimal(row.amount)]), false, true);
  else paragraph(interest.complete ? `No interest activities returned for ${report.year}.` : 'Interest coverage is unknown.', 9);
  heading('Dividends, expenses and tax already paid');
  paragraph(`Cash activity import: ${cash.complete ? 'complete' : 'incomplete'}; checked: ${cash.checkedAt ? new Date(cash.checkedAt).toISOString() : 'Not checked'}.`, 9);
  if (cash.error) paragraph(cash.error, 9);
  if (totals) await table('Cash income and expenses', ['Item', report.currency], [3, 1], [
    ['Gross included dividends / distributions (before withholding)', money(totals.grossDividends)],
    ['Dividends after selected fund exemptions', money(totals.taxableDividends)],
    ['Tax withheld, net of refunds', money(totals.withholding)],
    ['Trading fees paid this year', money(totals.feesPaid.trading)], ['Trading fees in included realized lots', money(cash.realizedTradingFees)],
    ['Transfer / conversion fees paid (cash cost, no automatic deduction)', money(totals.feesPaid.transfer)],
    ['Other fees paid (cash cost, review deduction)', money(totals.feesPaid.other)],
  ], true);
  else paragraph('Cash income, expense and withholding coverage is incomplete.', 9);
  if (summary.dividends.length) {
    nextPage(true);
    await table('Annual dividends by instrument', ['Instrument / treatment', 'Income / status', 'Entries', 'Gross USD', `Gross ${report.currency}`, `Taxable ${report.currency}`],
      [210, 210, 45, 85, 100, 100], summary.dividends.map(row => [
        `${row.symbol} / ${instrumentLabels[row.instrument]}`, `${row.type} / ${row.treatment}`, String(row.count), decimal(row.usd), decimal(row.amount), decimal(row.taxable),
      ]), false, true);
  }
  if (summary.withholding.length) {
    paragraph('Withholding is shown separately from gross income. Positive amounts are tax paid; negative amounts are refunds. Credit candidates are before annual limits; the calculation summary shows the credit actually used. Entries requiring review are counted separately.', 9);
    await table('Monthly withholding summary', ['Month / type', 'Status / entries', 'Tax paid USD', `Tax paid ${report.currency}`, `Credit candidate ${report.currency}`, 'Review entries'],
      [95, 110, 85, 85, 100, 70], summary.withholding.map(row => [
        `${row.month} / ${row.type}`, `${row.status} / ${row.count}`, decimal(row.usd), decimal(row.amount), report.approach === 'germany' ? decimal(row.candidate) : 'See federal payment total', String(row.review),
      ]), false, true);
  }
  if (summary.fees.length) {
    paragraph('Cash fees paid this year differ from fees assigned to realized trades, which can include earlier purchase fees. Trading fees are already included in cost basis or net proceeds. Fees on open positions wait until realization; transfer and other account costs have no automatic deduction.', 9);
    await table('Monthly fees by category', ['Month / category', 'Treatment / status', 'Entries', 'Cost USD', `Cost ${report.currency}`], [130, 180, 55, 75, 75],
      summary.fees.map(row => [`${row.month} / ${row.category}`, `${row.treatment} / ${row.status}`, String(row.count), decimal(row.usd), decimal(row.amount)]), false, true);
  }
  const included = summary.trades.filter(row => row.status === 'Included');
  const instrument = (row: typeof summary.trades[number]) => `${row.symbol} / ${instrumentLabels[row.instrument]}${report.classifications?.[row.symbol]?.source === 'manual' ? ' (manual)' : ''}`;
  if (included.length) {
    nextPage(true);
    paragraph('Annual realized trading totals', 15, bold, accent);
    paragraph(`All ${report.includedLots} included matched lots contribute to these instrument totals. Cost and proceeds include trading fees. Long and short positions stay separate${report.approach === 'us' ? ', as do short-term and long-term gains' : ''}. Manual classifications are marked.`, 9);
    if (report.approach === 'germany') paragraph('Each purchase and sale is converted separately into EUR using its transaction-date rate. Totals sum those converted amounts; they do not use an average exchange rate.', 9);
    await table('Trading totals by instrument', ['Instrument / treatment', 'Position', 'Lots', `Cost ${report.currency}`, `Proceeds ${report.currency}`, `Gain ${report.currency}`, `After exemption ${report.currency}`],
      [200, 90, 45, 95, 95, 95, 110], included.map(row => [instrument(row),
        `${row.direction === 'short' ? 'Short' : 'Long'}${report.approach === 'us' ? ` / ${row.term}-term` : ''}`, String(row.count),
        decimal(row.cost), decimal(row.proceeds), decimal(row.gain), decimal(row.taxableGain),
      ]), false, true);
  }
  const excluded = summary.trades.filter(row => row.status !== 'Included');
  if (excluded.length) await table('Trading exceptions', ['Instrument / treatment', 'Reason', 'Lots', 'Quantity'], [220, 180, 50, 65],
    excluded.map(row => [instrument(row), row.status, String(row.count), String(row.qty)]), false, true);
  if (summary.unsupported.length) await table('Unsupported instruments (excluded)', ['Symbol / side', 'Entries', 'Quantity'], [300, 90, 125],
    summary.unsupported.map(row => [`${row.symbol} / ${row.side}`, String(row.count), String(row.qty)]), false, true);
  if (summary.unmatched.length) {
    paragraph('Unmatched sales may be open short entries or missing acquisition history. No cost basis or gain is invented.', 9);
    await table('Unmatched sales / open shorts', ['Symbol', 'Entries', 'Remaining quantity'], [300, 90, 125],
      summary.unmatched.map(row => [row.symbol, String(row.count), String(row.qty)]), false, true);
  }
  const notes = [...new Set(report.lots.flatMap(lot => lot.assumptions))];
  if (notes.length) { heading('Trading assumptions'); notes.forEach(note => paragraph(note, 9)); }
  nextPage(false); heading('Method and limitations');
  report.assumptions.forEach((value, i) => paragraph(`${i + 1}. ${value}`));
  paragraph('Amounts are rounded for display; calculations retain precision until the tax components are rounded. PDF summaries and the full JSON export use the same calculation snapshot. Characters outside the built-in font are written as [U+codepoint].', 9, regular, muted);
  heading('Sources');
  for (const source of report.sources) { ensure(50); paragraph(source.title, 10, bold); paragraph(source.url, 8, regular, muted); }
  const pages = pdf.getPages();
  pages.forEach((value, index) => {
    page = value;
    const footer = `Page ${index + 1} of ${pages.length}`;
    draw('paca | Planning estimate - not a tax return', margin, 30, 8, regular, muted);
    draw(footer, value.getWidth() - margin - textWidth(footer, 8, regular), 30, 8, regular, muted);
  });
  signal?.throwIfAborted();
  return pdf.save();
}
