import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Vault } from '../core/vault';
import { amount, germanEstimate, usEstimate, type TaxInputs } from '../taxes/calculation';
import { fetchTaxRates, missingRateDates } from '../taxes/fx';
import { taxDate, taxLedger, taxRows, type FxRates, type Instrument } from '../taxes/ledger';
import { readTaxSettings, saveTaxSettings, TAX_YEARS, taxSettingsKey, yearSettings, type TaxSettings } from '../taxes/preferences';
import { reportFilename, taxAssumptions, taxSources, type TaxReport } from '../taxes/report';
import { taxReportPdfFiles, type TaxPdfFile } from '../taxes/pdf-files';
import { EmptyRow, Segmented, TablePanel } from './controls';
import { HistoryStatus } from './history-progress';
import { download, number, useFeature } from './hooks';
import './taxes.css';
import { resolveInstrument } from '../taxes/classification';
import { TaxInstrumentReview } from './tax-instruments';
import { instrumentLabels, isFund } from '../taxes/instrument';
import { interestRows } from '../taxes/interest';
import { dividendSymbol, dividendTypes } from '../core/cash-activity';
import { interestPaymentDate } from '../core/cash-interest';
import { allocateTradeFees } from '../taxes/fees';
import { cashTaxRows, cashIncome, cashFeeTotals } from '../taxes/cash-income';
import { TaxCashReview } from './tax-cash';
import { taxSupportMessage } from '../taxes/support-message';
import { TaxSupportMessage } from './tax-support';

const formats = {
  us: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }),
  germany: new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }),
};
type NumericInput = Exclude<keyof TaxInputs, 'separate' | 'joint' | 'church'>;

export function TaxesView({ session, vault }: { session: Session; vault: Vault }) {
  const model = useFeature(session.portfolio);
  const classification = useFeature(session.taxInstruments);
  const interest = useFeature(session.taxInterest);
  const cash = useFeature(session.taxCash);
  const nameChanges = useFeature(session.taxNameChanges);
  const key = taxSettingsKey(session.environment, session.accountId);
  const [settings, setSettings] = useState(() => readTaxSettings(vault, key, new Date().getFullYear()));
  const current = useRef(settings), saveVersion = useRef(0);
  const [saveError, setSaveError] = useState(''), [saving, setSaving] = useState(false);
  const [fxError, setFxError] = useState(''), [fxLoading, setFxLoading] = useState(false);
  const fxRequest = useRef<AbortController | null>(null);
  const fxAttempted = useRef(new Set<string>());
  const pdfRequest = useRef<AbortController | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false), [exportError, setExportError] = useState('');
  const [pdfFiles, setPdfFiles] = useState<TaxPdfFile[]>([]);
  const [visible, setVisible] = useState(100);
  const [lotFilter, setLotFilter] = useState('all');
  const { approach, year, instruments: manualInstruments } = settings, { inputs, rates } = yearSettings(settings);
  const currency = approach === 'us' ? 'USD' : 'EUR';
  const money = (value: number | null | undefined) => value == null ? '—' : formats[approach].format(value);
  const clearPdf = () => {
    pdfRequest.current?.abort(); pdfRequest.current = null; setPdfLoading(false); setPdfFiles([]);
  };
  const update = (change: (previous: TaxSettings) => TaxSettings) => {
    const next = change(current.current), version = ++saveVersion.current;
    clearPdf();
    current.current = next; setSettings(next); setSaving(true); setSaveError('');
    void saveTaxSettings(vault, key, next).then(() => { if (saveVersion.current === version) setSaving(false); })
      .catch(() => { if (saveVersion.current === version) { setSaving(false); setSaveError('Changes are active but could not be saved. Check browser storage and retry.'); } });
  };
  const changeInput = <K extends keyof TaxInputs>(name: K, value: TaxInputs[K]) => update(previous => {
    const selected = yearSettings(previous);
    return { ...previous, years: { ...previous.years, [previous.year]: { ...selected, inputs: { ...selected.inputs, [name]: value } } } };
  });
  const changeRates = (change: (previous: FxRates) => FxRates) => update(previous => {
    const selected = yearSettings(previous);
    return { ...previous, years: { ...previous.years, [previous.year]: { ...selected, rates: change(selected.rates) } } };
  });
  useEffect(() => {
    if (session.portfolio.model.historyProgress?.phase !== 'paused') void session.portfolio.history();
    void session.taxInterest.load();
    void session.taxCash.load();
    void session.taxNameChanges.load();
    return () => { fxRequest.current?.abort(); pdfRequest.current?.abort(); };
  }, [session]);
  useEffect(() => {
    fxRequest.current?.abort(); fxRequest.current = null; fxAttempted.current.clear();
    clearPdf();
    setFxLoading(false); setFxError(''); setVisible(100); setLotFilter('all');
  }, [year, approach]);
  const fees = useMemo(() => allocateTradeFees(cash.activities, model.activities), [cash.activities, model.activities]);
  const ledger = useMemo(() => taxLedger(model.activities, fees.byFill, nameChanges.activities), [model.activities, fees, nameChanges.activities]);
  const nameChangeRows = ledger.nameChanges.filter(row => row.date <= `${year}-12-31`);
  const unresolvedChanges = nameChangeRows.filter(row => row.status === 'Needs review');
  const symbols = useMemo(() => [...new Set(ledger.lots.filter(lot => Number(taxDate(lot.closedAt, approach).slice(0, 4)) === year)
    .map(lot => lot.symbol).concat(cash.activities.filter(item => dividendTypes.has(item.type)
      && Number(interestPaymentDate(item.date)?.slice(0, 4)) === year).map(dividendSymbol).filter(Boolean)))].sort(), [ledger, approach, year, cash.activities]);
  const symbolKey = symbols.join(',');
  useEffect(() => { if (model.activitiesComplete) void session.taxInstruments.load(symbols); }, [session, model.activitiesComplete, symbolKey]);
  const classifications = useMemo(() => Object.fromEntries(symbols.map(symbol => [symbol, resolveInstrument(manualInstruments[symbol], classification.records[symbol], { symbol, year })])),
    [symbols, year, manualInstruments, classification.records]);
  const instruments = useMemo(() => Object.fromEntries(Object.entries(classifications).flatMap(([symbol, item]) => item.treatment ? [[symbol, item.treatment]] : [])) as Record<string, Instrument>, [classifications]);
  const rows = useMemo(() => taxRows(ledger, year, approach, instruments, rates), [ledger, year, approach, instruments, rates]);
  const payments = useMemo(() => interestRows(interest.activities, year, approach, rates), [interest.activities, year, approach, rates]);
  const credited = payments.filter(row => row.treatment === 'Included');
  const interestIncome = credited.reduce((sum, row) => sum + row.amount!, 0);
  const pendingInterest = payments.filter(row => row.treatment === 'Missing EUR rate').length;
  const interestKnown = interest.complete && !interest.loading && !pendingInterest;
  const cashRows = useMemo(() => cashTaxRows([...cash.activities, ...interest.activities], year, approach, instruments, rates), [cash.activities, interest.activities, year, approach, instruments, rates]);
  const income = cashIncome(cashRows, approach), feeTotals = cashFeeTotals(cashRows, fees.rows);
  const cashKnown = cash.complete && !cash.loading && interest.complete && !interest.loading && !income.missingDates.length;
  const lotFillIds = new Set(rows.flatMap(row => [row.entryId, row.exitId]));
  const feeEvidence = fees.rows.filter(fee => Number(interestPaymentDate(fee.date)?.slice(0, 4)) === year || fee.allocations.some(item => lotFillIds.has(item.fillId)));
  useEffect(() => { clearPdf(); }, [model.activities, classification.records, model.activitiesComplete, model.activitiesCheckedAt, model.historyProgress,
    interest.activities, interest.complete, interest.checkedAt, interest.loading, interest.error, cash.activities, cash.complete, cash.loading, cash.checkedAt, cash.error,
    nameChanges.activities, nameChanges.complete, nameChanges.loading, nameChanges.checkedAt, nameChanges.error]);
  const dates = [...new Set(rows.filter(row => row.status === 'Included' || row.status === 'Missing EUR rate')
    .flatMap(row => [row.acquired, row.disposed]).concat(payments.filter(row => row.amountUsd !== 0).map(row => row.paymentDate),
      cashRows.filter(row => row.amountUsd !== 0 && row.status === 'executed' && row.treatment !== 'Excluded manually').map(row => row.paymentDate)))].sort();
  const missingDates = missingRateDates(dates, rates), missingDateKey = missingDates.join(',');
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
  const loadRates = async (requestedDates = missingDates.length ? missingDates : dates) => {
    if (fxRequest.current || approach !== 'germany' || !requestedDates.length) return;
    const requestedYear = year;
    const controller = new AbortController(); fxRequest.current = controller;
    for (const date of requestedDates) fxAttempted.current.add(date);
    setFxLoading(true); setFxError('');
    try {
      const fetched = await fetchTaxRates(requestedDates, controller.signal);
      if (!controller.signal.aborted && current.current.year === requestedYear && current.current.approach === 'germany') {
        changeRates(previous => ({ ...previous, ...fetched,
          ...Object.fromEntries(Object.entries(previous).filter(([, rate]) => rate.source === 'manual')) }));
        const remaining = missingRateDates(requestedDates, yearSettings(current.current).rates);
        if (remaining.length) setFxError(`The provider returned no recent ECB fixing for ${remaining.length} requested transaction dates. Review the missing dates below, retry later, or enter verified rates manually.`);
      }
    } catch (error) { if (!controller.signal.aborted) setFxError(error instanceof Error ? error.message : 'Exchange rates unavailable.'); }
    finally { if (fxRequest.current === controller) { fxRequest.current = null; setFxLoading(false); } }
  };
  useEffect(() => {
    // Remember failed dates to avoid retry loops after a partial response. Newly
    // included instruments can add dates while another batch is still loading.
    for (const date of dates) if (!missingDates.includes(date)) fxAttempted.current.delete(date);
    if (approach !== 'germany' || !model.activitiesComplete || classification.loading || fxLoading) return;
    const unattempted = missingDates.filter(date => !fxAttempted.current.has(date));
    if (unattempted.length) void loadRates(unattempted);
  }, [session, year, approach, model.activitiesComplete, classification.loading, missingDateKey, fxLoading]);
  useEffect(() => { if (!missingDateKey) setFxError(''); }, [missingDateKey]);
  const displayedRows = lotFilter === 'pending' ? rows.filter(row => row.status === 'Missing EUR rate')
    : lotFilter === 'included' ? included : lotFilter === 'excluded' ? excluded : rows;
  const reportSnapshot = (): TaxReport => ({
    version: 1, title: 'Annual investment estimate — best effort', generatedAt: new Date().toISOString(),
    account: { broker: 'alpaca', id: session.accountId, environment: session.environment },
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
  });
  const exportReport = async (format: 'json' | 'pdf') => {
    if (format === 'pdf' && pdfRequest.current) return;
    const snapshot = reportSnapshot();
    setExportError('');
    if (format === 'json') {
      try { vault.assertUnlocked(); download(reportFilename(snapshot, 'json'), JSON.stringify(snapshot, null, 2)); }
      catch { setExportError('The report could not be downloaded. Unlock the workspace and retry.'); }
      return;
    }
    const controller = new AbortController(); pdfRequest.current = controller; setPdfLoading(true); setPdfFiles([]);
    try {
      const files = await taxReportPdfFiles(snapshot, controller.signal);
      controller.signal.throwIfAborted(); vault.assertUnlocked();
      if (files.length === 1) download(files[0].name, new Blob([new Uint8Array(files[0].bytes).buffer], { type: 'application/pdf' }));
      else setPdfFiles(files);
    } catch { if (!controller.signal.aborted) setExportError('The PDF could not be created. Retry or download the JSON calculation report.'); }
    finally { if (!controller.signal.aborted) { pdfRequest.current = null; setPdfLoading(false); } }
  };
  const field = (name: NumericInput, label: string, help?: string, min = 0, max = 1e12) => {
    const valid = amount(inputs[name], min, max) !== null;
    return <label>{label}<input type="number" step="any" min={min} max={max} value={inputs[name]} aria-label={label}
      aria-describedby={help ? `tax-${name}-help` : undefined} aria-invalid={!valid}
      onInput={event => changeInput(name, event.currentTarget.value)} />{help && <small id={`tax-${name}-help`}>{help}</small>}</label>;
  };
  const supportMessage = taxSupportMessage(reportSnapshot());
  return <div class="feature-page taxes-page">
    <div class="page-heading"><div><span class="eyebrow">YOUR PORTFOLIO</span><h1>Taxes</h1><p>Best-effort estimates for trading gains, dividends and cash interest, with fees and withholding.</p></div>
      <div class="toolbar"><button disabled={!model.historyProgress} onClick={() => { clearPdf(); if (importing) session.portfolio.pauseHistory(); else { void session.portfolio.history(); void session.taxInterest.load(true); void session.taxCash.load(true); void session.taxNameChanges.load(true); } }}>
        {importing ? 'Pause import' : model.activitiesComplete ? 'Refresh history' : 'Resume import'}</button>
        <button onClick={() => void exportReport('json')} disabled={!model.activities.length && !model.activitiesComplete}>Download JSON</button>
        <button onClick={() => void exportReport('pdf')} disabled={pdfLoading || (!model.activities.length && !model.activitiesComplete)}>{pdfLoading ? 'Creating PDF…' : 'Download PDF'}</button></div></div>
    <p class="tax-help">PDF: annual tax summary with instrument totals and monthly income, fees and withholding. JSON: complete transaction records and calculation details.</p>
    {exportError && <p class="notice" role="alert">{exportError}</p>}
    {pdfFiles.length > 1 && <section class="panel tax-pdf-parts" aria-label="PDF report parts"><h2>PDF report ready</h2>
      <p>The complete report is divided into {pdfFiles.length} parts of at most 200 pages. Download every part; the page numbers continue across files.</p>
      <div class="toolbar">{pdfFiles.map((file, index) => <button key={file.name} title={file.name} onClick={() => {
        try { vault.assertUnlocked(); download(file.name, new Blob([new Uint8Array(file.bytes).buffer], { type: 'application/pdf' })); }
        catch { setExportError('The PDF could not be downloaded. Unlock the workspace and retry.'); }
      }}>Download PDF part {index + 1} of {pdfFiles.length} ({file.pages} pages)</button>)}</div>
    </section>}
    <div class="tax-selection"><Segmented label="Tax approach" value={approach} options={[{ value: 'us', label: 'United States' }, { value: 'germany', label: 'Germany' }]}
      onChange={value => update(previous => ({ ...previous, approach: value }))} />
      <label>Tax year<select aria-label="Tax year" value={year} onChange={event => update(previous => ({ ...previous, year: Number(event.currentTarget.value) }))}>
        {TAX_YEARS.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <span class="tax-saved" role="status">{saving ? 'Saving settings…' : saveError ? 'Settings not saved' : 'Settings encrypted on this device'}</span></div>
    {saveError && <p class="notice" role="alert">{saveError} <button onClick={() => update(previous => previous)}>Retry save</button></p>}
    <HistoryStatus model={model} />
    <details class="tax-review tax-name-changes"><summary>Name changes · {nameChanges.loading ? 'Importing' : nameChanges.complete ? `${nameChangeRows.filter(row => row.status === 'Applied').length} applied · ${unresolvedChanges.length} need review` : 'Import incomplete'}</summary>
      <p>Matched name changes preserve the original purchase dates, costs and trading fees. Records through {year} are shown because earlier changes can affect this year's sales.</p>
      {nameChanges.error && <p class="notice" role="alert">{nameChanges.error}</p>}
      <button disabled={nameChanges.loading} onClick={() => { clearPdf(); void session.taxNameChanges.load(true); }}>Refresh name changes</button>
      {!!nameChangeRows.length && <div class="table-scroll" tabIndex={0} role="region" aria-label="Name changes"><table><thead><tr><th>Date</th><th>Old ticker</th><th>New ticker</th><th>Quantity</th><th>Status</th></tr></thead>
        <tbody>{nameChangeRows.map(row => <tr key={JSON.stringify(row.activities.map(item => item.id))}><td>{row.date}</td><td>{row.from || 'Unknown'}</td><td>{row.to || 'Unknown'}</td><td>{row.qty || '—'}</td><td>{row.status}{row.reason && `: ${row.reason}`}</td></tr>)}</tbody></table></div>}
    </details>
    {session.environment === 'paper' && <p class="tax-context">Paper account · Simulated trades. These estimates do not represent taxable activity.</p>}
    <div class="tax-summary panel"><div><span class="eyebrow">{approach === 'us' ? 'FEDERAL' : 'GERMAN'} ESTIMATE · {year} · BEST EFFORT</span>
      <h2>{ready ? money(remainingTax) : '—'}</h2><p>Estimated tax remaining after applicable withholding / credits</p></div>
      <dl><div><dt>Realized trading gain after fees · {currency}</dt><dd>{ready ? money(shortGain + longGain) : '—'}</dd></div>
        <div><dt>Cash interest · {currency}</dt><dd>{interestKnown ? money(interestIncome) : '—'}</dd></div>
        <div><dt>Gross dividends · {currency}</dt><dd>{cashKnown ? money(income.grossDividends) : '—'}</dd></div>
        <div><dt>Tax already withheld · {currency}</dt><dd>{cashKnown ? money(income.withholding) : '—'}</dd></div>
        <div><dt>Taxable income after inputs</dt><dd>{ready ? money(estimate!.taxable) : '—'}</dd></div>
        <div><dt>Matched lots</dt><dd>{included.length} included · {excluded.length} excluded · {missing} pending</dd></div></dl>
    </div>
    {blockers.length > 0 && <div class="tax-review" role="status"><strong>Complete the estimate</strong><ul>{blockers.map(message => <li key={message}>{message}</li>)}</ul></div>}
    <p class="tax-context">Includes shares, funds, other listed securities, matched short trades, dividends and paid cash interest. Trading fees adjust cost basis or proceeds. Unclear instruments use estimated treatment; fund exemptions default to 0%. Unmatched positions and return-of-capital basis adjustments need review.</p>
    {model.activitiesComplete && !rows.length && <p class="tax-context">No matched trades in {year}. Open positions are not realized gains.</p>}
    {(excluded.length > 0 || unsupported.length > 0) && <p class="tax-context">Excluded: {excluded.length} matched lots · {unsupported.length} unsupported fills. Details are listed in the report.</p>}
    {unmatchedSales.length > 0 && <details class="tax-review tax-unmatched"><summary>Review unmatched sales / open shorts ({unmatchedSales.length})</summary>
      <p>These remaining quantities have no matching purchase. They may be open short positions or have missing acquisition history. No gain is invented for them. Check the fill IDs against broker statements, transfers and corporate actions to establish the acquisition cost.</p>
      <div class="table-scroll" tabIndex={0} role="region" aria-label="Sales without prior buys"><table><thead><tr><th>Symbol</th><th>Sale date</th><th>Unmatched quantity</th><th>Price · USD</th><th>Fill ID</th></tr></thead>
        <tbody>{unmatchedSales.map(({ fill, qty }) => <tr key={fill.id}><td>{fill.symbol}</td><td>{taxDate(fill.transactionTime, approach)}</td><td>{qty}</td><td>{fill.price}</td><td>{fill.id}</td></tr>)}</tbody></table></div>
    </details>}
    {supportMessage && <TaxSupportMessage message={supportMessage} vault={vault}
      filename={`paca-alpaca-support-${year}-${session.environment}.txt`} />}
    <div class="tax-grid">
      <section class="panel tax-settings" aria-label="Calculation inputs"><h2>Calculation inputs</h2>
        {approach === 'us' ? <><p>Choose your planning rates. The defaults are examples, not rates inferred from your income.</p><div class="tax-fields">
          {field('shortRate', 'Short-term rate (%)', 'Ordinary-income scenario rate', 0, 100)}
          {field('longRate', 'Long-term rate (%)', 'Capital-gains scenario rate', 0, 100)}
          {field('interestRate', 'Interest income rate (%)', 'Ordinary-income scenario rate for paid cash interest', 0, 100)}
          {field('dividendRate', 'Ordinary dividend rate (%)', 'Default scenario until qualified amounts are verified', 0, 100)}
          {field('qualifiedDividends', 'Verified qualified dividends (USD)', 'Part of included ordinary dividends taxed at the long-term rate; reconcile Form 1099-DIV', 0, Math.max(0, income.ordinaryDividends))}
          {field('shortLoss', 'Short-term loss carryforward (USD)')}{field('longLoss', 'Long-term loss carryforward (USD)')}
          {field('shortAdjustment', 'Short-term net adjustment (USD)', 'Signed change to gain, including verified wash-sale or fee adjustments', -1e12)}
          {field('longAdjustment', 'Long-term net adjustment (USD)', 'Signed change to gain after reviewing basis and holding periods', -1e12)}
        </div><label class="tax-checkbox"><input type="checkbox" checked={inputs.separate} onChange={event => changeInput('separate', event.currentTarget.checked)} />Married filing separately</label>
          {ready && us && <dl class="tax-breakdown"><div><dt>Short-term after netting</dt><dd>{money(us.shortNet)}</dd></div><div><dt>Long-term after netting</dt><dd>{money(us.longNet)}</dd></div>
            <div><dt>Tax on interest income</dt><dd>{money(us.interestTax)}</dd></div>
            <div><dt>Tax on dividends</dt><dd>{money(us.dividendTax)}</dd></div><div><dt>Tax before withholding</dt><dd>{money(us.tax)}</dd></div>
            <div><dt>Withholding applied</dt><dd>{money(us.withholdingApplied)}</dd></div><div><dt>Excess withholding · review</dt><dd>{money(us.excessWithholding)}</dd></div>
            <div><dt>Potential ordinary-income deduction, up to</dt><dd>{money(us.deduction)}</dd></div><div><dt>Loss remaining after maximum deduction</dt><dd>{money(us.remainingLoss)}</dd></div></dl>}
          <p class="tax-help">Loss deductions and carryforwards need the Schedule D worksheet. The estimate does not subtract a tax benefit for losses.</p>
        </> : <><p>Private investments: separate share and general loss pools, capital-income tax, solidarity surcharge and optional church tax.</p>
          <label class="tax-checkbox"><input type="checkbox" checked={inputs.joint} onChange={event => changeInput('joint', event.currentTarget.checked)} />Joint assessment · €2,000 allowance</label>
          <div class="tax-fields">{field('allowanceUsed', 'Allowance already used (EUR)', `Annual allowance: €${inputs.joint ? '2,000' : '1,000'}`, 0, inputs.joint ? 2000 : 1000)}
            {field('stockLoss', 'Stock-loss carryforward (EUR)')}{field('otherLoss', 'General investment-loss carryforward (EUR)')}
            {field('germanyAdjustment', 'Net stock-gain adjustment (EUR)', 'Signed change for additional verified basis or settlement-year corrections; imported trading fees are already included', -1e12)}
            {field('germanyOtherAdjustment', 'Net other-investment adjustment (EUR)', 'Signed change after any applicable fund exemption, including verified interest or advance-tax corrections', -1e12)}
            <label>Church tax<select aria-label="Church tax" value={inputs.church} onChange={event => changeInput('church', event.currentTarget.value as TaxInputs['church'])}>
              <option value="0">None</option><option value="8">8% · Bavaria / Baden-Württemberg</option><option value="9">9%</option></select></label></div>
          {ready && germany && <dl class="tax-breakdown"><div><dt>Share gains before loss inputs</dt><dd>{money(stockGain)}</dd></div>
            <div><dt>Other gains after fund exemptions</dt><dd>{money(otherGain)}</dd></div><div><dt>Fund exemption adjustment</dt><dd>{money(exemptionReduction)}</dd></div>
            <div><dt>Cash interest in general income</dt><dd>{money(interestIncome)}</dd></div>
            <div><dt>Dividends after fund exemptions</dt><dd>{money(income.taxableDividends)}</dd></div>
            <div><dt>Allowance applied</dt><dd>{money(germany.allowanceApplied)}</dd></div>
            <div><dt>Capital-income tax</dt><dd>{money(germany.capital)}</dd></div><div><dt>Solidarity surcharge</dt><dd>{money(germany.solidarity)}</dd></div>
            <div><dt>Church tax</dt><dd>{money(germany.church)}</dd></div><div><dt>Remaining stock loss</dt><dd>{money(germany.remainingLoss)}</dd></div>
            <div><dt>German tax before foreign credit</dt><dd>{money(germany.taxBeforeCredit)}</dd></div><div><dt>Foreign tax credit applied</dt><dd>{money(germany.foreignTaxCredit)}</dd></div>
            <div><dt>Unused foreign credit · review</dt><dd>{money(germany.unusedForeignTax)}</dd></div>
            <div><dt>Remaining general loss</dt><dd>{money(germany.remainingOtherLoss)}</dd></div></dl>}
        </>}
      </section>
      <TaxInstrumentReview key={`${session.id}:${year}`} symbols={symbols} classifications={classifications} manual={manualInstruments}
        loading={classification.loading} error={classification.error} refresh={() => void session.taxInstruments.load(symbols, true)}
        apply={(selected, treatment) => update(previous => {
          const next = { ...previous.instruments };
          for (const symbol of selected) { if (treatment) next[symbol] = treatment; else delete next[symbol]; }
          return { ...previous, instruments: next };
        })} />
    </div>
    <section class="panel tax-settings" aria-label="Cash interest"><div class="tax-section-heading"><div><h2>Cash interest</h2>
      <p>Alpaca interest payments in {year}: {interestKnown ? money(interestIncome) : 'coverage incomplete'}.</p></div>
      <button disabled={interest.loading} onClick={() => { clearPdf(); void session.taxInterest.load(true); }}>{interest.loading ? 'Importing interest…' : 'Refresh interest'}</button></div>
      <p class="tax-help" role="status">{interest.loading ? 'Importing all interest pages…' : interest.complete ? 'Interest history imported.' : 'Interest history not imported.'}
        {interest.checkedAt ? ` Last checked: ${new Date(interest.checkedAt).toLocaleString()}.` : ''}</p>
      {interest.error && <p class="notice" role="alert">{interest.error}</p>}
      <p class="tax-help">Posted positive INT payments are included automatically using the broker payment date, including interest credited as SWEEPFDIC quantity. Negative interest may be margin charges or corrections and needs review. Interest withholding is also shown in the tax-paid overview below.</p>
      {payments.length ? <details><summary>Review {payments.length} interest activities · {credited.length} included · {pendingInterest} pending · {payments.filter(row => row.treatment.startsWith('Review')).length} for review</summary>
        <div class="table-scroll" tabIndex={0} role="region" aria-label="Interest activities"><table><thead><tr><th>Payment date</th><th>Type / description</th><th>Amount · USD</th><th>Amount · {currency}</th><th>Status</th><th>Activity ID</th></tr></thead>
          <tbody>{payments.map(row => <tr key={row.id}><td>{row.paymentDate}</td><td>{row.type}<small class="cell-detail">{row.description}</small></td><td>{formats.us.format(row.amountUsd)}{row.amountSource === 'sweep_qty' && <small class="cell-detail">SWEEPFDIC quantity; net cash {formats.us.format(row.netAmountUsd)}</small>}</td><td>{money(row.amount)}</td><td>{row.treatment}{row.treatment === 'Review status' && <small class="cell-detail">{row.status}</small>}</td><td>{row.id}</td></tr>)}</tbody></table></div>
      </details> : interest.complete && !interest.loading && <p class="tax-help">No interest activities returned for {year}.</p>}
    </section>
    <TaxCashReview rows={cashRows} fees={feeEvidence} income={income} costs={feeTotals} realizedFees={ready ? realizedFees : null} complete={cash.complete && interest.complete}
      loading={cash.loading || interest.loading} checkedAt={cash.checkedAt} error={cash.error} currency={currency} money={money}
      refresh={() => { clearPdf(); void session.taxCash.load(true); void session.taxInterest.load(true); }} />
    {approach === 'germany' && <section class="panel tax-fx" aria-label="EUR exchange rates"><div class="tax-section-heading"><div><h2>EUR exchange rates</h2><p>EUR per 1 USD · Purchase costs, proceeds and interest payments are converted on their own dates.</p></div>
      <button disabled={fxLoading || !dates.length} onClick={() => void loadRates()}>{fxLoading ? 'Loading rates…' : missingDates.length ? 'Load missing ECB rates' : 'Refresh ECB rates'}</button></div>
      <p class="tax-help">Missing ECB reference rates load automatically via Frankfurter after history is imported, including dates added by classification changes. Weekends and holidays use the latest preceding fixing, up to seven days old. Manual overrides are preserved.</p>
      <p class="tax-fx-status" role="status">{dates.length - missingDates.length} of {dates.length} transaction-date rates available · {missingDates.length} missing{fxLoading ? ' · Loading…' : ''}</p>
      {fxError && <p class="notice" role="alert">{fxError}</p>}
      <FxEditor key={year} dates={dates} rates={rates} changeRates={changeRates} />
    </section>}
    <TablePanel title="Included trade coverage" className="tax-coverage"><table><thead><tr><th>Category</th><th>Matched lots</th><th>Realized gain · {currency}</th></tr></thead><tbody>
      {(['stock', 'fund', 'other'] as const).map(category => {
        const group = included.filter(row => category === 'fund' ? isFund(row.instrument) : row.instrument === category);
        return <tr key={category}><td>{category === 'fund' ? 'Funds / ETFs' : instrumentLabels[category]}</td><td>{group.length}</td><td>{money(group.reduce((sum, row) => sum + row.gain!, 0))}</td></tr>;
      })}</tbody></table><p class="tax-help">{included.filter(row => row.direction === 'short').length} closed short lots included across these categories. Unmatched and explicitly excluded quantities are listed separately.</p></TablePanel>
    <TablePanel title="Matched sale lots" className="tax-lots" tools={<label>Status<select aria-label="Lot filter" value={lotFilter} onChange={event => { setLotFilter(event.currentTarget.value); setVisible(100); }}>
      <option value="all">All lots ({rows.length})</option><option value="pending">Needs attention ({missing})</option><option value="included">Included ({included.length})</option><option value="excluded">Excluded ({excluded.length})</option></select></label>}><table><thead><tr><th>Symbol / category</th><th>Acquired</th><th>Disposed</th><th>Realized</th><th class="numeric">Quantity</th><th>Term</th>
      <th class="numeric">Cost · {currency}</th><th class="numeric">Proceeds · {currency}</th><th class="numeric">Gain · {currency}</th><th>Status</th></tr></thead>
      <tbody>{displayedRows.slice(0, visible).map(row => <tr key={row.id}><td>{row.symbol}<small class="cell-detail">{instrumentLabels[row.instrument]}{row.direction === 'short' ? ' · Short' : ''}</small></td><td>{row.acquired}</td><td>{row.disposed}</td><td>{row.realized}</td>
        <td class="numeric">{row.qty}</td><td>{approach === 'us' ? `${row.term}-term` : '—'}</td>
        <td class="numeric">{money(row.cost)}</td><td class="numeric">{money(row.proceeds)}</td><td class="numeric">{money(row.gain)}</td><td>{row.status}</td></tr>)}
        {!displayedRows.length && <EmptyRow columns={10}>{rows.length ? 'No lots match this filter.' : 'No matched sales for this year.'}</EmptyRow>}</tbody></table>
      {displayedRows.length > visible && <button class="tax-more" onClick={() => setVisible(value => value + 100)}>Show more lots ({number(displayedRows.length - visible)} remaining)</button>}</TablePanel>
    <section class="panel tax-method" aria-label="Method and limitations"><h2>Method and limitations</h2><p>{assumptions[0]}</p>
      {approach === 'us' && <p class="tax-review">Wash sales are not automatically adjusted. Review losses and replacement purchases within 30 days before or after a sale, across all accounts, before relying on the result.</p>}
      <details><summary>Calculation rules and sources</summary><ul>{assumptions.slice(1).map(text => <li key={text}>{text}</li>)}</ul>
        <p>{approach === 'germany' ? 'Capital-income tax = (taxable income − 4 × eligible foreign tax credit) ÷ (4 + church-tax rate). Solidarity and church tax use that reduced tax.'
          : 'Net capital-gain categories including capital distributions, then apply scenario rates. Add interest and dividends, then subtract applicable federal withholding to show the estimated balance.'}</p>
        <ul>{taxSources[approach].map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>)}</ul></details>
    </section>
  </div>;
}

function FxEditor({ dates, rates, changeRates }: { dates: string[]; rates: FxRates; changeRates: (change: (previous: FxRates) => FxRates) => void }) {
  const [selected, setSelected] = useState(''), [value, setValue] = useState(''), [visible, setVisible] = useState(50);
  const [filter, setFilter] = useState('missing');
  const missing = missingRateDates(dates, rates), ordered = [...missing, ...dates.filter(day => !missing.includes(day))];
  const shown = filter === 'missing' && missing.length ? missing : ordered;
  const date = dates.includes(selected) ? selected : ordered[0] ?? '', parsed = amount(value, 1e-12, 1000);
  return <><form class="tax-fx-form" onSubmit={event => { event.preventDefault(); if (!date || parsed === null) return;
    changeRates(previous => ({ ...previous, [date]: { rate: parsed, date, source: 'manual' } })); setValue(''); setSelected('');
  }}><label>Transaction date<select aria-label="Transaction date" value={date} disabled={!dates.length} onChange={event => { setSelected(event.currentTarget.value); setValue(''); }}>
      {!dates.length && <option value="">No included sales</option>}{ordered.map(day => <option key={day} value={day}>{day}{missing.includes(day) ? ' · missing' : ''}</option>)}</select></label>
    <label>EUR per USD<input type="number" step="any" min="0.000000000001" max="1000" value={value} onInput={event => setValue(event.currentTarget.value)} /></label>
    <button disabled={!date || parsed === null}>Set manual rate</button></form>
    <details open={missing.length > 0}><summary>Review {dates.length} transaction-date rates · {missing.length} missing</summary>
      <label class="tax-rate-filter">Show rates<select aria-label="Exchange rate filter" value={missing.length ? filter : 'all'} onChange={event => { setFilter(event.currentTarget.value); setVisible(50); }}>
        <option value="missing" disabled={!missing.length}>Missing ({missing.length})</option><option value="all">All rates ({dates.length})</option></select></label>
      <div class="table-scroll" tabIndex={0} role="region" aria-label="Exchange rates table">
      <table><thead><tr><th>Transaction date</th><th>EUR per USD</th><th>Fixing date</th><th>Source</th><th>Override</th></tr></thead><tbody>
        {shown.slice(0, visible).map(day => <tr key={day}><td>{day}</td><td>{rates[day]?.rate ?? 'Missing'}</td><td>{rates[day]?.date ?? '—'}</td><td>{rates[day]?.source ?? '—'}</td>
          <td><button aria-label={`Edit rate ${day}`} onClick={() => { setSelected(day); setValue(rates[day] ? String(rates[day].rate) : ''); }}>Edit</button>{rates[day]?.source === 'manual' && <button aria-label={`Remove manual rate ${day}`} onClick={() => changeRates(previous => { const next = { ...previous }; delete next[day]; return next; })}>Remove</button>}</td></tr>)}
      </tbody></table></div>{shown.length > visible && <button onClick={() => setVisible(previous => previous + 50)}>Show more rates</button>}</details>
  </>;
}
