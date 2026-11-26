import { useState } from 'preact/hooks';
import { CATEGORIES, INDICATORS, indicatorLabel } from '../charting/indicators';
import { newIndicator } from '../charting/workspace';
import type { IndicatorInstance } from '../charting/types';

export function IndicatorDialog({symbol,instances,change,close}:{symbol:string;instances:IndicatorInstance[];change:(instances:IndicatorInstance[])=>void;close:()=>void}){
  const [search,setSearch]=useState(''),[category,setCategory]=useState('All'),[editing,setEditing]=useState<string>();
  const instance=instances.find(i=>i.id===editing),def=instance&&INDICATORS[instance.type];
  const update=(patch:Partial<IndicatorInstance>)=>{if(instance)change(instances.map(i=>i.id===instance.id?{...i,...patch}:i));};
  return <div class="modal-backdrop" onClick={e=>{if(e.target===e.currentTarget)close();}}><section class="panel indicator-dialog" role="dialog" aria-modal="true" aria-label="Indicators" onKeyDown={e=>{if(e.key==='Escape')close();}}>
    <div class="dialog-heading"><div><span class="eyebrow">{symbol} · CHART STUDIES</span><h2>{def?def.name:'Indicators'}</h2></div><button aria-label="Close indicators" onClick={close}>×</button></div>
    {instance&&def?<div class="indicator-settings"><p>{def.description}</p><form onSubmit={e=>{e.preventDefault();setEditing(undefined);}}>
      <div class="settings-fields">{def.params.map(p=><label key={p.key}>{p.label}{p.type==='select'?<select value={instance.params[p.key]} onChange={e=>update({params:{...instance.params,[p.key]:e.currentTarget.value}})}>{p.options?.map(o=><option value={o}>{p.optionLabels?.[o]??o}</option>)}</select>
        :<input type="number" required min={p.min} max={p.max} step={p.step??1} value={instance.params[p.key]} onChange={e=>{if(e.currentTarget.checkValidity())update({params:{...instance.params,[p.key]:Number(e.currentTarget.value)}});}}/>}</label>)}</div>
      <div class="plot-colors">{def.plots.map(p=><label>{p.title}<input type="color" value={instance.colors?.[p.key]??(p.color?.startsWith('#')?p.color:'#73a5ff')} onInput={e=>update({colors:{...instance.colors,[p.key]:e.currentTarget.value}})}/></label>)}</div>
      <div class="dialog-actions"><button class="primary">Done</button><button type="button" onClick={()=>{change(instances.filter(i=>i.id!==instance.id));setEditing(undefined);}}>Remove study</button></div></form></div>
      :<><input autoFocus class="indicator-search" aria-label="Search indicators" placeholder={`Search ${Object.keys(INDICATORS).length} indicators…`} value={search} onInput={e=>setSearch(e.currentTarget.value)}/>
        {!!instances.length&&<div class="active-studies"><h3>On this chart</h3>{instances.map(i=><div><button onClick={()=>setEditing(i.id)}>{indicatorLabel(INDICATORS[i.type],i)} <small>Edit</small></button><button aria-label={`${i.hidden?'Show':'Hide'} ${INDICATORS[i.type].short}`} onClick={()=>change(instances.map(v=>v.id===i.id?{...v,hidden:!v.hidden}:v))}>{i.hidden?'Show':'Hide'}</button><button aria-label={`Remove ${INDICATORS[i.type].short} study`} onClick={()=>change(instances.filter(v=>v.id!==i.id))}>×</button></div>)}</div>}
        <div class="indicator-categories">{['All',...CATEGORIES].map(c=><button aria-pressed={c===category} onClick={()=>setCategory(c)}>{c}</button>)}</div>
        <div class="indicator-results">{Object.entries(INDICATORS).filter(([,d])=>(category==='All'||d.category===category)&&`${d.name} ${d.short} ${d.description}`.toLowerCase().includes(search.toLowerCase())).map(([type,d])=><button class="indicator-result" disabled={instances.length>=12} onClick={()=>change([...instances,newIndicator(type)])}><span><strong>{d.name}</strong><small>{d.description}</small></span><span class="study-kind">{d.overlay?'Overlay':'Pane'} <b>+</b></span></button>)}</div>
        {instances.length>=12&&<p role="status">12 studies per chart. Remove a study to add another.</p>}
      </>}
    <footer>Indicator calculations from <a href="https://github.com/keptaduona/wickline" target="_blank" rel="noreferrer">Wickline</a> · MIT license</footer>
  </section></div>;
}
