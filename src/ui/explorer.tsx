import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { ExplorerRow, ExplorerSelection, ExplorerTimeframe } from '../explorer/types';
import { number, useFeature } from './hooks';
import { explorerPrice } from '../explorer/format';
import { ExplorerChart } from './explorer-chart';
import { ChartViewport } from './chart-viewport';
import { useExplorerScroll, type ExplorerPositions } from './explorer-scroll';
import { AiScanControls } from './ai-scan';
import { ExplorerDetails } from './explorer-details';
import { setupGroups, filterSetups, type ExplorerViewState, type ExplorerSection } from './explorer-results';
export { initialExplorerView } from './explorer-results';
import './explorer.css';

const compact=new Intl.NumberFormat('en-US',{style:'currency',currency:'USD',notation:'compact',maximumFractionDigits:2});
const stamp=(time:number)=>new Date(time).toLocaleString();
export function ExplorerView({session,symbols,changeWatchlist,openChart,view,changeView,position}:{session:Session;symbols:string[];changeWatchlist:(symbols:string[])=>void;openChart:(selection:ExplorerSelection)=>void;view:ExplorerViewState;changeView:(view:ExplorerViewState)=>void;position:ExplorerPositions}){
  const model=useFeature(session.explorer),ai=useFeature(session.aiScanner),aiSettings=useFeature(session.ai);
  const [settings,setSettings]=useState(model.options),[error,setError]=useState(''),[selected,setSelected]=useState<{symbol:string;source?:'breakout'|'ai'}>();
  const {query,sort,mode}=view.market,market=view.section==='market';
  const root=useRef<HTMLElement>(null),remember=useExplorerScroll(root,position[view.section]);
  const [viewport]=useState(()=>new ChartViewport());
  useEffect(()=>()=>viewport.dispose(),[viewport]);
  const updateMarket=(patch:Partial<ExplorerViewState['market']>)=>changeView({...view,market:{...view.market,...patch}});
  const updateSetups=(patch:Partial<ExplorerViewState['setups']>)=>changeView({...view,setups:{...view.setups,...patch}});
  const switchSection=(section:ExplorerSection)=>{if(section!==view.section){remember();setSelected(undefined);changeView({...view,section});}};
  const running=model.phase==='ranking'||model.phase==='analyzing';
  const scan=()=>{setError('');void session.explorer.scan(settings).catch(e=>setError(e instanceof Error?e.message:String(e)));};
  const retry=(symbol?:string)=>{setError('');void session.explorer.retry(symbol).catch(e=>setError(e instanceof Error?e.message:String(e)));};
  // Services own scans and caches. Changing views or returning from Terminal never starts a new scan.
  useEffect(()=>{if(session.explorer.model.phase==='idle')scan();},[session]);
  const matches=model.rows.filter(row=>row.analysis?.qualifies).length,failed=model.rows.filter(row=>row.state==='error').length;
  const groups=useMemo(()=>setupGroups(model.rows,ai.rows,model.options.timeframe),[model.rows,ai.rows,model.options.timeframe]);
  const setups=useMemo(()=>filterSetups(groups,view.setups),[groups,view.setups]);
  const aiRows=useMemo(()=>new Map(ai.rows.map(row=>[row.symbol,row])),[ai.rows]);
  const rows=useMemo(()=>{
    const search=query.trim().toUpperCase(),values=model.rows.filter(row=>!search||(row.symbol+' '+row.name).toUpperCase().includes(search));
    if(sort==='reward')values.sort((a,b)=>(b.analysis?.plan?.rewardRisk??-1)-(a.analysis?.plan?.rewardRisk??-1)||a.rank-b.rank);
    if(sort==='break')values.sort((a,b)=>(a.analysis?.barsAgo??Infinity)-(b.analysis?.barsAgo??Infinity)||a.rank-b.rank);
    return values;
  },[model.rows,query,sort]);
  const open=(selection:ExplorerSelection)=>{remember(selection.symbol);setSelected(undefined);openChart(selection);};
  const openMarket=(row:ExplorerRow)=>open({symbol:row.symbol,timeframe:model.options.timeframe,line:row.analysis?.line,plan:row.analysis?.plan});
  const watch=(symbol:string)=>changeWatchlist(symbols.includes(symbol)?symbols.filter(s=>s!==symbol):[...symbols,symbol]);
  const watchButton=(symbol:string)=><button aria-label={`${symbols.includes(symbol)?'Remove':'Add'} ${symbol} ${symbols.includes(symbol)?'from':'to'} watchlist`} aria-pressed={symbols.includes(symbol)} onClick={()=>watch(symbol)}>{symbols.includes(symbol)?'Watching':'+ Watch'}</button>;
  const actions=(row:ExplorerRow)=><div class="explorer-actions"><button onClick={()=>openMarket(row)} aria-label={`Open ${row.symbol} chart`}>Chart</button>{watchButton(row.symbol)}{row.state==='error'&&<button disabled={running} aria-label={`Retry ${row.symbol} history`} onClick={()=>retry(row.symbol)}>Retry</button>}</div>;
  const pendingLabel=running?'Scanning…':model.phase==='stopped'?'Scan stopped':'Not scanned';
  const status=(row:ExplorerRow)=><div class="explorer-card-status">
    {row.state==='pending'?<span class="neutral">{pendingLabel}</span>:row.state==='error'?<><span>{row.bars?.length?'Showing cached candles · refresh failed':'History unavailable'}</span><small>{row.error}</small></>
      :<button class={`text-button explorer-signal${row.analysis?.qualifies?' positive':''}`} aria-label={`Review ${row.symbol} breakout analysis`} onClick={()=>setSelected({symbol:row.symbol,source:'breakout'})}>
        {row.analysis?.qualifies?`Breakout · ${model.options.timeframe==='1Hour'?'1H':'1D'} · ${row.analysis.plan?.rewardRisk.toFixed(2)??'—'}:1 R/R`:row.analysis?.reason??'No qualifying setup'}
      </button>}
    {aiRows.has(row.symbol)&&<button class="text-button explorer-ai-badge" aria-label={`Review ${row.symbol} AI analysis`} onClick={()=>setSelected({symbol:row.symbol,source:'ai'})}>
      AI · 1D · {aiRows.get(row.symbol)?.state==='done'?(aiRows.get(row.symbol)?.finding?.idea.direction==='none'?'No setup':`${aiRows.get(row.symbol)?.finding?.idea.direction==='short'?'Short':'Long'} candidate`):aiRows.get(row.symbol)?.state==='error'?'Unavailable':'Pending'}
    </button>}
  </div>;
  const empty=running?'Loading the market scan…':model.rows.length?'No instruments match this search.':model.phase==='done'?'No instruments have session volume and a price from $1 to $1,000.':'Refresh scan to explore instruments.';
  const selectedMarket=selected?model.rows.find(row=>row.symbol===selected.symbol):undefined;
  return <section ref={root} class="feature-page explorer-page explorer-grid-view" aria-label="Volume explorer">
    <div class="page-heading"><div><h1>Explore</h1><p>High-volume US equities · $1–$1,000</p></div></div>
    <div class="explorer-navigation" role="group" aria-label="Explore section">
      <button aria-pressed={market} onClick={()=>switchSection('market')}>Market</button>
      <button aria-label="Setups" aria-pressed={!market} onClick={()=>switchSection('setups')}>Setups <span aria-hidden="true">{groups.length}</span></button>
      <span>{market?'Browse ranked charts':'Review candidates from breakout and AI scans'}</span>
    </div>
    <form class="explorer-scan-form" onSubmit={event=>{event.preventDefault();scan();}}>
      <div class="explorer-scan-toolbar">
        <label>Timeframe<select aria-label="Explorer timeframe" value={settings.timeframe} disabled={running} onChange={e=>setSettings({...settings,timeframe:e.currentTarget.value as ExplorerTimeframe})}><option value="1Hour">1H · hourly</option><option value="1Day">1D · daily</option></select></label>
        {running?<button type="button" onClick={()=>session.explorer.stop()}>Stop scan</button>:<button type="button" onClick={scan}>{model.phase==='idle'?'Scan':'Refresh scan'}</button>}
        <button type="button" aria-expanded={view.optionsOpen} aria-controls="explorer-scan-options" onClick={()=>changeView({...view,optionsOpen:!view.optionsOpen})}>Scan options</button>
        {!running&&failed>0&&<button type="button" onClick={()=>retry()}>Retry failed histories ({failed})</button>}
        {settings.timeframe!==model.options.timeframe&&<small>Refresh to apply the selected timeframe.</small>}
      </div>
      {view.optionsOpen&&<div class="explorer-options" id="explorer-scan-options">
        <div class="explorer-controls">
          <label>Top instruments<input aria-label="Top instruments by USD volume" type="number" min="100" max="1000" step="100" required value={settings.count} disabled={running} onInput={e=>setSettings({...settings,count:Number(e.currentTarget.value)})}/></label>
          <label>Minimum breakout reward/risk<input aria-label="Minimum reward to risk" type="number" min="1" max="10" step="0.1" required value={settings.minRewardRisk} disabled={running} onInput={e=>setSettings({...settings,minRewardRisk:Number(e.currentTarget.value)})}/></label>
          <label>Break within candles<input aria-label="Recent breakout candles" type="number" min="1" max="10" step="1" required value={settings.recentBars} disabled={running} onInput={e=>setSettings({...settings,recentBars:Number(e.currentTarget.value)})}/></label>
        </div>
        <p>AI daily scan: top {aiSettings.count} · {aiSettings.model}. <a href="#settings">Manage AI settings</a>. Sends public daily candles and a chart to OpenRouter; account data is excluded. Unchanged inputs reuse saved results. One request at a time; no automatic paid scans or retries.</p>
        <details class="explorer-method"><summary>How matches and levels are chosen</summary>
          <p>Two completed closes above a resistance trendline confirm a break. Matches require a recent break, price still above the line and no more than 2 ATR beyond it, and the selected minimum reward/risk. The stop is below the recent five-candle low, at least 1.5 ATR below entry, and below the broken line. The target is the nearest earlier confirmed swing high above entry.</p>
          <p>USD volume uses session volume × VWAP, or close when VWAP is unavailable. Rankings are saved for the full trading day; weekends and holidays use the last trading day. Refresh scan reuses that ranking. Hourly scans use regular-session SIP candles; daily scans use completed sessions. Estimates exclude fees and slippage.</p>
          <p>AI findings are separate daily assessments, not confirmation of breakout signals. Review their dates and levels. Stopping a scan cannot undo provider charges already incurred.</p>
        </details>
      </div>}
    </form>
    {(error||model.error)&&<p class="notice" role="alert">{error||model.error}</p>}
    <div class="explorer-progress" role="status" aria-live="polite">
      {model.phase==='ranking'?<>Ranking previous trading day USD volume · {number(model.progress)} / {model.total?number(model.total):'…'} instruments</>
        :model.phase==='analyzing'?<>Scanning breakouts · {model.progress} / {model.total} · {matches} matches</>
        :model.phase==='stopped'?<>Scan stopped · {model.progress} / {model.total} checked. Refresh to scan again.</>
        :model.phase==='done'?<>{model.rows.length} ranked · {matches} {matches===1?'match':'matches'}{failed?` · ${failed} refreshes failed`:''}</>:null}
      {running&&<progress max={model.total||1} value={model.progress}/>}
    </div>
    {model.volumeDate&&<p class="explorer-caption">Volume session: <strong>{model.volumeDate}</strong> · previous trading day · {model.options.timeframe==='1Hour'?'1H regular session':'1D'}.
      {model.rankedAt&&<> Ranking {model.rankingReused?'reused from':'updated'} {stamp(model.rankedAt)}.</>}</p>}
    {market?<>
      <div class="explorer-filters"><div class="explorer-view-switch" role="group" aria-label="Explorer view"><button aria-pressed={mode==='grid'} onClick={()=>updateMarket({mode:'grid'})}>Chart grid</button><button aria-pressed={mode==='table'} onClick={()=>updateMarket({mode:'table'})}>Table</button></div>
        <label>Find instrument<input aria-label="Find explorer instrument" type="search" placeholder="Symbol or name" value={query} onInput={e=>updateMarket({query:e.currentTarget.value})}/></label>
        <label>Sort<select aria-label="Sort explorer" value={sort} onChange={e=>updateMarket({sort:e.currentTarget.value})}><option value="volume">USD volume rank</option><option value="reward">Reward/risk</option><option value="break">Most recent break</option></select></label>
        <span class="explorer-count">{rows.length} instruments</span>
      </div>
      {mode==='grid'?<div class="explorer-chart-grid">
        {rows.map(row=><article key={row.symbol} data-explorer-symbol={row.symbol} class={`explorer-card${row.analysis?.qualifies?' explorer-match':''}`} aria-label={`${row.symbol} USD volume rank ${row.rank}`}>
          <div class="explorer-card-heading"><div><span class="explorer-rank">#{row.rank}</span> <button class="explorer-symbol" onClick={()=>openMarket(row)}>{row.symbol}</button><small class="explorer-name" title={row.name}>{row.name}</small></div>
            <div class="explorer-card-price"><strong title={row.snapshot.priceAt?stamp(row.snapshot.priceAt):undefined}>{explorerPrice(row.snapshot.price)}</strong><small title={`${explorerPrice(row.dollarVolume)} estimated USD volume`}>{compact.format(row.dollarVolume)} vol</small></div></div>
          <ExplorerChart viewport={viewport} symbol={row.symbol} bars={row.bars} timeframe={model.options.timeframe} line={row.analysis?.line} placeholder={row.state==='pending'?(running?'Loading candles…':pendingLabel):row.state==='error'?'History unavailable':'No completed candles'}/>
          <div class="explorer-card-footer">{status(row)}{actions(row)}</div>
        </article>)}
      </div>:<div class="table-scroll explorer-table"><table><thead><tr><th>Rank</th><th>Instrument</th><th>USD volume</th><th>Last trade</th><th>Findings</th><th/></tr></thead><tbody>
        {rows.map(row=><tr key={row.symbol} data-explorer-symbol={row.symbol} class={row.analysis?.qualifies?'explorer-match':''}>
          <td>{row.rank}</td><td><button class="explorer-symbol" onClick={()=>openMarket(row)}>{row.symbol}</button><small class="explorer-name" title={row.name}>{row.name}</small></td>
          <td>{compact.format(row.dollarVolume)}</td><td>{explorerPrice(row.snapshot.price)}</td><td>{status(row)}</td><td>{actions(row)}</td>
        </tr>)}
      </tbody></table></div>}
      {!rows.length&&<p class="empty-state">{empty}</p>}
    </>:<>
      <AiScanControls scanner={session.aiScanner} review={symbol=>setSelected({symbol,source:'ai'})}/>
      <div class="explorer-filters">
        <label>Find setup<input aria-label="Find setup" type="search" placeholder="Symbol or name" value={view.setups.query} onInput={e=>updateSetups({query:e.currentTarget.value})}/></label>
        <label>Source<select aria-label="Setup source" value={view.setups.source} onChange={e=>updateSetups({source:e.currentTarget.value as typeof view.setups.source})}><option value="all">All sources</option><option value="breakout">Breakout scanner</option><option value="ai">AI daily</option></select></label>
        <label>Direction<select aria-label="Setup direction" value={view.setups.direction} onChange={e=>updateSetups({direction:e.currentTarget.value as typeof view.setups.direction})}><option value="all">Long and short</option><option value="long">Long</option><option value="short">Short</option></select></label>
        <label>Min. reward/risk<input aria-label="Minimum setup reward to risk" type="number" min="0" step="0.1" placeholder="Any" value={view.setups.minRewardRisk} onInput={e=>updateSetups({minRewardRisk:e.currentTarget.value})}/></label>
        <label>Sort<select aria-label="Sort setups" value={view.setups.sort} onChange={e=>updateSetups({sort:e.currentTarget.value as typeof view.setups.sort})}><option value="volume">USD volume rank</option><option value="reward">Reward/risk</option></select></label>
      </div>
      <p class="explorer-count">{setups.length} {setups.length===1?'stock':'stocks'} with matching setups · Sources and timeframes remain separate</p>
      <div class="explorer-setup-grid">{setups.map(group=><article class="explorer-setup-card" key={group.symbol} data-explorer-symbol={group.symbol} aria-label={`${group.symbol} setups`}>
        <header><div><button class="explorer-symbol" onClick={()=>group.evidence[0].source==='breakout'&&group.market?openMarket(group.market):open({symbol:group.symbol,timeframe:'1Day'})}>{group.symbol}</button><small>{group.name}</small></div>{watchButton(group.symbol)}</header>
        {group.evidence.map(e=><button key={e.source} class="explorer-setup-evidence" aria-label={`Review ${group.symbol} ${e.source==='ai'?'AI':'breakout'} analysis`} onClick={()=>setSelected({symbol:group.symbol,source:e.source})}>
          <span class="explorer-source">{e.source==='ai'?'AI daily':'Breakout scanner'} · {e.timeframe==='1Hour'?'1H':'1D'} · {e.direction==='long'?'Long':'Short'}</span>
          {e.source==='ai'&&group.ai?.finding&&<small>Daily candles through {group.ai.finding.asOf}</small>}
          <strong>{e.title}</strong><span>{e.ratio!==null?`${e.ratio.toFixed(2)}:1 R/R`:'No reward/risk estimate'} <span aria-hidden="true">→</span></span>
        </button>)}
      </article>)}</div>
      {!setups.length&&<p class="empty-state">{groups.length?'No setups match these filters.':running?'Scanning for breakout candidates…':'No candidates yet. Refresh the breakout scan or run an AI daily scan.'}</p>}
    </>}
    {selected&&<ExplorerDetails key={selected.symbol} symbol={selected.symbol} source={selected.source} row={selectedMarket} ai={aiRows.get(selected.symbol)} model={model}
      close={()=>setSelected(undefined)} openChart={open} watch={()=>watch(selected.symbol)} watched={symbols.includes(selected.symbol)}/>}
  </section>;
}
