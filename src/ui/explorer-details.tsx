import { useLayoutEffect, useRef } from 'preact/hooks';
import type { ExplorerModel } from '../explorer/service';
import type { ExplorerRow, ExplorerSelection } from '../explorer/types';
import type { AiScanRow } from '../research/types';
import { explorerPrice } from '../explorer/format';
import { AiFindingDetails } from './ai-scan';

export function ExplorerDetails({symbol,row,ai,model,source,close,openChart,watch,watched}:{symbol:string;row?:ExplorerRow;ai?:AiScanRow;
  model:ExplorerModel;source?:'breakout'|'ai';close:()=>void;openChart:(selection:ExplorerSelection)=>void;watch:()=>void;watched:boolean}) {
  const dialog=useRef<HTMLDialogElement>(null),aiSection=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const opener=document.activeElement as HTMLElement|null,node=dialog.current!;
    node.showModal();if(source==='ai')aiSection.current?.scrollIntoView({block:'start'});
    return()=>{node.close();if(opener?.isConnected)opener.focus({preventScroll:true});};
  },[]);
  const a=row?.analysis,plan=a?.plan;
  return <dialog ref={dialog} class="explorer-details" aria-label={`${symbol} analysis`} onCancel={e=>{e.preventDefault();close();}}
    onClick={e=>{if(e.target===e.currentTarget){const box=e.currentTarget.getBoundingClientRect();if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)close();}}}>
    <header><div><h2>{symbol}</h2>{row&&<small>{row.name}</small>}</div><button autoFocus onClick={close} aria-label="Close analysis">Close</button></header>
    <button class="text-button" aria-pressed={watched} onClick={watch}>{watched?'Remove from watchlist':'+ Watch'}</button>
    {row&&<section aria-label={`${symbol} breakout review`}>
      <h3>Breakout scanner · {model.options.timeframe==='1Hour'?'1H':'1D'} · {row.state==='pending'?'Pending':row.state==='error'?'Unavailable':a?.qualifies?'Long candidate':'No qualifying setup'}</h3>
      <p>{row.state==='pending'?'Analysis pending':row.state==='error'?row.error:a?.reason}</p>
      {a?.line?.brokenAt&&<p>{a.barsAgo===0?'Latest completed candle':`${a.barsAgo} candles ago`} · {new Date(a.line.brokenAt*1000).toLocaleString()}</p>}
      {plan&&<dl class="explorer-detail-levels"><div><dt>Entry · {plan.entryBasis}</dt><dd>{explorerPrice(plan.entry)}</dd></div><div><dt>Stop</dt><dd>{explorerPrice(plan.stop)}</dd></div><div><dt>Target</dt><dd>{explorerPrice(plan.target)}</dd></div><div><dt>Reward/risk</dt><dd>{plan.rewardRisk.toFixed(2)}:1</dd></div></dl>}
      <p class="muted">{model.startedAt&&`Scanned ${new Date(model.startedAt).toLocaleString()} · `}Volume session {model.volumeDate}. Levels are scan estimates; review the chart before trading.</p>
      <button onClick={()=>openChart({symbol,timeframe:model.options.timeframe,line:a?.line,plan})}>Open {model.options.timeframe==='1Hour'?'hourly':'daily'} breakout chart</button>
    </section>}
    {ai&&<div ref={aiSection}><AiFindingDetails row={ai} openChart={()=>openChart({symbol,timeframe:'1Day'})}/></div>}
    {!row&&!ai&&<p>No analysis available for this stock.</p>}
  </dialog>;
}
