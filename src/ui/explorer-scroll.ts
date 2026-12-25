import type { RefObject } from 'preact';
import { useLayoutEffect } from 'preact/hooks';

/** Session-local navigation state; never persisted with account or market data. */
export interface ExplorerPosition { top:number;symbol?:string;offset?:number }
export interface ExplorerPositions {market:ExplorerPosition;setups:ExplorerPosition}
export function useExplorerScroll(root:RefObject<HTMLElement>,position:ExplorerPosition){
  const remember=(symbol?:string)=>{
    position.top=window.scrollY;
    const card=symbol?root.current?.querySelector<HTMLElement>(`[data-explorer-symbol="${CSS.escape(symbol)}"]`):undefined;
    position.symbol=card?symbol:undefined;position.offset=card?.getBoundingClientRect().top;
  };
  useLayoutEffect(()=>{
    let restoring=true;
    const restore=()=>{
      const card=position.symbol?root.current?.querySelector<HTMLElement>(`[data-explorer-symbol="${CSS.escape(position.symbol)}"]`):undefined;
      const top=card?window.scrollY+card.getBoundingClientRect().top-(position.offset??0):position.top;
      window.scrollTo({top,behavior:'instant'});
    };
    restore();
    // Run after the route's layout settles too, before chart initialization begins.
    const frame=requestAnimationFrame(()=>{restore();restoring=false;});
    const scroll=()=>{if(!restoring)remember();};
    const leave=()=>{if(location.hash!=='#explore'&&!position.symbol)position.top=window.scrollY;};
    addEventListener('scroll',scroll,{passive:true});addEventListener('hashchange',leave);
    return()=>{cancelAnimationFrame(frame);removeEventListener('scroll',scroll);removeEventListener('hashchange',leave);};
  },[position]);
  return remember;
}
