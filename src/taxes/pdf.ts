import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { FxRate } from './ledger';
import type { TaxReport } from './report';
import { instrumentLabels } from './instrument';
import { germanPdfEvidence } from './pdf-evidence';

const portraitWidth = 595.28, portraitHeight = 841.89, margin = 40, bottom = 48;
const ink = rgb(.075, .09, .13), muted = rgb(.35, .39, .44), accent = rgb(.12, .29, .72);
const pale = rgb(.95, .96, .98), line = rgb(.85, .87, .91);
const decimal = (value: number | null) => value === null ? 'Unavailable' : value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const fxText = (rate?: FxRate) => rate ? `${rate.rate} EUR/USD; ${rate.source}; fixing ${rate.date}` : 'Missing';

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
    const size = 8, leading = compact ? 10 : 11, padding = compact ? 6 : 12;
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
  nextPage();
  if (report.approach === 'germany') {
    const estimate = report.completeHistory && report.cashInterest.complete && !report.blockers.length && report.estimate && 'capital' in report.estimate ? report.estimate : null;
    const euro = (value: number | undefined) => value === undefined ? 'Nicht verfügbar'
      : `${value.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} Euro`;
    paragraph(`Steuerübersicht ${report.year}`, 22, bold);
    paragraph('BEST EFFORT · SCHÄTZUNG', 10, bold, accent);
    paragraph('Jahresübersicht im Stil einer Steuerbescheinigung', 11, regular, muted);
    if (report.account.environment === 'paper') paragraph('PAPER-KONTO: simulierte Trades ohne steuerliche Wirkung.', 10, bold);
    paragraph(estimate ? 'Berechnete Beträge für die einbezogenen Trades und Guthabenzinsen dieses Depots.'
      : 'Unvollständige Berechnung. Beträge sind noch nicht verfügbar; offene Punkte folgen in den Berechnungsdetails.', 10);
    y -= 10;
    // Keep the five familiar certificate rows on the cover, ahead of variable-length
    // account IDs, import errors and the detailed audit trail. These are modeled
    // amounts, not evidence of tax withheld or direct Anlage KAP field mappings.
    const rows: [string, string, number | undefined][] = [
      ['Höhe der Kapitalerträge', 'Trades und Guthabenzinsen nach Verlustverrechnung und Teilfreistellungen, vor Sparer-Pauschbetrag.', estimate ? Math.max(0, estimate.net) : undefined],
      ['Höhe des in Anspruch genommenen Sparer-Pauschbetrages', 'In dieser Berechnung berücksichtigt; anderweitig genutzte Beträge sind bereits abgezogen.', estimate?.allowanceApplied],
      ['Kapitalertragsteuer', 'Berechnete Steuer, kein bescheinigter Steuerabzug.', estimate?.capital],
      ['Solidaritätszuschlag', 'Berechneter Zuschlag zur Kapitalertragsteuer.', estimate?.solidarity],
      ['Kirchensteuer zur Kapitalertragsteuer', 'Berechnet mit dem gewählten Kirchensteuersatz.', estimate?.church],
    ];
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
    paragraph('Importierte Guthabenzinsen sind einbezogen. Dividenden und weitere nicht erfasste Erträge fehlen. Berechnungsdetails, Zinszahlungen und offene Positionen folgen auf den nächsten Seiten.', 9, regular, muted);
    nextPage();
  }
  paragraph('Annual investment estimate', 22, bold);
  paragraph('BEST EFFORT', 10, bold, accent);
  paragraph(title, 14, regular, muted);
  paragraph(report.status.toUpperCase(), 10, bold, accent);
  if (report.account.environment === 'paper') paragraph('PAPER ACCOUNT: simulated trades, not taxable activity.', 10, bold);
  paragraph(report.assumptions[0]);
  paragraph(report.estimate ? money(report.estimate.tax) : 'Tax estimate unavailable', 26, bold);
  paragraph('Tax on included trades and cash interest, before unentered adjustments.', 9, regular, muted);
  paragraph(`Account: ${report.account.broker} / ${report.account.id} / ${report.account.environment}`, 9);
  paragraph(`Generated: ${report.generatedAt}\nHistory checked: ${report.historyCheckedAt === undefined ? 'Not checked' : new Date(report.historyCheckedAt).toISOString()}
Import: ${report.completeHistory ? 'Complete' : 'Incomplete'}; status: ${report.historyStatus ?? 'Unknown'}; basis: ${report.basisMethod}; currency: ${report.currency}`, 9);
  if (report.historyError) paragraph(`History refresh error: ${report.historyError}`, 9);
  const pending = report.lots.length - report.includedLots - report.excludedLots;
  paragraph(`${report.lots.length} matched lots: ${report.includedLots} included / ${report.excludedLots} excluded / ${pending} pending.
${report.unsupportedFills.length} unsupported fills; ${report.salesWithoutPriorBuy.length} sales without prior buys; ${report.invalidFills} invalid or conflicting fills.`, 9);
  if (report.blockers.length) { heading('Items requiring review'); report.blockers.forEach(value => paragraph(value, 9)); }
  if (report.estimate) {
    const estimate = report.estimate;
    const totals = [['Gross realized gain', money(report.grossGains!.shortTerm + report.grossGains!.longTerm)],
      ['Cash interest income', money(report.cashInterest.total)], ['Taxable income after inputs', money(estimate.taxable)]];
    if ('shortNet' in estimate) totals.push(['Short-term gain after netting', money(estimate.shortNet)], ['Long-term gain after netting', money(estimate.longNet)],
      ['Tax on interest income', money(estimate.interestTax)], ['Potential ordinary-income deduction, up to', money(estimate.deduction)], ['Loss after maximum deduction (before carryover worksheet)', money(estimate.remainingLoss)]);
    else totals.push(['Shares after stock-loss inputs', money(estimate.stockNet)], ['Other investments and interest after general-loss inputs', money(estimate.otherNet)],
      ['Allowance applied', money(estimate.allowanceApplied)], ['Capital-income tax', money(estimate.capital)],
      ['Solidarity surcharge', money(estimate.solidarity)], ['Church tax', money(estimate.church)], ['Remaining stock loss', money(estimate.remainingLoss)], ['Remaining general loss', money(estimate.remainingOtherLoss)]);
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
    ? 'Net each capital-gain category, offset opposite-sign balances, then apply the selected scenario rates. Add paid cash interest at its separate ordinary-income rate. No tax benefit is subtracted for a net loss.'
    : 'Capital-income tax = taxable gain / (4 + church-tax rate as a decimal). Solidarity = 5.5% of that tax; church tax = the selected rate times that tax.', 9);
  if (report.missingExchangeRateDates?.length) {
    heading('Missing EUR rates'); paragraph(report.missingExchangeRateDates.join(', '), 9);
  }
  heading('Cash interest');
  const interest = report.cashInterest;
  paragraph(`Interest import: ${interest.complete ? 'complete' : 'incomplete'}; checked: ${interest.checkedAt ? new Date(interest.checkedAt).toISOString() : 'Not checked'}.`, 9);
  if (interest.error) paragraph(interest.error, 9);
  paragraph(`Included positive INT payments: USD ${decimal(interest.totalUsd)}; report currency: ${money(interest.total)}.`, 9);
  paragraph('Negative INT entries and INTNRA/INTTW withholding adjustments are retained below for review. They do not reduce income or estimated tax automatically. Broker payment dates are used; reconcile corrections and withholding against statements.', 9);
  if (interest.rows.length) await table('Interest payment evidence', ['Broker ID / date', 'Type / description', 'USD / report amount', 'FX / treatment'], [150, 125, 100, 140],
    interest.rows.map(row => [ `${row.id}\n${row.date}\nPayment: ${row.paymentDate}`, `${row.type} / ${row.status}\n${row.description}\n${row.symbol}`,
      `USD ${decimal(row.amountUsd)}\n${money(row.amount)}\nSource: ${row.amountSource}\nNet cash USD ${decimal(row.netAmountUsd)}${row.amountSource === 'sweep_qty' ? `\nSweep quantity: ${row.quantity}` : ''}`,
      `${report.approach === 'germany' ? fxText(row.fx) : 'USD (no conversion)'}\n${row.treatment}` ]), false, true);
  else paragraph(interest.complete ? `No interest activities returned for ${report.year}.` : 'Interest coverage is unknown.', 9);
  if (report.approach === 'us' && report.classifications && Object.keys(report.classifications).length) {
    await table('Instrument classifications', ['Symbol / treatment', 'Broker name', 'Source / reason'], [100, 210, 205],
      Object.entries(report.classifications).map(([symbol, item]) => [
        `${symbol}\n${instrumentLabels[item.treatment ?? 'other']}`, item.name || 'Unavailable',
        `${item.source}\n${item.reason}${item.checkedAt ? `\nChecked: ${new Date(item.checkedAt).toISOString()}` : ''}`,
      ]));
  }
  if (report.approach === 'germany') {
    const evidence = germanPdfEvidence(report);
    nextPage(true);
    paragraph('Lot references', 13, bold, accent);
    paragraph('Each lot references its entry and exit fills (F). Fill references give the full broker ID, execution timestamp, tax date and exchange-rate reference (R). L = long; S = short. Longs acquire at entry and dispose at exit; shorts dispose at entry and acquire at exit. The realized date is listed for every lot.', 9);
    await table('Categories and status codes', ['Code', 'Meaning'], [1, 7], [
      ...evidence.categories.map(({ ref, value }) => [ref, instrumentLabels[value]]),
      ...evidence.statuses.map(({ ref, value }) => [ref, value]),
    ], false, true);
    if (evidence.notes.length) await table('Lot assumptions', ['Note', 'Assumption'], [1, 10],
      evidence.notes.map(({ ref, value }) => [ref, value]), false, true);
    nextPage();
    await table('Matched sale lots', ['Lot / symbol', 'Entry / exit', 'Realized', 'Quantity', 'Cost USD', 'Proceeds USD', 'Cost EUR', 'Proceeds EUR', 'Gain EUR', 'After exemption EUR', 'Category / L-S / status', 'Notes'],
      [64, 64, 64, 48, 62, 62, 62, 62, 62, 62, 96, 44], evidence.lots.map(({ lot, number, entry, exit, category, status, notes }) => [
        `${number}. ${lot.symbol}`, `${entry} / ${exit}`, lot.realized, String(lot.qty), decimal(lot.costUsd), decimal(lot.proceedsUsd),
        decimal(lot.cost), decimal(lot.proceeds), decimal(lot.gain), decimal(lot.taxableGain), `${category} / ${lot.direction === 'short' ? 'S' : 'L'} / ${status}`, notes,
      ]), false, true);
    if (evidence.fills.length) {
      nextPage();
      await table('Matching fills', ['Ref', 'Broker fill ID', 'Execution timestamp (UTC offset retained)', 'Side', 'Tax date', 'FX ref'],
        [40, 280, 240, 50, 90, 50], evidence.fills.map(({ ref, value }) => [ref, value.id, value.timestamp, value.side, value.date, value.rate]), false, true);
      await table('Exchange rates', ['Ref', 'Transaction date', 'EUR per USD / source / fixing date'], [45, 100, 400],
        evidence.rates.map(({ ref, value }) => [ref, value.date, fxText(value.rate ?? undefined)]), false, true);
    }
    if (evidence.classifications.length) {
      await table('Instrument classifications', ['Symbol', 'Category', 'Broker name', 'Evidence'], [80, 60, 540, 70],
        evidence.classifications.map(item => [item.symbol, item.category, item.name, item.evidence]), false, true);
      await table('Classification evidence', ['Ref', 'Source', 'Checked at', 'Reason'], [40, 140, 180, 390],
        evidence.decisions.map(({ ref, value }) => [ref, value.source, value.checkedAt ? new Date(value.checkedAt).toISOString() : 'Not checked', value.reason]), false, true);
    }
  } else {
    nextPage();
    await table('Matched sale lots', ['Lot / symbol', 'Acquired / disposed / realized', 'Quantity', `Cost ${report.currency}`, `Proceeds ${report.currency}`, `Gain ${report.currency}`, 'Status / term'],
      [55, 85, 45, 70, 70, 70, 120], report.lots.map((lot, i) => [
        `${i + 1}. ${lot.symbol}`, `${lot.acquired}\n${lot.disposed}\n${lot.realized}`, String(lot.qty), decimal(lot.cost), decimal(lot.proceeds), decimal(lot.gain),
        `${lot.status}\n${lot.direction} / ${lot.term}-term`,
      ]));
    if (report.lots.length) {
      nextPage();
      await table('Matching and conversion details', ['Lot / symbol', 'Fill IDs and execution timestamps (UTC offsets retained)', 'Original USD amounts', 'EUR conversion'],
        [55, 195, 95, 170], report.lots.map((lot, i) => [
          `${i + 1}. ${lot.symbol}`, `Entry: ${lot.entryId}\n${lot.openedAt}\nExit: ${lot.exitId}\n${lot.closedAt}`,
          `Cost: ${decimal(lot.costUsd)}\nProceeds: ${decimal(lot.proceedsUsd)}`,
          `${instrumentLabels[lot.instrument]}\nNo FX conversion (USD)\n${lot.assumptions.join(' ')}`,
        ]));
    }
  }
  if (report.unsupportedFills.length) await table('Unsupported fills (excluded)', ['Symbol / side', 'Execution timestamp', 'Quantity / price (USD)', 'Fill ID'], [120, 145, 95, 155],
    report.unsupportedFills.map(fill => [fill.symbol + ' / ' + fill.side, fill.transactionTime, `${fill.qty} / ${fill.price}`, fill.id]));
  if (report.salesWithoutPriorBuy.length) {
    paragraph('These quantities remain unmatched after considering later purchases. They may be open short entries or missing acquisition history; no cost basis or gain is invented.', 9);
    await table('Sales without prior buys (excluded)', ['Symbol', 'Execution timestamp', 'Unmatched qty / price (USD)', 'Fill ID'], [80, 145, 130, 160],
      report.salesWithoutPriorBuy.map(({ fill, qty }) => [fill.symbol, fill.transactionTime, `${qty} / ${fill.price}`, fill.id]));
  }
  nextPage(false); heading('Method and limitations');
  report.assumptions.forEach((value, i) => paragraph(`${i + 1}. ${value}`));
  paragraph('Amounts are rounded for display; calculations retain precision until the tax components are rounded. PDF and JSON use the same report snapshot. Characters outside the built-in font are written as [U+codepoint].', 9, regular, muted);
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
