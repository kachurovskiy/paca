import { useState } from 'preact/hooks';
import type { Instrument } from '../taxes/ledger';
import type { ResolvedInstrument } from '../taxes/classification';
import { instrumentLabels, isFund } from '../taxes/instrument';

export function TaxInstrumentReview({ symbols, classifications, manual, loading, error, refresh, apply }: {
  symbols: string[]; classifications: Record<string, ResolvedInstrument>; manual: Record<string, Instrument>;
  loading: boolean; error: string; refresh: () => void; apply: (symbols: string[], treatment: Instrument | undefined) => void;
}) {
  const [filter, setFilter] = useState('review'), [search, setSearch] = useState(''), [visible, setVisible] = useState(50);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkType, setBulkType] = useState<Instrument>('stock');
  const pending = symbols.filter(symbol => classifications[symbol].treatment === 'other').length;
  const included = symbols.filter(symbol => classifications[symbol].treatment === 'stock').length;
  const funds = symbols.filter(symbol => isFund(classifications[symbol].treatment ?? 'other')).length;
  const excluded = symbols.filter(symbol => classifications[symbol].treatment === 'exclude').length;
  const overrides = symbols.filter(symbol => manual[symbol]).length;
  const query = search.trim().toUpperCase();
  const matches = symbols.filter(symbol => {
    const item = classifications[symbol];
    return (filter === 'all' || (filter === 'review' ? item.treatment === 'other' : filter === 'fund' ? isFund(item.treatment ?? 'other') : item.treatment === filter))
      && (!query || `${symbol} ${item.name}`.toUpperCase().includes(query));
  });
  const chosen = matches.filter(symbol => selected.has(symbol));
  const allSelected = matches.length > 0 && chosen.length === matches.length;
  const reset = () => { setSelected(new Set()); setVisible(50); };
  const bulk = (treatment: Instrument | undefined) => { apply(chosen, treatment); setSelected(new Set()); };
  return <section class="panel tax-instruments" aria-label="Instrument classification">
    <div class="tax-section-heading"><h2>Instrument assumptions</h2><button disabled={loading || !symbols.length} onClick={refresh}>{loading ? 'Checking instruments…' : 'Refresh classifications'}</button></div>
    <p>Matched securities are included automatically. Reviewed issuer references supplement broker names for 2026. Other products use the general securities assumption and are assigned automatically in the report.</p>
    <p class="tax-classification-counts" role="status">{included} shares · {funds} funds · {pending} other · {excluded} excluded manually · {overrides} overrides</p>
    {error && <p class="notice" role="alert">Instrument lookup: {error} Current results and manual choices remain available.</p>}
    <div class="tax-instrument-filters"><label>Show<select aria-label="Instrument filter" value={filter} onChange={event => { setFilter(event.currentTarget.value); reset(); }}>
      <option value="review">General assumptions ({pending})</option><option value="all">All instruments ({symbols.length})</option>
      <option value="stock">Shares / ADRs ({included})</option><option value="fund">Funds / ETFs ({funds})</option><option value="exclude">Excluded manually ({excluded})</option></select></label>
      <label>Search<input type="search" aria-label="Search instruments" placeholder="Symbol or company name" value={search} onInput={event => { setSearch(event.currentTarget.value); reset(); }} /></label></div>
    {matches.length > 0 && <><label class="tax-checkbox"><input type="checkbox" checked={allSelected} onChange={event => setSelected(event.currentTarget.checked ? new Set(matches) : new Set())} />
      Select all {matches.length} matching instruments</label>
      <div class="tax-bulk toolbar" aria-label="Bulk classification"><span>{chosen.length} selected</span>
        <select aria-label="Bulk tax category" value={bulkType} onChange={event => setBulkType(event.currentTarget.value as Instrument)}>
          {Object.entries(instrumentLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        <button disabled={!chosen.length} onClick={() => bulk(bulkType)}>Apply to selected</button>
        <button disabled={!chosen.length} onClick={() => bulk(undefined)}>Use automatic</button></div>
      <div class="tax-symbols">{matches.slice(0, visible).map(symbol => {
        const item = classifications[symbol];
        return <div class="tax-instrument-row" key={symbol}><label class="tax-pick"><input type="checkbox" aria-label={`Select ${symbol}`} checked={selected.has(symbol)}
          onChange={event => { const next = new Set(selected); if (event.currentTarget.checked) next.add(symbol); else next.delete(symbol); setSelected(next); }} /><strong>{symbol}</strong></label>
          <select aria-label={`${symbol} tax treatment`} value={manual[symbol] ?? ''} onChange={event => apply([symbol], (event.currentTarget.value || undefined) as Instrument | undefined)}>
            <option value="">Automatic{manual[symbol] ? '' : ` · ${instrumentLabels[item.treatment ?? 'other']}`}</option>
            {Object.entries(instrumentLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
          <div class="tax-instrument-meta"><span>{item.name || 'No broker name available'}</span><small>{item.reason}</small>
            {item.reference && <small><a href={item.reference.url} target="_blank" rel="noopener noreferrer">Issuer / SEC reference</a> · reviewed {item.reference.reviewedOn} for {item.reference.taxYear}</small>}
            {item.taxAssumption && <small>German form: Anlage KAP · general securities assumption.</small>}</div></div>;
      })}</div>
      {matches.length > visible && <button class="tax-more" onClick={() => setVisible(value => value + 50)}>Show more instruments ({matches.length - visible} remaining)</button>}
    </>}
    {!matches.length && <p class="tax-help">{!symbols.length ? 'Instruments appear after buys and sells are matched.' : filter === 'review' && !query ? 'No general assumptions to refine. Choose All instruments to inspect the categories.' : 'No instruments match this filter.'}</p>}
    <p class="tax-help">Selected fund exemptions apply to German long fund sales and distributions. The default is 0%. New manual choices take precedence; earlier stock-only choices are reset for this broader estimate.</p>
  </section>;
}
