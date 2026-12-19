import { nextDate } from '../core/exchange-session';
import type { MarketReads, MarketStream } from '../broker/reads';
import type { StockFeed } from '../core/stream';
import type { Bar, Quote, Timeframe } from '../core/types';
import { type ExecutionQuote } from '../core/quote';
import type { CandleStore } from './candle-store';
import { ChartHistory } from './chart-history';
import { isOvernightTime } from '../core/trading-session';

export interface MarketModel { quotes: Readonly<Record<string, Quote>>; status: string; error: string; feed: StockFeed;
  historyVersion: Readonly<Record<string, number>>; cacheWarning?: string }
export class Market {
  private disposed = false;
  private authenticated = false;
  private generation = 0;
  private quotes: Record<string, Quote> = {};
  private facts = new Map<string, ExecutionQuote>();
  private symbols: string[] = [];
  private listeners = new Set<() => void>();
  private readonly unsubscribe: () => void;
  private readonly displayTimer: ReturnType<typeof setInterval>;
  private readonly pollTimer: ReturnType<typeof setInterval>;
  private polling = false;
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
        const previousClose = quote?.previousClose ?? null, change = previousClose === null ? null : trade.price - previousClose;
        this.quotes[trade.symbol] = { symbol: trade.symbol, price: trade.price, previousClose, change,
          changePercent: change === null || previousClose === null ? null : change / previousClose * 100,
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
    this.generation++; this.authenticated = false; this.facts.clear(); this.quotes = {}; this.charts.clear();

    this.model = { ...this.model, quotes: {}, status: 'connecting', error: '', feed }; this.publish(); this.routeFeed(feed);
  }
  private empty(symbol: string): ExecutionQuote { return { symbol, price: null, bid: null, ask: null, tradeAt: null, quoteAt: null, receivedAt: 0, feed: this.feed }; }
  ready(): boolean { return !this.disposed && this.authenticated && this.feed === this.expectedFeed(); }
  quote(symbol: string): ExecutionQuote | null { return this.facts.get(symbol) ?? null; }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(): void { if (!this.disposed) for (const listener of this.listeners) listener(); }
  watch(symbols: string[]): void {
    if (this.disposed) return;
    const next = [...new Set(symbols)].sort();
    if (next.join(',') === this.symbols.join(',')) return;
    this.symbols = next;
    this.stream.setOwnerSubscriptions('market', { trades: this.symbols, quotes: this.symbols });
    const keep = new Set(this.symbols);
    for (const symbol of this.facts.keys()) if (!keep.has(symbol)) this.facts.delete(symbol);
    for (const symbol of Object.keys(this.quotes)) if (!keep.has(symbol)) delete this.quotes[symbol];
    void this.refresh();
  }
  async refresh(): Promise<void> {
    if (this.disposed || this.polling || !this.symbols.length) return;
    this.polling = true;
    const generation = this.generation;
    try {
      const values: Record<string, Quote> = {};
      // Batch URL sizes without discarding the tail of a large watchlist.
      const symbols = [...this.symbols];
      for (let i = 0; i < symbols.length; i += 100) {
        Object.assign(values, await this.reads.getSnapshots(symbols.slice(i, i + 100)));
        if (this.disposed || generation !== this.generation) return;
      }
      if (this.disposed || generation !== this.generation) return;
      for (const [symbol, quote] of Object.entries(values)) {
        if (!this.symbols.includes(symbol)) continue;
        const previous = this.quotes[symbol];
        this.quotes[symbol] = previous && Date.parse(previous.timestamp) > Date.parse(quote.timestamp)
          ? { ...quote, price: previous.price, timestamp: previous.timestamp, bid: previous.bid, ask: previous.ask } : quote;
      }
      if (this.model.status === 'ready') this.model = { ...this.model, error: '' };
      this.dirty = true;
    } catch (error) { if (!this.disposed) { this.model = { ...this.model, error: error instanceof Error ? error.message : 'Quotes unavailable.' }; this.publish(); } }
    finally { this.polling = false; }
  }
  futureSessions(date: string, signal: AbortSignal) {
    return this.reads.getTradingDates(nextDate(date, 1), nextDate(date, 210), signal);
  }
  async bars(symbol: string, timeframe: Timeframe, signal: AbortSignal, older = false, onCached?: (bars: Bar[]) => void): Promise<Bar[]> {
    const feed = this.feed;
    const bars = await this.charts.getBars(symbol, timeframe, { signal, older, feed, onCached });
    if (this.disposed || signal.aborted || feed !== this.feed) throw new DOMException('Chart request cancelled.', 'AbortError');
    return bars;
  }
  async clearCandleCache(ticker: string): Promise<void> {
    const symbol = ticker.trim().toUpperCase();
    await this.charts.clearSymbol(symbol);
    if (this.disposed) return;
    const versions = this.model.historyVersion;
    this.model = {...this.model, historyVersion: {...versions, [symbol]: (versions[symbol] ?? 0) + 1}};
    this.publish();
  }
  dispose(): void {
    this.disposed = true; clearInterval(this.displayTimer); clearInterval(this.pollTimer);
    this.charts.dispose();

    this.unsubscribe(); this.stream.removeOwner('market'); this.listeners.clear(); this.facts.clear();
  }
}
