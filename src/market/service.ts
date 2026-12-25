import { isObservation, nativeInterval, reference, refreshInterval } from '../core/reference';
import { resample } from './reference-data';
import { chartFeed, chartOnly, chartSymbol, isCryptoPair } from '../core/chart-symbol';
import { dailyChange } from '../core/stock';
import { nextDate } from '../core/exchange-session';
import type { MarketReads, MarketStream } from '../broker/reads';
import type { StockFeed } from '../core/stream';
import type { Bar, Quote, Timeframe } from '../core/types';
import { type ExecutionQuote } from '../core/quote';
import type { CandleStore } from './candle-store';
import { ChartHistory } from './chart-history';
import { CandleSubscriptions } from './candle-subscriptions';
import { isOvernightTime } from '../core/trading-session';
import type { BatchMarketReads } from './contracts';
import { MarketCalendar } from './calendar';
import { ReadScheduler } from './read-scheduler';
import { marketRefreshDue, settledMarketSince } from './refresh-policy';
import { SessionCalendar } from '../core/session-calendar';
import type { CalendarStore } from './calendar-store';

export interface MarketModel { quotes: Readonly<Record<string, Quote>>; status: string; error: string; feed: StockFeed;
  historyVersion: Readonly<Record<string, number>>; cacheWarning?: string; cryptoLive?: boolean; cryptoPairs?: readonly string[] }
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
  private pairs = new Set<string>();
  private references = new Map<string, number>();
  private cryptoSubscription?: ReturnType<NonNullable<MarketStream['watchCrypto']>>;
  private cryptoPending = false;
  private requestedPairs = false;
  private dirty = false;
  private readonly charts: ChartHistory;
  readonly candles: CandleSubscriptions;
  readonly calendar?: MarketCalendar;
  readonly batch?: BatchMarketReads;
  private readonly scheduler = new ReadScheduler();
  private snapshotStates = new Map<string, {checkedAt: number; retryAt: number; failures: number; error: string}>();
  readonly history: Pick<ChartHistory, 'range'>;
  model: MarketModel;
  constructor(private readonly reads: MarketReads, private readonly stream: MarketStream, private readonly routeFeed: (feed: StockFeed) => void,
    private readonly now: () => number = Date.now, store?: CandleStore, batchReads?: BatchMarketReads, calendarStore?: CalendarStore) {
    this.reads = Object.freeze<MarketReads>({
      getBars:(symbol,timeframe,options)=>this.scheduler.run(signal=>reads.getBars(symbol,timeframe,{...options,signal}),()=>this.candles?.priority(symbol,timeframe)??'visible',options?.signal),
      getSnapshots:symbols=>this.scheduler.run(()=>reads.getSnapshots(symbols),'alert'),
      getTradingDates:(start,end,signal)=>this.scheduler.run(s=>reads.getTradingDates(start,end,s),'visible',signal),
      getPortfolioHistory:period=>this.scheduler.run(()=>reads.getPortfolioHistory(period),'visible'),
      getCryptoPairs:reads.getCryptoPairs?()=>this.scheduler.run(()=>reads.getCryptoPairs!(),'background'):undefined,
      getOptionSnapshots:reads.getOptionSnapshots?(symbol,price,signal)=>this.scheduler.run(s=>reads.getOptionSnapshots!(symbol,price,s),'visible',signal):undefined,
    });
    if(batchReads) this.batch=Object.freeze<BatchMarketReads>({
      assets:signal=>this.scheduler.run(s=>batchReads.assets(s),'background',signal),
      snapshots:(symbols,signal)=>this.scheduler.run(s=>batchReads.snapshots(symbols,s),'background',signal),
      calendar:(start,end,signal)=>this.scheduler.run(s=>batchReads.calendar(start,end,s),'visible',signal),
      bars:(symbols,timeframe,start,end,signal)=>this.scheduler.run(s=>batchReads.bars(symbols,timeframe,start,end,s),
        ()=>symbols.some(symbol=>this.candles?.priority(symbol,timeframe)==='visible')?'visible':symbols.some(symbol=>this.candles?.priority(symbol,timeframe)==='alert')?'alert':'background',signal),
    });
    this.model = { quotes: {}, status: 'connecting', error: '', feed: this.expectedFeed(), historyVersion: {} };
    this.charts = new ChartHistory(this.reads.getBars.bind(this.reads), now, store, symbol => {
      this.model = {...this.model, cacheWarning: 'Could not save candles for ' + symbol + '. Check browser storage.'};
      this.publish();
    },this.batch?.bars.bind(this.batch),async(series,at,signal)=>{
      if(!this.calendar || (series.feed!=='sip' && series.feed!=='boats'))return undefined;
      try { await this.calendar.get(nextDate(new Date(at).toISOString().slice(0,10),-14),nextDate(new Date(at).toISOString().slice(0,10),7),signal); }
      catch { signal.throwIfAborted(); return undefined; }
      return settledMarketSince(this.calendar.current,series.feed,at);
    });
    this.history = Object.freeze({range:this.charts.range.bind(this.charts)});
    this.candles = new CandleSubscriptions(this.bars.bind(this), (symbol, timeframe) => {
      const intraday = timeframe.endsWith('Min') || timeframe.endsWith('Hour');
      return `${symbol}/${timeframe}/${chartFeed(symbol, intraday ? this.feed : 'sip')}/${this.model.historyVersion[symbol] ?? 0}`;
    }, symbol => this.model.quotes[symbol],async(symbol,bars,signal,onCached)=>{
      if(chartOnly(symbol)||!this.calendar||!bars.length)return undefined;
      const from=nextDate(bars[0].t.slice(0,10),-1),to=nextDate(new Date(Math.max(this.now(),Date.parse(bars.at(-1)!.t))).toISOString().slice(0,10),7);
      return new SessionCalendar(await this.calendar.get(from,to,signal,()=>{
        if(this.calendar?.cached(from,bars.at(-1)!.t.slice(0,10)))onCached?.(this.calendar.current!);
      }));
    },now);
    if (this.batch) this.calendar = new MarketCalendar(this.batch.calendar.bind(this.batch),now,calendarStore);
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
  readDiagnostics() { return this.scheduler.diagnostics(); }
  get feed(): StockFeed { return this.model.feed; }
  private expectedFeed(): StockFeed { return isOvernightTime(this.now()) ? 'boats' : 'sip'; }
  private syncFeed(): void {
    const feed = this.expectedFeed(); if (this.disposed || feed === this.feed) return;
    this.generation++; this.authenticated = false; this.facts.clear(); this.snapshotStates.clear();
    // Historical requests have explicit feed keys; switching the live feed must not discard an ongoing SIP scan.
    for (const symbol of Object.keys(this.quotes)) if (!chartOnly(symbol)) delete this.quotes[symbol];
    this.pending = new Set(this.symbols);

    this.model = { ...this.model, quotes: {...this.quotes}, status: 'connecting', error: '', feed }; this.publish(); this.routeFeed(feed);
  }
  private empty(symbol: string): ExecutionQuote { return { symbol, price: null, bid: null, ask: null, tradeAt: null, quoteAt: null, receivedAt: 0, feed: this.feed }; }
  ready(): boolean { return !this.disposed && this.authenticated && this.feed === this.expectedFeed(); }
  quote(symbol: string): ExecutionQuote | null { return this.facts.get(symbol) ?? null; }
  lastTrade(symbol:string):Pick<Quote,'price'|'timestamp'>|null {
    const quote=!chartOnly(symbol)&&this.quotes[symbol];
    return quote?{price:quote.price,timestamp:quote.timestamp}:null;
  }
  async impliedMoveInputs(symbol: string, signal: AbortSignal) {
    if (this.disposed || signal.aborted) throw new DOMException('Read cancelled.', 'AbortError');
    if (chartOnly(symbol) || !this.reads.getOptionSnapshots) throw new Error('Implied moves are available for stocks and ETFs with options.');
    const quote = (await this.reads.getSnapshots([symbol]))[symbol];
    if (this.disposed || signal.aborted) throw new DOMException('Read cancelled.', 'AbortError');
    if (!quote) throw new Error('Underlying price unavailable.');
    const options = await this.reads.getOptionSnapshots(symbol, quote.price, signal);
    return {price:quote.price, priceTime:Date.parse(quote.timestamp), fetchedAt:this.now(), options};
  }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  private publish(): void {
    if (this.disposed) return;
    this.candles.sync();
    for (const listener of this.listeners) listener();
  }
  watch(symbols: string[]): void {
    if (this.disposed) return;
    const tickers = [...new Set(symbols.map(chartSymbol))];
    this.watchCrypto(tickers.filter(isCryptoPair));
    const selected = new Set(tickers.filter(s => reference(s)));
    for (const symbol of this.references.keys()) if (!selected.has(symbol)) {
      this.references.delete(symbol);
      delete this.quotes[symbol];
      this.dirty = true;
    }
    for (const symbol of selected) if (!this.references.has(symbol)) this.references.set(symbol, 0);
    this.refreshReferences();
    const next = new Set(tickers.filter(s => !chartOnly(s)));
    if (next.size === this.symbols.size && [...next].every(s => this.symbols.has(s)) && next.size) return;
    const sorted = [...next].sort();
    this.stream.setOwnerSubscriptions('market', { trades: sorted, quotes: sorted });
    for (const symbol of this.symbols) if (!next.has(symbol)) {
      this.pending.delete(symbol);
      this.snapshotStates.delete(symbol);
      this.facts.delete(symbol);
      delete this.quotes[symbol];
      this.dirty = true;
    }
    for (const symbol of sorted) if (!this.symbols.has(symbol)) this.pending.add(symbol);
    this.symbols = next;
    void this.drainSnapshots();
  }
  // Suggestions are optional. Never delay chart loads or subscriptions on the asset directory.
  loadCryptoPairs = async () => {
    if (this.disposed || this.requestedPairs || !this.reads.getCryptoPairs) return;
    this.requestedPairs = true;
    try {
      const cryptoPairs = await this.reads.getCryptoPairs();
      if (this.disposed) return;
      this.model = {...this.model, cryptoPairs};
      this.publish();
    } catch { /* Direct pair entry remains available if the directory is offline. */ }
  };
  private watchCrypto(pairs: string[]) {
    if (pairs.length === this.pairs.size && pairs.every(s => this.pairs.has(s))) return;
    const previous = this.pairs;
    this.pairs = new Set(pairs);
    for (const pair of previous) if (!this.pairs.has(pair)) delete this.quotes[pair];
    this.dirty = true;
    if (!pairs.length) {
      this.cryptoSubscription?.stop();
      this.cryptoSubscription = undefined;
      this.model = {...this.model, cryptoLive:false};
      return;
    }
    if (this.cryptoSubscription) this.cryptoSubscription.update(pairs);
    else this.cryptoSubscription = this.stream.watchCrypto?.(pairs, {
      onStatus: status => {
        this.model = {...this.model, cryptoLive:status === 'ready'};
        this.dirty = true;
      },
      onTrade: trade => {
        // Display only. Crypto prices never enter the stock execution book.
        if (this.disposed || !this.pairs.has(trade.symbol)) return;
        const prev = this.quotes[trade.symbol];
        if (prev && Date.parse(prev.timestamp) > Date.parse(trade.timestamp)) return;
        const previousClose = prev?.previousClose ?? null;
        this.quotes[trade.symbol] = {...(prev ?? {bid:null, ask:null, volume:null, high:null, low:null}),
          ...trade, previousClose, ...dailyChange(trade.price, previousClose)};
        this.dirty = true;
      },
    });
    void this.refreshCrypto();
  }
  private async refreshCrypto() {
    const watched = this.pairs;
    if (!watched.size || this.cryptoPending || this.disposed) return;
    this.cryptoPending = true;
    try {
      const pairs = [...watched];
      for (let i = 0; i < pairs.length; i += 100) {
        const snapshots = await this.reads.getSnapshots(pairs.slice(i, i + 100));
        if (this.disposed || watched !== this.pairs) return;
        for (const [symbol, snapshot] of Object.entries(snapshots)) {
          if (!watched.has(symbol)) continue;
          const prev = this.quotes[symbol];
          const {price, timestamp} = prev && Date.parse(prev.timestamp) >= Date.parse(snapshot.timestamp) ? prev : snapshot;
          this.quotes[symbol] = {...snapshot, price, timestamp, ...dailyChange(price, snapshot.previousClose)};
          this.dirty = true;
        }
      }
    } catch { /* Leave live prices and the independent equity feed intact. */ }
    finally {
      this.cryptoPending = false;
      if (watched !== this.pairs) void this.refreshCrypto();
    }
  }
  private referenceQuote(symbol: string, bars: Bar[]) {
    const last = bars.at(-1);
    if (!last || this.disposed || !this.references.has(symbol)) return;
    const previousClose = bars.at(-2)?.c ?? null;
    this.quotes[symbol] = {symbol, price:last.c, previousClose, timestamp:last.t,
      ...dailyChange(last.c, previousClose), bid:null, ask:null, volume:null, high:null, low:null};
    this.dirty = true;
  }
  private refreshReferences() {
    if (this.disposed) return;
    const now = this.now();
    for (const [symbol, due] of this.references) {
      if (due > now) continue;
      this.references.set(symbol, now + refreshInterval(symbol));
      // Each index has its own entitlement. A denied symbol cannot block the rest of the list.
      const show = (bars: Bar[]) => this.referenceQuote(symbol, bars);
      void this.charts.getBars(symbol, nativeInterval(symbol), {onCached:show}).then(show)
        .catch(() => { /* The chart reports errors while the watchlist retains its last value. */ });
    }
  }
  async refresh(): Promise<void> {
    this.refreshReferences();
    void this.refreshCrypto();
    if (this.polling || this.disposed) return;
    const now=this.now();
    for (const symbol of this.symbols) {
      const state=this.snapshotStates.get(symbol);
      if (state && now<state.retryAt) continue;
      if (state?.failures || marketRefreshDue(this.calendar?.current,this.feed,state?.checkedAt??0,now)) this.pending.add(symbol);
    }
    await this.drainSnapshots();
  }
  private snapshotFailed(symbol: string, error: string) {
    const previous=this.snapshotStates.get(symbol), failures=(previous?.failures??0)+1;
    this.snapshotStates.set(symbol,{checkedAt:previous?.checkedAt??0, failures, error,
      retryAt:this.now()+Math.min(300_000,30_000*2**Math.min(failures-1,4))});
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
        let values: Record<string,Quote>;
        try { values = await this.reads.getSnapshots(batch); }
        catch (error) {
          if (!this.disposed && generation===this.generation) for (const symbol of batch) if (this.symbols.has(symbol))
            this.snapshotFailed(symbol,error instanceof Error?error.message:'Quotes unavailable.');
          continue;
        }
        if (this.disposed || generation !== this.generation) continue;
        for (const symbol of batch) if (this.symbols.has(symbol)) {
          if (values[symbol]) this.snapshotStates.set(symbol,{checkedAt:this.now(),retryAt:0,failures:0,error:''});
          else this.snapshotFailed(symbol,`Quote unavailable for ${symbol}.`);
        }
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
      const error=[...this.snapshotStates.values()].find(state=>state.error)?.error??'';
      if (!this.disposed && (error || this.model.status==='ready')) {
        this.model={...this.model,error}; this.publish();
      }
    } finally { this.polling = false; }
  }
  futureSessions(date: string, signal: AbortSignal) {
    if (this.calendar) return this.calendar.get(nextDate(date,1),nextDate(date,210),signal).then(sessions => sessions.map(session => session.date));
    return this.reads.getTradingDates(nextDate(date, 1), nextDate(date, 210), signal);
  }
  async bars(symbol: string, timeframe: Timeframe, signal: AbortSignal, older = false, onCached?: (bars: Bar[]) => void): Promise<Bar[]> {
    const feed = this.feed;
    symbol = chartSymbol(symbol);
    if (isObservation(symbol)) {
      const bars = await this.charts.getBars(symbol, nativeInterval(symbol), {
        signal, older, onCached: values => onCached?.(resample(values, timeframe)),
      });
      this.referenceQuote(symbol, bars);
      return resample(bars, timeframe);
    }
    const bars = await this.charts.getBars(symbol, timeframe, { signal, older, feed, onCached });
    if (this.disposed || signal.aborted || (!chartOnly(symbol) && (timeframe.endsWith('Min') || timeframe.endsWith('Hour')) && feed !== this.feed)) throw new DOMException('Chart request cancelled.', 'AbortError');
    return bars;
  }
  async clearCandleCache(ticker: string): Promise<void> {
    const symbol = chartSymbol(ticker);
    await this.charts.clearSymbol(symbol);
    if (this.references.has(symbol)) {
      delete this.quotes[symbol];
      this.references.set(symbol, 0);
      this.dirty = true;
      this.refreshReferences();
    }
    this.invalidate(symbol);
  }
  async importM2(csv: string) {
    const bars = await this.charts.importM2(csv);
    this.referenceQuote('M2', bars);
    this.invalidate('M2');
  }
  private invalidate(symbol: string) {
    if (this.disposed) return;
    const versions = this.model.historyVersion;
    this.model = {...this.model, historyVersion: {...versions, [symbol]: (versions[symbol] ?? 0) + 1}};
    this.publish();
  }
  dispose(): void {
    this.disposed = true; clearInterval(this.displayTimer); clearInterval(this.pollTimer);
    this.candles.dispose();
    this.charts.dispose();
    this.calendar?.dispose();
    this.scheduler.dispose();

    this.cryptoSubscription?.stop();
    this.unsubscribe(); this.stream.removeOwner('market'); this.listeners.clear(); this.facts.clear();
  }
}
