import type { Quote, Timeframe } from '../core/types';
import { chartOnly } from '../core/chart-symbol';
import { crossed, type ChartAlert, type PriceAlert } from '../charting/workspace';
import { alertBarTime, freshAlertQuote, trendlineData, trendlinePrice, TrendlineCrossings, type AlertTimelines } from '../charting/trendline-alerts';
import type { Market } from '../market/service';
import type { CandleSubscription } from '../market/candle-subscriptions';
import type { WorkspaceStore } from './workspace-store';

export interface AlertModel {
  statuses: Record<string, string>; timelines: AlertTimelines;
  notifications: readonly {id: number; alert: ChartAlert; price: number}[];
}
const samePaths = (a: AlertTimelines, b: AlertTimelines) => Object.keys(a).length === Object.keys(b).length &&
  Object.entries(b).every(([id, path]) => a[id] === path || !!path && a[id]?.latest === path.latest &&
    a[id]?.times.length === path.times.length && path.times.every((time, i) => a[id]!.times[i] === time));

/** Monitors saved alerts for the entire session, independently of chart or route mounting. */
export class AlertService {
  model: AlertModel = {statuses: {}, timelines: {}, notifications: []};
  private listeners = new Set<() => void>();
  private histories = new Map<string, CandleSubscription>();
  private prices = new Map<string, {alert: PriceAlert; quote: Quote}>();
  private crossings = new TrendlineCrossings();
  private disposed = false;
  private queued = false;
  private sequence = 0;
  private readonly unsubscribe: (() => void)[];
  private readonly timer: ReturnType<typeof setInterval>;
  constructor(private readonly market: Pick<Market, 'model' | 'subscribe' | 'candles'>, private readonly workspace: WorkspaceStore,
    private readonly now = Date.now) {
    this.unsubscribe = [market.subscribe(this.schedule), workspace.subscribe(this.schedule)];
    // Expire a baseline even when no new stream event arrives.
    this.timer = setInterval(this.schedule, 1000);
    this.schedule();
  }
  subscribe(listener: () => void) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(patch: Partial<AlertModel>) { this.model = {...this.model, ...patch}; for (const listener of this.listeners) listener(); }
  acknowledge(id: number) {
    const notifications=this.model.notifications.filter(event=>event.id!==id);
    if(notifications.length!==this.model.notifications.length)this.publish({notifications});
  }
  rearm = (id: string) => {
    this.prices.delete(id); this.crossings.reset(id);
    this.workspace.update(w => ({...w, alerts: w.alerts.map(a => a.id === id ? {...a, triggeredAt: undefined} : a)}));
  };
  private schedule = () => {
    if (this.disposed || this.queued) return;
    this.queued = true;
    queueMicrotask(() => { this.queued = false; if (!this.disposed) this.evaluate(); });
  };
  private history(symbol: string, timeframe: Timeframe, oldest: number) {
    const history = this.histories.get(JSON.stringify([symbol, timeframe]))!;
    const state = history.model;
    if (!state.loading && !state.loadingOlder && !state.error && state.moreHistory && state.bars[0]?.time > oldest)
      void history.loadOlder();
    return {...state, history: state.bars, ready: !state.loading && !state.error};
  }
  private evaluate() {
    const active = this.workspace.model.workspace.alerts.filter(alert => !alert.triggeredAt), ids = new Set(active.map(a => a.id));
    const required = new Map<string, [string, Timeframe]>();
    for (const alert of active) if (alert.kind === 'trendline') for (const symbol of [alert.symbol, alert.line.compare].filter(Boolean))
      required.set(JSON.stringify([symbol, alert.line.timeframe]), [symbol, alert.line.timeframe]);
    for (const [key, history] of this.histories) if (!required.has(key)) { history.stop(); this.histories.delete(key); }
    for (const [key, [symbol, timeframe]] of required) if (!this.histories.has(key))
      this.histories.set(key, this.market.candles.subscribe(symbol, timeframe, this.schedule, 'alert'));
    this.crossings.retain(ids);
    for (const id of this.prices.keys()) if (!ids.has(id)) this.prices.delete(id);
    const now = this.now(), statuses: Record<string, string> = {}, timelines: Record<string, AlertTimelines[string]> = {};
    const fired: {alert: ChartAlert; price: number}[] = [];
    for (const alert of active) {
      const quote = this.market.model.quotes[alert.symbol];
      const live = freshAlertQuote(quote, now) && ['ready', 'subscribing'].includes(this.market.model.status);
      if (alert.kind !== 'trendline') {
        if (!live) { this.prices.delete(alert.id); continue; }
        const previous = this.prices.get(alert.id), time = Date.parse(quote.timestamp);
        if (previous?.alert === alert && time >= Date.parse(previous.quote.timestamp) &&
          time - Date.parse(previous.quote.timestamp) <= 60_000 && crossed(alert, previous.quote.price, quote.price))
          fired.push({alert, price: alert.price});
        if (!previous || previous.alert !== alert || time >= Date.parse(previous.quote.timestamp)) this.prices.set(alert.id, {alert, quote});
        continue;
      }
      const {timeframe, compare} = alert.line, earliest = Math.min(...alert.line.points.map(p => p.time));
      const primary = this.history(alert.symbol, timeframe, earliest), comparison = compare ? this.history(compare, timeframe, earliest) : undefined;
      let state = 'Watching', priceAt: ((quote: Quote) => number | undefined) | undefined, price: number | undefined;
      if (primary.error || comparison?.error) state = 'Candle data unavailable';
      else if (!primary.ready || comparison && !comparison.ready) state = 'Loading candles';
      else if (!chartOnly(alert.symbol) && !alert.line.extended && /(?:Min|Hour)$/.test(timeframe)
        && !primary.calendar)
        state=primary.calendarLoading?'Loading calendar':'Calendar data unavailable';
      else if (primary.history[0]?.time > earliest) state = primary.moreHistory ? 'Loading earlier anchors' : 'Earlier anchors unavailable';
      else if (comparison && comparison.moreHistory && comparison.history[0]?.time > earliest) state = 'Loading earlier anchors';
      else {
        const regular = primary.calendar?.regularCandle ?? (()=>false);
        const {bars, times, regularOnly} = trendlineData(alert, primary.history, comparison?.history ?? [],regular);
        if (earliest < (times[0] ?? Infinity)) state = primary.moreHistory ? 'Loading earlier anchors' : 'Earlier anchors unavailable';
        else {
          if (bars.length) timelines[alert.id] = {times, latest: bars.at(-1)!.time};
          if (regularOnly && (primary.calendarError || comparison?.calendarError)) state = 'Calendar data unavailable';
          else if (!live) state = 'Waiting for live price';
          else if (regularOnly && !regular({time: Date.parse(quote.timestamp) / 1000})) state = 'Outside regular session';
          else if (alertBarTime(quote, timeframe, bars) === undefined) state = 'Waiting for current bar';
          else {
            priceAt = sample => { const time = alertBarTime(sample, timeframe, bars); return time === undefined ? undefined : trendlinePrice(alert.line, times, time); };
            price = priceAt(quote);
            if (price === undefined) state = 'Line outside valid price range';
          }
        }
      }
      if (state !== 'Watching' || price === undefined || !priceAt || !quote) this.crossings.reset(alert.id);
      else if (this.crossings.update(alert, quote, priceAt, now)) fired.push({alert, price});
      statuses[alert.id] = state;
    }
    const patch: Partial<AlertModel> = {};
    if (JSON.stringify(statuses) !== JSON.stringify(this.model.statuses)) patch.statuses = statuses;
    if (!samePaths(this.model.timelines, timelines)) patch.timelines = timelines;
    if (fired.length) {
      const triggered = new Set(fired.map(item => item.alert.id));
      this.workspace.update(w => ({...w, alerts: w.alerts.map(a => triggered.has(a.id) ? {...a, triggeredAt: new Date(now).toISOString()} : a)}));
      patch.notifications = [...this.model.notifications,...fired.map(event=>({id:++this.sequence,...event}))];
    }
    if (Object.keys(patch).length) this.publish(patch);
  }
  dispose() {
    this.disposed = true; clearInterval(this.timer); this.unsubscribe.forEach(stop => stop());
    for (const history of this.histories.values()) history.stop();
    this.histories.clear(); this.prices.clear(); this.listeners.clear();
  }
}
