import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { ExplorerRow, ExplorerSelection, ExplorerTimeframe } from '../explorer/types';
import { number, useFeature } from './hooks';
import { explorerPrice } from '../explorer/format';
import { ExplorerChart } from './explorer-chart';
import './explorer.css';

const compact=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2});
const stamp=(time:number)=>new Date(time).toLocaleString();
export interface ExplorerViewState { mode:'grid'|'table'; pageSize:number; page:number; query:string; onlyMatches:boolean; sort:string }
export const initialExplorerView:ExplorerViewState={mode:'grid',pageSize:24,page:0,query:'',onlyMatches:false,sort:'volume'};
export function ExplorerView({session,symbols,changeWatchlist,openChart,view,changeView}:{session:Session;symbols:string[];changeWatchlist:(symbols:string[])=>void;openChart:(selection:ExplorerSelection)=>void;view:ExplorerViewState;changeView:(view:ExplorerViewState)=>void}){
  const model=useFeature(session.explorer),[settings,setSettings]=useState(model.options),[error,setError]=useState('');
  const {query,onlyMatches,sort,page,mode}=view;
  const gridStart=useRef<HTMLDivElement>(null);
  const updateView=(patch:Partial<ExplorerViewState>)=>changeView({...view,...patch});
  const setPage=(page:number)=>updateView({page});
  const running=model.phase==='ranking'||model.phase==='analyzing';
  const scan=(refresh=false)=>{setError('');setPage(0);void session.explorer.scan(settings,refresh).catch(e=>setError(String(e instanceof Error?e.message:e)));};
  // The session owns this work: opening a chart must not strand the remaining cards.
  useEffect(()=>{if(session.explorer.model.phase==='idle')scan();},[session]);
  const matches=model.rows.filter(row=>row.analysis?.qualifies).length,failed=model.rows.filter(row=>row.state==='error').length;
  const rows=useMemo(()=>{
    const search=query.trim().toUpperCase();
    const values=model.rows.filter(row=>(!onlyMatches||row.analysis?.qualifies)&&(!search||(row.symbol+' '+row.name).toUpperCase().includes(search)));
    if(sort==='reward')values.sort((a,b)=>(b.analysis?.plan?.rewardRisk??-1)-(a.analysis?.plan?.rewardRisk??-1)||a.rank-b.rank);
    if(sort==='break')values.sort((a,b)=>(a.analysis?.barsAgo??Infinity)-(b.analysis?.barsAgo??Infinity)||a.rank-b.rank);
    return values;
  },[model.rows,query,onlyMatches,sort]);
  const pageSize=mode==='grid'?view.pageSize:50,pages=Math.max(1,Math.ceil(rows.length/pageSize)),index=Math.min(page,pages-1);
  const visibleRows=rows.slice(index*pageSize,(index+1)*pageSize);
  const hasResults=model.rows.length>0;
  const open=(row:ExplorerRow)=>openChart({symbol:row.symbol,timeframe:model.options.timeframe,line:row.analysis?.line,plan:row.analysis?.plan});
  const actions=(row:ExplorerRow)=>{const watched=symbols.includes(row.symbol);return <div class="explorer-actions"><button onClick={()=>open(row)} aria-label={`Open ${row.symbol} chart`}>Chart</button><button aria-label={`${watched?'Remove':'Add'} ${row.symbol} ${watched?'from':'to'} watchlist`} aria-pressed={watched} onClick={()=>changeWatchlist(watched?symbols.filter(s=>s!==row.symbol):[...symbols,row.symbol])}>{watched?'Watching':'+ Watch'}</button></div>;};
  const pendingLabel=running?'Scanning…':model.phase==='stopped'?'Scan stopped':'Not scanned';
  const status=(row:ExplorerRow)=>row.state==='pending'?<span class="neutral">{pendingLabel}</span>:row.state==='error'?<span title={row.error}>History unavailable</span>:<><strong class={row.analysis?.qualifies?'positive':''}>{row.analysis?.reason}</strong>{row.analysis?.line?.brokenAt&&<small>{row.analysis.barsAgo===0?'Latest completed candle':`${row.analysis.barsAgo} candles ago`} · {stamp(row.analysis.line.brokenAt*1000)}</small>}</>;
  const empty=running?'Loading the market scan…':hasResults?'No instruments match these filters.':model.phase==='done'?'No instruments have session volume and a price from $1 to $1,000.':'Refresh scan to explore instruments.';
  const goPage=(page:number)=>{setPage(page);gridStart.current?.scrollIntoView({block:'start'});};
  const pagination=(label:string)=><nav class="explorer-pagination" aria-label={label}><span>{rows.length?`${index*pageSize+1}–${Math.min((index+1)*pageSize,rows.length)} of ${rows.length}`:'0 instruments'}</span><button disabled={index===0} onClick={()=>goPage(index-1)}>Previous</button><span>Page {index+1} / {pages}</span><button disabled={index+1===pages} onClick={()=>goPage(index+1)}>Next</button></nav>;
  return <section class={`feature-page explorer-page${mode==='grid'?' explorer-grid-view':''}`} aria-label="Volume explorer">
    <div class="page-heading"><div><h1>Volume explorer</h1><p>High-volume US equities · $1–$1,000 · recent upside resistance breaks</p></div>
      <button class={onlyMatches?'primary':''} disabled={!hasResults} onClick={()=>updateView({onlyMatches:!onlyMatches,page:0})}>{onlyMatches?'Show all instruments':`Show ${matches} ${matches===1?'match':'matches'}`}</button></div>
    <form class="explorer-controls" onSubmit={event=>{event.preventDefault();scan(true);}}>
      <label>Top instruments<input aria-label="Top instruments by USD volume" type="number" min="100" max="1000" step="100" required value={settings.count} disabled={running} onInput={e=>setSettings({...settings,count:Number(e.currentTarget.value)})}/></label>
      <label>Timeframe<select aria-label="Explorer timeframe" value={settings.timeframe} disabled={running} onChange={e=>setSettings({...settings,timeframe:e.currentTarget.value as ExplorerTimeframe})}><option value="1Hour">1H · hourly</option><option value="1Day">1D · daily</option></select></label>
      <label>Minimum reward/risk<input aria-label="Minimum reward to risk" type="number" min="1" max="10" step="0.1" required value={settings.minRewardRisk} disabled={running} onInput={e=>setSettings({...settings,minRewardRisk:Number(e.currentTarget.value)})}/></label>
      <label>Break within candles<input aria-label="Recent breakout candles" type="number" min="1" max="10" step="1" required value={settings.recentBars} disabled={running} onInput={e=>setSettings({...settings,recentBars:Number(e.currentTarget.value)})}/></label>
      {running?<button type="button" onClick={event=>{event.preventDefault();session.explorer.stop();}}>Stop scan</button>:<button class="primary">{model.phase==='idle'?'Scan':'Refresh scan'}</button>}
    </form>
    {(error||model.error)&&<p class="notice" role="alert">{error||model.error}</p>}
    <div class="explorer-progress" role="status" aria-live="polite">
      {model.phase==='ranking'?<>Ranking session USD volume · {number(model.progress)} / {model.total?number(model.total):'…'} instruments</>
        :model.phase==='analyzing'?<>Scanning breakouts · {model.progress} / {model.total} · {matches} matches</>
        :model.phase==='stopped'?<>Scan stopped · {model.progress} / {model.total} checked. Refresh to scan again.</>
        :model.phase==='done'?<>{model.rows.length} ranked · {matches} {matches===1?'match':'matches'}{failed?` · ${failed} histories unavailable`:''}</>:null}
      {running&&<progress max={model.total||1} value={model.progress}/>}
    </div>
    {model.volumeDate&&<p class="explorer-caption">Volume session: <strong>{model.volumeDate}</strong> · SIP USD volume{model.phase!=='ranking'?` · ${number(model.covered)} of ${number(model.universe)} instruments had session volume and a $1–$1,000 price at ranking`:''}.
      {model.rankedAt&&<> Ranking {model.rankingReused?'reused from':'updated'} {stamp(model.rankedAt)}.</>}
      {model.startedAt&&<> Scan started {stamp(model.startedAt)} · {model.options.timeframe==='1Hour'?'1H regular-session':'1D'} · minimum {model.options.minRewardRisk}:1.</>}</p>}
    <details class="explorer-method"><summary>How matches and levels are chosen</summary><p>Two completed closes above a resistance trendline confirm a break. Highlights require a break within the selected candle count, price still above the line and no more than 2 ATR beyond it, and the selected minimum reward/risk.</p>
      <p>USD volume estimates the value traded: session share volume × volume-weighted average price (VWAP), or that session's close when VWAP is unavailable.</p>
      <p>Rankings are saved across app restarts for 15 minutes during the regular session. A ranking fetched after the close is reused until the next session opens. Refresh scan always updates the ranking. Reused rankings still refresh selected stocks' prices and analyze current completed candles.</p>
      <p>The stop sits below the recent five-candle low, at least 1.5 ATR below entry, and below the broken line. The target is the nearest earlier confirmed swing high above entry. Without an overhead target, a setup is not highlighted. Fresh ask prices are used when available; otherwise the last eligible trade is used. Spreads above 1% are excluded when a current quote is available.</p>
      <p>Hourly scans search six months of regular-session SIP candles for short and long trendlines; daily scans use completed market sessions, including early closes. Ranking uses the current session after the open and the prior session before the open. Prices from $1 through $1,000 are included before selecting the top instruments; unknown prices are excluded. Prices and levels are a scan snapshot; refresh and review the chart before trading. Estimated R/R excludes fees and slippage.</p></details>
    <div class="explorer-filters"><div class="explorer-view-switch" role="group" aria-label="Explorer view"><button aria-pressed={mode==='grid'} onClick={()=>updateView({mode:'grid',page:0})}>Chart grid</button><button aria-pressed={mode==='table'} onClick={()=>updateView({mode:'table',page:0})}>Table</button></div>
      <label>Find instrument<input aria-label="Find explorer instrument" type="search" placeholder="Symbol or name" value={query} onInput={e=>updateView({query:e.currentTarget.value,page:0})}/></label>
      <label>Sort<select aria-label="Sort explorer" value={sort} onChange={e=>updateView({sort:e.currentTarget.value,page:0})}><option value="volume">USD volume rank</option><option value="reward">Reward/risk</option><option value="break">Most recent break</option></select></label>
      {mode==='grid'&&<label>Charts per page<select aria-label="Charts per page" value={view.pageSize} onChange={e=>updateView({pageSize:Number(e.currentTarget.value),page:0})}>{[12,24,48].map(size=><option key={size} value={size}>{size}</option>)}</select></label>}
      <label class="checkbox"><input type="checkbox" checked={onlyMatches} onChange={e=>updateView({onlyMatches:e.currentTarget.checked,page:0})}/>Matches only</label></div>
    {mode==='grid'?<><p class="explorer-caption">Completed candles and volume · {model.options.timeframe==='1Hour'?'1H regular session · 3-month view':'1D · 1-year view'} · drag to pan, pinch or drag the time axis to zoom. Open Chart for the full workspace.</p>
      <div ref={gridStart}>{pagination('Explorer chart pages')}</div><div class="explorer-chart-grid">
        {visibleRows.map(row=>{const plan=row.analysis?.plan;return <article key={row.symbol} class={`explorer-card${row.analysis?.qualifies?' explorer-match':''}`} aria-label={`${row.symbol} USD volume rank ${row.rank}`}>
          <div class="explorer-card-heading"><div><span class="explorer-rank">#{row.rank}</span> <button class="explorer-symbol" onClick={()=>open(row)}>{row.symbol}</button><small class="explorer-name" title={row.name}>{row.name}</small></div>
            <div class="explorer-card-price"><strong title={row.snapshot.priceAt?stamp(row.snapshot.priceAt):undefined}>{explorerPrice(row.snapshot.price)}</strong><small title={`${explorerPrice(row.dollarVolume)} estimated USD volume`}>{compact.format(row.dollarVolume)} vol</small></div></div>
          <ExplorerChart symbol={row.symbol} bars={row.bars} timeframe={model.options.timeframe} line={row.analysis?.line} placeholder={row.state==='pending'?(running?'Loading candles…':pendingLabel):row.state==='error'?'History unavailable':'No completed candles'}/>
          <div class="explorer-card-footer"><div class="explorer-card-status">{status(row)}{plan&&<div class="explorer-card-plan"><b>{plan.rewardRisk.toFixed(2)}:1 R/R</b><span>Entry {explorerPrice(plan.entry)} · Stop {explorerPrice(plan.stop)} · Target {explorerPrice(plan.target)}</span></div>}</div>{actions(row)}</div>
        </article>;})}
      </div>{!rows.length&&<p class="empty-state">{empty}</p>}</>:<div class="table-scroll explorer-table"><table><thead><tr><th>Rank</th><th>Instrument</th><th>USD volume</th><th>Last trade</th><th>Breakout</th><th>Reward/risk</th><th>Entry / stop / target</th><th/></tr></thead><tbody>
      {visibleRows.map(row=>{const analysis=row.analysis,plan=analysis?.plan;return <tr key={row.symbol} class={analysis?.qualifies?'explorer-match':''}>
        <td>{row.rank}</td><td><button class="explorer-symbol" onClick={()=>openChart({symbol:row.symbol,timeframe:model.options.timeframe,line:analysis?.line,plan})}>{row.symbol}</button><small class="explorer-name" title={row.name}>{row.name}</small></td>
        <td title={`${explorerPrice(row.dollarVolume)} estimated USD volume`}>{compact.format(row.dollarVolume)}</td><td title={row.snapshot.priceAt?stamp(row.snapshot.priceAt):undefined}>{explorerPrice(row.snapshot.price)}</td>
        <td>{status(row)}</td>
        <td>{plan?<><strong>{plan.rewardRisk.toFixed(2)}:1</strong><small>{plan.riskPercent.toFixed(2)}% to stop</small></>:'—'}</td>
        <td>{plan?<div class="explorer-levels"><span>Entry <b>{explorerPrice(plan.entry)}</b> <small>{plan.entryBasis}</small></span><span>Stop <b>{explorerPrice(plan.stop)}</b></span><span>Target <b>{explorerPrice(plan.target)}</b></span></div>:'—'}</td>
        <td>{actions(row)}</td>
      </tr>;})}
      {!rows.length&&<tr><td colSpan={8} class="empty-state">{empty}</td></tr>}
    </tbody></table></div>}
    {pagination('Explorer pages')}
  </section>;
}
