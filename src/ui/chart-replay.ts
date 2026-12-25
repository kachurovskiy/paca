import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';

/** Replay owns its clock and selection; replacing the history source always returns to live mode. */
export function useChartReplay(source: string, length: number, changed: (replaying:boolean)=>void) {
  const [replay,setReplay]=useState<number|null>(null),[playing,setPlaying]=useState(false),[speed,setSpeed]=useState(2);
  const notify=useRef(changed);notify.current=changed;
  useLayoutEffect(()=>{setReplay(null);setPlaying(false);notify.current(false);},[source]);
  useEffect(()=>{
    if(!playing || replay===null)return;
    const timer=setInterval(()=>setReplay(value=>{if(value===null)return null;if(value>=length){setPlaying(false);return value;}return value+1;}),1000/speed);
    return()=>clearInterval(timer);
  },[playing,replay===null,speed,length]);
  useLayoutEffect(()=>{if(replay!==null&&replay>length)setReplay(Math.max(1,length));},[length,replay]);
  const toggleReplay=()=>{const next=replay===null?Math.max(1,Math.floor(length*.7)):null;setReplay(next);setPlaying(false);notify.current(next!==null);};
  return {replay,setReplay,playing,setPlaying,speed,setSpeed,toggleReplay};
}
