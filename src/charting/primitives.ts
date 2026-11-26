import type { ISeriesPrimitive, SeriesAttachedParameter, IPrimitivePaneView, UTCTimestamp } from 'lightweight-charts';
import type { CanvasRenderingTarget2D } from 'fancy-canvas';
import type { Candle, IndicatorFill } from './types';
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
  constructor(private drawings: Drawing[], private bars: Candle[]) {}
  attached(value: SeriesAttachedParameter) { this.api=value; }
  detached() { this.api=undefined; }
  paneViews() { return this.views; }
  update(drawings: Drawing[], bars: Candle[]) { this.drawings=drawings; this.bars=bars; this.api?.requestUpdate(); }
  private draw(target: CanvasRenderingTarget2D) {
    const api=this.api; if (!api || !this.bars.length) return;
    const ts=api.chart.timeScale();
    const index=(time: number) => { let lo=0,hi=this.bars.length-1; while(lo<hi) { const mid=(lo+hi)>>1; if (this.bars[mid].time<time) lo=mid+1; else hi=mid; } return lo; };
    target.useMediaCoordinateSpace(({ context: ctx, mediaSize }) => {
      ctx.font='12px system-ui'; ctx.lineWidth=1.5;
      const line=(x:number,y:number,x2:number,y2:number) => { ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(x2,y2); ctx.stroke(); };
      for (const d of this.drawings) {
        const a=d.points[0], b=d.points[1] ?? a;
        if (a.time>this.bars.at(-1)!.time) continue;
        const x=ts.timeToCoordinate(this.bars[index(a.time)].time as UTCTimestamp), x2=ts.timeToCoordinate(this.bars[index(b.time)].time as UTCTimestamp);
        const y=api.series.priceToCoordinate(a.price), y2=api.series.priceToCoordinate(b.price);
        if (x===null || x2===null || y===null || y2===null) continue;
        ctx.strokeStyle=d.color; ctx.fillStyle=d.color; ctx.setLineDash([]);
        const left=Math.min(x,x2), top=Math.min(y,y2), width=Math.max(1,Math.abs(x2-x)), height=Math.max(1,Math.abs(y2-y));
        if (d.tool==='Horizontal') { line(0,y,mediaSize.width,y); ctx.fillText(a.price.toFixed(2),8,y-5); }
        else if (d.tool==='Vertical') line(x,0,x,mediaSize.height);
        else if (d.tool==='Text') ctx.fillText(d.text ?? 'Note',x,y);
        else if (d.tool==='Rectangle') { ctx.globalAlpha=.1; ctx.fillRect(left,top,width,height); ctx.globalAlpha=1; ctx.strokeRect(left,top,width,height); }
        else if (d.tool==='Fibonacci') {
          const levels=[0,.236,.382,.5,.618,.786,1];
          for (const level of levels) { const price=a.price+(b.price-a.price)*level, py=api.series.priceToCoordinate(price); if(py===null) continue;
            ctx.globalAlpha=.65; line(left,py,Math.max(x,x2),py); ctx.globalAlpha=1; ctx.fillText(`${level}  ${price.toFixed(2)}`,Math.max(x,x2)+4,py-3);
          }
        } else if (d.tool==='Long position' || d.tool==='Short position') {
          const risk=Math.abs(b.price-a.price), target=a.price+(d.tool==='Long position'?risk:-risk), stop=a.price+(d.tool==='Long position'?-risk:risk);
          const ty=api.series.priceToCoordinate(target), sy=api.series.priceToCoordinate(stop); if(ty===null||sy===null) continue;
          ctx.fillStyle='#26a69a30'; ctx.fillRect(left,Math.min(y,ty),width,Math.abs(ty-y)); ctx.fillStyle='#ef535030'; ctx.fillRect(left,Math.min(y,sy),width,Math.abs(sy-y));
          ctx.fillStyle=d.color; line(left,y,left+width,y); ctx.fillText(`Entry ${a.price.toFixed(2)} · R/R 1:1`,left+4,y-4);
          ctx.fillText(`Target ${target.toFixed(2)}`,left+4,ty-3); ctx.fillText(`Stop ${stop.toFixed(2)}`,left+4,sy-3);
        } else if (d.tool==='Anchored VWAP') {
          let sum=0, volume=0, started=false; ctx.beginPath();
          for(let i=index(a.time);i<this.bars.length;i++){ const bar=this.bars[i]; sum+=(bar.high+bar.low+bar.close)/3*bar.volume; volume+=bar.volume;
            const px=ts.timeToCoordinate(bar.time as UTCTimestamp), py=volume?api.series.priceToCoordinate(sum/volume):null;
            if(px===null||py===null) continue; if(started) ctx.lineTo(px,py); else {ctx.moveTo(px,py);started=true;}
          } ctx.stroke();
        } else {
          const end=d.tool==='Ray' && x2!==x ? mediaSize.width : x2, endY=d.tool==='Ray' && x2!==x ? y+(y2-y)*(end-x)/(x2-x) : y2;
          line(x,y,end,endY);
          if(d.tool==='Measure') ctx.fillText(`${(b.price-a.price).toFixed(2)} (${((b.price/a.price-1)*100).toFixed(2)}%) · ${Math.abs(index(b.time)-index(a.time))} bars`,left+5,top-6);
        }
        ctx.fillStyle=d.color; ctx.beginPath(); ctx.arc(x,y,3,0,Math.PI*2); ctx.fill();
        if(d.points.length>1){ctx.beginPath();ctx.arc(x2,y2,3,0,Math.PI*2);ctx.fill();}
      }
    });
  }
}
