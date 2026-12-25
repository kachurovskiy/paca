import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { IPrimitivePaneView, ISeriesPrimitive, Logical, MouseEventParams, SeriesAttachedParameter } from 'lightweight-charts';
import { trendlinePrice, type AlertTimeline, type AlertTimelines } from './trendline-alerts';
import { coordinateAtIndex, indexAtTime, timeAtIndex, type ViewRange } from './view-range';
import { INTERVALS, type ChartAlert, type TrendlineAlert } from './workspace';

/** Locate the visible end of the saved line, preserving its original candle spacing and scale. */
export function alertPoint(alert: TrendlineAlert, source: AlertTimeline | undefined, times: readonly number[], interval: number,
  latest: number, range: ViewRange) {
  if(!source?.times.length||!times.length)return;
  const from=Math.max(0,range.from,indexAtTime(Math.min(source.latest,...alert.line.points.map(p=>p.time)),times,interval));
  // Intraday anchors may fall inside the last daily/hourly candle, after its timestamp.
  // Include that small fraction of a candle without extending into future chart space.
  const end=Math.max(latest,Math.min(source.latest,latest+interval-1));
  const to=Math.min(range.to,indexAtTime(end,times,interval));
  if(!Number.isFinite(from)||!Number.isFinite(to)||from>to)return;
  // Inside the source's live candle, its monitored level stays at that candle's center.
  const price=trendlinePrice(alert.line,source.times,Math.min(source.latest,timeAtIndex(to,times,interval)));
  return price===undefined?undefined:{index:to,price};
}

export function alertLabel(alert: ChartAlert, price: string) {
  const direction=alert.direction==='up'?'↑':alert.direction==='down'?'↓':'↕';
  const source=alert.kind==='trendline'?` ${INTERVALS.find(t=>t.value===alert.line.timeframe)!.label}${alert.line.scale==='log'?' Log':''}`:'';
  return `Alert${source} ${direction} ${price}`;
}

type Marker = {id:string;x:number;y:number;text:string};

/** Read-only alert markers: no drawing edits, extra time slots, or autoscale contribution. */
export class AlertLayer implements ISeriesPrimitive {
  private api?: SeriesAttachedParameter;
  private alerts: readonly ChartAlert[]=[];
  private timelines: AlertTimelines={};
  private times: readonly number[]=[];
  private interval=60;
  private latest=0;
  private markers:Marker[]=[];
  private pointer?:{x:number;y:number};
  private format=(price:number)=>price.toFixed(2);
  private readonly views:IPrimitivePaneView[]=[{zOrder:()=> 'top',renderer:()=>({draw:target=>this.draw(target)})}];
  private markerAt(x:number,y:number){return this.markers.find(m=>Math.abs(m.x-x)<=10&&Math.abs(m.y-y)<=10);}
  private hovered(){return this.pointer?this.markerAt(this.pointer.x,this.pointer.y):undefined;}
  private move=(event:MouseEventParams)=>{
    const previous=this.hovered()?.id;
    // Use the physical pointer: magnet mode can snap the crosshair away from a bell.
    this.pointer=event.point&&event.paneIndex===this.api?.series.getPane().paneIndex()
      ?event.sourceEvent?{x:event.sourceEvent.localX,y:event.sourceEvent.localY}:event.point:undefined;
    if(previous!==this.hovered()?.id)this.api?.requestUpdate();
  };
  attached(api:SeriesAttachedParameter){this.api=api;api.chart.subscribeCrosshairMove(this.move);}
  detached(){this.api?.chart.unsubscribeCrosshairMove(this.move);this.api=undefined;this.markers=[];this.pointer=undefined;}
  paneViews(){return this.views;}
  hitTest(x:number,y:number){
    const marker=this.markerAt(x,y);
    return marker?{externalId:`alert:${marker.id}`,cursorStyle:'help',zOrder:'top' as const}:null;
  }

  update(alerts:readonly ChartAlert[],symbol:string,timelines:AlertTimelines,times:readonly number[],interval:number,latest:number,format:(price:number)=>string){
    this.alerts=alerts.filter(a=>a.symbol===symbol&&!a.triggeredAt);
    this.markers=[];
    this.timelines=timelines;this.times=times;this.interval=interval;this.latest=latest;this.format=format;
    this.api?.requestUpdate();
  }

  private draw(target:CanvasRenderingTarget2D){
    this.markers=[];
    const api=this.api,scale=api?.chart.timeScale(),range=scale?.getVisibleLogicalRange();
    if(!api||!scale||!range||!this.times.length||!this.alerts.length)return;
    target.useMediaCoordinateSpace(({context:ctx,mediaSize:{width,height}})=>{
      if(width<60||height<30)return;
      ctx.save();ctx.beginPath();ctx.rect(0,0,width,height);ctx.clip();
      ctx.font='600 11px "DM Sans Variable", system-ui';ctx.textBaseline='middle';
      const labels:{x:number;y:number;text:string}[]=[];
      const bells:Marker[]=[];
      for(const alert of this.alerts){
        if(alert.kind==='trendline'){
          const point=alertPoint(alert,this.timelines[alert.id],this.times,this.interval,this.latest,range);
          if(!point)continue;
          const x=coordinateAtIndex(point.index,index=>scale.logicalToCoordinate(index as Logical)),y=api.series.priceToCoordinate(point.price);
          if(x!==null&&y!==null&&Number.isFinite(x)&&Number.isFinite(y)&&x>=0&&x<=width&&y>=0&&y<=height)
            bells.push({id:alert.id,x,y,text:`${alertLabel(alert,this.format(point.price))} · Ext ${alert.line.extended?'on':'off'}`});
          continue;
        }
        const y=api.series.priceToCoordinate(alert.price);
        if(y===null||!Number.isFinite(y))continue;
        ctx.strokeStyle='#7950c7';ctx.lineWidth=1.5;ctx.setLineDash([6,4]);ctx.beginPath();
        ctx.moveTo(0,y);ctx.lineTo(width,y);ctx.stroke();
        if(y>=0&&y<=height)labels.push({x:width,y,text:alertLabel(alert,this.format(alert.price))});
      }
      ctx.setLineDash([]);ctx.lineWidth=1;
      const placed:{left:number;right:number;y:number}[]=[];
      for(const label of labels.sort((a,b)=>a.y-b.y)){
        const w=Math.min(width-8,ctx.measureText(label.text).width+14),left=Math.max(4,Math.min(width-w-4,label.x-w-6));
        // Keep the caption on its price level unless another caption or the pane edge requires a callout.
        const choices=[label.y,...Array.from({length:8},(_,i)=>label.y+(i%2?1:-1)*22*(1+Math.floor(i/2)))];
        const y=choices.find(y=>y>=11&&y<=height-11&&placed.every(p=>Math.abs(p.y-y)>=22||p.right<left||p.left>left+w));
        if(y===undefined)continue;
        placed.push({left,right:left+w,y});
        ctx.strokeStyle=ctx.fillStyle='#7950c7';
        ctx.beginPath();ctx.moveTo(label.x,label.y);ctx.lineTo(Math.max(left,Math.min(left+w,label.x)),y);ctx.stroke();
        ctx.beginPath();ctx.roundRect(left,y-9,w,18,3);ctx.fill();
        ctx.fillStyle='#fff';ctx.fillText(label.text,left+7,y,w-14);
      }
      for(const bell of bells.sort((a,b)=>a.y-b.y)){
        const x=Math.max(14,Math.min(width-14,bell.x+14));
        const center=Math.max(14,Math.min(height-14,bell.y));
        const choices=[center,...Array.from({length:Math.ceil(height/12)},(_,i)=>center+(i%2?1:-1)*24*(1+Math.floor(i/2)))];
        const y=choices.find(y=>y>=14&&y<=height-14&&placed.every(p=>Math.abs(p.y-y)>=24||p.right<x-12||p.left>x+12));
        if(y===undefined)continue;
        placed.push({left:x-10,right:x+10,y});this.markers.push({...bell,x,y});
        ctx.strokeStyle='#7950c7';ctx.lineWidth=1;
        ctx.beginPath();ctx.moveTo(bell.x,bell.y);ctx.lineTo(x,y);ctx.stroke();
        ctx.fillStyle='#fff';ctx.beginPath();ctx.roundRect(x-10,y-10,20,20,5);ctx.fill();ctx.stroke();
        ctx.lineWidth=1.5;ctx.lineJoin='round';ctx.lineCap='round';
        ctx.beginPath();ctx.moveTo(x-4,y-2);ctx.bezierCurveTo(x-4,y-7,x+4,y-7,x+4,y-2);
        ctx.bezierCurveTo(x+4,y+2,x+6,y+2,x+6,y+4);ctx.lineTo(x-6,y+4);
        ctx.bezierCurveTo(x-6,y+2,x-4,y+2,x-4,y-2);ctx.moveTo(x-1.5,y+7);ctx.lineTo(x+1.5,y+7);ctx.stroke();
      }
      const hover=this.hovered();
      if(hover){
        const w=Math.min(width-8,ctx.measureText(hover.text).width+14),left=Math.max(4,Math.min(width-w-4,hover.x-w/2));
        const y=hover.y>=38?hover.y-24:hover.y+24;
        ctx.fillStyle='#7950c7';ctx.beginPath();ctx.roundRect(left,y-9,w,18,3);ctx.fill();
        ctx.fillStyle='#fff';ctx.fillText(hover.text,left+7,y,w-14);
      }
      ctx.restore();
    });
  }
}
