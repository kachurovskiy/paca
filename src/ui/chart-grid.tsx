import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';

export interface GridSplit { columns: number[]; rows: number[] }
export function ChartGrid({count,split,change,children}:{count:number;split?:GridSplit;change:(split:GridSplit)=>void;children:ComponentChildren}){
  const element=useRef<HTMLDivElement>(null),[width,setWidth]=useState(window.innerWidth);
  useEffect(()=>{const resize=()=>setWidth(window.innerWidth);addEventListener('resize',resize);return()=>removeEventListener('resize',resize);},[]);
  const compact=width<=1100,columns=count===1?1:compact?2:count===2||count===4?2:3;
  const rows=Math.ceil(count/columns),fallback=(n:number)=>Array(n).fill(1/n) as number[];
  const cols=split?.columns.length===columns?split.columns:fallback(columns),rs=split?.rows.length===rows?split.rows:fallback(rows);
  const [drag,setDrag]=useState<{axis:'columns'|'rows';index:number;origin:number;size:number;before:number[]}>();
  const dragRef=useRef(drag);dragRef.current=drag;
  useLayoutEffect(()=>{
    if(!drag)return;
    const move=(event:PointerEvent)=>{const d=dragRef.current;if(!d)return;const delta=((d.axis==='columns'?event.clientX:event.clientY)-d.origin)/d.size;
      const next=[...d.before],total=next[d.index]+next[d.index+1];next[d.index]=Math.max(.15,Math.min(total-.15,next[d.index]+delta));next[d.index+1]=total-next[d.index];
      change(d.axis==='columns'?{columns:next,rows:rs}:{columns:cols,rows:next});};
    const end=()=>setDrag(undefined);addEventListener('pointermove',move);addEventListener('pointerup',end,{once:true});
    return()=>{removeEventListener('pointermove',move);removeEventListener('pointerup',end);};
  },[drag,change]);
  const handles=(axis:'columns'|'rows',weights:number[])=>weights.slice(0,-1).map((_,i)=>{
    const position=weights.slice(0,i+1).reduce((sum,n)=>sum+n,0)*100;
    return <div class={`grid-divider ${axis==='columns'?'vertical':'horizontal'}`} role="separator" aria-label={`Resize chart ${axis}`} aria-orientation={axis==='columns'?'vertical':'horizontal'}
      style={axis==='columns'?{left:`${position}%`}:{top:`${position}%`}}
      onDblClick={()=>change(axis==='columns'?{columns:fallback(columns),rows:rs}:{columns:cols,rows:fallback(rows)})}
      onPointerDown={event=>{event.preventDefault();const rect=element.current!.getBoundingClientRect();setDrag({axis,index:i,origin:axis==='columns'?event.clientX:event.clientY,size:axis==='columns'?rect.width:rect.height,before:weights});}}/>;
  });
  return <div ref={element} class={`charts-grid charts-${count}`} style={{gridTemplateColumns:cols.map(n=>`minmax(0,${n}fr)`).join(' '),gridTemplateRows:rs.map(n=>`minmax(0,${n}fr)`).join(' ')}}>{children}{handles('columns',cols)}{handles('rows',rs)}</div>;
}
