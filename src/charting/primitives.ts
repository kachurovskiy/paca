import { PriceScaleMode } from 'lightweight-charts';
import type { ISeriesPrimitive, SeriesAttachedParameter, IPrimitivePaneView, Logical, UTCTimestamp } from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { Candle, IndicatorFill } from './types';
import type { PositionHandle } from './position-drawing';
import { drawObject, type DrawingHit } from './draw-object';
import { candleIndex, indexAtTime } from './view-range';
import { drawingAtInterval } from './drawing-time';
import { freehand } from './tools';
import type { Drawing } from './workspace';

/** Wickline's band-fill algorithm, ported to TypeScript. MIT © 2026 Wickline contributors. */
export class BandFill implements ISeriesPrimitive {
  private attachedTo?: SeriesAttachedParameter;
  constructor(private arrays: { a: number[]; b: number[]; times: number[] }, private fill: IndicatorFill) {}
  attached(value: SeriesAttachedParameter) { this.attachedTo = value; }
  detached() { this.attachedTo = undefined; }
  update(arrays: { a: number[]; b: number[]; times: number[] }) { this.arrays = arrays; this.attachedTo?.requestUpdate(); }
  private views: IPrimitivePaneView[] = [{ zOrder: () => 'bottom', renderer: () => ({ draw: target => this.draw(target) }) }];
  paneViews() { return this.views; }
  private draw(target: CanvasRenderingTarget2D) {
    const api = this.attachedTo; if (!api) return;
    const scale = api.chart.timeScale(), range = scale.getVisibleRange(); if (!range) return;
    const { a, b, times } = this.arrays;
    target.useMediaCoordinateSpace(({ context: ctx }) => {
      let run: number[][] = [], color = '';
      const flush = () => { if (run.length > 1) {
        ctx.beginPath(); run.forEach(([x,y],i) => i ? ctx.lineTo(x,y) : ctx.moveTo(x,y));
        for (let i=run.length-1;i>=0;i--) ctx.lineTo(run[i][0],run[i][2]);
        ctx.closePath(); ctx.fillStyle = color; ctx.fill();
      } run=[]; };
      for (let i=0;i<a.length;i++) {
        if (times[Math.min(i+1,times.length-1)]<Number(range.from) || times[Math.max(i-1,0)]>Number(range.to)) continue;
        if (!Number.isFinite(a[i]) || !Number.isFinite(b[i])) { flush(); continue; }
        const x=scale.timeToCoordinate(times[i] as UTCTimestamp), ya=api.series.priceToCoordinate(a[i]), yb=api.series.priceToCoordinate(b[i]);
        if (x===null || ya===null || yb===null) { flush(); continue; }
        const next=this.fill.colors?.[a[i]>=b[i]?0:1] ?? this.fill.color ?? '#4388ff20';
        if (color && color!==next) { const last=run.at(-1); flush(); if (last) run.push(last); }
        color=next; run.push([x,ya,yb]);
      } flush();
    });
  }
}

/** Drawings use the chart's own coordinate system, so zoom, replay and PNG export agree. */
export class DrawingLayer implements ISeriesPrimitive {
  private api?: SeriesAttachedParameter;
  private views: IPrimitivePaneView[] = [{ zOrder: () => 'top', renderer: () => ({ draw: target => this.draw(target) }) }];
  private draft?: Drawing;
  private times: number[] = [];
  private interval = 60;
  private anchorBars: Candle[];
  private projected = new WeakMap<Drawing, Drawing>();
  displayed(drawing: Drawing): Drawing {
    let value = this.projected.get(drawing);
    if (!value) {
      value = drawingAtInterval(drawing,this.anchorBars,this.interval);
      this.projected.set(drawing,value);
    }
    return value;
  }
  preview(value?: Drawing) { this.draft=value; this.api?.requestUpdate(); }
  private hits: DrawingHit[] = [];
  private positionHits: Array<(x: number, y: number) => PositionHandle | undefined> = [];
  get hasPositions() { return this.positionHits.length > 0; }
  positionHandle(x: number, y: number) {
    // Avoid testing every line and brush stroke on hover outside position drawings.
    return this.positionHits.some(test=>test(x,y)) ? this.hit(x,y)?.handle : undefined;
  }
  private tester?: CanvasRenderingContext2D;
  hit(x:number,y:number) {
    const ctx=this.tester??=document.createElement('canvas').getContext('2d')!;
    for(let i=this.hits.length-1;i>=0;i--){
      const hit=this.hits[i];
      if('positionHit' in hit){
        const handle=hit.positionHit(x,y);
        if(handle)return {drawing:hit.drawing,point:-1,handle};
        continue;
      }
      const {drawing,points,path,radius}=hit;
      const point=freehand(drawing.tool)?-1:points.findIndex(p=>Math.hypot(x-p.x,y-p.y)<=radius);
      ctx.lineWidth=2*radius;
      if(point>=0||ctx.isPointInStroke(path,x,y))return {drawing,point};
    }
    return undefined;
  }
  constructor(private drawings: Drawing[], private bars: Candle[]) { this.anchorBars=bars; }
  attached(value: SeriesAttachedParameter) { this.api=value; }
  detached() { this.api=undefined; }
  paneViews() { return this.views; }
  update(drawings: Drawing[], bars: Candle[], times: number[], interval: number, anchorBars = bars) {
    if (anchorBars!==this.anchorBars || interval!==this.interval) this.projected = new WeakMap();
    this.hits=[]; this.positionHits=[];
    this.drawings=drawings; this.bars=bars; this.times=times; this.interval=interval; this.anchorBars=anchorBars;
    this.api?.requestUpdate();
  }
  private draw(target: CanvasRenderingTarget2D) {
    this.hits=[];this.positionHits=[];
    const api=this.api; if (!api || !this.bars.length) return;
    const ts=api.chart.timeScale();
    const index=(time: number) => candleIndex(this.bars, time);
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      const priceY=(price:number)=>api.series.priceToCoordinate(price);
      const timeX=(time:number)=>ts.timeToCoordinate(time as UTCTimestamp);
      const pointX=(time:number)=>{
        const exact=timeX(time);
        if(exact!==null)return exact;
        // A future hourly anchor can fall between daily slots. Lightweight Charts
        // returns x=0 for fractional logical indices, so interpolate in pixels.
        const index=indexAtTime(time,this.times,this.interval);
        if(!Number.isFinite(index))return null;
        const left=Math.floor(index), x=ts.logicalToCoordinate(left as Logical);
        if(x===null||left===index)return x;
        const next=ts.logicalToCoordinate((left+1) as Logical);
        return next===null?null:x+(next-x)*(index-left);
      };
      const logarithmic=api.series.priceScale().options().mode===PriceScaleMode.Logarithmic;
      const space={...mediaSize,logarithmic,bars:this.bars,times:this.times,interval:this.interval,priceY,timeX,index};
      const render=this.draft?[...this.drawings.filter(d=>d.id!==this.draft!.id),this.draft]:this.drawings;
      for(const original of render){
        const d=this.displayed(original);
        const points=d.points.flatMap(point=>{
          const x=pointX(point.time),y=priceY(point.price);
          return x===null||y===null?[]:[{x,y}];
        });
        if(points.length!==d.points.length)continue;
        const hit=drawObject(ctx,d,points,space);
        if(original!==this.draft){
          // The hit path uses displayed anchors, while selection and undo use the saved object.
          this.hits.push({...hit,drawing:original});
          if('positionHit' in hit)this.positionHits.push(hit.positionHit);
        }
      }
    });
  }
}
