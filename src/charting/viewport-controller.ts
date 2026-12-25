import { isObservation } from '../core/reference';
import type { IChartApi } from 'lightweight-charts';
import type { Timeframe } from '../core/types';
import { INTERVALS } from '../core/intervals';
import type { ChartConfig } from './workspace';
import type { ChartLink } from './chart-link';
import { defaultViewRange, indexAtTime, timeAtIndex } from './view-range';
import { ProjectionView } from './projection-timeline';
import type { Projection } from '../analysis/projection';
import type { PastProjection } from '../analysis/past-projections';

export function captureViewport(chart: IChartApi, times: readonly number[], interval: number) {
  const prior=chart.timeScale().getVisibleLogicalRange();
  const priorTime=prior&&times.length?{from:timeAtIndex(prior.from,times,interval),to:timeAtIndex(prior.to,times,interval)}:null;
  return {prior,priorTime,rightOffset:chart.timeScale().scrollPosition()};
}
interface Frame {
  source:string;active:boolean;observation:boolean;hasBars:boolean;
  real:number[];times:number[];previousTimes:number[];previousSteps:number;futureLength:number;
  projection?:Projection;past?:PastProjection[];projectionStart?:number;snapshot:ReturnType<typeof captureViewport>;
}
/** Owns viewport transitions across history, sessions, projections and synchronized panes. */
export class ChartViewportController {
  readonly projectionView=new ProjectionView();
  private identity='';private focused='';private observation=false;
  constructor(private timeframe:Timeframe,private extended:boolean) {}
  reset() { this.identity=''; }
  resetFocus() { this.focused=''; }
  apply(chart:IChartApi,link:ChartLink,config:Pick<ChartConfig,'id'|'type'|'timeframe'|'extended'|'compare'|'projection'>,frame:Frame) {
    const {source,active,observation,hasBars,real,times,previousTimes,previousSteps,futureLength,projection,past,projectionStart}=frame;
    const {prior,priorTime,rightOffset}=frame.snapshot,interval=INTERVALS.find(t=>t.value===config.timeframe)!.seconds;
    const previousReal=previousTimes.length,sessionChanged=this.extended!==config.extended;
    const timeChanged=real.length!==previousReal||real.some((time,i)=>time!==previousTimes[i]);
    const key=`${source}:${config.type}`;
    const focus = projection?.comparison ? `${key}/${projection.anchor}/${projection.points.length}` : '';
    const overview = interval >= 86400 && config.projection === 'auto' ? past?.[1] ?? past?.[0] : undefined;
    if (projection && focus && this.focused !== focus) {
      const from = indexAtTime(projection.anchor, times, interval);
      const to = indexAtTime(projection.points.at(-1)!.time, times, interval);
      const padding = Math.max(6, (to - from) * .1);
      chart.timeScale().setVisibleLogicalRange({from:from - Math.max(30,padding), to:to + padding});
      this.focused = focus;
      this.identity = key;
    }
    else if (overview && this.focused !== key && !link.views.follows(config.id)) {
      // Fit the two most recent comparisons once. Preserve a wider view and later user pans.
      const start = indexAtTime(overview.anchor, times, interval);
      const from = Math.min(start - 6, defaultViewRange(real,interval).from, prior?.from ?? start);
      chart.timeScale().setVisibleLogicalRange({from, to:times.length + 4});
      this.focused = this.identity = key;
    }
    else if(hasBars&&this.identity!==key){
      // A timeframe change starts at its default zoom instead of inheriting the
      // previous interval's linked window. Only the active pane sets that window.
      const hasObservations = observation || isObservation(config.compare);
      const reset = active && (hasObservations || this.observation ||
        this.timeframe !== config.timeframe);
      this.observation = hasObservations;
      if(reset)link.views.lead(config.id);
      if(reset||!link.views.align(config.id))chart.timeScale().setVisibleLogicalRange(this.projectionView.range(real.length,futureLength,interval,defaultViewRange(real,interval)));
      this.identity=key;
    }
    else if(projectionStart===undefined && (previousSteps!==futureLength || sessionChanged) && real.length && (futureLength || rightOffset>=0)){
      const previous=prior && rightOffset>=0 && prior.from<previousReal-1
        ? this.projectionView.observed(prior,previousReal,previousSteps) : undefined;
      // Removing extended-hours candles changes the number of bars in the same calendar window.
      const restored=previous && sessionChanged ? {
        from:indexAtTime(timeAtIndex(previous.from,previousTimes,interval),real,interval),
        to:indexAtTime(timeAtIndex(previous.to,previousTimes,interval),real,interval),
      } : previous;
      chart.timeScale().setVisibleLogicalRange(this.projectionView.range(real.length,futureLength,interval,
        restored??defaultViewRange(real,interval),restored&&!sessionChanged?previousReal:real.length));
    }
    else if(link.views.follows(config.id)&&link.views.align(config.id)){/* Keep the shared time window as this pane refreshes. */}
    else if(rightOffset>=0){
      // Preserve custom live-edge spacing. Avoid interrupting gestures or an explicit Latest animation when it is unchanged.
      if(chart.timeScale().scrollPosition()!==rightOffset)chart.timeScale().scrollToPosition(rightOffset,false);
    }else if(timeChanged && prior && priorTime && times.length){
      // Unchanged timestamps need no restoration; it could overwrite a pending zoom reset.
      const to=indexAtTime(priorTime.to,times,interval);
      // Left of the oldest candle, extrapolated times ignore session gaps.
      // Anchor the known right edge and keep the zoom when that gap fills in.
      const from=prior.from<0 ? to-(prior.to-prior.from) : indexAtTime(priorTime.from,times,interval);
      chart.timeScale().setVisibleLogicalRange({from,to});
    }
    if(hasBars){this.timeframe=config.timeframe;this.extended=config.extended;}
  }
}
