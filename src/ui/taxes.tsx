import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { Vault } from '../core/vault';
import { amount, germanEstimate, usEstimate, type TaxInputs } from '../taxes/calculation';
import { fetchTaxRates } from '../taxes/fx';
import { taxDate, taxLedger, taxRows, type FxRates, type Instrument } from '../taxes/ledger';
import { readTaxSettings, saveTaxSettings, TAX_YEARS, taxSettingsKey, yearSettings, type TaxSettings } from '../taxes/preferences';
import { reportFilename, taxAssumptions, taxSources, type TaxReport } from '../taxes/report';
import { taxReportPdf } from '../taxes/pdf';
import { EmptyRow, Segmented, TablePanel } from './controls';
import { HistoryStatus } from './history-progress';
import { download, number, useFeature } from './hooks';
import './taxes.css';
import { resolveInstrument } from '../taxes/classification';
import { TaxInstrumentReview } from './tax-instruments';

const formats = {
  us: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }),
  germany: new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }),
};
type NumericInput = Exclude<keyof TaxInputs, 'separate' | 'joint' | 'church'>;

export function TaxesView({ session, vault }: { session: Session; vault: Vault }) {
  const model = useFeature(session.portfolio);
  const classification = useFeature(session.taxInstruments);
  const key = taxSettingsKey(session.environment, session.accountId);
  const [settings, setSettings] = useState(() => readTaxSettings(vault, key, new Date().getFullYear()));
  const current = useRef(settings), saveVersion = useRef(0);
  const [saveError, setSaveError] = useState(''), [saving, setSaving] = useState(false);
  const [fxError, setFxError] = useState(''), [fxLoading, setFxLoading] = useState(false);
  const fxRequest = useRef<AbortController | null>(null);
  const pdfRequest = useRef<AbortController | null>(null);
  const [pdfLoading, setPdfLoading] = useState(false), [exportError, setExportError] = useState('');
  const [visible, setVisible] = useState(100);
  const { approach, year, instruments: manualInstruments } = settings, { inputs, rates } = yearSettings(settings);
  const currency = approach === 'us' ? 'USD' : 'EUR';
  const money = (value: number | null | undefined) => value == null ? '—' : formats[approach].format(value);
  const update = (change: (previous: TaxSettings) => TaxSettings) => {
    const next = change(current.current), version = ++saveVersion.current;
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
    return () => { fxRequest.current?.abort(); pdfRequest.current?.abort(); };
  }, [session]);
  useEffect(() => {
    fxRequest.current?.abort(); fxRequest.current = null; setFxLoading(false); setFxError(''); setVisible(100);
  }, [year, approach]);
  const ledger = useMemo(() => taxLedger(model.activities), [model.activities]);
  const symbols = useMemo(() => [...new Set(ledger.lots.filter(lot => lot.direction === 'long' && Number(taxDate(lot.closedAt, approach).slice(0, 4)) === year)
    .map(lot => lot.symbol))].sort(), [ledger, approach, year]);
  const symbolKey = symbols.join(',');
  useEffect(() => { if (model.activitiesComplete) void session.taxInstruments.load(symbols); }, [session, model.activitiesComplete, symbolKey]);
  const classifications = useMemo(() => Object.fromEntries(symbols.map(symbol => [symbol, resolveInstrument(manualInstruments[symbol], classification.records[symbol])])),
    [symbols, manualInstruments, classification.records]);
  const instruments = useMemo(() => Object.fromEntries(Object.entries(classifications).flatMap(([symbol, item]) => item.treatment ? [[symbol, item.treatment]] : [])) as Record<string, Instrument>, [classifications]);
  const rows = useMemo(() => taxRows(ledger, year, approach, instruments, rates), [ledger, year, approach, instruments, rates]);
  const dates = [...new Set(rows.filter(row => row.status === 'Included' || row.status === 'Missing EUR rate')
    .flatMap(row => [row.acquired, row.disposed]))].sort();
  const included = rows.filter(row => row.status === 'Included');
  const excluded = rows.filter(row => !['Included', 'Classify instrument', 'Missing EUR rate'].includes(row.status));
  const unsupported = ledger.unsupported.filter(fill => Number(taxDate(fill.transactionTime, approach).slice(0, 4)) === year);
  const unmatchedSales = ledger.unmatchedSales.filter(({ fill }) => Number(taxDate(fill.transactionTime, approach).slice(0, 4)) === year);
  const pending = rows.filter(row => row.status === 'Classify instrument').length;
  const missing = rows.filter(row => row.status === 'Missing EUR rate').length;
  const shortGain = included.filter(row => row.term === 'short').reduce((sum, row) => sum + row.gain!, 0);
  const longGain = included.filter(row => row.term === 'long').reduce((sum, row) => sum + row.gain!, 0);
  const us = usEstimate(shortGain, longGain, inputs), germany = germanEstimate(shortGain + longGain, inputs);
  const estimate = approach === 'us' ? us : germany;
  const blockers: string[] = [];
  if (!model.activitiesComplete) blockers.push('Finish importing history to establish FIFO cost basis.');
  if (ledger.invalid) blockers.push(`${ledger.invalid} invalid or conflicting fills need review.`);
  if (pending) blockers.push(classification.loading ? 'Checking instrument types against the broker catalog…'
    : `${symbols.filter(symbol => !classifications[symbol].treatment).length} instruments need review (${pending} matched lots).`);
  if (missing) blockers.push(`Add EUR rates for ${missing} matched lots.`);
  if (model.activitiesComplete && !included.length && !pending && !missing) blockers.push('There are no included ordinary-stock sale lots for this year.');
  if (!estimate) blockers.push('Correct the calculation inputs. Rates must be 0–100%; losses and allowance used must be nonnegative and within the displayed limits.');
  const ready = blockers.length === 0 && included.length > 0;
  const importing = !model.historyProgress || ['restoring', 'checking', 'importing'].includes(model.historyProgress.phase);
  const assumptions = taxAssumptions(approach);
  const loadRates = async () => {
    const requestedYear = year;
    const controller = new AbortController(); fxRequest.current?.abort(); fxRequest.current = controller;
    setFxLoading(true); setFxError('');
    try {
      const fetched = await fetchTaxRates(dates, controller.signal);
      if (!controller.signal.aborted && current.current.year === requestedYear && current.current.approach === 'germany') changeRates(previous => ({ ...previous, ...fetched,
        ...Object.fromEntries(Object.entries(previous).filter(([, rate]) => rate.source === 'manual')) }));
    } catch (error) { if (!controller.signal.aborted) setFxError(error instanceof Error ? error.message : 'Exchange rates unavailable.'); }
    finally { if (fxRequest.current === controller) { fxRequest.current = null; setFxLoading(false); } }
  };
  const reportSnapshot = (): TaxReport => ({
    version: 1, title: 'Annual stock-sale planning estimate', generatedAt: new Date().toISOString(),
    account: { broker: 'alpaca', id: session.accountId, environment: session.environment },
    approach, year, currency, basisMethod: 'FIFO', completeHistory: model.activitiesComplete,
    historyCheckedAt: model.activitiesCheckedAt, historyStatus: model.historyProgress?.phase, historyError: model.historyProgress?.error,
    status: ready ? 'Planning estimate' : 'Incomplete estimate',
    blockers, inputs, instruments, classifications, includedLots: included.length, excludedLots: excluded.length,
    estimate: ready ? estimate : null, grossGains: ready ? { shortTerm: shortGain, longTerm: longGain } : null,
    lots: rows, unsupportedFills: unsupported, salesWithoutPriorBuy: unmatchedSales, invalidFills: ledger.invalid,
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
    const controller = new AbortController(); pdfRequest.current = controller; setPdfLoading(true);
    try {
      const bytes = await taxReportPdf(snapshot, controller.signal);
      controller.signal.throwIfAborted(); vault.assertUnlocked();
      download(reportFilename(snapshot, 'pdf'), new Blob([new Uint8Array(bytes).buffer], { type: 'application/pdf' }));
    } catch { if (!controller.signal.aborted) setExportError('The PDF could not be created. Retry or download the JSON calculation report.'); }
    finally { if (!controller.signal.aborted) { pdfRequest.current = null; setPdfLoading(false); } }
  };
  const field = (name: NumericInput, label: string, help?: string, min = 0, max = 1e12) => {
    const valid = amount(inputs[name], min, max) !== null;
    return <label>{label}<input type="number" step="any" min={min} max={max} value={inputs[name]} aria-label={label}
      aria-describedby={help ? `tax-${name}-help` : undefined} aria-invalid={!valid}
      onInput={event => changeInput(name, event.currentTarget.value)} />{help && <small id={`tax-${name}-help`}>{help}</small>}</label>;
  };
  return <div class="feature-page taxes-page">
    <div class="page-heading"><div><span class="eyebrow">YOUR PORTFOLIO</span><h1>Taxes</h1><p>Annual stock-sale estimates with a traceable FIFO calculation.</p></div>
      <div class="toolbar"><button disabled={!model.historyProgress} onClick={() => importing ? session.portfolio.pauseHistory() : void session.portfolio.history()}>
        {importing ? 'Pause import' : model.activitiesComplete ? 'Refresh history' : 'Resume import'}</button>
        <button onClick={() => void exportReport('json')} disabled={!model.activities.length && !model.activitiesComplete}>Download JSON</button>
        <button onClick={() => void exportReport('pdf')} disabled={pdfLoading || (!model.activities.length && !model.activitiesComplete)}>{pdfLoading ? 'Creating PDF…' : 'Download PDF'}</button></div></div>
    {exportError && <p class="notice" role="alert">{exportError}</p>}
    <div class="tax-selection"><Segmented label="Tax approach" value={approach} options={[{ value: 'us', label: 'United States' }, { value: 'germany', label: 'Germany' }]}
      onChange={value => update(previous => ({ ...previous, approach: value }))} />
      <label>Tax year<select aria-label="Tax year" value={year} onChange={event => update(previous => ({ ...previous, year: Number(event.currentTarget.value) }))}>
        {TAX_YEARS.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <span class="tax-saved" role="status">{saving ? 'Saving settings…' : saveError ? 'Settings not saved' : 'Settings encrypted on this device'}</span></div>
    {saveError && <p class="notice" role="alert">{saveError} <button onClick={() => update(previous => previous)}>Retry save</button></p>}
    <HistoryStatus model={model} />
    {session.environment === 'paper' && <p class="tax-context">Paper account · Simulated trades. These estimates do not represent taxable activity.</p>}
    <div class="tax-summary panel"><div><span class="eyebrow">{approach === 'us' ? 'FEDERAL' : 'GERMAN'} ESTIMATE · {year}</span>
      <h2>{ready ? money(estimate!.tax) : '—'}</h2><p>Tax on included stock sales, before unentered adjustments</p></div>
      <dl><div><dt>Gross realized gain · {currency}</dt><dd>{ready ? money(shortGain + longGain) : '—'}</dd></div>
        <div><dt>Taxable gain after inputs</dt><dd>{ready ? money(estimate!.taxable) : '—'}</dd></div>
        <div><dt>Matched lots</dt><dd>{included.length} included · {excluded.length} excluded · {pending + missing} pending</dd></div></dl>
    </div>
    {blockers.length > 0 && <div class="tax-review" role="status"><strong>Complete the estimate</strong><ul>{blockers.map(message => <li key={message}>{message}</li>)}</ul></div>}
    {model.activitiesComplete && !rows.length && <p class="tax-context">No matched stock sales in {year}. Open positions are not realized gains.</p>}
    {(excluded.length > 0 || unsupported.length > 0) && <p class="tax-context">Excluded: {excluded.length} matched lots · {unsupported.length} unsupported fills. Details are listed in the report.</p>}
    {unmatchedSales.length > 0 && <p class="tax-review">Sales without an earlier matching buy: {unmatchedSales.length}. These may open short positions or have missing acquisition history. Review them separately; they are not included in the estimate.</p>}
    <div class="tax-grid">
      <section class="panel tax-settings" aria-label="Calculation inputs"><h2>Calculation inputs</h2>
        {approach === 'us' ? <><p>Choose your planning rates. The defaults are examples, not rates inferred from your income.</p><div class="tax-fields">
          {field('shortRate', 'Short-term rate (%)', 'Ordinary-income scenario rate', 0, 100)}
          {field('longRate', 'Long-term rate (%)', 'Capital-gains scenario rate', 0, 100)}
          {field('shortLoss', 'Short-term loss carryforward (USD)')}{field('longLoss', 'Long-term loss carryforward (USD)')}
          {field('shortAdjustment', 'Short-term net adjustment (USD)', 'Signed change to gain, including verified wash-sale or fee adjustments', -1e12)}
          {field('longAdjustment', 'Long-term net adjustment (USD)', 'Signed change to gain after reviewing basis and holding periods', -1e12)}
        </div><label class="tax-checkbox"><input type="checkbox" checked={inputs.separate} onChange={event => changeInput('separate', event.currentTarget.checked)} />Married filing separately</label>
          {ready && us && <dl class="tax-breakdown"><div><dt>Short-term after netting</dt><dd>{money(us.shortNet)}</dd></div><div><dt>Long-term after netting</dt><dd>{money(us.longNet)}</dd></div>
            <div><dt>Potential ordinary-income deduction, up to</dt><dd>{money(us.deduction)}</dd></div><div><dt>Loss remaining after maximum deduction</dt><dd>{money(us.remainingLoss)}</dd></div></dl>}
          <p class="tax-help">Loss deductions and carryforwards need the Schedule D worksheet. The estimate does not subtract a tax benefit for losses.</p>
        </> : <><p>Private stock investments: capital-income tax, solidarity surcharge and optional church tax.</p>
          <label class="tax-checkbox"><input type="checkbox" checked={inputs.joint} onChange={event => changeInput('joint', event.currentTarget.checked)} />Joint assessment · €2,000 allowance</label>
          <div class="tax-fields">{field('allowanceUsed', 'Allowance already used (EUR)', `Annual allowance: €${inputs.joint ? '2,000' : '1,000'}`, 0, inputs.joint ? 2000 : 1000)}
            {field('stockLoss', 'Stock-loss carryforward (EUR)')}{field('germanyAdjustment', 'Net stock-gain adjustment (EUR)', 'Signed change for verified fees, basis or settlement-year corrections', -1e12)}
            <label>Church tax<select aria-label="Church tax" value={inputs.church} onChange={event => changeInput('church', event.currentTarget.value as TaxInputs['church'])}>
              <option value="0">None</option><option value="8">8% · Bavaria / Baden-Württemberg</option><option value="9">9%</option></select></label></div>
          {ready && germany && <dl class="tax-breakdown"><div><dt>Allowance applied</dt><dd>{money(germany.allowanceApplied)}</dd></div>
            <div><dt>Capital-income tax</dt><dd>{money(germany.capital)}</dd></div><div><dt>Solidarity surcharge</dt><dd>{money(germany.solidarity)}</dd></div>
            <div><dt>Church tax</dt><dd>{money(germany.church)}</dd></div><div><dt>Remaining stock loss</dt><dd>{money(germany.remainingLoss)}</dd></div></dl>}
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
    {approach === 'germany' && <section class="panel tax-fx" aria-label="EUR exchange rates"><div class="tax-section-heading"><div><h2>EUR exchange rates</h2><p>EUR per 1 USD · Purchase costs and proceeds are converted on their own dates.</p></div>
      <button disabled={fxLoading || !dates.length} onClick={() => void loadRates()}>{fxLoading ? 'Loading rates…' : 'Load ECB rates'}</button></div>
      <p class="tax-help">ECB reference rates via Frankfurter. Weekends and holidays use the latest preceding fixing, up to seven days old. Manual overrides are preserved.</p>
      {fxError && <p class="notice" role="alert">{fxError}</p>}
      <FxEditor key={year} dates={dates} rates={rates} changeRates={changeRates} />
    </section>}
    <TablePanel title="Matched sale lots" className="tax-lots"><table><thead><tr><th>Symbol</th><th>Acquired</th><th>Disposed</th><th class="numeric">Quantity</th><th>Term</th>
      <th class="numeric">Cost · {currency}</th><th class="numeric">Proceeds · {currency}</th><th class="numeric">Gain · {currency}</th><th>Status</th></tr></thead>
      <tbody>{rows.slice(0, visible).map(row => <tr key={row.id}><td>{row.symbol}{row.direction === 'short' && <small class="cell-detail">Short</small>}</td><td>{row.acquired}</td><td>{row.disposed}</td>
        <td class="numeric">{row.qty}</td><td>{approach === 'us' && row.direction === 'long' ? `${row.term}-term` : '—'}</td>
        <td class="numeric">{money(row.cost)}</td><td class="numeric">{money(row.proceeds)}</td><td class="numeric">{money(row.gain)}</td><td>{row.status}</td></tr>)}
        {!rows.length && <EmptyRow columns={9}>No matched sales for this year.</EmptyRow>}</tbody></table>
      {rows.length > visible && <button class="tax-more" onClick={() => setVisible(value => value + 100)}>Show more lots ({number(rows.length - visible)} remaining)</button>}</TablePanel>
    <section class="panel tax-method" aria-label="Method and limitations"><h2>Method and limitations</h2><p>{assumptions[0]}</p>
      {approach === 'us' && <p class="tax-review">Wash sales are not automatically adjusted. Review losses and replacement purchases within 30 days before or after a sale, across all accounts, before relying on the result.</p>}
      <details><summary>Calculation rules and sources</summary><ul>{assumptions.slice(1).map(text => <li key={text}>{text}</li>)}</ul>
        <p>{approach === 'germany' ? 'Capital-income tax = taxable gain ÷ (4 + church-tax rate). Solidarity = 5.5% of that tax; church tax = the selected rate × that tax.'
          : 'Net each holding-period category, offset opposite-sign balances, then apply your selected rates to positive balances.'}</p>
        <ul>{taxSources[approach].map(source => <li key={source.url}><a href={source.url} target="_blank" rel="noreferrer">{source.title}</a></li>)}</ul></details>
    </section>
  </div>;
}

function FxEditor({ dates, rates, changeRates }: { dates: string[]; rates: FxRates; changeRates: (change: (previous: FxRates) => FxRates) => void }) {
  const [selected, setSelected] = useState(''), [value, setValue] = useState(''), [visible, setVisible] = useState(50);
  const date = dates.includes(selected) ? selected : dates[0] ?? '', parsed = amount(value, 1e-12, 1000);
  return <><form class="tax-fx-form" onSubmit={event => { event.preventDefault(); if (!date || parsed === null) return;
    changeRates(previous => ({ ...previous, [date]: { rate: parsed, date, source: 'manual' } })); setValue('');
  }}><label>Transaction date<select aria-label="Transaction date" value={date} disabled={!dates.length} onChange={event => setSelected(event.currentTarget.value)}>
      {!dates.length && <option value="">No included sales</option>}{dates.map(day => <option key={day} value={day}>{day}</option>)}</select></label>
    <label>EUR per USD<input type="number" step="any" min="0.000000000001" max="1000" value={value} onInput={event => setValue(event.currentTarget.value)} /></label>
    <button disabled={!date || parsed === null}>Set manual rate</button></form>
    <details><summary>Review {dates.length} transaction-date rates · {dates.filter(day => !rates[day]).length} missing</summary><div class="table-scroll" tabIndex={0} role="region" aria-label="Exchange rates table">
      <table><thead><tr><th>Transaction date</th><th>EUR per USD</th><th>Fixing date</th><th>Source</th><th>Override</th></tr></thead><tbody>
        {dates.slice(0, visible).map(day => <tr key={day}><td>{day}</td><td>{rates[day]?.rate ?? 'Missing'}</td><td>{rates[day]?.date ?? '—'}</td><td>{rates[day]?.source ?? '—'}</td>
          <td>{rates[day]?.source === 'manual' && <button aria-label={`Remove manual rate ${day}`} onClick={() => changeRates(previous => { const next = { ...previous }; delete next[day]; return next; })}>Remove</button>}</td></tr>)}
      </tbody></table></div>{dates.length > visible && <button onClick={() => setVisible(previous => previous + 50)}>Show more rates</button>}</details>
  </>;
}
