import type { SessionCalendar } from '../core/session-calendar';
import type { IChartApi, ISeriesApi, Logical, SeriesType } from 'lightweight-charts';
import type { Candle } from '../charting/types';
import type { ChartConfig, ChartPoint, Drawing, DrawingTool } from '../charting/workspace';
import { translatePrice } from '../charting/bars-pattern';
import { defaultDrawingColor } from '../charting/drawing-colors';
import { defaultDrawingScale } from '../charting/drawing-scale';
import { drawingPoint } from '../charting/drawing-time';
import { cursorTool, freehand, pathTool, pointsNeeded, positionTool, textTool } from '../charting/tools';
import { dragPosition, positionLevels, positionPoints, type PositionHandle } from '../charting/position-drawing';
import { measurement } from '../charting/measurement';
import { candleIndex, indexAtTime, timeAtIndex } from '../charting/view-range';
import type { DrawingLayer } from '../charting/primitives';
import { zoomTime } from './chart-menu';

interface InputState {
  config: ChartConfig;
  tool: DrawingTool;
  active: boolean;
  magnet: boolean;
  locked: boolean;
  hidden: boolean;
  activate: () => void;
  done: () => void;
  change: (patch: Partial<ChartConfig>) => void;
}
interface DrawingInput {
  element: HTMLElement;
  chart: IChartApi;
  main: ISeriesApi<SeriesType>;
  layer: DrawingLayer;
  state: () => InputState;
  bars: () => readonly Candle[];
  times: () => number[];
  interval: () => number;
  calendar?: () => SessionCalendar | undefined;
  lead: () => void;
  select: (id?: string) => void;
  annotate: (drawing: Drawing) => void;
}

export function attachDrawingInput({element, chart, main, layer, state, bars, times, interval, calendar, lead, select, annotate}:DrawingInput) {
  const scale=chart.timeScale();
  // Shift borrows the two-point gesture without changing the toolbar or drawing history.
  let ruler: {readout:HTMLOutputElement; fixed:boolean} | undefined;
  const activeTool=():DrawingTool=>ruler?'Measure':state().tool;
  const inSession=(point:ChartPoint)=>{
    const {symbol,extended}=state().config;
    return drawingPoint(point,symbol,interval(),extended,calendar?.());
  };
  const coordinates=(event:PointerEvent)=>{
    const rect=element.getBoundingClientRect();
    return {x:event.clientX-rect.left-chart.priceScale('left').width(),y:event.clientY-rect.top};
  };
  const logical=(x:number)=>{
    const i=scale.coordinateToLogical(x);
    if(i===null)return NaN;
    const px=scale.logicalToCoordinate(i),next=scale.logicalToCoordinate((i+1) as Logical);
    return px===null||next===null||next===px?i:i+(x-px)/(next-px);
  };
  const pointAt=(x:number,y:number):ChartPoint|undefined=>{
    if(ruler){
      const size=chart.paneSize(0);
      x=Math.max(0,Math.min(x,size.width));y=Math.max(0,Math.min(y,size.height));
    }
    const data=bars(), ts=times(), price=main.coordinateToPrice(y), position=logical(x);
    if(!data.length||!ts.length||price===null||price<=0||!Number.isFinite(position))return;
    const tool=activeTool(),{magnet}=state();
    const step=interval();
    const time=timeAtIndex(freehand(tool)&&!magnet?position:Math.round(position),ts,step);
    if(freehand(tool)&&!magnet)return inSession({time,price});
    const point=inSession({time,price,interval:step});
    if(time>data.at(-1)!.time||time<data[0].time)return point;
    const lo=candleIndex(data,time);
    const bar=lo&&time-data[lo-1].time<data[lo].time-time?data[lo-1]:data[lo];
    if(!magnet){
      // A click near a wick can follow its hour without changing the chosen price.
      if(time!==bar.time)return point;
      const snap=Math.abs(bar.high-price)<Math.abs(bar.low-price)?'high':'low';
      const py=main.priceToCoordinate(bar[snap]);
      return py!==null&&Math.abs(py-y)<=6?{...point,snap}:point;
    }
    const fields=['high','low','open','close'] as const;
    const snap=fields.reduce((best,key)=>Math.abs(bar[key]-price)<Math.abs(bar[best]-price)?key:best);
    return inSession({time:bar.time,price:bar[snap],interval:step,snap});
  };

  let points:ChartPoint[]=[];
  let drag:{drawing:Drawing;point:number;handle?:PositionHandle;origin:ChartPoint;preview?:Drawing}|undefined;
  let zoom:{x:number;y:number;box:HTMLElement}|undefined;
  let pan:PointerEvent|undefined;
  let pointer:number|undefined;
  let start:{x:number;y:number}|undefined;
  const clearGrip=()=>{delete element.dataset.positionGrip;};
  const cancel=()=>{
    clearGrip();
    if(pointer!==undefined&&element.hasPointerCapture(pointer))element.releasePointerCapture(pointer);
    ruler?.readout.remove();ruler=undefined;
    pan=undefined;pointer=undefined;start=undefined;zoom?.box.remove();zoom=undefined;drag=undefined;points=[];layer.preview();
  };
  const make=(points:ChartPoint[]):Drawing=>{
    const tool=activeTool();
    if(positionTool(tool)&&points.length===2){
      const [a,b]=points,ts=times(),step=interval();
      const end=a.time===b.time?timeAtIndex(indexAtTime(a.time,ts,step)+18,ts,step):b.time;
      points=positionPoints(a,inSession({...b,time:end}),positionLevels(tool,points));
    }
    const {symbol,scale}=state().config;
    return {id:'preview',symbol,tool,points,color:defaultDrawingColor(tool),scale:defaultDrawingScale(tool,scale)};
  };
  const show=(drawing:Drawing)=>{
    layer.preview(drawing);
    if(ruler){
      const [a,b]=drawing.points;
      const {price,span}=measurement(a,b,times(),interval(),drawing.symbol);
      ruler.readout.value=price+' · '+span;
    }
  };
  const finish=()=>{
    if(ruler){
      show(make(points));
      ruler.fixed=true;points=[];
      return;
    }
    const s=state(),drawing={...make(points),id:crypto.randomUUID()};
    cancel();
    if(textTool(drawing.tool)){annotate(drawing);return;}
    s.change({drawings:[...s.config.drawings,drawing]});
    if(positionTool(drawing.tool)&&!s.locked&&!s.hidden)select(drawing.id);
    s.done();
  };
  const preview=(point:ChartPoint)=>{
    const next=[...points,point];
    // Until the last anchor is available, show the connected vertices as a guide.
    show(next.length>=pointsNeeded(activeTool())?make(next):{...make(next),tool:'Trend line'});
  };
  const consume=(event:PointerEvent)=>{
    event.stopImmediatePropagation();event.preventDefault();
  };
  const capture=(event:PointerEvent)=>{
    pointer=event.pointerId;element.setPointerCapture(pointer);
  };
  const down=(event:PointerEvent)=>{
    if(!event.isPrimary)return;
    pan=undefined;
    if(event.button!==0){if(ruler)cancel();return;}
    lead();
    const {x,y}=coordinates(event),size=chart.paneSize(0);
    if(x<0||x>size.width||y<0||y>size.height)return;
    if(ruler?.fixed){
      cancel();
      // Dismissing a measurement must not place or erase a drawing under it.
      if(!event.shiftKey){consume(event);return;}
    }
    if(event.shiftKey&&!ruler){
      cancel();
      const readout=document.createElement('output');
      readout.className='sr-only';
      readout.setAttribute('aria-label','Chart measurement');
      element.appendChild(readout);
      ruler={readout,fixed:false};
    }
    const s=state(),{config}=s,tool=activeTool();
    const hit=!s.hidden&&!s.locked&&(cursorTool(tool)||tool==='Eraser')?layer.hit(x,y):undefined;
    select(hit?.drawing.id);
    if(cursorTool(tool)&&!hit){
      if((config.scale==='log'||config.scale==='normal')&&main.priceScale().options().autoScale)pan=event;
      return;
    }
    consume(event);s.activate();element.focus({preventScroll:true});
    if(tool==='Zoom out'){zoomTime(chart,1.5);s.done();return;}
    if(tool==='Zoom in'){
      const box=document.createElement('div');box.className='zoom-selection';
      element.appendChild(box);zoom={x,y,box};capture(event);return;
    }
    if(tool==='Eraser'){
      if(hit){s.change({drawings:config.drawings.filter(d=>d.id!==hit.drawing.id)});select();s.done();}
      return;
    }
    const point=pointAt(x,y);if(!point){if(ruler)cancel();return;}
    if(hit){
      if(hit.drawing.tool==='Bars pattern')chart.clearCrosshairPosition();
      drag={...hit,origin:point};capture(event);return;
    }
    if(freehand(tool)){points=[point];capture(event);return;}
    const last=points.at(-1);
    if(pathTool(tool)&&last&&last.time===point.time&&Math.abs(last.price-point.price)<1e-8){
      if(points.length>=2)finish();
      return;
    }
    points.push(point);
    if(!pathTool(tool)&&points.length===pointsNeeded(tool))finish();
    else {
      preview(point);
      if(!pathTool(tool)&&points.length===1&&pointsNeeded(tool)===2){
        start={x,y};capture(event);
      }
    }
  };
  const move=(event:PointerEvent)=>{
    if(pan?.pointerId===event.pointerId){
      // Decide before the chart starts its native mouse/touch pan. Leave autoscale
      // alone for clicks and horizontal scrolling, including slight hand jitter.
      const dx=Math.abs(event.clientX-pan.clientX),dy=Math.abs(event.clientY-pan.clientY);
      if(!(event.buttons&1))pan=undefined;
      else if(dx+dy>=5){
        if(dy>=2&&dy*3>=dx)main.priceScale().setAutoScale(false);
        pan=undefined;
      }
    }
    if(pointer!==undefined&&pointer!==event.pointerId)return;
    if(!drag&&!zoom&&!points.length){
      let handle: PositionHandle | undefined;
      if(layer.hasPositions&&!event.buttons&&!event.shiftKey&&!state().locked&&!state().hidden&&cursorTool(activeTool())){
        const {x,y}=coordinates(event);
        handle=layer.positionHandle(x,y);
      }
      if(handle){
        const grip=handle==='move'?'move':handle==='start'||handle==='end'?'time':'price';
        if(element.dataset.positionGrip!==grip)element.dataset.positionGrip=grip;
      }else if(element.dataset.positionGrip)clearGrip();
      return;
    }
    const {x,y}=coordinates(event);
    if(zoom){
      const size=chart.paneSize(0),toX=Math.max(0,Math.min(x,size.width)),toY=Math.max(0,Math.min(y,size.height));
      Object.assign(zoom.box.style,{left:Math.min(zoom.x,toX)+chart.priceScale('left').width()+'px',top:Math.min(zoom.y,toY)+'px',
        width:Math.abs(zoom.x-toX)+'px',height:Math.abs(zoom.y-toY)+'px'});
      consume(event);return;
    }
    const point=pointAt(x,y);if(!point)return;
    if(drag){
      const {origin,drawing,point:index}=drag,ts=times(),step=interval();
      const shift=indexAtTime(point.time,ts,step)-indexAtTime(origin.time,ts,step);
      const displayed=layer.displayed(drawing);
      const shiftTime=(time:number)=>timeAtIndex(indexAtTime(time,ts,step)+shift,ts,step);
      const next=drag.handle?dragPosition(drawing.tool,displayed.points,drag.handle,point.price-origin.price,shiftTime)?.map((p,i)=>{
        const original=drawing.points[i]??drawing.points[1];
        return p.time===(displayed.points[i]??displayed.points[1]).time?{...original,price:p.price}:inSession({...p,interval:step});
      }):
        drawing.points.map((p,i)=>{
          if(index>=0)return i===index?point:p;
          // A pattern's first two anchors select the source, only the copy travels.
          const pattern=drawing.tool==='Bars pattern';
          if(pattern&&i<2)return p;
          const price=translatePrice(p.price,origin.price,point.price,pattern&&state().config.scale==='log');
          return shift===0?{...p,price}:inSession({price,time:shiftTime(displayed.points[i].time),interval:step});
        });
      if(!next||next.some(p=>p.price<=0))return;
      layer.preview(drag.preview={...drawing,points:next});consume(event);
    }else if(freehand(activeTool())){
      points.push(point);layer.preview(make(points));consume(event);
    }else preview(point);
  };
  const up=(event:PointerEvent)=>{
    if(pan?.pointerId===event.pointerId)pan=undefined;
    if(pointer!==event.pointerId)return;
    consume(event);
    if(event.type!=='pointerup'){cancel();return;}
    const s=state();
    if(start){
      // A click leaves the first anchor ready for another click. A drag supplies both.
      const {x,y}=coordinates(event), distance=Math.hypot(x-start.x,y-start.y);
      start=undefined;pointer=undefined;
      if(element.hasPointerCapture(event.pointerId))element.releasePointerCapture(event.pointerId);
      if(distance>=5){
        const point=pointAt(x,y);
        if(point){points.push(point);finish();}
        else cancel();
      }
      return;
    }
    if(zoom){
      const {x,y}=coordinates(event);
      if(Math.abs(x-zoom.x)<5)zoomTime(chart,.65);
      else {
        const a=logical(zoom.x),b=logical(x);
        if(Number.isFinite(a+b)&&a!==b)scale.setVisibleLogicalRange({from:Math.min(a,b),to:Math.max(a,b)});
        const p=main.coordinateToPrice(zoom.y),q=main.coordinateToPrice(y);
        if(p!==null&&q!==null&&p!==q&&Math.abs(y-zoom.y)>8&&s.config.scale==='normal')
          main.priceScale().setVisibleRange({from:Math.min(p,q),to:Math.max(p,q)});
      }
      s.done();
    }else if(drag?.preview){
      const {drawing,preview}=drag;
      s.change({drawings:s.config.drawings.map(d=>d===drawing?preview:d)});
    }else if(freehand(s.tool)&&points.length>=2){finish();return;}
    cancel();
  };
  const key=(event:KeyboardEvent)=>{
    if(!state().active||event.defaultPrevented||event.isComposing||document.querySelector('[role=dialog],[role=menu]'))return;
    if(event.target instanceof HTMLElement&&event.target.closest('input,textarea,select,[contenteditable]'))return;
    if(ruler&&(event.key==='Escape'||((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'))){
      event.preventDefault();cancel();return;
    }
    if(event.key==='Escape'){cancel();select();}
    if(event.key==='Enter'&&pathTool(activeTool())&&points.length>=2){event.preventDefault();finish();}
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==='z'&&(points.length||drag||zoom)){
      event.preventDefault();
      if(points.length>1&&!freehand(state().tool)){points.pop();preview(points.at(-1)!);}
      else cancel();
    }
  };
  window.addEventListener('keydown',key,true);
  element.addEventListener('pointerdown',down,true);
  element.addEventListener('pointermove',move,true);
  element.addEventListener('pointerleave',clearGrip);
  element.addEventListener('pointerup',up,true);
  element.addEventListener('pointercancel',up,true);
  element.addEventListener('wheel',lead,{capture:true,passive:true});
  return {cancel,detach:()=>{
    cancel();
    window.removeEventListener('keydown',key,true);
    element.removeEventListener('pointerdown',down,true);
    element.removeEventListener('pointermove',move,true);
    element.removeEventListener('pointerleave',clearGrip);
    element.removeEventListener('pointerup',up,true);
    element.removeEventListener('pointercancel',up,true);
    element.removeEventListener('wheel',lead,true);
  }};
}
