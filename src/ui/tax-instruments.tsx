import { useState } from 'preact/hooks';
import type { Instrument } from '../taxes/ledger';
import type { ResolvedInstrument } from '../taxes/classification';

export function TaxInstrumentReview({ symbols, classifications, manual, loading, error, refresh, apply }: {
  symbols: string[]; classifications: Record<string, ResolvedInstrument>; manual: Record<string, Instrument>;
  loading: boolean; error: string; refresh: () => void; apply: (symbols: string[], treatment: Instrument | undefined) => void;
}) {
  const [filter, setFilter] = useState('review'), [search, setSearch] = useState(''), [visible, setVisible] = useState(50);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const pending = symbols.filter(symbol => classifications[symbol].treatment === null).length;
  const included = symbols.filter(symbol => classifications[symbol].treatment === 'stock').length;
  const excluded = symbols.filter(symbol => classifications[symbol].treatment === 'exclude').length;
  const overrides = symbols.filter(symbol => manual[symbol]).length;
  const query = search.trim().toUpperCase();
  const matches = symbols.filter(symbol => {
    const item = classifications[symbol];
    return (filter === 'all' || (filter === 'review' ? item.treatment === null : item.treatment === filter))
      && (!query || `${symbol} ${item.name}`.toUpperCase().includes(query));
  });
  const chosen = matches.filter(symbol => selected.has(symbol));
  const allSelected = matches.length > 0 && chosen.length === matches.length;
  const reset = () => { setSelected(new Set()); setVisible(50); };
  const bulk = (treatment: Instrument | undefined) => { apply(chosen, treatment); setSelected(new Set()); };
  return <section class="panel tax-instruments" aria-label="Instrument classification">
    <div class="tax-section-heading"><h2>Included instruments</h2><button disabled={loading || !symbols.length} onClick={refresh}>{loading ? 'Checking instruments…' : 'Refresh classifications'}</button></div>
    <p>Common shares and unsupported products are detected from broker names. Review exceptions or override any result.</p>
    <p class="tax-classification-counts" role="status">{included} stocks · {excluded} excluded · {pending} need review · {overrides} manual overrides</p>
    {error && <p class="notice" role="alert">Instrument lookup: {error} Current results and manual choices remain available.</p>}
    <div class="tax-instrument-filters"><label>Show<select aria-label="Instrument filter" value={filter} onChange={event => { setFilter(event.currentTarget.value); reset(); }}>
      <option value="review">Needs review ({pending})</option><option value="all">All instruments ({symbols.length})</option>
      <option value="stock">Included stocks ({included})</option><option value="exclude">Excluded ({excluded})</option></select></label>
      <label>Search<input type="search" aria-label="Search instruments" placeholder="Symbol or company name" value={search} onInput={event => { setSearch(event.currentTarget.value); reset(); }} /></label></div>
    {matches.length > 0 && <><label class="tax-checkbox"><input type="checkbox" checked={allSelected} onChange={event => setSelected(event.currentTarget.checked ? new Set(matches) : new Set())} />
      Select all {matches.length} matching instruments</label>
      <div class="tax-bulk toolbar" aria-label="Bulk classification"><span>{chosen.length} selected</span>
        <button disabled={!chosen.length} onClick={() => bulk('stock')}>Include selected as stocks</button>
        <button disabled={!chosen.length} onClick={() => bulk('exclude')}>Exclude selected</button>
        <button disabled={!chosen.length} onClick={() => bulk(undefined)}>Use automatic</button></div>
      <div class="tax-symbols">{matches.slice(0, visible).map(symbol => {
        const item = classifications[symbol];
        return <div class="tax-instrument-row" key={symbol}><label class="tax-pick"><input type="checkbox" aria-label={`Select ${symbol}`} checked={selected.has(symbol)}
          onChange={event => { const next = new Set(selected); if (event.currentTarget.checked) next.add(symbol); else next.delete(symbol); setSelected(next); }} /><strong>{symbol}</strong></label>
          <select aria-label={`${symbol} tax treatment`} value={manual[symbol] ?? ''} onChange={event => apply([symbol], (event.currentTarget.value || undefined) as Instrument | undefined)}>
            <option value="">Automatic{manual[symbol] ? '' : item.treatment === 'stock' ? ' · stock' : item.treatment === 'exclude' ? ' · excluded' : ' · needs review'}</option>
            <option value="stock">Ordinary stock · include</option><option value="exclude">Other instrument · exclude</option></select>
          <div class="tax-instrument-meta"><span>{item.name || 'No broker name available'}</span><small>{item.reason}</small></div></div>;
      })}</div>
      {matches.length > visible && <button class="tax-more" onClick={() => setVisible(value => value + 50)}>Show more instruments ({matches.length - visible} remaining)</button>}
    </>}
    {!matches.length && <p class="tax-help">{!symbols.length ? 'Instruments appear after buys and sells are matched.' : filter === 'review' && !query ? 'No instruments need manual review. Choose All instruments to inspect or override the automatic results.' : 'No instruments match this filter.'}</p>}
    <p class="tax-help">Automatic results are suggestions, not broker tax classifications. Your manual choices take precedence. FIFO basis still needs reconciliation for transfers and corporate actions.</p>
  </section>;
}
