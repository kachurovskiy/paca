import { useEffect, useState } from 'preact/hooks';
import type { Vault } from '../core/vault';
import type { TaxReportController, TaxExport } from '../taxes/report-controller';
import { amount, type TaxInputs } from '../taxes/calculation';
import { missingRateDates } from '../taxes/fx';
import { taxDate, type FxRates } from '../taxes/ledger';
import { TAX_YEARS } from '../taxes/preferences';
import { taxSources } from '../taxes/report';
import { EmptyRow, Segmented, TablePanel } from './controls';
import { HistoryStatus } from './history-progress';
import { download, number, useFeature } from './hooks';
import './taxes.css';
import { TaxInstrumentReview } from './tax-instruments';
import { instrumentLabels, isFund } from '../taxes/instrument';
import { TaxCashReview } from './tax-cash';
import { taxSupportMessage } from '../taxes/support-message';
import { TaxSupportMessage } from './tax-support';

const formats = {
  us: new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }),
  germany: new Intl.NumberFormat('en-IE', { style: 'currency', currency: 'EUR' }),
};
type NumericInput = Exclude<keyof TaxInputs, 'separate' | 'joint' | 'church'>;

export function TaxesView({ controller, vault }: { controller: TaxReportController; vault: Vault }) {
  const {derived,saving,saveError,fxLoading,fxError,pdfLoading,pdfFiles,exportError}=useFeature(controller);
  const {model,classification,interest,cash,nameChanges,approach,year,manualInstruments,inputs,rates,currency,
    nameChangeRows,unresolvedChanges,symbols,classifications,rows,payments,credited,interestIncome,pendingInterest,
    interestKnown,cashRows,income,feeTotals,cashKnown,feeEvidence,dates,missingDates,included,excluded,unsupported,unmatchedSales,
    missing,shortGain,longGain,stockGain,otherGain,exemptionReduction,realizedFees,us,germany,estimate,remainingTax,blockers,ready,importing,assumptions,report}=derived;
  const {update,changeInput,changeRates,loadRates}=controller;
  const [visible,setVisible]=useState(100),[lotFilter,setLotFilter]=useState('all');
  useEffect(()=>controller.start(),[controller]);
  useEffect(()=>{setVisible(100);setLotFilter('all');},[year,approach]);
  const money=(value:number|null|undefined)=>value==null?'—':formats[approach].format(value);
  const displayedRows=lotFilter==='pending'?rows.filter(row=>row.status==='Missing EUR rate'):lotFilter==='included'?included:lotFilter==='excluded'?excluded:rows;
  const saveFile=(file:TaxExport|undefined)=>{
    if(!file)return;
    try{download(file.name,typeof file.contents==='string'?file.contents:new Blob([new Uint8Array(file.contents).buffer],{type:file.mime}));}
    catch{controller.exportFailure('The report could not be downloaded. Unlock the workspace and retry.');}
  };
  const exportReport=async(format:'json'|'pdf')=>saveFile(await controller.exportReport(format));
  const field = (name: NumericInput, label: string, help?: string, min = 0, max = 1e12) => {
    const valid = amount(inputs[name], min, max) !== null;
    return <label>{label}<input type="number" step="any" min={min} max={max} value={inputs[name]} aria-label={label}
      aria-describedby={help ? `tax-${name}-help` : undefined} aria-invalid={!valid}
      onInput={event => changeInput(name, event.currentTarget.value)} />{help && <small id={`tax-${name}-help`}>{help}</small>}</label>;
  };
  const supportMessage = taxSupportMessage(report);
  const nameChangesNeedReview = !!nameChanges.error || unresolvedChanges.length > 0;
  const nameChangeStatus = nameChanges.error ? 'Import needs attention' : nameChanges.loading ? 'Importing' : !nameChanges.complete ? 'Import incomplete'
    : `${nameChangeRows.filter(row => row.status === 'Applied').length} applied${unresolvedChanges.length ? ` · ${unresolvedChanges.length} need review` : ''}`;
  return <div class="feature-page taxes-page">
    <div class="page-heading"><div><span class="eyebrow">YOUR PORTFOLIO</span><h1>Taxes</h1><p>Best-effort estimates for trading gains, dividends and cash interest, with fees and withholding.</p></div>
      <div class="toolbar"><button disabled={!model.historyProgress} onClick={controller.toggleImport}>
        {importing ? 'Pause import' : model.activitiesComplete ? 'Refresh history' : 'Resume import'}</button>
        <button onClick={() => void exportReport('json')} disabled={!model.activities.length && !model.activitiesComplete}>Download JSON</button>
        <button onClick={() => void exportReport('pdf')} disabled={pdfLoading || (!model.activities.length && !model.activitiesComplete)}>{pdfLoading ? 'Creating PDF…' : 'Download PDF'}</button></div></div>
    <p class="tax-help">PDF: annual tax summary with instrument totals and monthly income, fees and withholding. JSON: complete transaction records and calculation details.</p>
    {exportError && <p class="notice" role="alert">{exportError}</p>}
    {pdfFiles.length > 1 && <section class="panel tax-pdf-parts" aria-label="PDF report parts"><h2>PDF report ready</h2>
      <p>The complete report is divided into {pdfFiles.length} parts of at most 200 pages. Download every part; the page numbers continue across files.</p>
      <div class="toolbar">{pdfFiles.map((file, index) => <button key={file.name} title={file.name} onClick={() => {
        try { saveFile(controller.pdfPart(index)); }
        catch { controller.exportFailure('The PDF could not be downloaded. Unlock the workspace and retry.'); }
      }}>Download PDF part {index + 1} of {pdfFiles.length} ({file.pages} pages)</button>)}</div>
    </section>}
    <div class="tax-selection"><Segmented label="Tax approach" value={approach} options={[{ value: 'us', label: 'United States' }, { value: 'germany', label: 'Germany' }]}
      onChange={value => update(previous => ({ ...previous, approach: value }))} />
      <label>Tax year<select aria-label="Tax year" value={year} onChange={event => update(previous => ({ ...previous, year: Number(event.currentTarget.value) }))}>
        {TAX_YEARS.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
      <span class="tax-saved" role="status">{saving ? 'Saving settings…' : saveError ? 'Settings not saved' : 'Settings encrypted on this device'}</span></div>
    {saveError && <p class="notice" role="alert">{saveError} <button onClick={() => update(previous => previous)}>Retry save</button></p>}
    <HistoryStatus model={model} />
    <details class={`tax-name-changes${nameChangesNeedReview ? ' tax-review' : ''}`} open={nameChangesNeedReview}><summary>Name changes · {nameChangeStatus}</summary>
      <p>Matched name changes preserve the original purchase dates, costs and trading fees. Records through {year} are shown because earlier changes can affect this year's sales.</p>
      {nameChanges.error && <p class="notice" role="alert">{nameChanges.error}</p>}
      <button disabled={nameChanges.loading} onClick={controller.refreshNameChanges}>Refresh name changes</button>
      {!!nameChangeRows.length && <div class="table-scroll" tabIndex={0} role="region" aria-label="Name changes"><table><thead><tr><th>Date</th><th>Old ticker</th><th>New ticker</th><th>Quantity</th><th>Status</th></tr></thead>
        <tbody>{nameChangeRows.map(row => <tr key={JSON.stringify(row.activities.map(item => item.id))}><td>{row.date}</td><td>{row.from || 'Unknown'}</td><td>{row.to || 'Unknown'}</td><td>{row.qty || '—'}</td><td>{row.status}{row.reason && `: ${row.reason}`}</td></tr>)}</tbody></table></div>}
    </details>
    {controller.account.environment === 'paper' && <p class="tax-context">Paper account · Simulated trades. These estimates do not represent taxable activity.</p>}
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
      filename={`paca-alpaca-support-${year}-${controller.account.environment}.txt`} />}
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
      <TaxInstrumentReview key={`${controller.account.id}:${year}`} symbols={symbols} classifications={classifications} manual={manualInstruments}
        loading={classification.loading} error={classification.error} refresh={controller.refreshInstruments}
        apply={(selected, treatment) => update(previous => {
          const next = { ...previous.instruments };
          for (const symbol of selected) { if (treatment) next[symbol] = treatment; else delete next[symbol]; }
          return { ...previous, instruments: next };
        })} />
    </div>
    <section class="panel tax-settings" aria-label="Cash interest"><div class="tax-section-heading"><div><h2>Cash interest</h2>
      <p>Alpaca interest payments in {year}: {interestKnown ? money(interestIncome) : 'coverage incomplete'}.</p></div>
      <button disabled={interest.loading} onClick={controller.refreshInterest}>{interest.loading ? 'Importing interest…' : 'Refresh interest'}</button></div>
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
      refresh={controller.refreshCash} />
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
