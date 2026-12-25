import { ViewRangeLink } from './view-range';

type CrosshairListener = (source: string, time: number | null) => void;
export class ChartLink {
  readonly views=new ViewRangeLink();
  private listeners=new Set<CrosshairListener>(); private publishing=false;
  subscribe(listener: CrosshairListener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  move(source: string, time: number | null) { if(this.publishing) return; this.publishing=true; try { this.listeners.forEach(l=>l(source,time)); } finally {this.publishing=false;} }
}
