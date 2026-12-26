import { createChartCanvas } from './chart-canvas';
import { useEffect, useRef } from 'preact/hooks';
import { CandlestickSeries, HistogramSeries, type UTCTimestamp } from 'lightweight-charts';
import { AlertLayer } from '../charting/alert-layer';
import type { Candle } from '../charting/types';
import { defaultViewRange } from '../charting/view-range';
import type { ExplorerTimeframe } from '../explorer/types';
import { useTradingWorkspace } from './trading-workspace';
import { chartPrice } from './hooks';
import type { ChartViewport } from './chart-viewport';

/** Snapshot charts share loaded market data. Only cards near the viewport own a chart/canvas. */
export function ExplorerChart({symbol,bars,timeframe,placeholder,viewport}:{symbol:string;bars?: readonly Candle[];timeframe:ExplorerTimeframe;placeholder:string;viewport:ChartViewport}){
  const host=useRef<HTMLDivElement>(null);
  const alertLayer=useRef<AlertLayer>();
  const {workspace,alertTimelines}=useTradingWorkspace();
  const liveAlerts=useRef({alerts:workspace.alerts,timelines:alertTimelines});
  liveAlerts.current={alerts:workspace.alerts,timelines:alertTimelines};
  useEffect(()=>{
    const container=host.current;
    if(!bars?.length||!container)return;
    return viewport.observe(container,()=>{
      const interval=timeframe==='1Hour'?3600:86400,up='#089981',down='#f23645';
      const {chart}=createChartCanvas(container,()=>interval,()=>false,true);
      const candles=chart.addSeries(CandlestickSeries,{upColor:up,downColor:down,borderVisible:false,wickUpColor:up,wickDownColor:down,
        priceFormat:{type:'price',precision:2,minMove:.01}});
      candles.setData(bars.map(bar=>({...bar,time:bar.time as UTCTimestamp})));
      const volume=chart.addSeries(HistogramSeries,{priceScaleId:'volume',priceFormat:{type:'volume'},lastValueVisible:false,priceLineVisible:false});
      volume.setData(bars.map(bar=>({time:bar.time as UTCTimestamp,value:bar.volume,color:bar.close>=bar.open?'#08998155':'#f2364555'})));
      volume.priceScale().applyOptions({scaleMargins:{top:.82,bottom:0},visible:false});
      const times=bars.map(bar=>bar.time);
      const alerts=new AlertLayer();candles.attachPrimitive(alerts);alertLayer.current=alerts;
      chart.timeScale().setVisibleLogicalRange(defaultViewRange(times,interval));
      alerts.update(liveAlerts.current.alerts,symbol,liveAlerts.current.timelines,times,interval,bars.at(-1)!.time,price=>chartPrice(symbol,price));
      return()=>{alertLayer.current=undefined;chart.remove();};
    });
  },[viewport,bars,timeframe,symbol]);
  useEffect(()=>{
    alertLayer.current?.update(workspace.alerts,symbol,alertTimelines,bars?.map(b=>b.time)??[],timeframe==='1Hour'?3600:86400,
      bars?.at(-1)?.time??0,price=>chartPrice(symbol,price));
  },[workspace.alerts,alertTimelines,bars,timeframe,symbol]);
  return <div class="explorer-mini-chart" ref={host} role="img" aria-label={`${symbol} ${timeframe==='1Hour'?'hourly':'daily'} candlestick and volume chart`}>
    {!bars?.length&&<span class="explorer-chart-placeholder">{placeholder}</span>}
  </div>;
}
