import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { IChartApi, UTCTimestamp } from 'lightweight-charts';
import type { Timeframe } from '../core/types';
import type { ChartMarket } from '../app/chart-services';
import type { CandleState, CandleSubscription } from '../market/candle-subscriptions';

const initial: CandleState = {source: '', bars: [], loading: true, loadingOlder: false, moreHistory: true, error: ''};

/** Views select a shared series; the market service owns refresh and cancellation. */
export function useChartHistory(market: Pick<ChartMarket, 'candles'>, symbol: string, timeframe: Timeframe,
  extendComparison?: () => Promise<void> | undefined) {
  const source = market.candles.source(symbol, timeframe);
  const [state, setState] = useState(initial);
  const subscription = useRef<CandleSubscription>();
  const loadOlder = useCallback(async () => {
    const selected = subscription.current;
    await selected?.loadOlder();
    if (selected && subscription.current === selected) await extendComparison?.();
  }, [extendComparison]);
  useEffect(() => {
    if (!symbol) return;
    const selected = market.candles.subscribe(symbol, timeframe, setState);
    subscription.current = selected;
    return () => { selected.stop(); subscription.current = undefined; };
  }, [market, symbol, timeframe]);
  const current = state.source === source ? state : initial;
  return {source, history: current.bars, calendar: current.calendar, calendarError: current.calendarError, calendarLoading: current.calendarLoading,
    loading: current.loading, loadingOlder: current.loadingOlder, moreHistory: current.moreHistory,
    error: current.error, loadOlder, ready: !current.loading && !current.error};
}

/** Only an actual pan or zoom toward the oldest candle should fetch a page.
 * Fitting a chart, syncing panes and inserting a page can all change the
 * visible range too. Wait for a pause so the merge stays off the drag path. */
export function attachHistoryScroll(element: HTMLElement, chart: IChartApi, first: UTCTimestamp, load: () => void) {
  const scale = chart.timeScale();
  let start: number | undefined, timer: number | undefined;
  const check = () => {
    const before = start, range = scale.getVisibleLogicalRange();
    start = undefined;
    if (!range || before === undefined || range.from >= before) return;
    // A comparison series can start before the primary symbol.
    const oldest = scale.timeToIndex(first);
    const buffer = Math.min(250, Math.max(20, (range.to - range.from) * .1));
    if (oldest !== null && range.from <= oldest + buffer) load();
  };
  const gesture = (event: PointerEvent | WheelEvent) => {
    if (event instanceof PointerEvent && !(event.buttons & 1)) return;
    start ??= scale.getVisibleLogicalRange()?.from;
    window.clearTimeout(timer);
    timer = window.setTimeout(check, 150);
  };
  element.addEventListener('pointermove', gesture, true);
  element.addEventListener('wheel', gesture, {capture:true, passive:true});
  return () => {
    window.clearTimeout(timer);
    element.removeEventListener('pointermove', gesture, true);
    element.removeEventListener('wheel', gesture, true);
  };
}
