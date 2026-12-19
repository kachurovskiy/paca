import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { candles, liveCandle } from '../charting/data';
import type { Candle } from '../charting/types';
import type { Timeframe } from '../core/types';
import type { Market, MarketModel } from '../market/service';

const initial = { history: [] as Candle[], loading: true, loadingOlder: false, moreHistory: true, error: '' };

/** Each plotted symbol owns its refresh, error and cancellation state. */
export function useChartHistory(market: Market, model: MarketModel, symbol: string, timeframe: Timeframe,
  extendComparison?: () => Promise<void> | undefined) {
  const version = model.historyVersion[symbol] ?? 0;
  const source = `${symbol}/${timeframe}/${model.feed}/${version}`;
  const [state, setState] = useState({...initial, source});
  const older = useRef<() => Promise<void>>();
  const loadOlder = useCallback(() => older.current?.(), []);

  useEffect(() => {
    setState({...initial, source});
    if (!symbol) return;
    const controller = new AbortController();
    const {signal} = controller;
    let busy = false, firstLoad = true, showingCache = false;
    async function load(earlier = false) {
      if (busy) return;
      busy = true;
      if (earlier) setState(previous => ({...previous, loadingOlder: true}));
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
          moreHistory: earlier ? history[0]?.time < previous.history[0]?.time : previous.moreHistory}));
        if (earlier) await extendComparison?.();
      } catch (e) {
        if (signal.aborted) return;
        const error = (showingCache ? 'Showing cached candles. ' : '') +
          (e instanceof Error ? e.message : 'Chart history unavailable.');
        setState(previous => ({...previous, loading: false, error}));
      } finally {
        if (earlier && !signal.aborted) setState(previous => ({...previous, loadingOlder: false}));
        busy = false;
        firstLoad = false;
      }
    }
    older.current = () => load(true);
    void load();
    const timer = setInterval(() => void load(), 30_000);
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
