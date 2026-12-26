import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { ExplorerRow, ExplorerSelection, ExplorerTimeframe } from '../explorer/types';
import { number, useFeature } from './hooks';
import { explorerPrice } from '../explorer/format';
import { ExplorerChart } from './explorer-chart';
import { ChartViewport } from './chart-viewport';
import { useExplorerScroll, type ExplorerPosition } from './explorer-scroll';
import './explorer.css';

export interface ExplorerViewState {mode:'grid'|'table';query:string}
export const initialExplorerView:ExplorerViewState={mode:'grid',query:''};
const compact=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2});
const stamp=(time:number)=>new Date(time).toLocaleString();
export function ExplorerView({session,symbols,changeWatchlist,openChart,view,changeView,position}:{session:Session;symbols:string[];changeWatchlist:(symbols:string[])=>void;openChart:(selection:ExplorerSelection)=>void;view:ExplorerViewState;changeView:(view:ExplorerViewState)=>void;position:ExplorerPosition}){
  const model=useFeature(session.explorer);
  const [settings,setSettings]=useState(model.options),[error,setError]=useState('');
  const {query,mode}=view;
  const root=useRef<HTMLElement>(null),remember=useExplorerScroll(root,position);
  const [viewport]=useState(()=>new ChartViewport());
  useEffect(()=>()=>viewport.dispose(),[viewport]);
  const running=model.phase==='ranking'||model.phase==='loading';
  const load=()=>{setError('');void session.explorer.load(settings).catch(e=>setError(e instanceof Error?e.message:String(e)));};
  const retry=(symbol?:string)=>{setError('');void session.explorer.retry(symbol).catch(e=>setError(e instanceof Error?e.message:String(e)));};
  // Returning from Terminal keeps the loaded market snapshot and scroll position.
  useEffect(()=>{if(session.explorer.model.phase==='idle')load();},[session]);
  const failed=model.rows.filter(row=>row.state==='error').length;
  const rows=useMemo(()=>{
    const search=query.trim().toUpperCase();
    return model.rows.filter(row=>!search||(row.symbol+' '+row.name).toUpperCase().includes(search));
  },[model.rows,query]);
  const open=(row:ExplorerRow)=>{remember(row.symbol);openChart({symbol:row.symbol,timeframe:model.options.timeframe});};
  const watch=(symbol:string)=>changeWatchlist(symbols.includes(symbol)?symbols.filter(s=>s!==symbol):[...symbols,symbol]);
  const actions=(row:ExplorerRow)=><div class="explorer-actions"><button onClick={()=>open(row)} aria-label={`Open ${row.symbol} chart`}>Chart</button>
    <button aria-label={`${symbols.includes(row.symbol)?'Remove':'Add'} ${row.symbol} ${symbols.includes(row.symbol)?'from':'to'} watchlist`} aria-pressed={symbols.includes(row.symbol)} onClick={()=>watch(row.symbol)}>{symbols.includes(row.symbol)?'Watching':'+ Watch'}</button>
    {row.state==='error'&&<button disabled={running} aria-label={`Retry ${row.symbol} history`} onClick={()=>retry(row.symbol)}>Retry</button>}</div>;
  const pendingLabel=running?'Loading candles…':model.phase==='stopped'?'Loading stopped':'Not loaded';
  const status=(row:ExplorerRow)=><div class="explorer-card-status">
    {row.state==='pending'?<span class="neutral">{pendingLabel}</span>:row.state==='error'?<><span>{row.bars?.length?'Showing cached candles · refresh failed':'History unavailable'}</span><small>{row.error}</small></>
      :<span>{row.bars?.length?number(row.bars.length)+' candles':'No completed candles'}</span>}
  </div>;
  const empty=running?'Loading market charts…':model.rows.length?'No instruments match this search.':model.phase==='done'?'No instruments have session volume and a price from $1 to $1,000.':'Refresh charts to explore instruments.';
  return <section ref={root} class="feature-page explorer-page explorer-grid-view" aria-label="Volume explorer">
    <div class="page-heading"><div><h1>Explore</h1><p>High-volume US equities · $1–$1,000</p></div></div>
    <form class="explorer-controls" onSubmit={event=>{event.preventDefault();load();}}>
      <label>Timeframe<select aria-label="Explorer timeframe" value={settings.timeframe} disabled={running} onChange={e=>setSettings({...settings,timeframe:e.currentTarget.value as ExplorerTimeframe})}><option value="1Hour">1H · hourly</option><option value="1Day">1D · daily</option></select></label>
      <label>Top instruments<input aria-label="Top instruments by USD volume" type="number" min="100" max="1000" step="100" required value={settings.count} disabled={running} onInput={e=>setSettings({...settings,count:Number(e.currentTarget.value)})}/></label>
      {running?<button type="button" onClick={()=>session.explorer.stop()}>Stop loading</button>:<button type="button" onClick={load}>{model.phase==='idle'?'Load charts':'Refresh charts'}</button>}
      {!running&&failed>0&&<button type="button" onClick={()=>retry()}>Retry failed histories ({failed})</button>}
      {(settings.timeframe!==model.options.timeframe||settings.count!==model.options.count)&&<small>Refresh to apply these settings.</small>}
    </form>
    {(error||model.error)&&<p class="notice" role="alert">{error||model.error}</p>}
    <div class="explorer-progress" role="status" aria-live="polite">
      {model.phase==='ranking'?<>Ranking previous trading day USD volume · {number(model.progress)} / {model.total?number(model.total):'…'} instruments</>
        :model.phase==='loading'?<>Loading charts · {model.progress} / {model.total}</>
        :model.phase==='stopped'?<>Loading stopped · {model.progress} / {model.total} loaded. Refresh to continue.</>
        :model.phase==='done'?<>{model.rows.length} ranked{failed?` · ${failed} refreshes failed`:''}</>:null}
      {running&&<progress max={model.total||1} value={model.progress}/>}
    </div>
    {model.volumeDate&&<p class="explorer-caption">Volume session: <strong>{model.volumeDate}</strong> · previous trading day · {model.options.timeframe==='1Hour'?'1H regular session':'1D'}.
      {model.rankedAt&&<> Ranking {model.rankingReused?'reused from':'updated'} {stamp(model.rankedAt)}.</>}</p>}
    <div class="explorer-filters"><div class="explorer-view-switch" role="group" aria-label="Explorer view"><button aria-pressed={mode==='grid'} onClick={()=>changeView({...view,mode:'grid'})}>Chart grid</button><button aria-pressed={mode==='table'} onClick={()=>changeView({...view,mode:'table'})}>Table</button></div>
      <label>Find instrument<input aria-label="Find explorer instrument" type="search" placeholder="Symbol or name" value={query} onInput={e=>changeView({...view,query:e.currentTarget.value})}/></label>
      <span class="explorer-count">{rows.length} {rows.length===1?'instrument':'instruments'} · USD volume rank</span>
    </div>
    {mode==='grid'?<div class="explorer-chart-grid">
      {rows.map(row=><article key={row.symbol} data-explorer-symbol={row.symbol} class="explorer-card" aria-label={`${row.symbol} USD volume rank ${row.rank}`}>
        <div class="explorer-card-heading"><div><span class="explorer-rank">#{row.rank}</span> <button class="explorer-symbol" onClick={()=>open(row)}>{row.symbol}</button><small class="explorer-name" title={row.name}>{row.name}</small></div>
          <div class="explorer-card-price"><strong title={row.snapshot.priceAt?stamp(row.snapshot.priceAt):undefined}>{explorerPrice(row.snapshot.price)}</strong><small title={`${explorerPrice(row.dollarVolume)} estimated USD volume`}>{compact.format(row.dollarVolume)} vol</small></div></div>
        <ExplorerChart viewport={viewport} symbol={row.symbol} bars={row.bars} timeframe={model.options.timeframe} placeholder={row.state==='pending'?pendingLabel:row.state==='error'?'History unavailable':'No completed candles'}/>
        <div class="explorer-card-footer">{status(row)}{actions(row)}</div>
      </article>)}
    </div>:<div class="table-scroll explorer-table"><table><thead><tr><th>Rank</th><th>Instrument</th><th>USD volume</th><th>Last trade</th><th>History</th><th/></tr></thead><tbody>
      {rows.map(row=><tr key={row.symbol} data-explorer-symbol={row.symbol}>
        <td>{row.rank}</td><td><button class="explorer-symbol" onClick={()=>open(row)}>{row.symbol}</button><small class="explorer-name" title={row.name}>{row.name}</small></td>
        <td>{compact.format(row.dollarVolume)}</td><td>{explorerPrice(row.snapshot.price)}</td><td>{status(row)}</td><td>{actions(row)}</td>
      </tr>)}
    </tbody></table></div>}
    {!rows.length&&<p class="empty-state">{empty}</p>}
  </section>;
}
