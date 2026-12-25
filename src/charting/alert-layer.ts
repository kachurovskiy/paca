import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { IPrimitivePaneView, ISeriesPrimitive, Logical, SeriesAttachedParameter } from 'lightweight-charts';
import { trendlinePrice, type AlertTimeline, type AlertTimelines } from './trendline-alerts';
import { coordinateAtIndex, indexAtTime, timeAtIndex, type ViewRange } from './view-range';
import { INTERVALS, type ChartAlert, type TrendlineAlert } from './workspace';

/** Sample the saved line on the displayed timeline, preserving its original candle spacing and scale. */
export function alertPath(alert: TrendlineAlert, source: AlertTimeline | undefined, times: readonly number[], interval: number,
  latest: number, range: ViewRange, samples: number) {
  if(!source?.times.length||!times.length)return [];
  const from=Math.max(0,range.from,indexAtTime(Math.min(source.latest,...alert.line.points.map(p=>p.time)),times,interval));
  // Intraday anchors may fall inside the last daily/hourly candle, after its timestamp.
  // Include that small fraction of a candle without extending into future chart space.
  const end=Math.max(latest,Math.min(source.latest,latest+interval-1));
  const to=Math.min(range.to,indexAtTime(end,times,interval));
  if(!Number.isFinite(from)||!Number.isFinite(to)||from>to)return [];
  const count=Math.min(Math.ceil(to-from),Math.max(1,Math.ceil(samples)));
  return Array.from({length:count+1},(_,i)=>{
    const index=from+(to-from)*i/Math.max(1,count);
    // Inside the source's live candle, its monitored level stays at that candle's center.
    return {index,price:trendlinePrice(alert.line,source.times,Math.min(source.latest,timeAtIndex(index,times,interval)))};
  });
}

export function alertLabel(alert: ChartAlert, price: string) {
  const direction=alert.direction==='up'?'↑':alert.direction==='down'?'↓':'↕';
  const source=alert.kind==='trendline'?` ${INTERVALS.find(t=>t.value===alert.line.timeframe)!.label}${alert.line.scale==='log'?' Log':''}`:'';
  return `Alert${source} ${direction} ${price}`;
}

/** Read-only overlays: no drawing hit targets, extra time slots, or autoscale contribution. */
export class AlertLayer implements ISeriesPrimitive {
  private api?: SeriesAttachedParameter;
  private alerts: readonly ChartAlert[]=[];
  private timelines: AlertTimelines={};
  private times: readonly number[]=[];
  private interval=60;
  private latest=0;
  private format=(price:number)=>price.toFixed(2);
  private readonly views:IPrimitivePaneView[]=[{zOrder:()=> 'top',renderer:()=>({draw:target=>this.draw(target)})}];
  attached(api:SeriesAttachedParameter){this.api=api;}
  detached(){this.api=undefined;}
  paneViews(){return this.views;}

  update(alerts:readonly ChartAlert[],symbol:string,timelines:AlertTimelines,times:readonly number[],interval:number,latest:number,format:(price:number)=>string){
    this.alerts=alerts.filter(a=>a.symbol===symbol&&!a.triggeredAt);
    this.timelines=timelines;this.times=times;this.interval=interval;this.latest=latest;this.format=format;
    this.api?.requestUpdate();
  }

  private draw(target:CanvasRenderingTarget2D){
    const api=this.api,scale=api?.chart.timeScale(),range=scale?.getVisibleLogicalRange();
    if(!api||!scale||!range||!this.times.length||!this.alerts.length)return;
    target.useMediaCoordinateSpace(({context:ctx,mediaSize:{width,height}})=>{
      if(width<60||height<30)return;
      ctx.save();ctx.beginPath();ctx.rect(0,0,width,height);ctx.clip();
      ctx.font='600 11px "DM Sans Variable", system-ui';ctx.textBaseline='middle';
      const labels:{x:number;y:number;text:string}[]=[];
      for(const alert of this.alerts){
        const path=alert.kind==='trendline'
          ?alertPath(alert,this.timelines[alert.id],this.times,this.interval,this.latest,range,width)
            .map(p=>({x:coordinateAtIndex(p.index,index=>scale.logicalToCoordinate(index as Logical)),y:p.price===undefined?null:api.series.priceToCoordinate(p.price),price:p.price}))
          :[{x:0,y:api.series.priceToCoordinate(alert.price),price:alert.price},{x:width,y:api.series.priceToCoordinate(alert.price),price:alert.price}];
        ctx.strokeStyle='#7950c7';ctx.lineWidth=1.5;ctx.setLineDash([6,4]);ctx.beginPath();
        let started=false;
        for(const p of path){
          if(p.x===null||p.y===null||!Number.isFinite(p.x)||!Number.isFinite(p.y)){started=false;continue;}
          if(started)ctx.lineTo(p.x,p.y);else ctx.moveTo(p.x,p.y);
          started=true;
        }
        ctx.stroke();
        const end=path.at(-1);
        if(end&&end.x!==null&&end.y!==null&&end.price!==undefined&&end.x>=0&&end.x<=width&&end.y>=0&&end.y<=height)
          labels.push({x:end.x,y:end.y,text:alertLabel(alert,this.format(end.price))});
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
      ctx.restore();
    });
  }
}
