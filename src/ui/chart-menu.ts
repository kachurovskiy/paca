import { PriceScaleMode, type IChartApi, type ISeriesApi, type SeriesType } from 'lightweight-charts';
import { chartPrecision } from '../core/chart-symbol';
import { defaultDrawingColor } from '../charting/drawing-colors';
import { defaultDrawingScale } from '../charting/drawing-scale';
import { canAlertOnDrawing } from '../charting/trendline-alerts';
import { INTERVALS, type ChartConfig, type ChartPoint, type Drawing } from '../charting/workspace';
import type { MenuItem, MenuSpec } from './popup-menu';

export const priceModes = {
  normal: PriceScaleMode.Normal,
  log: PriceScaleMode.Logarithmic,
  percent: PriceScaleMode.Percentage,
  indexed: PriceScaleMode.IndexedTo100,
};

export function zoomTime(chart: IChartApi, factor: number) {
  const scale = chart.timeScale(), range = scale.getVisibleLogicalRange();
  if (!range) return;
  const middle = (range.from + range.to) / 2, radius = (range.to - range.from) * factor / 2;
  scale.setVisibleLogicalRange({from: middle - radius, to: middle + radius});
}

interface Options {
  chart: IChartApi;
  main: ISeriesApi<SeriesType>;
  config: ChartConfig;
  change: (patch: Partial<ChartConfig>) => void;
  lead: () => void;
  alert: (price: number) => void;
  alertAt: (x:number,y:number) => {id:string;text:string} | undefined;
  manageAlerts: () => void;
  removeAlert: (id:string) => void;
  trendlineAlert: (drawing: Drawing) => void;
  notice: (message: string) => void;
  indicators: () => void;
  exportImage: () => void;
  projectFrom?: (time: number) => void;
  clearCache: () => void;
  drawingAt: (x:number,y:number) => Drawing | undefined;
  edit: (id:string) => void;
  lastTime?: number;
  latest?: () => void;
  length: number;
}

export function chartMenu(host: HTMLElement, clientX: number, clientY: number, options: Options): MenuSpec {
  const { chart, main, config, change, lead, notice, lastTime, length } = options;
  const rect = host.getBoundingClientRect(), ts = chart.timeScale();
  const x = clientX - rect.left - chart.priceScale('left').width(), y = clientY - rect.top;
  const menu = (title: string, ...groups: MenuItem[][]): MenuSpec =>
    ({title, x: clientX, y: clientY, groups, anchor: host});
  const fit: MenuItem = {label:'Fit loaded history', icon:'expand', disabled:!length,
    run:() => { lead(); ts.fitContent(); }};
  const latest: MenuItem = {label:'Go to latest bar', icon:'clock', disabled:!length,
    run:() => { lead(); if (options.latest) options.latest(); else ts.scrollToRealTime(); }};
  const resetTime = () => {
    lead();
    if (options.latest) options.latest();
    else if (length) ts.setVisibleLogicalRange({from:Math.max(0,length-100), to:length+4});
    else ts.resetTimeScale();
  };
  if (y >= rect.height - ts.height()) {
    const {timeVisible} = ts.options(), grid = chart.options().grid.vertLines.visible;
    return menu('Time scale', [
      {label:'Reset time scale', icon:'reset', run:resetTime}, fit, latest
    ], [
      {label:'Zoom in', icon:'zoomIn', run:() => { lead(); zoomTime(chart, .7); }},
      {label:'Zoom out', icon:'zoomOut', run:() => { lead(); zoomTime(chart, 1/.7); }}
    ], [
      {label:'Show time', checked:timeVisible, run:() => ts.applyOptions({timeVisible:!timeVisible})},
      {label:'Vertical grid lines', checked:grid, run:() => chart.applyOptions({grid:{vertLines:{visible:!grid}}})}
    ]);
  }

  const pane = chart.panes().findIndex(p => {
    const box = p.getHTMLElement()?.getBoundingClientRect();
    return box && clientY >= box.top && clientY < box.bottom;
  });
  const price = main.coordinateToPrice(y);
  const priceItems: MenuItem[] = [];
  if (pane === 0 && price !== null && Number.isFinite(price) && price > 0 && lastTime !== undefined) {
    const value = price.toFixed(chartPrecision(config.symbol, price, price < 1 ? 4 : 2));
    const time = ts.coordinateToTime(x);
    const point: ChartPoint = {time:typeof time === 'number' ? time : lastTime, price,
      interval:INTERVALS.find(t=>t.value===config.timeframe)!.seconds};
    const draw = (tool: Drawing['tool']) => change({drawings:[...config.drawings,
      {id:crypto.randomUUID(),symbol:config.symbol,points:[point],color:defaultDrawingColor(tool),tool,scale:defaultDrawingScale(tool,config.scale)}]});
    priceItems.push(
      {label:'Copy price ' + value, icon:'copy', run:async() => {
        try { await navigator.clipboard.writeText(value); notice('Copied ' + value); }
        catch { notice('Clipboard unavailable. Price ' + value); }
      }},
      {label:'Add alert at ' + value, icon:'bell', run:() => options.alert(Number(value))},
      {label:'Add horizontal line', icon:'horizontal', run:() => draw('Horizontal')}
    );
    if (typeof time === 'number') priceItems.push({label:'Add vertical line', icon:'vertical', run:() => draw('Vertical')});
  }
  if (x < 0 || x >= ts.width()) {
    const side = x < 0 ? 'left' : 'right';
    const scale = chart.priceScale(side, Math.max(pane,0));
    const {autoScale,invertScale,mode} = scale.options();
    const primary = side === 'right' && pane === 0;
    const modes = {normal:'Regular', log:'Logarithmic', percent:'Percent', indexed:'Indexed to 100'};
    const keys = Object.keys(modes) as ChartConfig['scale'][];
    return menu('Price scale', [
      {label:'Reset price scale', icon:'reset', run:() => scale.setAutoScale(true)},
      {label:'Auto scale', checked:autoScale, run:() => scale.setAutoScale(!autoScale)},
      {label:'Invert scale', icon:'invert', checked:invertScale, run:() => {
        if (primary) change({inverted:!invertScale});
        else scale.applyOptions({invertScale:!invertScale});
      }}
    ], keys.map(key => ({label:modes[key], checked:mode===priceModes[key], run:() => {
      if (primary) change({scale:key});
      else scale.applyOptions({mode:priceModes[key]});
    }})), primary ? priceItems : []);
  }

  const alert = pane === 0 ? options.alertAt(x,y) : undefined;
  if (alert) return menu(config.symbol + ' · ' + alert.text, [
    {label:'Manage alerts', icon:'bell', run:options.manageAlerts},
    {label:'Remove alert', icon:'trash', danger:true, run:() => options.removeAlert(alert.id)}
  ]);

  const time = ts.coordinateToTime(x);
  const projectionItems: MenuItem[] = pane === 0 && options.projectFrom && typeof time === 'number' &&
    lastTime !== undefined && time < lastTime
    ? [{label:'Project from here', icon:'forecast', run:() => options.projectFrom!(time)}] : [];
  const hit = pane===0 ? options.drawingAt(x,y) : undefined;
  const drawingItems: MenuItem[] = hit ? [
    {label:'Edit '+hit.tool, icon:'brush', run:()=>options.edit(hit.id)},
    ...(canAlertOnDrawing(hit)?[{label:'Add trendline alert',icon:'bell' as const,run:()=>options.trendlineAlert(hit)}]:[]),
    {label:'Remove drawing', icon:'trash', danger:true, run:()=>change({drawings:config.drawings.filter(d=>d.id!==hit.id)})}
  ] : [];
  return menu(config.symbol + ' chart', drawingItems, [
    {label:'Reset chart view', icon:'reset', run:() => {
      for (const p of chart.panes()) p.priceScale('right').setAutoScale(true);
      if (config.compare) chart.priceScale('left').setAutoScale(true);
      resetTime();
    }}, fit, latest
  ], projectionItems, priceItems, [
    {label:'Indicators', icon:'indicators', run:options.indicators},
    {label:'Save chart as PNG', icon:'camera', run:options.exportImage}
  ], [
    {label:'Clear candle cache for '+config.symbol, icon:'reset', run:options.clearCache},
    {label:'Remove drawings', icon:'trash', danger:true, disabled:!config.drawings.some(d=>d.symbol===config.symbol),
      run:() => change({drawings:config.drawings.filter(d=>d.symbol!==config.symbol)})}
  ]);
}
