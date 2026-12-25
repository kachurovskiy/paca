import { CandlestickSeries, BarSeries, LineSeries, AreaSeries, BaselineSeries, HistogramSeries, LineStyle, LineType,
  type IChartApi, type ISeriesApi, type SeriesType, type UTCTimestamp, type IPriceLine } from 'lightweight-charts';
import { INDICATORS, UP as up, DOWN as down, heikinAshi, plotColor } from './indicators';
import type { Candle, IndicatorInstance } from './types';
import type { ChartType } from './workspace';
import { exchangeCalendarBars } from './data';
import { BandFill, DrawingLayer } from './primitives';
import { ProjectionLayer } from './projection-layer';
import { AlertLayer } from './alert-layer';
import { ImpliedMoveLayer } from './implied-move-layer';
import { SetupLayer } from './setup-plot';
import { SeriesData } from './series-data';
const timestamp=(time:number)=>time as UTCTimestamp;
export type ChartRuntime = { chart: IChartApi; main: ISeriesApi<SeriesType>; data: SeriesData; baseline?: number; indicators: ISeriesApi<SeriesType>[]; studyKey?: string; studies: Map<string,{series:ISeriesApi<SeriesType>[];fills:BandFill[]}>; lines: IPriceLine[]; layer: DrawingLayer; alertLayer: AlertLayer; setupLayer: SetupLayer; impliedLayer: ImpliedMoveLayer; projectionLayer: ProjectionLayer; calendar?: ISeriesApi<'Line'>; slots?: number[]; compare?: ISeriesApi<'Line'>; compareSymbol?: string };

export function createChartRuntime(chart: IChartApi, type: ChartType, blue: string, bars: readonly Candle[]): ChartRuntime {
  let main: ISeriesApi<SeriesType>;
  const common={priceLineVisible:true,lastValueVisible:true};
  if(['Candles','Hollow candles','Heikin Ashi'].includes(type))main=chart.addSeries(CandlestickSeries,{...common,upColor:type==='Hollow candles'?'transparent':up,downColor:down,borderUpColor:up,borderDownColor:down,wickUpColor:up,wickDownColor:down});
  else if(type==='Bars')main=chart.addSeries(BarSeries,{...common,upColor:up,downColor:down});
  else if(type==='Area')main=chart.addSeries(AreaSeries,{...common,lineColor:blue,topColor:'#578fff50',bottomColor:'#578fff02',lineWidth:2});
  else if(type==='Baseline')main=chart.addSeries(BaselineSeries,{...common,baseValue:{type:'price',price:bars[0]?.close??0},topLineColor:up,bottomLineColor:down});
  else if(type==='Columns')main=chart.addSeries(HistogramSeries,{...common,color:blue});
  else main=chart.addSeries(LineSeries,{...common,color:blue,lineWidth:2,lineType:type==='Step line'?LineType.WithSteps:LineType.Simple,pointMarkersVisible:type==='Line with markers'});
  const projectionLayer=new ProjectionLayer();main.attachPrimitive(projectionLayer);
  const impliedLayer=new ImpliedMoveLayer();main.attachPrimitive(impliedLayer);
  const setupLayer=new SetupLayer();main.attachPrimitive(setupLayer);
  const layer=new DrawingLayer([],[]);main.attachPrimitive(layer);
  const alertLayer=new AlertLayer();main.attachPrimitive(alertLayer);
  return {chart,main,layer,alertLayer,setupLayer,impliedLayer,projectionLayer,data:new SeriesData(),indicators:[],studies:new Map(),lines:[]};
}

/** Preserve indicator series and pane sizes as quotes arrive; rebuild only when studies change. */
export function renderChartSeries(r: ChartRuntime, bars: readonly Candle[], type: ChartType, studies: IndicatorInstance[], hideStudies: boolean, cryptoPair: boolean, interval: number) {
  const values=type==='Heikin Ashi'?heikinAshi(bars):bars;
  const ohlc=['Candles','Hollow candles','Heikin Ashi','Bars'].includes(type);
  r.data.write(r.main,values.map(b=>ohlc?{time:timestamp(b.time),open:b.open,high:b.high,low:b.low,close:b.close}:{time:timestamp(b.time),value:b.close,color:b.close>=b.open?up:down}));
  if(type==='Baseline'&&values.length&&r.baseline!==values[0].close){r.baseline=values[0].close;r.main.applyOptions({baseValue:{type:'price',price:r.baseline}});}
  const studyKey=JSON.stringify(hideStudies?[]:studies),rebuild=r.studyKey!==studyKey;
  if(rebuild){for(const s of r.indicators)r.chart.removeSeries(s);r.indicators=[];r.studies.clear();r.studyKey=studyKey;}
  // Keep series and pane sizes stable between quote updates.
  const barTimes=bars.map(b=>b.time);
  let pane=1, calendarBars:Candle[]|undefined;
  for(const [index,instance] of studies.entries()){
    if(hideStudies||instance.hidden)continue;
    const def=INDICATORS[instance.type];if(!def)continue;
    const calculationBars=!cryptoPair&&['vwap','vwapbands','pivots'].includes(instance.type)?(calendarBars??=exchangeCalendarBars(bars)):bars;
    const output=def.calc(calculationBars,instance.params,{tfSec:interval});
    const paneIndex=def.overlay||def.scale==='volume'?0:pane++;
    let first:ISeriesApi<SeriesType>|undefined;
    const study=r.studies.get(instance.id)??{series:[],fills:[]};r.studies.set(instance.id,study);
    for(const [plotIndex,plot] of def.plots.entries()){
      const opts={color:plotColor(plot,instance,index),title:'',priceLineVisible:false,lastValueVisible:false,
        priceScaleId:def.scale==='volume'?`volume-${instance.id}`:'right',priceFormat:{type:def.format==='volume'?'volume' as const:'price' as const,precision:def.precision??2,minMove:10**-(def.precision??2)}};
      const s:ISeriesApi<SeriesType>=study.series[plotIndex]??(plot.type==='histogram'?r.chart.addSeries(HistogramSeries,opts,paneIndex):r.chart.addSeries(LineSeries,{...opts,
        lineWidth:(plot.width===1?1:2),lineType:plot.type==='step'?LineType.WithSteps:LineType.Simple,lineVisible:plot.type!=='dots',pointMarkersVisible:plot.type==='dots',pointMarkersRadius:2},paneIndex));
      r.data.write(s,bars.map((b,i)=>Number.isFinite(output[plot.key]?.[i])?{time:timestamp(b.time),value:output[plot.key][i],...(plot.colorFn?{color:instance.colors?.[plot.key]??plot.colorFn(i,output,bars)}:{})}:{time:timestamp(b.time)}));
      if(rebuild){if(def.scale==='volume')s.priceScale().applyOptions({scaleMargins:{top:.83,bottom:0}});r.indicators.push(s);study.series.push(s);}first??=s;
    }
    if(first){
      if(rebuild)for(const level of def.levels??[])first.createPriceLine({price:level,color:'#71809688',lineStyle:LineStyle.Dashed,lineWidth:1,axisLabelVisible:false});
      for(const [fillIndex,fill] of (def.fills??[]).entries()){const array=(key:string)=>fill.consts?.[key]!==undefined?bars.map(()=>fill.consts![key]):output[key];
        const arrays={a:array(fill.from),b:array(fill.to),times:barTimes};
        if(rebuild){const primitive=new BandFill(arrays,fill);first.attachPrimitive(primitive);study.fills.push(primitive);}else study.fills[fillIndex].update(arrays);}
    }
  }
  if(rebuild){for(let i=r.chart.panes().length-1;i>=pane;i--)if(r.chart.panes()[i].getSeries().length===0)r.chart.removePane(i);
    r.chart.panes().forEach((p,i)=>p.setStretchFactor(i===0?4:1));}
}
