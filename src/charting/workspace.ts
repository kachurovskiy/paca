import { chartSymbol, validChartSymbol } from '../core/chart-symbol';
import { horizons, type HorizonSetting } from './projection';
import { impliedPeriods, type ImpliedPeriod } from './implied-moves';
import { positionLevels, validPosition } from './position-drawing';
import { DRAWING_TOOLS, positionTool, validPointCount, type DrawingTool } from './tools';
export { DRAWING_TOOLS, type DrawingTool } from './tools';
import type { Vault } from '../core/vault';
import type { Timeframe } from '../core/types';
import { validRiskPercent } from './trade-plan';
import { defaultParams, INDICATORS } from './indicators';
import type { ChartPoint, IndicatorInstance, ParameterValues } from './types';

export const INTERVALS: { value: Timeframe; label: string; seconds: number }[] = [
  {
    "value": "1Min",
    "label": "1m",
    "seconds": 60
  },
  {
    "value": "2Min",
    "label": "2m",
    "seconds": 120
  },
  {
    "value": "3Min",
    "label": "3m",
    "seconds": 180
  },
  {
    "value": "5Min",
    "label": "5m",
    "seconds": 300
  },
  {
    "value": "10Min",
    "label": "10m",
    "seconds": 600
  },
  {
    "value": "15Min",
    "label": "15m",
    "seconds": 900
  },
  {
    "value": "30Min",
    "label": "30m",
    "seconds": 1800
  },
  {
    "value": "45Min",
    "label": "45m",
    "seconds": 2700
  },
  {
    "value": "1Hour",
    "label": "1h",
    "seconds": 3600
  },
  {
    "value": "2Hour",
    "label": "2h",
    "seconds": 7200
  },
  {
    "value": "4Hour",
    "label": "4h",
    "seconds": 14400
  },
  {
    "value": "6Hour",
    "label": "6h",
    "seconds": 21600
  },
  {
    "value": "1Day",
    "label": "1D",
    "seconds": 86400
  },
  {
    "value": "1Week",
    "label": "1W",
    "seconds": 604800
  },
  {
    "value": "1Month",
    "label": "1M",
    "seconds": 2592000
  }
];
export const CHART_TYPES = ['Candles', 'Hollow candles', 'Heikin Ashi', 'Bars', 'Line', 'Line with markers', 'Step line', 'Area', 'Baseline', 'Columns'] as const;
export type ChartType = typeof CHART_TYPES[number];
export type { ChartPoint } from './types';
export type DrawingSession = 'both' | 'extended' | 'regular';
export type DrawingScale = 'both' | 'linear' | 'log';
export type AutoTrendlineKind = 'resistance' | 'upside-break' | 'support' | 'downside-break';
export interface Drawing { id: string; symbol: string; tool: DrawingTool; points: ChartPoint[]; color: string; text?: string; hidden?: boolean; session?: DrawingSession; scale?: DrawingScale; autoTrendline?: AutoTrendlineKind }
interface AlertBase { id: string; symbol: string; direction: 'crossing' | 'up' | 'down'; triggeredAt?: string; createdAt: string }
export interface PriceAlert extends AlertBase { kind?: 'price'; price: number }
export interface TrendlineCondition { points: [ChartPoint, ChartPoint]; timeframe: Timeframe; scale: 'linear' | 'log'; logOffset?: number; extended: boolean; compare: string; future: number[] }
export interface TrendlineAlert extends AlertBase { kind: 'trendline'; line: TrendlineCondition }
export type ChartAlert = PriceAlert | TrendlineAlert;
export interface ProjectionPreferences { showPast?: boolean; adjustVolatility?: boolean }
export interface ChartConfig { id: string; impliedMoves?: ImpliedPeriod[]; projection?: HorizonSetting; projectionPreferences?: Record<string, ProjectionPreferences>; symbol: string; timeframe: Timeframe; type: ChartType; scale: 'normal' | 'log' | 'percent' | 'indexed'; inverted?: boolean; extended: boolean; indicators: IndicatorInstance[]; drawings: Drawing[]; compare: string }
export interface Workspace { version: 1; riskPercent: number; count: number; active: string; syncDrawings: boolean; syncSymbol: boolean; syncTimeframe: boolean; syncCrosshair: boolean; syncViewRange: boolean; charts: ChartConfig[]; alerts: ChartAlert[]; splits: Record<string,{columns:number[];rows:number[]}> }
export const newIndicator = (type: string): IndicatorInstance => ({ id: crypto.randomUUID(), type, params: defaultParams(type) });
export function initialWorkspace(symbols: string[]): Workspace {
  const defaults = [...new Set([...symbols, 'SPY', 'QQQ', 'NVDA', 'AAPL', 'TSLA', 'AMD'])];
  return { version: 1, riskPercent: 1, count: 4, active: 'chart-1', syncDrawings: false, syncSymbol: false, syncTimeframe: false, syncCrosshair: true, syncViewRange: true, alerts: [], splits: {},
    charts: Array.from({ length: 6 }, (_, i) => ({ id: `chart-${i+1}`, symbol: defaults[i], timeframe: '5Min', type: 'Candles', scale: 'normal', extended: true, compare: '',
      indicators: [newIndicator('volume'), newIndicator('vwap')], drawings: [] })) };
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const point = (v: unknown): v is ChartPoint => record(v) && typeof v.time === 'number' && Number.isFinite(v.time) && typeof v.price === 'number' && Number.isFinite(v.price) && v.price > 0
  && (v.interval === undefined || INTERVALS.some(t=>t.seconds===v.interval))
  && (v.regularSpace === undefined || v.regularSpace === true)
  && (v.snap === undefined || typeof v.snap === 'string' && ['open','high','low','close'].includes(v.snap));
const drawingTool = (value: unknown): value is DrawingTool => DRAWING_TOOLS.includes(value as DrawingTool);
function trendlineCondition(value: unknown): value is TrendlineCondition {
  return record(value) && Array.isArray(value.points) && value.points.length === 2 && value.points.every(point)
    && value.points[0].time !== value.points[1].time && value.points.every(p=>Number.isFinite(new Date(p.time*1000).getTime()))
    && INTERVALS.some(t=>t.value===value.timeframe) && ['linear','log'].includes(String(value.scale)) && typeof value.extended === 'boolean'
    && (value.logOffset === undefined || typeof value.logOffset === 'number' && Number.isFinite(value.logOffset) && value.logOffset >= 0)
    && (value.compare === '' || validChartSymbol(value.compare)) && Array.isArray(value.future)
    && value.future.every((t,i,all)=>typeof t === 'number' && Number.isFinite(new Date(t*1000).getTime()) && (!i || t > all[i-1]));
}
function projectionPreferences(source: unknown): Record<string, ProjectionPreferences> | undefined {
  if (!record(source)) return;
  const settings: Record<string, ProjectionPreferences> = {};
  for (const [symbol, entry] of Object.entries(source)) {
    if (!validChartSymbol(symbol) || !record(entry)) continue;
    const showPast = entry.showPast === true, adjustVolatility = entry.adjustVolatility !== false;
    if (showPast || !adjustVolatility) settings[chartSymbol(symbol)] = {showPast, adjustVolatility};
  }
  return settings;
}

export function readWorkspace(vault: Pick<Vault, 'get'>, symbols: string[]): Workspace {
  const base = initialWorkspace(symbols), saved = vault.get('workspace');
  if (!record(saved) || saved.version !== 1 || !Array.isArray(saved.charts)) return base;
  const charts = base.charts.map((chart, i) => {
    const s: unknown = (saved.charts as unknown[])[i]; if (!record(s)) return chart;
    const indicators: IndicatorInstance[] = [];
    if (Array.isArray(s.indicators)) for (const item of s.indicators) {
      if (!record(item) || typeof item.type !== 'string' || !Object.hasOwn(INDICATORS,item.type)) continue;
      const def = INDICATORS[item.type], params = defaultParams(item.type), incoming = record(item.params) ? item.params : {};
      for (const p of def.params) { const v = incoming[p.key];
        if (p.type === 'select' ? typeof v === 'string' && p.options?.includes(v) : typeof v === 'number' && Number.isFinite(v) && v >= (p.min ?? 1) && v <= (p.max ?? 1000)) params[p.key] = v as number | string;
      }
      const colors = record(item.colors) ? Object.fromEntries(Object.entries(item.colors).filter(([,v]) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v))) as Record<string,string> : {};
      indicators.push({ id: typeof item.id === 'string' ? item.id : crypto.randomUUID(), type: item.type, params: params as ParameterValues, hidden: item.hidden === true, colors });
    }
    const drawings: Drawing[] = Array.isArray(s.drawings) ? s.drawings.filter((d): d is Drawing => record(d) && typeof d.id === 'string' && validChartSymbol(d.symbol)
      && drawingTool(d.tool) && Array.isArray(d.points) && validPointCount(d.tool,d.points.length) && d.points.every(point) && typeof d.color === 'string' && /^#[0-9a-f]{6}$/i.test(d.color)
      && (!positionTool(d.tool) || d.points.length===2 || (d.points[1].time===d.points[2].time && validPosition(d.tool,positionLevels(d.tool,d.points))))
      && (d.text === undefined || typeof d.text === 'string' && d.text.length <= 200))
      .map(d => ({...d, symbol:chartSymbol(d.symbol), ...(d.hidden === undefined || typeof d.hidden === 'boolean' ? {} : {hidden:false}),
        ...(d.autoTrendline === undefined || ['resistance','upside-break','support','downside-break'].includes(d.autoTrendline) ? {} : {autoTrendline:undefined}),
        ...(d.session === undefined || ['both','extended','regular'].includes(d.session) ? {} : {session:'both' as const}),
        ...(d.scale === undefined || ['both','linear','log'].includes(d.scale) ? {} : {scale:'both' as const})})) : [];
    return { ...chart, symbol: validChartSymbol(s.symbol) ? chartSymbol(s.symbol) : chart.symbol,
      timeframe: INTERVALS.some(t => t.value === s.timeframe) ? s.timeframe as Timeframe : chart.timeframe,
      projectionPreferences: projectionPreferences(s.projectionPreferences),
      impliedMoves: Array.isArray(s.impliedMoves) ? impliedPeriods.filter(period => (s.impliedMoves as unknown[]).includes(period)) : undefined,
      projection: typeof s.projection === 'string' && Object.hasOwn(horizons, s.projection) ? s.projection as HorizonSetting : undefined,
      type: CHART_TYPES.includes(s.type as ChartType) ? s.type as ChartType : chart.type,
      inverted: s.inverted === true, scale: ['normal','log','percent','indexed'].includes(String(s.scale)) ? s.scale as ChartConfig['scale'] : 'normal' as const,
      extended: s.extended !== false, compare: validChartSymbol(s.compare) ? chartSymbol(s.compare) : '', indicators, drawings };
  });
  const alerts: ChartAlert[] = Array.isArray(saved.alerts) ? saved.alerts.filter((a): a is ChartAlert => record(a) && typeof a.id === 'string' && validChartSymbol(a.symbol)
    && ['crossing','up','down'].includes(String(a.direction)) && typeof a.createdAt === 'string'
    && (a.triggeredAt === undefined || typeof a.triggeredAt === 'string')
    && (a.kind === 'trendline' ? trendlineCondition(a.line) : (a.kind === undefined || a.kind === 'price') && typeof a.price === 'number' && Number.isFinite(a.price) && a.price > 0))
    .map(a=>({...a,symbol:chartSymbol(a.symbol),...(a.kind==='trendline'?{line:{...a.line,compare:chartSymbol(a.line.compare)}}:{})})) : [];
  const splits: Workspace['splits'] = {};
  if(record(saved.splits))for(const [key,split] of Object.entries(saved.splits)){
    const weights=(value:unknown):value is number[]=>Array.isArray(value)&&value.length>0&&value.length<=3&&value.every(n=>typeof n==='number'&&Number.isFinite(n)&&n>=.05&&n<=1)&&Math.abs(value.reduce((sum,n)=>sum+n,0)-1)<.001;
    if(/^[1-6]$/.test(key)&&record(split)&&weights(split.columns)&&weights(split.rows))splits[key]={columns:split.columns,rows:split.rows};
  }
  return { ...base, riskPercent: validRiskPercent(saved.riskPercent) ? saved.riskPercent : base.riskPercent,
    syncDrawings:saved.syncDrawings===true, charts:saved.syncDrawings===true?shareDrawings(charts):charts, alerts, splits, count: typeof saved.count === 'number' && Number.isInteger(saved.count) && saved.count >= 1 && saved.count <= 6 ? saved.count : base.count,
    active: charts.some(c => c.id === saved.active) ? String(saved.active) : base.active, syncSymbol: saved.syncSymbol === true, syncTimeframe: saved.syncTimeframe === true, syncCrosshair: saved.syncCrosshair !== false, syncViewRange: saved.syncViewRange !== false };
}
export function crossed(alert: Pick<PriceAlert,'price'|'direction'>, previous: number, current: number): boolean {
  const up = previous < alert.price && current >= alert.price, down = previous > alert.price && current <= alert.price;
  return alert.direction === 'up' ? up : alert.direction === 'down' ? down : up || down;
}

/** Merge by identity when linking layouts. Every pane still filters by its own symbol. */
export function shareDrawings(charts: ChartConfig[]): ChartConfig[] {
  const unique = new Map<string,Drawing>();
  for (const chart of charts) for (const drawing of chart.drawings) unique.set(drawing.id,drawing);
  const drawings = [...unique.values()];
  return charts.map(chart=>({...chart, drawings}));
}

export function workspaceForStorage(workspace: Workspace): Workspace {
  if (!workspace.syncDrawings) return workspace;
  // Store a shared drawing collection only once in the encrypted layout.
  return {...workspace, charts:workspace.charts.map((chart,i)=>i?{...chart,drawings:[]}:chart)};
}
