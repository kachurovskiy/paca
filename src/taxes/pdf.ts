import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from 'pdf-lib';
import type { FxRate } from './ledger';
import type { TaxReport } from './report';
import { instrumentLabels } from './instrument';

const width = 595.28, height = 841.89, margin = 40, bottom = 48, contentWidth = width - 2 * margin;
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
  pdf.setSubject(`${report.status}; ${report.account.environment} account; best-effort trading estimate`);
  pdf.setCreationDate(new Date(report.generatedAt)); pdf.setModificationDate(new Date(report.generatedAt));
  let page: PDFPage, y = 0;
  const draw = (text: string, x: number, top: number, size: number, font = regular, color = ink) =>
    page.drawText(text, { x, y: top - size, size, font, color });
  const nextPage = () => {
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
  const table = async (label: string, headers: string[], proportions: number[], rows: Iterable<string[]>, keepTogether = false) => {
    const widths = proportions.map(value => contentWidth * value / proportions.reduce((sum, item) => sum + item, 0));
    const size = 8, leading = 11;
    const header = () => {
      const cells = headers.map((value, i) => wrap(value, widths[i] - 12, size, bold));
      const space = Math.max(...cells.map(cell => cell.length)) * leading + 12;
      ensure(space + 24);
      page.drawRectangle({ x: margin, y: y - space, width: contentWidth, height: space, color: pale });
      let x = margin;
      cells.forEach((cell, i) => { cell.forEach((value, n) => draw(value, x + 6, y - 6 - n * leading, size, bold, muted)); x += widths[i]; });
      y -= space;
    };
    const records = keepTogether ? [...rows] : rows;
    if (keepTogether) {
      const required = 100 + [...records].reduce((sum, row) => sum + 12
        + Math.max(...row.map((value, i) => wrap(value, widths[i] - 12, size, regular).length)) * leading, 0);
      if (required < height - 160) ensure(required);
    }
    ensure(120); heading(label); header();
    const continueTable = () => { nextPage(); paragraph(`${label} (continued)`, 11, bold, accent); header(); };
    let rowIndex = 0;
    for (const row of records) {
      const cells = row.map((value, i) => wrap(value, widths[i] - 12, size, regular));
      const count = Math.max(...cells.map(cell => cell.length));
      const space = count * leading + 12;
      if (space <= height - 160 && y - space < bottom) continueTable();
      let offset = 0;
      while (offset < count) {
        const capacity = Math.floor((y - bottom - 12) / leading);
        if (capacity < 1) { continueTable(); continue; }
        const take = Math.min(capacity, count - offset), used = take * leading + 12;
        if (rowIndex % 2) page.drawRectangle({ x: margin, y: y - used, width: contentWidth, height: used, color: pale });
        let x = margin;
        cells.forEach((cell, i) => { cell.slice(offset, offset + take).forEach((value, n) => draw(value, x + 6, y - 6 - n * leading, size)); x += widths[i]; });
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
  paragraph('Annual trading estimate', 22, bold);
  paragraph('BEST EFFORT', 10, bold, accent);
  paragraph(title, 14, regular, muted);
  paragraph(report.status.toUpperCase(), 10, bold, accent);
  if (report.account.environment === 'paper') paragraph('PAPER ACCOUNT: simulated trades, not taxable activity.', 10, bold);
  paragraph(report.assumptions[0]);
  paragraph(report.estimate ? money(report.estimate.tax) : 'Tax estimate unavailable', 26, bold);
  paragraph('Tax on included matched trades, before unentered adjustments.', 9, regular, muted);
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
    const totals = [['Gross realized gain', money(report.grossGains!.shortTerm + report.grossGains!.longTerm)], ['Taxable gain after inputs', money(estimate.taxable)]];
    if ('shortNet' in estimate) totals.push(['Short-term gain after netting', money(estimate.shortNet)], ['Long-term gain after netting', money(estimate.longNet)],
      ['Potential ordinary-income deduction, up to', money(estimate.deduction)], ['Loss after maximum deduction (before carryover worksheet)', money(estimate.remainingLoss)]);
    else totals.push(['Shares after stock-loss inputs', money(estimate.stockNet)], ['Other investments after general-loss inputs', money(estimate.otherNet)],
      ['Allowance applied', money(estimate.allowanceApplied)], ['Capital-income tax', money(estimate.capital)],
      ['Solidarity surcharge', money(estimate.solidarity)], ['Church tax', money(estimate.church)], ['Remaining stock loss', money(estimate.remainingLoss)], ['Remaining general loss', money(estimate.remainingOtherLoss)]);
    totals.push(['Estimated tax', money(estimate.tax)]);
    await table('Calculation summary', ['Item', 'Amount'], [3, 1], totals, true);
  }
  if (report.germanBuckets) await table('German investment categories', ['Category', 'EUR'], [3, 1], [
    ['Share gains before loss inputs', money(report.germanBuckets.stockGain)], ['Other gains after fund exemptions', money(report.germanBuckets.otherGain)],
    ['Fund exemption adjustment', money(report.germanBuckets.exemptionReduction)],
  ]);
  const input = report.inputs;
  const inputs = report.approach === 'us' ? [
    ['Short-term scenario rate (%)', input.shortRate], ['Long-term scenario rate (%)', input.longRate],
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
    ? 'Net each holding-period category, offset opposite-sign balances, then apply the selected scenario rates to positive balances. No tax benefit is subtracted for a net loss.'
    : 'Capital-income tax = taxable gain / (4 + church-tax rate as a decimal). Solidarity = 5.5% of that tax; church tax = the selected rate times that tax.', 9);
  if (report.missingExchangeRateDates?.length) {
    heading('Missing EUR rates'); paragraph(report.missingExchangeRateDates.join(', '), 9);
  }
  if (report.classifications && Object.keys(report.classifications).length) {
    await table('Instrument classifications', ['Symbol / treatment', 'Broker name', 'Source / reason'], [100, 210, 205],
      Object.entries(report.classifications).map(([symbol, item]) => [
        `${symbol}\n${instrumentLabels[item.treatment ?? 'other']}`, item.name || 'Unavailable',
        `${item.source}\n${item.reason}${item.checkedAt ? `\nChecked: ${new Date(item.checkedAt).toISOString()}` : ''}`,
      ]));
  }
  nextPage();
  await table('Matched sale lots', ['Lot / symbol', 'Acquired / disposed / realized', 'Quantity', `Cost ${report.currency}`, `Proceeds ${report.currency}`, `Gain ${report.currency}`, 'Status / term'],
    [55, 85, 45, 70, 70, 70, 120], report.lots.map((lot, i) => [
      `${i + 1}. ${lot.symbol}`, `${lot.acquired}\n${lot.disposed}\n${lot.realized}`, String(lot.qty), decimal(lot.cost), decimal(lot.proceeds), decimal(lot.gain),
      `${lot.status}\n${lot.direction}${report.approach === 'us' ? ` / ${lot.term}-term` : ''}`,
    ]));
  if (report.lots.length) {
    nextPage();
    await table('Matching and conversion details', ['Lot / symbol', 'Fill IDs and execution timestamps (UTC offsets retained)', 'Original USD amounts', 'EUR conversion'],
      [55, 195, 95, 170], report.lots.map((lot, i) => [
        `${i + 1}. ${lot.symbol}`, `Entry: ${lot.entryId}\n${lot.openedAt}\nExit: ${lot.exitId}\n${lot.closedAt}`,
        `Cost: ${decimal(lot.costUsd)}\nProceeds: ${decimal(lot.proceedsUsd)}`,
        `${instrumentLabels[lot.instrument]}\n${report.approach === 'germany' ? `Acquisition ${lot.acquired}: ${fxText(lot.entryFx)}\nDisposal ${lot.disposed}: ${fxText(lot.exitFx)}\nGain after exemption: ${money(lot.taxableGain)}` : 'No FX conversion (USD)'}\n${lot.assumptions.join(' ')}`,
      ]));
  }
  if (report.unsupportedFills.length) await table('Unsupported fills (excluded)', ['Symbol / side', 'Execution timestamp', 'Quantity / price (USD)', 'Fill ID'], [120, 145, 95, 155],
    report.unsupportedFills.map(fill => [fill.symbol + ' / ' + fill.side, fill.transactionTime, `${fill.qty} / ${fill.price}`, fill.id]));
  if (report.salesWithoutPriorBuy.length) {
    paragraph('These quantities remain unmatched after considering later purchases. They may be open short entries or missing acquisition history; no cost basis or gain is invented.', 9);
    await table('Sales without prior buys (excluded)', ['Symbol', 'Execution timestamp', 'Unmatched qty / price (USD)', 'Fill ID'], [80, 145, 130, 160],
      report.salesWithoutPriorBuy.map(({ fill, qty }) => [fill.symbol, fill.transactionTime, `${qty} / ${fill.price}`, fill.id]));
  }
  nextPage(); heading('Method and limitations');
  report.assumptions.forEach((value, i) => paragraph(`${i + 1}. ${value}`));
  paragraph('Amounts are rounded for display; calculations retain precision until the tax components are rounded. PDF and JSON use the same report snapshot. Characters outside the built-in font are written as [U+codepoint].', 9, regular, muted);
  heading('Sources');
  for (const source of report.sources) { ensure(50); paragraph(source.title, 10, bold); paragraph(source.url, 8, regular, muted); }
  const pages = pdf.getPages();
  pages.forEach((value, index) => {
    page = value;
    const footer = `Page ${index + 1} of ${pages.length}`;
    draw('paca | Planning estimate - not a tax return', margin, 30, 8, regular, muted);
    draw(footer, width - margin - textWidth(footer, 8, regular), 30, 8, regular, muted);
  });
  signal?.throwIfAborted();
  return pdf.save();
}
