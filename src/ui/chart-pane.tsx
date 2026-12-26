import { useChartReplay } from './chart-replay';
import { createChartRuntime, renderChartSeries, type ChartRuntime } from '../charting/chart-renderer';
import { createChartCanvas } from './chart-canvas';
import type { ChartLink } from '../charting/chart-link';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { LineSeries, CrosshairMode, PriceScaleMode, LineStyle, type UTCTimestamp } from 'lightweight-charts';
import type { ChartServices } from '../app/chart-services';
import { isWorkingOrder } from '../core/orders';
import { isObservation, isIndex, reference } from '../core/reference';
import { chartOnly, chartPrecision, isCryptoPair } from '../core/chart-symbol';
import { matchPeriods } from '../charting/data';
import { attachHistoryScroll, useChartHistory } from './chart-history';
import { INDICATORS, UP as up, DOWN as down, indicatorLabel } from '../charting/indicators';
import type { Candle, IndicatorInstance } from '../charting/types';
import { drawingColor } from '../charting/drawing-colors';
import { drawingInSession } from '../charting/drawing-time';
import { drawingInScale } from '../charting/drawing-scale';
import { canAlertOnDrawing, logarithmicOffset, snapshotTrendline } from '../charting/trendline-alerts';
import { ImpliedMoveLegend, useImpliedMoves } from './implied-moves';
import { ChartViewportController, captureViewport } from '../charting/viewport-controller';
import { projectedPrice, ProjectionLegend, useProjection } from './chart-projection';
import { matchReturn } from '../charting/setup-plot';
import type { TradeSetup } from './trade-setup';
import { INTERVALS, type ChartConfig, type Drawing, type DrawingTool, type TrendlineCondition } from '../charting/workspace';
import { candleAt, candleIndex, defaultViewRange, indexAtTime, timeAtIndex } from '../charting/view-range';
import { autoTrendlines, autoTrendlineStart, autoTrendlineStyle, AUTO_TRENDLINE_BARS, AUTO_TRENDLINE_MIN_BARS } from '../charting/auto-trendlines';
import { useTradingWorkspace } from './trading-workspace';
import { Pnl } from './controls';
import { chartPrice, number, useFeature } from './hooks';
import { positionLevels } from '../charting/position-drawing';
import { positionTool } from '../charting/tools';
import { PositionEditor } from './position-editor';
import { DrawingSession } from './drawing-session';
import { DrawingScale } from './drawing-scale';
import { attachDrawingInput } from './drawing-input';
import { attachFutureDate, chartLabels } from './future-date';
import { localTimeZone } from './time-zone';
import { chartMenu, priceModes } from './chart-menu';
import { PopupMenu, type MenuSpec } from './popup-menu';
import { Icon } from './icons';

function editorAbove(drawing: Drawing, runtime?: ChartRuntime) {
  if (!runtime) return false;
  const {target, stop} = positionLevels(drawing.tool, drawing.points);
  const {height} = runtime.chart.paneSize(0);
  const a = runtime.main.priceToCoordinate(target), b = runtime.main.priceToCoordinate(stop);
  return a !== null && b !== null && Math.max(a, b) > height - 145 && a + b > height;
}
const timestamp=(time:number)=>time as UTCTimestamp;


export function ChartPane({ services, config, active, maximized, tool, magnet, link, syncCrosshair, publishBars, setup, change, activate, maximize, indicators, orders, replayChanged, alert, trendlineAlert, notice, done, hidden=false, locked=false, hideStudies=false, hideOrders=false }: {
  publishBars: (bars: readonly Candle[] | null) => void;
  setup?: Pick<TradeSetup, 'plot' | 'bars' | 'matches' | 'navigate'>;
  done: () => void; hidden?: boolean; locked?: boolean; hideStudies?: boolean; hideOrders?: boolean;
  alert: (price:number) => void; notice: (message:string) => void;
  trendlineAlert: (line: TrendlineCondition) => void;
  services: ChartServices; config: ChartConfig; active: boolean; maximized: boolean; tool: DrawingTool; magnet: boolean; link: ChartLink; syncCrosshair: boolean;
  change: (patch: Partial<ChartConfig>) => void; activate: () => void; maximize: () => void; indicators: () => void; orders: () => void; replayChanged: (replaying: boolean) => void;
}) {
  const market=useFeature(services.market), portfolio=useFeature(services.portfolio);
  const {workspace,setWorkspace,openPortfolio,alertTimelines}=useTradingWorkspace();
  const holding=portfolio.positions.find(p=>p.symbol===config.symbol);
  const host=useRef<HTMLDivElement>(null), runtime=useRef<ChartRuntime>(), current=useRef({config,tool,magnet,change,active,syncCrosshair,activate,done,hidden,locked});
  current.current={config,tool,magnet,change,active,syncCrosshair,activate,done,hidden,locked};
  const dataRef=useRef<readonly Candle[]>([]),input=useRef<ReturnType<typeof attachDrawingInput>>();
  const times=useRef<number[]>([]), observed=useRef<number[]>([]);
  const viewport=useMemo(()=>new ChartViewportController(config.timeframe,config.extended),[config.id,config.type]);
  const projectionView=viewport.projectionView;
  const [hoverTime,setHoverTime]=useState<number>();
  const compared = useChartHistory(services.market, config.compare, config.timeframe);
  const primary = useChartHistory(services.market, config.symbol, config.timeframe, compared.loadOlder);
  const {history, loading, loadingOlder, moreHistory, loadOlder, source} = primary;
  const comparison = compared.history;
  const cryptoPair=isCryptoPair(config.symbol);
  const ref=reference(config.symbol), observation=isObservation(config.symbol);
  const needsCalendar=!cryptoPair&&!ref&&!config.extended&&INTERVALS.find(t=>t.value===config.timeframe)!.seconds<86400;
  const ready=primary.ready&&(!needsCalendar||!!primary.calendar&&!primary.calendarError);
  const error = primary.error || (needsCalendar&&primary.calendarError&&`Session calendar unavailable. ${primary.calendarError}`)
    || (compared.error && `Compare ${config.compare}: ${compared.error}`);
  const studies=useMemo(()=>ref?config.indicators.filter(i=>!['volume','vwap','vwapbands'].includes(i.type)):config.indicators,[ref,config.indicators]);
  const calendarRef=useRef(primary.calendar); calendarRef.current=primary.calendar;
  const visibleHistory=useMemo(()=>needsCalendar?history.filter(b=>primary.calendar?.regularCandle(b)??false):history,[history,primary.calendar,needsCalendar]);
  const [hover,setHover]=useState<Candle>(), [now,setNow]=useState(Date.now());
  const {replay,setReplay,playing,setPlaying,speed,setSpeed,toggleReplay}=useChartReplay(source,visibleHistory.length,replayChanged);
  const [menu,setMenu]=useState<MenuSpec>();
  useLayoutEffect(()=>setMenu(undefined),[config.symbol,config.type,config.timeframe,config.extended,config.scale]);
  const [selected,setSelected]=useState<string>(), [note,setNote]=useState(''), [anchor,setAnchor]=useState<Drawing>();
  useEffect(()=>{ const timer=setInterval(()=>setNow(Date.now()),1000); return()=>clearInterval(timer); },[]);
  useLayoutEffect(()=>{ setSelected(undefined); setHover(undefined); setHoverTime(undefined); },[source]);
  useLayoutEffect(()=>{
    input.current?.cancel();setSelected(undefined);setAnchor(undefined);
  },[config.symbol,config.type,config.timeframe,config.extended,config.scale,locked,hidden]);
  useLayoutEffect(()=>{
    input.current?.cancel();setAnchor(undefined);
    if(tool!=='Cursor')setSelected(undefined);
  },[tool]);
  useLayoutEffect(()=>{if(!active){input.current?.cancel();setSelected(undefined);setAnchor(undefined);}},[active]);
  const replayLength=visibleHistory.length;
  const bars=useMemo(()=>replay===null?visibleHistory:visibleHistory.slice(0,replay),[visibleHistory,replay]);
  const drawingBars=useMemo(()=>replay===null?history:history.filter(b=>b.time<=(bars.at(-1)?.time??-Infinity)),[history,bars,replay]);
  const implied = useImpliedMoves(services, config, ready && bars.length > 0, replay !== null);
  const [projectionStart, setProjectionStart] = useState<number>();
  const [picking, setPicking] = useState(false);
  const canProject = ready && replay === null && bars.length > 1;
  useLayoutEffect(() => {
    setProjectionStart(undefined);
    setPicking(false);
  }, [source, config.extended]);
  useLayoutEffect(() => {
    if (!config.projection) { setProjectionStart(undefined); viewport.resetFocus(); }
    if (!active || !config.projection || !canProject) setPicking(false);
  }, [active, !!config.projection, canProject]);
  // Escape must work as soon as the candle picker appears, even before the next paint.
  useLayoutEffect(() => {
    if (!picking) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); setPicking(false); }
    };
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [picking]);
  const projectFrom = (time: number) => {
    if (!candleAt(bars, time) || time >= bars.at(-1)!.time) {
      notice('Select a candle before the latest bar.');
      return;
    }
    input.current?.cancel();
    link.views.lead(config.id);
    viewport.resetFocus();
    setPicking(false);
    setProjectionStart(time);
    if (!config.projection) change({projection:'1M'});
  };
  const projected = useProjection(services.market, config, bars, ready, replay !== null, projectionStart);
  const {projection, slots:future} = projected;
  const preferences = config.projectionPreferences?.[config.symbol] ?? {};
  const past = useMemo(() => preferences.showPast ? projected.past?.filter(path => path.onChart) : undefined,
    [preferences.showPast, projected.past]);
  dataRef.current=bars;
  // Only the active pane supplies analysis. Never label the previous load's
  // candles with a new symbol, timeframe or feed while its request is pending.
  useLayoutEffect(() => {
    if (active) publishBars(ready && replay === null ? bars : null);
  }, [active, bars, ready, replay, publishBars]);
  useEffect(()=>{
    if(!host.current)return;
    const continuous=()=>isCryptoPair(current.current.config.symbol)||isObservation(current.current.config.symbol);
    const currentInterval=()=>INTERVALS.find(t=>t.value===current.current.config.timeframe)!.seconds;
    const {chart,accent:blue}=createChartCanvas(host.current,currentInterval,continuous);
    const r=createChartRuntime(chart,config.type,blue,bars);
    const {main,layer,projectionLayer}=r; runtime.current=r;
    viewport.reset();
    observed.current=times.current=[];
    const detachView=link.views.attach(config.id,{
      read:()=>{const range=chart.timeScale().getVisibleLogicalRange();if(!range||!times.current.length)return null;
        const interval=currentInterval();
        // Sync the observed window only. A daily projection on a minute chart
        // must not introduce months of empty minutes on the other panes.
        const real=observed.current, extra=times.current.length-real.length;
        const {from,to}=projectionView.observed(range,real.length,extra);
        return {from:timeAtIndex(from,real,interval),to:timeAtIndex(to,real,interval)};},
      apply:range=>{if(!times.current.length)return;const interval=currentInterval();
        const real=observed.current, to=indexAtTime(range.to,real,interval);
        chart.timeScale().setVisibleLogicalRange({from:indexAtTime(range.from,real,interval),to:to+(to>=real.length-1?times.current.length-real.length:0)});}
    });
    const rangeChanged=()=>link.views.changed(config.id);
    chart.timeScale().subscribeVisibleLogicalRangeChange(rangeChanged);
    const futureDate=attachFutureDate(host.current,chart,()=>times.current,()=>dataRef.current.at(-1)?.time,currentInterval,continuous);
    chart.subscribeCrosshairMove(param=>{
      futureDate.update(param.logical);
      setHoverTime(projectionLayer.value && typeof param.time==='number' ? param.time : undefined);
      const b=typeof param.time==='number'?candleAt(dataRef.current,param.time):undefined;setHover(b);
      if(current.current.syncCrosshair && param.sourceEvent)link.move(config.id,typeof param.time==='number'?param.time:null);
    });
    const unwatch=link.subscribe((id,time)=>{if(id===config.id||!current.current.syncCrosshair)return;if(time===null){chart.clearCrosshairPosition();return;}
      const b=candleAt(dataRef.current,time);if(b)chart.setCrosshairPosition(b.close,timestamp(b.time),main);else chart.clearCrosshairPosition();
    });
    const handle=attachDrawingInput({
      element:host.current,chart,main,layer,state:()=>current.current,bars:()=>dataRef.current,times:()=>times.current,
      interval:currentInterval,calendar:()=>calendarRef.current,
      lead:()=>link.views.lead(config.id),select:setSelected,annotate:d=>{setAnchor(d);setNote('');}
    });
    input.current=handle;
    return()=>{
      handle.detach();futureDate.detach();input.current=undefined;unwatch();detachView();
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(rangeChanged);
      chart.remove();runtime.current=undefined;
    };
  },[services,config.id,config.type]);
  const oldest = ready && moreHistory && !loadingOlder && replay === null ? bars[0]?.time : undefined;
  useEffect(()=>{
    if(oldest === undefined || !host.current || !runtime.current)return;
    return attachHistoryScroll(host.current,runtime.current.chart,timestamp(oldest),loadOlder);
  },[services,config.id,config.type,source,config.extended,oldest,loadOlder]);
  useEffect(()=>{
    runtime.current?.chart.applyOptions({crosshair:{mode:tool==='Arrow cursor'||tool==='Dot'?CrosshairMode.Hidden:CrosshairMode.Normal}});
  },[tool,config.type]);
  useEffect(()=>{
    // A manually positioned price range belongs to its instrument, timeframe and scale.
    runtime.current?.chart.priceScale('right').applyOptions({mode:priceModes[config.scale],autoScale:true});
  },[config.symbol,config.timeframe,config.scale,config.type]);
  useEffect(()=>{
    runtime.current?.chart.priceScale('right').applyOptions({invertScale:!!config.inverted});
  },[config.inverted,config.type]);
  const precision=chartPrecision(config.symbol,bars.at(-1)?.close??0);
  useEffect(()=>{
    runtime.current?.main.applyOptions({priceFormat:{type:'price',precision,base:10**precision,minMove:10**-precision}});
  },[services,config.id,config.type,precision]);
  useEffect(()=>{
    const r=runtime.current;if(!r)return;
    const interval=INTERVALS.find(t=>t.value===config.timeframe)!.seconds;
    const snapshot=captureViewport(r.chart,times.current,interval);
    link.views.silence(config.id,()=>{
      renderChartSeries(r,bars,config.type,studies,hideStudies,cryptoPair,interval);
      const barTimes=bars.map(b=>b.time);
      if(r.compare && (!config.compare||config.compare!==r.compareSymbol)){r.chart.removeSeries(r.compare);r.compare=undefined;r.chart.applyOptions({leftPriceScale:{visible:false}});}
      let comparisonBars:Candle[]=[];
      if(config.compare && comparison.length){if(!r.compare){r.compare=r.chart.addSeries(LineSeries,{color:'#d65a00',lineWidth:2,title:config.compare,priceScaleId:'left',priceLineVisible:false});r.chart.applyOptions({leftPriceScale:{mode:PriceScaleMode.Percentage,visible:true}});}r.compareSymbol=config.compare;
        comparisonBars=observation||isObservation(config.compare)?matchPeriods(bars,comparison,config.timeframe):comparison.filter(b=>(isCryptoPair(config.compare)||isIndex(config.compare)||config.extended||interval>=86400||compared.calendar?.regularCandle(b))&&(!bars.length||b.time<=bars.at(-1)!.time));
        r.data.write(r.compare,comparisonBars.map(b=>({time:timestamp(b.time),value:b.close})));
      }else if(r.compare)r.data.write(r.compare,[]);
      const previousTimes=observed.current, previousReal=previousTimes.length, previousSteps=times.current.length-previousReal;
      const real=comparisonBars.length?[...new Set([...barTimes,...comparisonBars.map(b=>b.time)])].sort((a,b)=>a-b):barTimes;
      const timeChanged=real.length!==previousReal||real.some((time,i)=>time!==previousTimes[i]);
      // Historical steps share real timestamps. Only add whitespace beyond the observed window.
      if(!future.length)times.current=real;
      else if(r.slots!==future || timeChanged){
        times.current=real.concat(future);
      }
      observed.current=real;
      if(r.slots!==future){
        if(future.length&&!r.calendar)r.calendar=r.chart.addSeries(LineSeries,{priceLineVisible:false,lastValueVisible:false,crosshairMarkerVisible:false});
        r.calendar?.setData(future.map(time=>({time:timestamp(time)})));
        r.slots=future;
      }
      r.projectionLayer.update(projection, past);
      viewport.apply(r.chart,link,config,{source,active,observation,hasBars:!!bars.length,real,times:times.current,previousTimes,
        previousSteps,futureLength:future.length,projection,past,projectionStart,snapshot});
    });
    // Data can advance the time window while range notifications are muted (including rolling history).
    link.views.changed(config.id);
  },[compared.calendar,source,bars,projection,past,future,projectionStart,config.projection,config.type,config.indicators,hideStudies,comparison,config.compare]);
  const visibleDrawings=useMemo(()=>hidden?[]:config.drawings.filter(d=>d.symbol===config.symbol&&!d.hidden&&drawingInScale(d,config.scale)
    &&drawingInSession(d,drawingBars,INTERVALS.find(t=>t.value===config.timeframe)!.seconds,config.extended,primary.calendar)),
    [primary.calendar,hidden,config.drawings,config.symbol,config.timeframe,config.extended,config.scale,drawingBars]);
  useEffect(() => {
    runtime.current?.impliedLayer.update(implied.moves, bars.at(-1)?.time, price => chartPrice(config.symbol, price));
  }, [implied.moves, bars.at(-1)?.time, config.type, config.symbol, services, config.id]);
  useEffect(()=>{
    const interval=INTERVALS.find(t=>t.value===config.timeframe)!.seconds;
    runtime.current?.layer.update(visibleDrawings,bars,times.current,interval,drawingBars,primary.calendar);
  },[primary.calendar,visibleDrawings,config.timeframe,config.type,bars,drawingBars,projection,future,comparison,config.compare]);
  useEffect(()=>{
    runtime.current?.alertLayer.update(replay===null?workspace.alerts:[],config.symbol,alertTimelines,times.current,
      INTERVALS.find(t=>t.value===config.timeframe)!.seconds,bars.at(-1)?.time??0,price=>chartPrice(config.symbol,price));
  },[workspace.alerts,alertTimelines,replay,config.symbol,config.timeframe,config.type,bars,projection,future,comparison,config.compare,services,config.id]);
  useEffect(()=>{
    const r=runtime.current;if(!r)return;for(const l of r.lines)r.main.removePriceLine(l);r.lines=[];
    if(replay!==null||hideOrders||ref)return;
    const position=portfolio.positions.find(p=>p.symbol===config.symbol);
    if(position)r.lines.push(r.main.createPriceLine({price:position.avgEntryPrice,color:position.side==='long'?up:down,lineStyle:LineStyle.Dashed,lineWidth:1,axisLabelVisible:true,title:`${position.side.toUpperCase()} ${Math.abs(position.qty)}`}));
    for(const order of portfolio.orders.filter(o=>o.symbol===config.symbol&&isWorkingOrder(o.status))){const price=order.limitPrice??order.stopPrice;if(price)r.lines.push(r.main.createPriceLine({price,color:'#ac5800',lineStyle:LineStyle.Dotted,lineWidth:1,axisLabelVisible:true,title:`${order.side.toUpperCase()} ${order.qty??''}`}));}
  },[portfolio.positions,portfolio.orders,replay,hideOrders,config.symbol,config.type]);
  // Match the exact candle set that the panel analyzed. Pane activation and
  // timeframe changes can otherwise briefly show the previous chart's levels.
  const analyzed = active && ready && replay === null && setup?.bars === bars;
  const plot = analyzed ? setup.plot : null;
  const matches = analyzed ? setup.matches : undefined;
  useEffect(() => { runtime.current?.setupLayer.update(plot, matches); }, [plot, matches, config.type, services, config.id]);

  // A visit is a one-off user action. A new tick or a change in ranking
  // should never move the chart while someone is inspecting the candles.
  const latest = () => {
    const scale=runtime.current?.chart.timeScale();
    const extra=times.current.length-observed.current.length;
    if (extra) scale?.setVisibleLogicalRange(projectionView.range(observed.current.length,extra,seconds,defaultViewRange(observed.current,seconds)));
    else scale?.scrollToRealTime();
  };
  const navigation = setup?.navigate;
  useLayoutEffect(() => {
    if (!navigation) return;
    const visit = (time: number | null) => {
      const r = runtime.current;
      if (!r) return;
      const scale = r.chart.timeScale();
      link.views.lead(config.id);
      if (time === null) latest();
      else {
        const index = scale.timeToIndex(timestamp(time));
        if (index == null) return;
        scale.setVisibleLogicalRange({from: index - 21, to: index + 16});
        r.main.priceScale().applyOptions({autoScale: true});
      }
      host.current?.scrollIntoView({block: 'nearest'});
    };
    navigation.current = visit;
    return () => { if (navigation.current === visit) navigation.current = undefined; };
  }, [navigation, config.id, config.timeframe, projectionView, link]);
  const selectedDrawing=selected&&visibleDrawings.find(d=>d.id===selected);
  useLayoutEffect(()=>{if(selected&&!selectedDrawing)setSelected(undefined);},[selected,selectedDrawing]);
  const editDrawing=(next:Drawing)=>change({drawings:config.drawings.map(d=>d.id===next.id?next:d)});
  const addTrendlineAlert=(drawing:Drawing)=>{
    const r=runtime.current;if(!r||!canAlertOnDrawing(drawing))return;
    const displayed=r.layer.displayed(drawing);
    if(!canAlertOnDrawing(displayed)){notice('The line needs two different candle anchors for an alert.');return;}
    const offset=config.scale==='log'?logarithmicOffset(displayed.points[0].price,p=>r.main.priceToCoordinate(p),y=>r.main.coordinateToPrice(y)):0;
    trendlineAlert(snapshotTrendline(displayed,config,times.current.slice(observed.current.length),offset));
  };
  const removeDrawing=()=>{input.current?.cancel();change({drawings:config.drawings.filter(d=>d.id!==selected)});setSelected(undefined);};
  useLayoutEffect(()=>{
    if(!active||!selectedDrawing||locked||hidden)return;
    const remove=(event:KeyboardEvent)=>{
      if(!['Delete','Backspace'].includes(event.key)||event.defaultPrevented||event.isComposing||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
      if(document.querySelector('[role=dialog],[role=alertdialog],[role=menu],dialog[open]'))return;
      if(event.target instanceof HTMLElement&&event.target.closest('input,textarea,select,[contenteditable]'))return;
      event.preventDefault();removeDrawing();
    };
    window.addEventListener('keydown',remove);
    return()=>window.removeEventListener('keydown',remove);
  },[active,selectedDrawing,locked,hidden,config.drawings,change]);
  const placeTrendlines=()=>{
    const r=runtime.current, range=r?.chart.timeScale().getVisibleRange();
    if(!r||!range||locked||hidden||loading)return;
    // Exclude the newest candle, which can still be forming. Replay only supplies its revealed prefix.
    const end=Math.min(Number(range.to),bars.at(-2)?.time??0);
    const start=Math.min(Number(range.from),autoTrendlineStart(end,seconds));
    const window=bars.slice(0,-1).filter(b=>b.time>=start&&b.time<=end).slice(-AUTO_TRENDLINE_BARS);
    if(window.length<AUTO_TRENDLINE_MIN_BARS){notice('Need at least 30 completed candles to find automatic trendlines.');return;}
    input.current?.cancel();setSelected(undefined);setAnchor(undefined);done();
    const logOffset=config.scale==='log'?logarithmicOffset(window.at(-1)!.close,p=>r.main.priceToCoordinate(p),y=>r.main.coordinateToPrice(y)):0;
    const found=autoTrendlines(window,{logarithmic:config.scale==='log',logOffset,
      positions:window.map(b=>indexAtTime(b.time,times.current,seconds))});
    const automatic:Drawing[]=found.map(line=>({id:crypto.randomUUID(),symbol:config.symbol,tool:'Ray',
      points:line.points.map(p=>({...p,interval:seconds})),color:autoTrendlineStyle[line.kind].color,
      text:`${autoTrendlineStyle[line.kind].label} · ${line.touches} touches`,autoTrendline:line.kind,
      scale:config.scale==='log'?'log':'linear',session:seconds>=86400||cryptoPair||ref?'both':config.extended?'extended':'regular'}));
    const kept=config.drawings.filter(d=>d.symbol!==config.symbol||!d.autoTrendline);
    if(automatic.length||kept.length!==config.drawings.length)change({drawings:[...kept,...automatic]});
    const upside=found.filter(line=>line.kind==='upside-break').length;
    notice(found.length?`${config.symbol}: ${found.length} automatic ${found.length===1?'trendline':'trendlines'}${upside?` · ${upside} upside resistance ${upside===1?'break':'breaks'} (R ↑)`:''}. Undo is available.`
      :`No strong trendlines in the available history.${kept.length!==config.drawings.length?' Previous automatic lines cleared.':''}`);
  };
  const startIndex = projectionStart === undefined || !canProject ? -1 : candleIndex(bars, projectionStart);
  const hoveredPath = hoverTime && projection && (hoverTime > projection.anchor ? projection :
    past?.find(path => hoverTime > path.anchor && hoverTime <= path.points.at(-1)!.time));
  // Every slot within a projected session refers to its single daily estimate.
  const futureHover = hoverTime !== undefined && hoverTime > (bars.at(-1)?.time ?? Infinity);
  const forecast = hoveredPath && hoveredPath.points.find(p => futureHover ? p.time >= hoverTime : p.time === hoverTime);
  const last=hover??bars.at(-1), seconds=INTERVALS.find(t=>t.value===config.timeframe)!.seconds;
  const remaining=last?Math.ceil(last.time+seconds-now/1000):0;
  const saveImage=()=>{try{const canvas=runtime.current?.chart.takeScreenshot(true);if(!canvas)return;const link=document.createElement('a');link.download=`paca-${config.symbol.replace('/','-')}-${config.timeframe}.png`;link.href=canvas.toDataURL('image/png');link.click();}catch(e){notice(`PNG export: ${e instanceof Error?e.message:'unavailable'}`);}};
  const toggle=(instance:IndicatorInstance)=>change({indicators:config.indicators.map(i=>i.id===instance.id?{...i,hidden:!i.hidden}:i)});
  return <section class={`chart-pane ${active?'active':''}`} aria-label={`${config.symbol} chart`} data-chart-id={config.id} onPointerDown={activate}
    onPointerDownCapture={event => {
      const r = runtime.current, canvas = host.current;
      if (!picking || !r || !canvas || event.button !== 0 || !canvas.contains(event.target as Node)) return;
      event.stopPropagation();
      event.preventDefault();
      const x = event.clientX - canvas.getBoundingClientRect().left - r.chart.priceScale('left').width();
      const time = r.chart.timeScale().coordinateToTime(x);
      if (typeof time === 'number') projectFrom(time);
    }}>
    <div class="chart-heading"><button class="chart-symbol" onClick={activate}>{config.symbol}</button><span>{INTERVALS.find(t=>t.value===config.timeframe)?.label}</span><span class="chart-source">{ref?(config.symbol==='DXY'?'ESTIMATE · ECB':isIndex(config.symbol)?'INDEX':ref.source):cryptoPair?'CRYPTO':(config.symbol==='BTC'?'ETF · ':'')+market.feed.toUpperCase()}</span>
      {(config.symbol==='BTC'||market.cryptoPairs?.includes(config.symbol+'/USD'))&&<button class="spot-link" title={`Open spot ${config.symbol}/USD`} onClick={()=>change({symbol:config.symbol+'/USD'})}>View {config.symbol}/USD</button>}
      <div class="chart-actions"><button class="auto-trendlines" aria-label={`Auto trendlines for ${config.symbol}`}
        title={locked?'Unlock drawings to add automatic trendlines':hidden?'Show drawings to add automatic trendlines':'Find up to 2 resistance lines and 1 support line across short and long swings. Hourly charts include six months of loaded history, even outside the view; daily charts include a year. R ↑ marks an upside break. Replaces previous automatic lines; manual drawings stay.'}
        disabled={locked||hidden||loading||loadingOlder||observation||bars.length<=AUTO_TRENDLINE_MIN_BARS} onClick={placeTrendlines}><Icon name="trend" size={15}/>Auto lines</button>
        <button class="icon-button" title="Indicators" aria-label={`Indicators for ${config.symbol}`} onClick={indicators}><Icon name="indicators" size={16}/></button><button class="icon-button" title="Save chart as PNG" aria-label={`Save ${config.symbol} chart`} onClick={saveImage}><Icon name="camera" size={16}/></button><button class="icon-button" title="Maximize chart" aria-label={maximized?'Restore charts':`Maximize ${config.symbol}`} onClick={maximize}><Icon name={maximized?'collapse':'expand'} size={16}/></button></div></div>
    <div class="chart-portfolio" role="group" aria-label={`${config.symbol} portfolio`}>
      {holding&&<button aria-label={`Position for ${config.symbol}`} title="View position in Portfolio" onClick={()=>openPortfolio('positions',config.symbol)}>{holding.side.toUpperCase()} {number(Math.abs(holding.qty))} · <Pnl value={holding.unrealizedPl}/></button>}
      {!chartOnly(config.symbol)&&<button aria-label={`Orders for ${config.symbol}`} title="View working and past orders" onClick={orders}>Orders {portfolio.orders.filter(o=>o.symbol===config.symbol&&isWorkingOrder(o.status)).length}</button>}
      <button aria-label={`Alerts for ${config.symbol}`} title="Manage alerts in Portfolio" onClick={()=>openPortfolio('alerts',config.symbol)}>Alerts {workspace.alerts.filter(a=>a.symbol===config.symbol&&!a.triggeredAt).length}</button>
    </div>
    {forecast && hoveredPath ? <div class="chart-ohlc projected"><strong>Projection · {chartLabels(cryptoPair).crosshairDate.format(forecast.time*1000)} · {projectedPrice(config.symbol, hoveredPath, forecast.median)}</strong> {hover?.time === forecast.time ? <>· Actual {projectedPrice(config.symbol, hoveredPath, hover.close)}</> : <>· Middle 50% {chartPrice(config.symbol,forecast.low)} – {chartPrice(config.symbol,forecast.high)}</>}</div> :
    <div class="chart-ohlc">{last?observation?<span>{chartPrice(config.symbol,last.close)} · {new Date(last.time*1000).toISOString().slice(0,ref?.monthly?7:10)}</span>:<><span>O <b>{last.open.toFixed(precision)}</b></span><span>H <b>{last.high.toFixed(precision)}</b></span><span>L <b>{last.low.toFixed(precision)}</b></span><span>C <b class={last.close>=last.open?'positive':'negative'}>{last.close.toFixed(precision)}</b></span></>:<span>{loading?'Loading candles…':cryptoPair?`No candles for ${config.symbol} · Check the pair and timeframe`:'No candles'}</span>}</div>}
    <ProjectionLegend state={projected} remove={()=>change({projection:undefined})} anchor={projectionStart}
      intraday={seconds < 86400} picking={picking} inspect={projectFrom}
      preferences={preferences} updatePreferences={patch=>{
        if (patch.showPast) { link.views.lead(config.id); viewport.resetFocus(); }
        change({projectionPreferences:{...config.projectionPreferences,[config.symbol]:{...preferences,...patch}}});
      }}
      previous={startIndex > 0 ? () => projectFrom(bars[startIndex-1].time) : undefined}
      next={startIndex >= 0 && startIndex < bars.length-2 ? () => projectFrom(bars[startIndex+1].time) : undefined}
      pick={canProject ? () => { input.current?.cancel(); setPicking(!picking); } : undefined}
      reset={() => { link.views.lead(config.id); setProjectionStart(undefined); latest(); }}/>
    <ImpliedMoveLegend state={implied} symbol={config.symbol} remove={()=>change({impliedMoves:undefined})}/>
    <div class="indicator-legend">{!hideStudies&&studies.map(i=><span key={i.id} class={i.hidden?'hidden-indicator':''}><button onClick={()=>toggle(i)} title={i.hidden?'Show indicator':'Hide indicator'}>{indicatorLabel(INDICATORS[i.type],i)}</button><button aria-label={`Remove ${INDICATORS[i.type].short}`} onClick={()=>change({indicators:config.indicators.filter(v=>v.id!==i.id)})}>×</button></span>)}</div>
    <div class="chart-canvas" data-picking={picking || undefined} data-tool={tool} tabIndex={-1} ref={host} aria-label={`${config.symbol} interactive price chart`}
      onContextMenu={event=>{
        event.preventDefault();
        const r=runtime.current;if(!r)return;
        activate();
        setMenu(chartMenu(event.currentTarget,event.clientX,event.clientY,{
          chart:r.chart,main:r.main,config,change,lead:()=>link.views.lead(config.id),
          drawingAt:(x,y)=>locked||hidden?undefined:r.layer.hit(x,y)?.drawing,edit:setSelected,
          alertAt:(x,y)=>r.alertLayer.markerAt(x,y),manageAlerts:()=>openPortfolio('alerts',config.symbol),
          removeAlert:id=>setWorkspace(w=>({...w,alerts:w.alerts.filter(a=>a.id!==id)})),
          projectFrom: canProject ? projectFrom : undefined,
          clearCache:async()=>{
            try {
              await services.market.clearCandleCache(config.symbol);
              notice(`Cleared ${config.symbol} candles for all intervals. Reloading open charts.`);
            } catch {notice(`Could not clear ${config.symbol} candles. Check browser storage.`);}
          },
          alert,trendlineAlert:addTrendlineAlert,notice,indicators,exportImage:saveImage,latest:projection?latest:undefined,lastTime:bars.at(-1)?.time,length:times.current.length
        }));
      }}/>
    {matches?.map((m, i) => <span class="sr-only" role="img" key={m.time}
      aria-label={`Similar setup ${i + 1} for ${config.symbol}. Simulated ${matchReturn(m)} over ${m.held} bars.`}/>)}
    {plot && <span class="sr-only" role="img" aria-label={`Proposed trade for ${config.symbol}. ${plot.entryLabel}. ${plot.stopLabel}.`}/>}
    {menu&&<PopupMenu menu={menu} close={()=>setMenu(undefined)}/>}
    {loading&&(history.length
      ? <span class="cached-candles" role="status">Cached candles · updating…</span>
      : <div class="chart-overlay" role="status">Loading {config.symbol}…</div>)}
    {error&&<div class="chart-error" role="alert">{error}</div>}
    {anchor&&<form class="chart-note" onSubmit={e=>{e.preventDefault();change({drawings:[...config.drawings,{...anchor,text:note.slice(0,200)}]});setAnchor(undefined);done();}}><input autoFocus aria-label="Chart note" placeholder={anchor.tool==='Table'?'A,B | C,D':'Add text'} value={note} maxLength={200} onInput={e=>setNote(e.currentTarget.value)}/><button>Add note</button><button type="button" onClick={()=>setAnchor(undefined)}>Cancel</button></form>}
    {selectedDrawing&&(positionTool(selectedDrawing.tool)
      ? <PositionEditor drawing={selectedDrawing} above={editorAbove(selectedDrawing,runtime.current)} save={editDrawing} remove={removeDrawing} close={()=>setSelected(undefined)}/>
      : <div class="drawing-edit"><span>Drawing selected</span><input type="color" aria-label="Drawing color" value={drawingColor(selectedDrawing)} onChange={e=>editDrawing({...selectedDrawing,color:e.currentTarget.value})}/><DrawingSession drawing={selectedDrawing} change={session=>editDrawing({...selectedDrawing,session})}/><DrawingScale drawing={selectedDrawing} change={scale=>editDrawing({...selectedDrawing,scale})}/>{canAlertOnDrawing(selectedDrawing)&&<button onClick={()=>addTrendlineAlert(selectedDrawing)}>Add trendline alert</button>}<button title="Delete drawing (Del / Backspace)" aria-keyshortcuts="Delete Backspace" onClick={removeDrawing}>Delete</button></div>)}
    <div class="chart-bottom"><button aria-pressed={replay!==null} onClick={toggleReplay} disabled={!replayLength||loading||loadingOlder}>{replay===null?'Replay':'Exit replay'}</button>
      {replay!==null?<><button onClick={()=>setPlaying(!playing)}>{playing?'Pause':'Play'}</button><button aria-label="Next candle" onClick={()=>setReplay(Math.min(replayLength,replay+1))}>Step</button><input aria-label="Replay position" type="range" min="1" max={replayLength} value={replay} onInput={e=>setReplay(Number(e.currentTarget.value))}/><select aria-label="Replay speed" value={speed} onChange={e=>setSpeed(Number(e.currentTarget.value))}>{[.5,1,2,5,10].map(s=><option value={s}>{s}×</option>)}</select><span>{replay}/{replayLength}</span></>
        :<><span class="chart-live-price">{config.type==='Heikin Ashi'?'Synthetic OHLC · ':''}{chartPrice(config.symbol,market.quotes[config.symbol]?.price)}{remaining>0&&remaining<=seconds&&seconds<86400?` · ${Math.floor(remaining/60)}:${String(remaining%60).padStart(2,'0')}`:''}</span><button onClick={()=>{link.views.lead(config.id);latest();}}>Latest</button></>}
      {replay===null&&<><span class="bar-count" title={observation?'Published values':'Loaded candles'}>{history.length.toLocaleString()} {observation?'points':'bars'}</span>{!observation&&<button aria-label={`Load older history for ${config.symbol}`} title="Load earlier candles now or pan toward the start of the chart" disabled={loading||loadingOlder||!moreHistory||!history.length} onClick={()=>void loadOlder()}>{loadingOlder?'Loading…':moreHistory?'Earlier':'All available'}</button>}<button aria-label={`Fit loaded history for ${config.symbol}`} title="Fit all loaded candles" disabled={!bars.length} onClick={()=>{link.views.lead(config.id);runtime.current?.chart.timeScale().fitContent();}}>All</button></>}
      <span class="chart-timezone" title="Local time zone">{localTimeZone}</span></div>
  </section>;
}
