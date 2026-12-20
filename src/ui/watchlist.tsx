import { useMemo, useRef, useState } from 'preact/hooks';
import type { Quote } from '../core/types';
import { reference } from '../core/reference';
import { chartSymbol, isCryptoPair, validChartSymbol } from '../core/chart-symbol';
import { chartPrice } from './hooks';
import { Icon } from './icons';

const ROW = 36;
export function Watchlist({symbols,quotes,selected,choose,change,notice,loadPairs}:{loadPairs:()=>void;symbols:string[];quotes:Readonly<Record<string,Quote>>;selected:string;choose:(symbol:string)=>void;change:(symbols:string[])=>void;notice:(message:string)=>void}) {
  const [query,setQuery]=useState(''),[add,setAdd]=useState(''),[top,setTop]=useState(0);
  const [sort,setSort]=useState<'manual'|'symbol'|'price'|'change'>('manual'),[descending,setDescending]=useState(false);
  const viewport=useRef<HTMLDivElement>(null);
  const sortQuotes = sort==='price'||sort==='change' ? quotes : undefined;
  const rows=useMemo(()=>{
    const filter=chartSymbol(query);
    const values=symbols.filter(s=>s.includes(filter)||s.replace('/','').includes(filter));
    if(sort!=='manual')values.sort((a,b)=>{
      const difference=sort==='symbol'?a.localeCompare(b):sort==='price'?(sortQuotes?.[a]?.price??-Infinity)-(sortQuotes?.[b]?.price??-Infinity):(sortQuotes?.[a]?.changePercent??-Infinity)-(sortQuotes?.[b]?.changePercent??-Infinity);
      return (descending?-1:1)*difference;
    });
    return values;
  },[symbols,sortQuotes,query,sort,descending]);
  // Keep a large saved list inexpensive to render while retaining every ticker.
  const start=Math.min(Math.max(0,rows.length-24),Math.max(0,Math.floor(top/ROW)-4));
  const sortBy=(key:typeof sort)=>{setDescending(sort===key?!descending:false);setSort(key);};
  const addSymbols=()=>{
    const incoming=add.split(/[\s,;]+/).filter(Boolean).map(chartSymbol);
    if(!incoming.length||incoming.some(s=>!validChartSymbol(s))){notice('Enter valid symbols separated by commas or spaces.');return;}
    const next=[...new Set([...symbols,...incoming])];change(next);setAdd('');
    notice(`${next.length-symbols.length} ${next.length-symbols.length===1?'symbol':'symbols'} added to your watchlist.`);
  };
  return <section class="workspace-watchlist" aria-label="Watchlist">
    <div class="section-heading"><h2>Watchlist <span class="list-count">{symbols.length}</span></h2><button class="icon-button" aria-label="Edit watchlist" title="Add symbols" onClick={()=>document.getElementById('watchlist-add')?.focus()}><Icon name="plus"/></button></div>
    <label class="watchlist-search"><Icon name="search" size={15}/><input aria-label="Filter watchlist" placeholder="Filter symbols" value={query} onInput={e=>{setQuery(e.currentTarget.value);setTop(0);if(viewport.current)viewport.current.scrollTop=0;}}/><span>/</span></label>
    <div class="watchlist-columns">{(['symbol','price','change'] as const).map((key,i)=><button onClick={()=>sortBy(key)} aria-label={`Sort by ${key}`} title={`Sort by ${key}`}>{['Symbol','Last','Chg%'][i]}{sort===key&&<span>{descending?' ↓':' ↑'}</span>}</button>)}</div>
    <div class="watchlist-items" ref={viewport} onScroll={e=>setTop(e.currentTarget.scrollTop)}>
      {start>0&&<div aria-hidden="true" style={{height:start*ROW}}/>}
      {rows.slice(start,start+24).map(s=>{const q=quotes[s];return <div key={s} class={s===selected?'selected':''} style={{height:ROW}}><button aria-pressed={s===selected} title={reference(s)?.name??(isCryptoPair(s)?`${s} spot · 24/7`:s==='BTC'?'Grayscale Bitcoin Mini Trust ETF · Use BTC/USD for spot Bitcoin':s)} onClick={()=>choose(s)}><strong>{s.length<8&&<span class={`ticker-mark tone-${s.charCodeAt(0)%5}`} aria-hidden="true">{s==='BTC/USD'?'₿':s[0]}</span>}{s}</strong><span>{q?chartPrice(s,q.price,false):'—'}</span><span class={q?.changePercent==null?'neutral':q.changePercent>=0?'positive':'negative'}>{q?.changePercent!=null?`${q.changePercent>=0?'+':''}${q.changePercent.toFixed(2)}%`:'—'}</span></button><button aria-label={`Remove ${s} from watchlist`} title={`Remove ${s}`} onClick={()=>change(symbols.filter(v=>v!==s))}><Icon name="close" size={12}/></button></div>;})}
      {rows.length>start+24&&<div aria-hidden="true" style={{height:(rows.length-start-24)*ROW}}/>}
      {!rows.length&&<p class="watchlist-empty">{query?'No matching symbols':'Add your first symbol below.'}</p>}
    </div>
    <form class="watchlist-add" onSubmit={e=>{e.preventDefault();addSymbols();}}><input id="watchlist-add" aria-label="Add ticker" list="market-symbols" onFocus={loadPairs} placeholder="AAPL, DXY, ETH/USD…" value={add} onInput={e=>setAdd(e.currentTarget.value)}/><button aria-label="Add symbol" title="Add symbols"><Icon name="plus" size={16}/></button></form>
  </section>;
}
