import { useEffect, useRef, useState } from 'preact/hooks';
import { CandlestickSeries, ColorType, createChart, HistogramSeries, TickMarkType, type Time, type UTCTimestamp } from 'lightweight-charts';
import { autoTrendlineStyle, type AutoTrendline } from '../charting/auto-trendlines';
import { DrawingLayer } from '../charting/primitives';
import { AlertLayer } from '../charting/alert-layer';
import type { Candle } from '../charting/types';
import { defaultViewRange } from '../charting/view-range';
import type { ExplorerTimeframe } from '../explorer/types';
import { chartLabels } from './future-date';
import { useTradingWorkspace } from './trading-workspace';
import { chartPrice } from './hooks';

/** Snapshot charts share scan data. Only cards near the viewport own a chart/canvas. */
export function ExplorerChart({symbol,bars,timeframe,line,placeholder}:{symbol:string;bars?:Candle[];timeframe:ExplorerTimeframe;line?:AutoTrendline;placeholder:string}){
  const host=useRef<HTMLDivElement>(null),[visible,setVisible]=useState(false);
  const alertLayer=useRef<AlertLayer>();
  const {workspace,alertTimelines}=useTradingWorkspace();
  useEffect(()=>{
    const observer=new IntersectionObserver(([entry])=>setVisible(entry.isIntersecting),{rootMargin:'200px'});
    observer.observe(host.current!);
    return()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    if(!visible||!bars?.length||!host.current)return;
    const style=getComputedStyle(host.current),color=(name:string)=>style.getPropertyValue(name).trim();
    const interval=timeframe==='1Hour'?3600:86400,labels=chartLabels(false,interval<86400),up='#089981',down='#f23645';
    const chart=createChart(host.current,{autoSize:true,
      layout:{background:{type:ColorType.Solid,color:color('--surface')},textColor:color('--secondary'),fontFamily:'DM Sans Variable, system-ui',fontSize:10},
      grid:{vertLines:{color:color('--grid')},horzLines:{color:color('--grid')}},
      rightPriceScale:{borderColor:color('--line'),scaleMargins:{top:.08,bottom:.23}},
      timeScale:{borderColor:color('--line'),timeVisible:interval<86400,secondsVisible:false,minBarSpacing:.01,enableConflation:true,lockVisibleTimeRangeOnResize:true,
        tickMarkFormatter:(time:Time,type:TickMarkType)=>(type===TickMarkType.Year?labels.yearLabel:type===TickMarkType.Month?labels.monthLabel
          :type===TickMarkType.DayOfMonth||interval===86400?labels.dateLabel:labels.timeLabel).format(Number(time)*1000)},
      localization:{locale:'en-US',timeFormatter:(time:Time)=>(interval<86400?labels.crosshairTime:labels.crosshairDate).format(Number(time)*1000)},
      // Scrolling over a card must still scroll the grid, including on touch screens.
      handleScroll:{mouseWheel:false,pressedMouseMove:true,horzTouchDrag:true,vertTouchDrag:false},
      handleScale:{mouseWheel:false,pinch:true,axisPressedMouseMove:true},
    });
    const candles=chart.addSeries(CandlestickSeries,{upColor:up,downColor:down,borderVisible:false,wickUpColor:up,wickDownColor:down,
      priceFormat:{type:'price',precision:2,minMove:.01}});
    candles.setData(bars.map(bar=>({...bar,time:bar.time as UTCTimestamp})));
    const volume=chart.addSeries(HistogramSeries,{priceScaleId:'volume',priceFormat:{type:'volume'},lastValueVisible:false,priceLineVisible:false});
    volume.setData(bars.map(bar=>({time:bar.time as UTCTimestamp,value:bar.volume,color:bar.close>=bar.open?'#08998155':'#f2364555'})));
    volume.priceScale().applyOptions({scaleMargins:{top:.82,bottom:0},visible:false});
    const times=bars.map(bar=>bar.time);
    const alerts=new AlertLayer();candles.attachPrimitive(alerts);alertLayer.current=alerts;
    if(line){
      const layer=new DrawingLayer([],[]);candles.attachPrimitive(layer);
      layer.update([{id:'explorer',symbol,tool:'Ray',points:line.points.map(p=>({...p,interval})),color:autoTrendlineStyle[line.kind].color,
        autoTrendline:line.kind,session:'regular',scale:'linear'}],bars,times,interval);
    }
    chart.timeScale().setVisibleLogicalRange(defaultViewRange(times,interval));
    return()=>{alertLayer.current=undefined;chart.remove();};
  },[visible,bars,timeframe,line,symbol]);
  useEffect(()=>{
    alertLayer.current?.update(workspace.alerts,symbol,alertTimelines,bars?.map(b=>b.time)??[],timeframe==='1Hour'?3600:86400,
      bars?.at(-1)?.time??0,price=>chartPrice(symbol,price));
  },[workspace.alerts,alertTimelines,visible,bars,timeframe,line,symbol]);
  return <div class="explorer-mini-chart" ref={host} role="img" aria-label={`${symbol} ${timeframe==='1Hour'?'hourly':'daily'} candlestick and volume chart`}>
    {!bars?.length&&<span class="explorer-chart-placeholder">{placeholder}</span>}
  </div>;
}
