import type { PositionFinding } from '../research/position-types';

export interface ResearchLevel {label: string; price: number | null; date: string | null; source: string; detail: string; color: string}
/** Preserve the distinction between broker terms, proposals, notifications and chart evidence. */
export function positionChartLevels(finding: PositionFinding): ResearchLevel[] {
  const {position, opinion} = finding;
  const levels: ResearchLevel[] = [{label: 'Average entry', price: position.averageEntry, date: null, source: 'Position',
    detail: 'Historical cost; daily candles are split-adjusted.', color: '#52657c'}];
  for (const stop of position.stops) {
    const detail = `${stop.type.replaceAll('_', ' ')} · ${stop.status.replaceAll('_', ' ')} · ${stop.quantity ?? 'Unknown'} shares`;
    if (stop.stopPrice !== null) levels.push({label: 'Known stop trigger', price: stop.stopPrice, date: null, source: 'Broker snapshot', detail, color: '#b66b08'});
    if (stop.limitPrice !== null) levels.push({label: 'Known stop limit', price: stop.limitPrice, date: null, source: 'Broker snapshot', detail, color: '#b66b08'});
  }
  for (const action of opinion.actions ?? []) if (action.price !== null) levels.push({
    label: action.type === 'set_stop' ? 'Suggested stop' : 'Suggested take profit', price: action.price, date: null,
    source: 'AI proposal', detail: action.reason, color: action.type === 'set_stop' ? '#c13549' : '#008575'});
  for (const [type, price] of [['set_stop', opinion.plan?.stop], ['take_profit', opinion.plan?.target]] as const) {
    if (price != null && !opinion.actions?.some(a => a.type === type)) levels.push({label: type === 'set_stop' ? 'Suggested stop' : 'Suggested take profit',
      price, date: null, source: 'AI plan', detail: 'Planning level; not an order.', color: type === 'set_stop' ? '#c13549' : '#008575'});
  }
  for (const alert of opinion.alerts) levels.push({label: alert.label, price: alert.price, date: null, source: 'AI alert suggestion',
    detail: `${alert.direction === 'up' ? 'Crossing up' : alert.direction === 'down' ? 'Crossing down' : 'Crossing'} · ${alert.reason}`, color: '#7952b3'});
  for (const ref of opinion.chartReferences ?? []) levels.push({...ref, source: 'AI chart reference', detail: '', color: '#2460c4'});
  return levels;
}
