import { BITCOIN, chartSymbol } from '../core/chart-symbol';
import { dailyChange } from '../core/stock';
import { nextDate } from '../core/exchange-session';
import type { MarketReads, MarketStream } from '../broker/reads';
import type { StockFeed } from '../core/stream';
import type { Bar, Quote, Timeframe } from '../core/types';
import { type ExecutionQuote } from '../core/quote';
import type { CandleStore } from './candle-store';
import { ChartHistory } from './chart-history';
import { isOvernightTime } from '../core/trading-session';

export interface MarketModel { quotes: Readonly<Record<string, Quote>>; status: string; error: string; feed: StockFeed;
  historyVersion: Readonly<Record<string, number>>; cacheWarning?: string; bitcoinLive?: boolean }
export class Market {
  private disposed = false;
  private authenticated = false;
  private generation = 0;
  private quotes: Record<string, Quote> = {};
  private facts = new Map<string, ExecutionQuote>();
  private symbols = new Set<string>();
  private pending = new Set<string>();
  private listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private readonly displayTimer: ReturnType<typeof setInterval>;
  private readonly pollTimer: ReturnType<typeof setInterval>;
  private polling = false;
  private stopBitcoin?: () => void;
  private bitcoinPending = false;
  private dirty = false;
  private readonly charts: ChartHistory;
  model: MarketModel;
  constructor(private readonly reads: MarketReads, private readonly stream: MarketStream, private readonly routeFeed: (feed: StockFeed) => void,
    private readonly now: () => number = Date.now, store?: CandleStore) {
    this.model = { quotes: {}, status: 'connecting', error: '', feed: this.expectedFeed(), historyVersion: {} };
    this.charts = new ChartHistory(reads.getBars.bind(reads), now, store, symbol => {
      this.model = {...this.model, cacheWarning: 'Could not save candles for ' + symbol + '. Check browser storage.'};
      this.publish();
    });
    this.unsubscribe = stream.addListener({
      onStatus: (status, error) => {
        if (this.disposed) return;
        this.authenticated = status === 'ready';
        // Subscription changes keep the authenticated feed and existing observations.
        // Readiness still waits for acknowledgement, and quote/cache ages still expire.
        if (!this.authenticated && status !== 'subscribing') this.facts.clear();
        if (status === 'error' || status === 'disconnected') this.generation++;
        this.model = { ...this.model, status, error: ['error', 'disconnected'].includes(status) ? error : '' }; this.publish();
      },
      onTrade: trade => {
        if (this.disposed) return;
        const at = Date.parse(trade.timestamp), prior = this.facts.get(trade.symbol);
        if (prior?.tradeAt && at < prior.tradeAt) return;
        const fact = prior ?? this.empty(trade.symbol);
        this.facts.set(trade.symbol, { ...fact, price: trade.price, tradeAt: at, receivedAt: this.now() });
        const quote = this.quotes[trade.symbol];
        if (quote && Date.parse(quote.timestamp) > at) return;
        const previousClose = quote?.previousClose ?? null;
        this.quotes[trade.symbol] = { symbol: trade.symbol, price: trade.price, previousClose, ...dailyChange(trade.price, previousClose),
          bid: fact.bid, ask: fact.ask, volume: quote?.volume ?? null, high: quote?.high ?? null, low: quote?.low ?? null, timestamp: trade.timestamp };
        this.dirty = true;
      },
      onQuote: quote => {
        if (this.disposed) return;
        const at = Date.parse(quote.timestamp), prior = this.facts.get(quote.symbol);
        if (prior?.quoteAt && at < prior.quoteAt) return;
        this.facts.set(quote.symbol, { ...(prior ?? this.empty(quote.symbol)), bid: quote.bid, ask: quote.ask, quoteAt: at, receivedAt: this.now() });
        if (this.quotes[quote.symbol]) this.quotes[quote.symbol] = { ...this.quotes[quote.symbol], bid: quote.bid, ask: quote.ask };
        this.dirty = true;
      },
    });
    this.displayTimer = setInterval(() => { if (this.dirty) { this.model = { ...this.model, quotes: { ...this.quotes } }; this.dirty = false; this.publish(); } }, 250);
    this.pollTimer = setInterval(() => { this.syncFeed(); void this.refresh(); }, 15_000);
  }
  get feed(): StockFeed { return this.model.feed; }
  private expectedFeed(): StockFeed { return isOvernightTime(this.now()) ? 'boats' : 'sip'; }
  private syncFeed(): void {
    const feed = this.expectedFeed(); if (this.disposed || feed === this.feed) return;
    this.generation++; this.authenticated = false; this.facts.clear(); this.charts.clear(true);
    const spot = this.quotes[BITCOIN];
    this.quotes = spot ? {[BITCOIN]:spot} : {};
    this.pending = new Set(this.symbols);

    this.model = { ...this.model, quotes: {...this.quotes}, status: 'connecting', error: '', feed }; this.publish(); this.routeFeed(feed);
  }
  private empty(symbol: string): ExecutionQuote { return { symbol, price: null, bid: null, ask: null, tradeAt: null, quoteAt: null, receivedAt: 0, feed: this.feed }; }
  ready(): boolean { return !this.disposed && this.authenticated && this.feed === this.expectedFeed(); }
  quote(symbol: string): ExecutionQuote | null { return this.facts.get(symbol) ?? null; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(): void { if (!this.disposed) for (const listener of this.listeners) listener(); }
  watch(symbols: string[]): void {
    if (this.disposed) return;
    const next = new Set(symbols.map(chartSymbol));
    const bitcoin = next.delete(BITCOIN);
    if (bitcoin && !this.stopBitcoin) {
      this.stopBitcoin = this.stream.watchBitcoin?.({
        onStatus: status => {
          this.model = {...this.model, bitcoinLive:status === 'ready'};
          this.dirty = true;
        },
        onTrade: trade => {
          // Display only. Crypto prices never enter the stock execution book.
          const prev = this.quotes[BITCOIN];
          if (prev && Date.parse(prev.timestamp) > Date.parse(trade.timestamp)) return;
          const previousClose = prev?.previousClose ?? null;
          this.quotes[BITCOIN] = {...(prev ?? {bid:null, ask:null, volume:null, high:null, low:null}),
            ...trade, previousClose, ...dailyChange(trade.price, previousClose)};
          this.dirty = true;
        },
      });
      void this.refreshBitcoin();
    } else if (!bitcoin && this.stopBitcoin) {
      this.stopBitcoin();
      this.stopBitcoin = undefined;
      delete this.quotes[BITCOIN];
      this.dirty = true;
    }
    if (next.size === this.symbols.size && [...next].every(s => this.symbols.has(s)) && next.size) return;
    const sorted = [...next].sort();
    this.stream.setOwnerSubscriptions('market', { trades: sorted, quotes: sorted });
    for (const symbol of this.symbols) if (!next.has(symbol)) {
      this.pending.delete(symbol);
      this.facts.delete(symbol);
      delete this.quotes[symbol];
      this.dirty = true;
    }
    for (const symbol of sorted) if (!this.symbols.has(symbol)) this.pending.add(symbol);
    this.symbols = next;
    void this.drainSnapshots();
  }
  private async refreshBitcoin() {
    const owner = this.stopBitcoin;
    if (!owner || this.bitcoinPending || this.disposed) return;
    this.bitcoinPending = true;
    try {
      const snapshot = (await this.reads.getSnapshots([BITCOIN]))[BITCOIN];
      if (!snapshot || owner !== this.stopBitcoin || this.disposed) return;
      const prev = this.quotes[BITCOIN];
      const {price, timestamp} = prev && Date.parse(prev.timestamp) >= Date.parse(snapshot.timestamp) ? prev : snapshot;
      this.quotes[BITCOIN] = {...snapshot, price, timestamp, ...dailyChange(price, snapshot.previousClose)};
      this.dirty = true;
    } catch { /* Leave the live BTC price and the independent equity feed intact. */ }
    finally { this.bitcoinPending = false; }
  }
  async refresh(): Promise<void> {
    void this.refreshBitcoin();
    if (this.polling || this.disposed) return;
    for (const symbol of this.symbols) this.pending.add(symbol);
    await this.drainSnapshots();
  }
  private async drainSnapshots() {
    if (this.polling || !this.pending.size) return;
    this.polling = true;
    try {
      // Drain additions that arrive during a request without restarting the watchlist.
      while (this.pending.size && !this.disposed) {
        const generation = this.generation, batch: string[] = [];
        for (const symbol of this.pending) {
          this.pending.delete(symbol);
          batch.push(symbol);
          if (batch.length === 100) break;
        }
        const values = await this.reads.getSnapshots(batch);
        if (this.disposed || generation !== this.generation) continue;
        for (const [symbol, snapshot] of Object.entries(values)) {
          if (!this.symbols.has(symbol)) continue;
          // REST supplies session statistics. A newer trade and the current live
          // book take precedence independently. REST never refreshes execution facts.
          const previous = this.quotes[symbol], book = this.facts.get(symbol);
          const at = Date.parse(snapshot.timestamp);
          const {price, timestamp} = previous && (Date.parse(previous.timestamp) > at || book?.tradeAt === at) ? previous : snapshot;
          const liveBook = book?.quoteAt != null && this.now() - book.quoteAt <= 30_000 ? book : snapshot;
          this.quotes[symbol] = {...snapshot, price, timestamp, ...dailyChange(price, snapshot.previousClose),
            bid:liveBook.bid, ask:liveBook.ask};
        }
        this.dirty = true;
      }
      if (this.model.status === 'ready') this.model = { ...this.model, error: '' };
    } catch (error) {
      if (!this.disposed) {
        this.model = { ...this.model, error: error instanceof Error ? error.message : 'Quotes unavailable.' };
        this.publish();
      }
    } finally { this.polling = false; }
  }
  futureSessions(date: string, signal: AbortSignal) {
    return this.reads.getTradingDates(nextDate(date, 1), nextDate(date, 210), signal);
  }
  async bars(symbol: string, timeframe: Timeframe, signal: AbortSignal, older = false, onCached?: (bars: Bar[]) => void): Promise<Bar[]> {
    const feed = this.feed;
    const bars = await this.charts.getBars(symbol, timeframe, { signal, older, feed, onCached });
    if (this.disposed || signal.aborted || (symbol !== BITCOIN && feed !== this.feed)) throw new DOMException('Chart request cancelled.', 'AbortError');
    return bars;
  }
  async clearCandleCache(ticker: string): Promise<void> {
    const symbol = chartSymbol(ticker);
    await this.charts.clearSymbol(symbol);
    if (this.disposed) return;
    const versions = this.model.historyVersion;
    this.model = {...this.model, historyVersion: {...versions, [symbol]: (versions[symbol] ?? 0) + 1}};
    this.publish();
  }
  dispose(): void {
    this.disposed = true; clearInterval(this.displayTimer); clearInterval(this.pollTimer);
    this.charts.dispose();

    this.stopBitcoin?.();
    this.unsubscribe(); this.stream.removeOwner('market'); this.listeners.clear(); this.facts.clear();
  }
}
