import type { Candle, Order, Position } from '../core/types';
import { stockPosition, validSymbol } from '../core/stock';
import { chartOnly } from '../core/chart-symbol';
import { positionStops } from '../core/orders';
import { parseAlertSuggestions, type AlertSuggestion } from './alert-suggestions';
import { parsePositionActions, type PositionAction } from './position-actions';
import { parseChartReferences, type ChartReference } from './chart-references';
import { parsePositionPlan, type PositionPlan } from './position-plan';

export interface HeldPosition {
  symbol: string; side: 'long' | 'short'; quantity: number; averageEntry: number;
  stops: {type: string; quantity: number | null; stopPrice: number | null; limitPrice: number | null; status: string}[];
}
export interface PositionOpinion {
  assessment: 'constructive' | 'caution' | 'weakening' | 'insufficient_data';
  summary: string; trend: string; protection: string; invalidation: string;
  strengths: string[]; concerns: string[]; alerts: AlertSuggestion[];
  actions?: PositionAction[];
  chartReferences?: ChartReference[];
  plan?: PositionPlan;
}
export interface PositionFinding {
  position: HeldPosition; opinion: PositionOpinion; fingerprint: string; model: string;
  asOf: string; createdAt: number; cost: number | null;
  /** Immutable evidence for reopening a review offline; not the mutable market-data cache. */
  bars?: readonly Candle[];
}
/** New reviews always include their exact candle evidence. Legacy archives may not. */
export interface PositionReview extends PositionFinding {bars: readonly Candle[]}
const positive = (v: unknown) => typeof v === 'number' && Number.isFinite(v) && v > 0;
const optionalPrice = (v: unknown) => v === null || positive(v);

/** Allowlisted position terms only; excludes account identifiers, balances, P/L and broker IDs. */
export function positionTerms(p: HeldPosition): HeldPosition {
  if (!p || !validSymbol(p.symbol) || chartOnly(p.symbol) || !['long', 'short'].includes(p.side)
    || !positive(p.quantity) || !positive(p.averageEntry) || !Array.isArray(p.stops) || p.stops.length > 100)
    throw new Error('Review requires a valid existing stock position.');
  const stops = p.stops.map(s => {
    if (!s || !['stop', 'stop_limit', 'trailing_stop'].includes(s.type) || !optionalPrice(s.quantity)
      || !optionalPrice(s.stopPrice) || !optionalPrice(s.limitPrice) || typeof s.status !== 'string' || !/^[a-z_]{1,40}$/.test(s.status))
      throw new Error('Review requires valid position stop terms.');
    return {type: s.type, quantity: s.quantity, stopPrice: s.stopPrice, limitPrice: s.limitPrice, status: s.status};
  }).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {symbol: p.symbol, side: p.side, quantity: p.quantity, averageEntry: p.averageEntry, stops};
}
export function heldPosition(position: Position, orders: readonly Order[]): HeldPosition {
  if (!stockPosition(position)) throw new Error('AI position analysis supports stocks and ETFs.');
  return positionTerms({symbol: position.symbol, side: position.side, quantity: Math.abs(position.qty), averageEntry: position.avgEntryPrice,
    stops: positionStops(position, orders).map(o => ({type: o.type,
      quantity: o.qty !== null && o.filledQty !== null && o.qty > o.filledQty ? o.qty - o.filledQty : null,
      stopPrice: o.stopPrice ?? null, limitPrice: o.limitPrice ?? null, status: o.status}))});
}
export function parsePositionOpinion(value: unknown, context?: {side: 'long' | 'short'; lastClose: number; dates?: ReadonlySet<string>}): PositionOpinion {
  const v = value as PositionOpinion;
  const invalid = () => {throw new Error('The model returned an invalid position opinion.');};
  if (!v || !['constructive', 'caution', 'weakening', 'insufficient_data'].includes(v.assessment)) return invalid();
  for (const key of ['summary', 'trend', 'protection', 'invalidation'] as const)
    if (typeof v[key] !== 'string' || !v[key].trim() || v[key].length > 1600) return invalid();
  for (const key of ['strengths', 'concerns'] as const)
    if (!Array.isArray(v[key]) || v[key].length > 6 || !v[key].every(s => typeof s === 'string' && !!s.trim() && s.length <= 800)) return invalid();
  const actions = parsePositionActions(v.actions, context);
  const chartReferences = parseChartReferences(v.chartReferences, context?.dates);
  const plan = parsePositionPlan(v.plan, actions, context);
  return {assessment: v.assessment, summary: v.summary, trend: v.trend, protection: v.protection, invalidation: v.invalidation,
    strengths: [...v.strengths], concerns: [...v.concerns], alerts: parseAlertSuggestions(v.alerts), ...(actions ? {actions} : {}), ...(chartReferences ? {chartReferences} : {}), ...(plan ? {plan} : {})};
}
