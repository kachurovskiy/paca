import { useEffect, useMemo, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import type { ExplorerSelection, ExplorerTimeframe } from '../explorer/types';
import { number, useFeature } from './hooks';
import { explorerPrice } from '../explorer/format';
import './explorer.css';

const compact=new Intl.NumberFormat('en-US',{notation:'compact',maximumFractionDigits:2});
const stamp=(time:number)=>new Date(time).toLocaleString();
export function ExplorerView({session,symbols,changeWatchlist,openChart}:{session:Session;symbols:string[];changeWatchlist:(symbols:string[])=>void;openChart:(selection:ExplorerSelection)=>void}){
  const model=useFeature(session.explorer),[settings,setSettings]=useState(model.options),[error,setError]=useState('');
  const [query,setQuery]=useState(''),[onlyMatches,setOnlyMatches]=useState(false),[sort,setSort]=useState('volume'),[page,setPage]=useState(0);
  const running=model.phase==='ranking'||model.phase==='analyzing';
  const scan=()=>{setError('');setPage(0);void session.explorer.scan(settings).catch(e=>setError(String(e instanceof Error?e.message:e)));};
  useEffect(()=>{if(session.explorer.model.phase==='idle')scan();return()=>session.explorer.stop();},[session]);
  const matches=model.rows.filter(row=>row.analysis?.qualifies).length,failed=model.rows.filter(row=>row.state==='error').length;
  const rows=useMemo(()=>{
    const search=query.trim().toUpperCase();
    const values=model.rows.filter(row=>(!onlyMatches||row.analysis?.qualifies)&&(!search||(row.symbol+' '+row.name).toUpperCase().includes(search)));
    if(sort==='reward')values.sort((a,b)=>(b.analysis?.plan?.rewardRisk??-1)-(a.analysis?.plan?.rewardRisk??-1)||a.rank-b.rank);
    if(sort==='break')values.sort((a,b)=>(a.analysis?.barsAgo??Infinity)-(b.analysis?.barsAgo??Infinity)||a.rank-b.rank);
    return values;
  },[model.rows,query,onlyMatches,sort]);
  const pages=Math.max(1,Math.ceil(rows.length/50)),index=Math.min(page,pages-1);
  const hasResults=model.rows.length>0;
  return <section class="feature-page explorer-page" aria-label="Volume explorer">
    <div class="page-heading"><div><h1>Volume explorer</h1><p>High-volume US equities · recent upside resistance breaks · estimated reward/risk</p></div>
      <button class={onlyMatches?'primary':''} disabled={!hasResults} onClick={()=>{setOnlyMatches(!onlyMatches);setPage(0);}}>{onlyMatches?'Show all instruments':`Show ${matches} ${matches===1?'match':'matches'}`}</button></div>
    <form class="explorer-controls" onSubmit={event=>{event.preventDefault();scan();}}>
      <label>Top instruments<input aria-label="Top instruments by volume" type="number" min="100" max="1000" step="100" required value={settings.count} disabled={running} onInput={e=>setSettings({...settings,count:Number(e.currentTarget.value)})}/></label>
      <label>Timeframe<select aria-label="Explorer timeframe" value={settings.timeframe} disabled={running} onChange={e=>setSettings({...settings,timeframe:e.currentTarget.value as ExplorerTimeframe})}><option value="1Hour">1H · hourly</option><option value="1Day">1D · daily</option></select></label>
      <label>Minimum reward/risk<input aria-label="Minimum reward to risk" type="number" min="1" max="10" step="0.1" required value={settings.minRewardRisk} disabled={running} onInput={e=>setSettings({...settings,minRewardRisk:Number(e.currentTarget.value)})}/></label>
      <label>Break within candles<input aria-label="Recent breakout candles" type="number" min="1" max="10" step="1" required value={settings.recentBars} disabled={running} onInput={e=>setSettings({...settings,recentBars:Number(e.currentTarget.value)})}/></label>
      {running?<button type="button" onClick={()=>session.explorer.stop()}>Stop scan</button>:<button class="primary">{model.phase==='idle'?'Scan':'Refresh scan'}</button>}
    </form>
    {(error||model.error)&&<p class="notice" role="alert">{error||model.error}</p>}
    <div class="explorer-progress" role="status" aria-live="polite">
      {model.phase==='ranking'?<>Ranking session volume · {number(model.progress)} / {model.total?number(model.total):'…'} instruments</>
        :model.phase==='analyzing'?<>Scanning breakouts · {model.progress} / {model.total} · {matches} matches</>
        :model.phase==='stopped'?<>Scan stopped · {model.progress} / {model.total} checked. Refresh to scan again.</>
        :model.phase==='done'?<>{model.rows.length} ranked · {matches} {matches===1?'match':'matches'}{failed?` · ${failed} histories unavailable`:''}</>:null}
      {running&&<progress max={model.total||1} value={model.progress}/>}
    </div>
    {model.volumeDate&&<p class="explorer-caption">Volume session: <strong>{model.volumeDate}</strong> · SIP share volume{model.phase!=='ranking'?` · ${number(model.covered)} of ${number(model.universe)} eligible instruments have volume for this session`:''}.
      {model.startedAt&&<> Scan started {stamp(model.startedAt)} · {model.options.timeframe==='1Hour'?'1H regular-session':'1D'} · minimum {model.options.minRewardRisk}:1.</>}</p>}
    <details class="explorer-method"><summary>How matches and levels are chosen</summary><p>Two completed closes above a resistance trendline confirm a break. Highlights require a break within the selected candle count, price still above the line and no more than 2 ATR beyond it, and the selected minimum reward/risk.</p>
      <p>The stop sits below the recent five-candle low, at least 1.5 ATR below entry, and below the broken line. The target is the nearest earlier confirmed swing high above entry. Without an overhead target, a setup is not highlighted. Fresh ask prices are used when available; otherwise the last eligible trade is used. Spreads above 1% are excluded when a current quote is available.</p>
      <p>Hourly scans search six months of regular-session SIP candles for short and long trendlines; daily scans use completed market sessions, including early closes. Ranking uses the current session after the open and the prior session before the open. Prices and levels are a scan snapshot; refresh and review the chart before trading. Estimated R/R excludes fees and slippage.</p></details>
    <div class="explorer-filters"><label>Find instrument<input aria-label="Find explorer instrument" type="search" placeholder="Symbol or name" value={query} onInput={e=>{setQuery(e.currentTarget.value);setPage(0);}}/></label>
      <label>Sort<select aria-label="Sort explorer" value={sort} onChange={e=>{setSort(e.currentTarget.value);setPage(0);}}><option value="volume">Volume rank</option><option value="reward">Reward/risk</option><option value="break">Most recent break</option></select></label>
      <label class="checkbox"><input type="checkbox" checked={onlyMatches} onChange={e=>{setOnlyMatches(e.currentTarget.checked);setPage(0);}}/>Matches only</label></div>
    <div class="table-scroll explorer-table"><table><thead><tr><th>Rank</th><th>Instrument</th><th>Share volume</th><th>Last trade</th><th>Breakout</th><th>Reward/risk</th><th>Entry / stop / target</th><th/></tr></thead><tbody>
      {rows.slice(index*50,(index+1)*50).map(row=>{const analysis=row.analysis,plan=analysis?.plan,watched=symbols.includes(row.symbol);return <tr key={row.symbol} class={analysis?.qualifies?'explorer-match':''}>
        <td>{row.rank}</td><td><button class="explorer-symbol" onClick={()=>openChart({symbol:row.symbol,timeframe:model.options.timeframe,line:analysis?.line,plan})}>{row.symbol}</button><small class="explorer-name" title={row.name}>{row.name}</small></td>
        <td title={number(row.volume)}>{compact.format(row.volume)}</td><td title={row.snapshot.priceAt?stamp(row.snapshot.priceAt):undefined}>{explorerPrice(row.snapshot.price)}</td>
        <td>{row.state==='pending'?<span class="neutral">{running?'Scanning…':'Not scanned'}</span>:row.state==='error'?<span title={row.error}>History unavailable</span>:<><strong class={analysis?.qualifies?'positive':''}>{analysis?.reason}</strong>{analysis?.line?.brokenAt&&<small>{analysis.barsAgo===0?'Latest completed candle':`${analysis.barsAgo} candles ago`} · {stamp(analysis.line.brokenAt*1000)}</small>}</>}</td>
        <td>{plan?<><strong>{plan.rewardRisk.toFixed(2)}:1</strong><small>{plan.riskPercent.toFixed(2)}% to stop</small></>:'—'}</td>
        <td>{plan?<div class="explorer-levels"><span>Entry <b>{explorerPrice(plan.entry)}</b> <small>{plan.entryBasis}</small></span><span>Stop <b>{explorerPrice(plan.stop)}</b></span><span>Target <b>{explorerPrice(plan.target)}</b></span></div>:'—'}</td>
        <td><div class="explorer-actions"><button onClick={()=>openChart({symbol:row.symbol,timeframe:model.options.timeframe,line:analysis?.line,plan})} aria-label={`Open ${row.symbol} chart`}>Chart</button><button aria-label={`${watched?'Remove':'Add'} ${row.symbol} ${watched?'from':'to'} watchlist`} aria-pressed={watched} onClick={()=>changeWatchlist(watched?symbols.filter(s=>s!==row.symbol):[...symbols,row.symbol])}>{watched?'Watching':'+ Watch'}</button></div></td>
      </tr>;})}
      {!rows.length&&<tr><td colSpan={8} class="empty-state">{running?'Loading the market scan…':hasResults?'No instruments match these filters.':model.phase==='done'?'No session volume is available for eligible instruments.':'Refresh scan to explore instruments.'}</td></tr>}
    </tbody></table></div>
    <div class="explorer-pagination"><span>{rows.length?`${index*50+1}–${Math.min((index+1)*50,rows.length)} of ${rows.length}`:'0 instruments'}</span><button disabled={index===0} onClick={()=>setPage(index-1)}>Previous</button><span>Page {index+1} / {pages}</span><button disabled={index+1===pages} onClick={()=>setPage(index+1)}>Next</button></div>
  </section>;
}
