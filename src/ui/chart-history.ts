import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import type { IChartApi, UTCTimestamp } from 'lightweight-charts';
import { isObservation } from '../core/reference';
import { chartFeed } from '../core/chart-symbol';
import { candles, liveCandle } from '../charting/data';
import type { Candle } from '../charting/types';
import type { Timeframe } from '../core/types';
import type { Market, MarketModel } from '../market/service';

const initial = { history: [] as Candle[], loading: true, loadingOlder: false, moreHistory: true, error: '' };

/** Each plotted symbol owns its refresh, error and cancellation state. */
export function useChartHistory(market: Market, model: MarketModel, symbol: string, timeframe: Timeframe,
  extendComparison?: () => Promise<void> | undefined) {
  const version = model.historyVersion[symbol] ?? 0;
  const source = `${symbol}/${timeframe}/${chartFeed(symbol,model.feed)}/${version}`;
  const [state, setState] = useState({...initial, source});
  const older = useRef<() => Promise<void>>();
  const loadOlder = useCallback(() => older.current?.(), []);

  useEffect(() => {
    setState({...initial, source});
    if (!symbol) return;
    const controller = new AbortController();
    const {signal} = controller;
    let refreshing = false, extending = false, firstLoad = true, showingCache = false;
    async function load(earlier = false) {
      // ChartHistory queues an extension behind a pending refresh. Keep that
      // request, but coalesce repeated gestures and skip polls during a prepend.
      if (extending || (refreshing && !earlier)) return;
      if (earlier) {
        extending = true;
        setState(previous => ({...previous, loadingOlder: true}));
      } else refreshing = true;
      try {
        const bars = await market.bars(symbol, timeframe, signal, earlier, firstLoad ? cached => {
          // Cached data can be displayed while waiting for confirmed history.
          if (signal.aborted) return;
          showingCache = true;
          const history = candles(cached);
          setState(previous => ({...previous, history}));
        } : undefined);
        if (signal.aborted) return;
        showingCache = false;
        const history = liveCandle(candles(bars), market.model.quotes[symbol], timeframe);
        setState(previous => ({...previous, history, loading: false, error: '',
          moreHistory: isObservation(symbol) ? false : earlier ? history[0]?.time < previous.history[0]?.time : previous.moreHistory}));
        if (earlier) await extendComparison?.();
      } catch (e) {
        if (signal.aborted) return;
        const error = (showingCache ? 'Showing cached candles. ' : '') +
          (e instanceof Error ? e.message : 'Chart history unavailable.');
        setState(previous => ({...previous, loading: false, error}));
      } finally {
        if (earlier && !signal.aborted) setState(previous => ({...previous, loadingOlder: false}));
        if (earlier) extending = false;
        else refreshing = false;
        firstLoad = false;
      }
    }
    older.current = () => load(true);
    void load();
    const timer = setInterval(() => void load(), isObservation(symbol) ? 3600_000 : 30_000);
    return () => { controller.abort(); clearInterval(timer); older.current = undefined; };
  }, [market, source, extendComparison]);

  const quote = model.quotes[symbol];
  useEffect(() => {
    if (!quote) return;
    setState(previous => {
      const history = liveCandle(previous.history, quote, timeframe);
      return history === previous.history ? previous : {...previous, history};
    });
  }, [source, quote?.price, quote?.timestamp]);

  // A symbol, interval, feed or cache change takes effect before the old effect cleans up.
  const current = state.source === source ? state : initial;
  return {...current, source, loadOlder, ready: !current.loading && !current.error};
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
