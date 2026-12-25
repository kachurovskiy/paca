/** One observer and a small frame budget for all preview charts in a scrollable view. */
export class ChartViewport {
  private entries=new Map<Element,{start:()=>()=>void;stop?:()=>void}>();
  private pending=new Set<Element>();
  private frame=0;
  private closed=false;
  private observer=new IntersectionObserver(entries=>{
    for(const entry of entries){
      const chart=this.entries.get(entry.target);
      if(!chart)continue;
      if(entry.isIntersecting){if(!chart.stop)this.pending.add(entry.target);}
      else {this.pending.delete(entry.target);chart.stop?.();chart.stop=undefined;}
    }
    this.schedule();
  },{rootMargin:'200px'});
  private schedule(){
    if(this.pending.size&&!this.frame)this.frame=requestAnimationFrame(this.flush);
    else if(!this.pending.size&&this.frame){cancelAnimationFrame(this.frame);this.frame=0;}
  }
  private flush=()=>{
    this.frame=0;
    // Chart construction includes candle/volume uploads. Spread it across frames,
    // even when a cached scan makes hundreds of cards ready simultaneously.
    for(const element of [...this.pending].slice(0,2)){
      this.pending.delete(element);
      const chart=this.entries.get(element);
      if(chart)chart.stop=chart.start();
    }
    this.schedule();
  };
  observe(element:Element,start:()=>()=>void){
    if(this.closed)return()=>{};
    const chart={start,stop:undefined as (()=>void)|undefined};
    this.entries.set(element,chart);this.observer.observe(element);
    return()=>{
      this.observer.unobserve(element);this.pending.delete(element);this.entries.delete(element);
      chart.stop?.();chart.stop=undefined;this.schedule();
    };
  }
  dispose(){
    this.closed=true;this.observer.disconnect();
    if(this.frame)cancelAnimationFrame(this.frame);
    this.frame=0;this.pending.clear();
    for(const chart of this.entries.values()){chart.stop?.();chart.stop=undefined;}
    this.entries.clear();
  }
}
