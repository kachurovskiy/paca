import { expect, type Page, type Route, type WebSocketRoute } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { VaultCipher, type Sealed } from '../../src/core/vault';

export const PASSWORD = 'synthetic workspace password';
export async function unlock(page: Page) {
  await expect(page.getByLabel('Password', { exact: true }).or(page.getByRole('navigation'))).toBeVisible();
  if (await page.getByRole('navigation').count()) return;
  await page.getByLabel('Password', { exact: true }).fill(PASSWORD);
  if (await page.getByLabel('Confirm password', { exact: true }).count()) await page.getByLabel('Confirm password', { exact: true }).fill(PASSWORD);
  await page.getByRole('button', { name: /^(Create password|Unlock)$/ }).click();
  await expect(page.getByLabel('Password', { exact: true })).toHaveCount(0);
}

/** Synthetic weekday sessions for tests that replace the fixture with years of generated history. */
export async function mockWeekdayCalendar(page: Page) {
  await page.route('**/v2/calendar?*', route => {
    const params=new URL(route.request().url()).searchParams, sessions=[];
    for(let time=Date.parse(params.get('start')!);time<=Date.parse(params.get('end')!);time+=86_400_000){
      const day=new Date(time);
      if(day.getUTCDay()!==0&&day.getUTCDay()!==6)sessions.push({date:day.toISOString().slice(0,10),open:'09:30',close:'16:00',session_open:'0400',session_close:'2000'});
    }
    return route.fulfill({json:sessions});
  });
}

export const OPEN = Date.parse('2026-09-17T13:30:00Z'), MINUTE = 60_000;
export const DATES: string[] = [];
for (let i = 1; DATES.length < 20; i++) {
  const date = new Date(OPEN - i * 86_400_000), iso = date.toISOString().slice(0, 10);
  if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6 && iso !== '2026-09-07') DATES.unshift(iso);
}
export function bar(open: number, index: number, live = false, step = 1) {
  return { t: new Date(open + index * MINUTE * step).toISOString(), o: 100 + index * .02 * step,
    c: 100 + (index + 1) * .02 * step, h: 100 + (index + 1) * .02 * step + .03, l: 100 + index * .02 * step - .03,
    v: (live ? 30_000 : 10_000) * step, vw: 100 + index * .02 * step + .01 };
}
type RawOrder = { id: string; symbol: string; side: string; qty: string; filled_qty: string; status: string;
  type: string; client_order_id: string; submitted_at: string; updated_at: string; limit_price?: string; filled_avg_price?: string; filled_at?: string;
  time_in_force?: string; order_class?: string; stop_price?: string; legs?: RawOrder[] };

/** Real browser fetch/WebSocket/IDB/Web Locks, with all remote traffic intercepted. */
export class BrokerFixture {
  now = OPEN + 60 * MINUTE + 6000;
  accountId = 'synthetic-browser-account';
  buyingPower = 100_000;
  regtBuyingPower?: number;
  equity = 100_000;
  cash = 50_000;
  bid = 101.19;
  ask = 101.21;
  tradePrice = 101.2;
  orders: RawOrder[] = [];
  positions: Record<string, unknown>[] = [];
  activities: Record<string, unknown>[] = [];
  interestActivities: Record<string, unknown>[] = [];
  cashActivities: Record<string, unknown>[] = [];
  nameChangeActivities: Record<string, unknown>[] = [];
  assetCatalog: Record<string, unknown>[] = [];
  requests: URL[] = [];
  socketUrls: string[] = [];
  omitEmptyChannels = false;
  writes: { origin: string; method: string; path: string; body: Record<string, unknown> | null }[] = [];
  errors: string[] = [];
  loseNextResponse = false;
  hideOrders = false;
  deferCancellation = false;
  badHistory = false;
  quoteTimestamp?: string;
  beforeWrite?: (route: Route) => Promise<void>;
  private sockets = new Map<Page, { socket: WebSocketRoute; subscriptions: Record<string, Set<string>> }>();
  private brokerOrders(): RawOrder[] {
    for (const parent of this.orders) for (const leg of parent.legs ?? []) {
      if (parent.status === 'filled' && leg.status === 'held') leg.status = 'new';
      if (parent.status === 'canceled' && leg.filled_qty === '0') leg.status = 'canceled';
    }
    return this.orders.flatMap(order => [order, ...(order.legs ?? [])]);
  }
  constructor(readonly paused = false, readonly runningClock = false) {}
  async install(page: Page, standalone = false, locked = false) {
    page.on('pageerror', error => this.errors.push(error.message));
    if (this.paused || this.runningClock) {
      await page.clock.install({ time: new Date(this.now) });
      if (this.paused) await page.clock.pauseAt(new Date(this.now));
    }
    else await page.clock.setFixedTime(new Date(this.now));
    await page.addInitScript(() => {
      const NativeObserver = window.ResizeObserver;
      Object.assign(window, { fixtureChartInstances: 0 });
      window.ResizeObserver = class extends NativeObserver {
        constructor(callback: ResizeObserverCallback) { super(callback); (window as unknown as { fixtureChartInstances: number }).fixtureChartInstances++; }
      };
    });
    await page.route('**/*', async route => {
      const request = route.request(), url = new URL(request.url()), path = url.pathname, query = url.searchParams;
      if (url.origin === 'http://127.0.0.1:5173') {
        if (standalone && path === '/standalone.html') return route.fulfill({ contentType: 'text/html', body: await readFile('docs/index.html', 'utf8') });
        if (standalone && path !== '/favicon.ico') { this.errors.push(`Standalone requested a separate asset: ${path}`); return route.abort(); }
        return route.continue();
      }
      if (!['paper-api.alpaca.markets', 'api.alpaca.markets', 'data.alpaca.markets'].includes(url.hostname)) {
        this.errors.push(`Unexpected remote host: ${url.hostname}`); return route.abort();
      }
      this.requests.push(url);
      const method = request.method(), iso = new Date(this.now).toISOString();
      const json = (value: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(value) });
      if (method !== 'GET') {
        const body = method === 'POST' ? request.postDataJSON() : null;
        this.writes.push({ origin: url.origin, method, path, body });
        await this.beforeWrite?.(route);
        if (method === 'POST' && path === '/v2/orders') {
          const order: RawOrder = { ...body, id: `order-${this.orders.length + 1}`, order_class: body.order_class || 'simple', qty: String(body.qty), status: 'new', filled_qty: '0', submitted_at: iso, updated_at: iso };
          if (body.order_class === 'oto') order.legs = [{ id: `${order.id}-stop`, symbol: order.symbol, qty: order.qty, side: order.side === 'buy' ? 'sell' : 'buy', type: 'stop',
            status: 'held', filled_qty: '0', submitted_at: iso, updated_at: iso, time_in_force: body.time_in_force, order_class: 'oto',
            client_order_id: `${order.id}-broker-stop`, stop_price: String(body.stop_loss.stop_price) }];
          this.orders.push(order);
          if (this.loseNextResponse) { this.loseNextResponse = false; return route.abort('failed'); }
          return json(order);
        }
        const order = this.brokerOrders().find(order => path === `/v2/orders/${order.id}`);
        if (method === 'DELETE' && order) {
          order.status = this.deferCancellation ? 'pending_cancel' : 'canceled'; order.updated_at = iso;
          if (!this.deferCancellation) for (const leg of order.legs ?? []) if (leg.filled_qty === '0') leg.status = 'canceled';
          return route.fulfill({ status: 204 });
        }
        this.errors.push(`Unexpected write: ${method} ${path}`); return route.abort();
      }
      if (path === '/v2/account') return json({ id: this.accountId, equity: String(this.equity), last_equity: String(this.equity), cash: String(this.cash), buying_power: String(this.buyingPower), regt_buying_power: String(this.regtBuyingPower ?? this.buyingPower), portfolio_value: String(this.equity), daytrade_count: 0, status: 'ACTIVE', trading_blocked: false, shorting_enabled: true, created_at: '2026-01-02T14:30:00Z' });
      if (path === '/v2/clock') return json({ is_open: this.now >= OPEN && this.now < OPEN + 390 * MINUTE, timestamp: iso, next_open: new Date(OPEN + 86_400_000).toISOString(), next_close: new Date(OPEN + 390 * MINUTE).toISOString() });
      if (path === '/v2/calendar') return json([...DATES, '2026-09-17'].filter(date => date >= (query.get('start') ?? '') && date <= (query.get('end') ?? '9999')).map(date => ({ date, open: '09:30', close: '16:00', session_open: '0400', session_close: '2000' })));
      if (path === '/v2/assets' && url.searchParams.get('asset_class') === 'crypto') {
        return json(['BTC/USD','ETH/USD','ETH/BTC','SHIB/USD','SOL/USD'].map(symbol=>({symbol,class:'crypto',status:'active'})));
      }
      if (path === '/v2/assets' && query.get('asset_class') === 'us_equity') return json(this.assetCatalog);
      if (path.startsWith('/v2/assets/')) return json({ symbol: decodeURIComponent(path.split('/').at(-1)!), status: 'active', tradable: true, shortable: true, easy_to_borrow: true, attributes: ['overnight_tradable'] });
      if (path === '/v2/stocks/snapshots') return json(Object.fromEntries((query.get('symbols') ?? '').split(',').map(symbol => [symbol, { latestTrade: { p: this.tradePrice, t: this.quoteTimestamp ?? iso }, latestQuote: { bp: this.bid, ap: this.ask, bs: 10, as: 10, t: this.quoteTimestamp ?? iso }, prevDailyBar: { c: 110 }, dailyBar: { o: 100, h: 102, l: 99, c: 101.2, v: 3_900_000 } }])));
      if (/^\/v2\/stocks\/[^/]+\/bars$/.test(path)) {
        const symbol = path.split('/')[3];
        const price = symbol === 'QQQ' ? 222 : 111;
        return json({ bars: Array.from({ length: 12 }, (_, i) => ({ ...bar(OPEN, i, true, 5), o: price - .1, c: price, h: price + .1, l: price - .2 })), next_page_token: null });
      }
      if (path === '/v2/account/portfolio/history') return json({ timestamp: [Math.floor(OPEN / 1000), Math.floor(this.now / 1000)], equity: [100000, 100100], profit_loss: [0, 100], profit_loss_pct: [0, .001] });
      if (path === '/v2/positions') return json(this.positions);
      if (path === '/v2/orders') {
        const matching = this.hideOrders ? [] : this.brokerOrders()
          .filter(order => query.get('status') === 'all' || (query.get('status') === 'closed') === ['canceled', 'filled', 'rejected', 'expired', 'replaced'].includes(order.status))
          .filter(order => !query.has('symbols') || query.get('symbols')!.split(',').includes(order.symbol));
        const rows = (query.get('nested') === 'true'
          ? matching.filter(order => !matching.some(parent => parent.legs?.some(child => child.id === order.id)))
          : matching.map(({ legs: _legs, ...order }) => order))
          .sort((a,b) => Date.parse(b.submitted_at)-Date.parse(a.submitted_at) || b.id.localeCompare(a.id));
        const before = query.get('before_order_id'), start = before ? rows.findIndex(order => order.id === before)+1 : 0;
        return json(rows.slice(start, start+Number(query.get('limit') ?? 50)));
      }
      if (path === '/v2/orders:by_client_order_id' || path.startsWith('/v2/orders/')) {
        const order = !this.hideOrders && this.brokerOrders().find(order => path.endsWith(`/${order.id}`) || query.get('client_order_id') === order.client_order_id);
        return order ? json(order) : json({ message: 'Order not found' }, 404);
      }
      if (path.startsWith('/v2/account/activities')) {
        if (query.get('activity_types') === 'NC,SC') {
          const cursor = query.get('page_token'), start = cursor ? this.nameChangeActivities.findIndex(item => item.id === cursor) + 1 : 0;
          return json(this.nameChangeActivities.slice(start, start + Number(query.get('page_size') ?? 100)));
        }
        if (query.get('activity_types') === 'INT,INTNRA,INTTW') {
          const cursor = query.get('page_token'), start = cursor ? this.interestActivities.findIndex(item => item.id === cursor) + 1 : 0;
          if (cursor && !start) return json({ message: 'Unknown interest cursor' }, 400);
          return json(this.interestActivities.slice(start, start + Number(query.get('page_size') ?? 100)));
        }
        if (query.get('activity_types')?.startsWith('DIV,')) {
          const cursor = query.get('page_token'), start = cursor ? this.cashActivities.findIndex(item => item.id === cursor) + 1 : 0;
          if (cursor && !start) return json({ message: 'Unknown cash cursor' }, 400);
          return json(this.cashActivities.slice(start, start + Number(query.get('page_size') ?? 100)));
        }
        if (this.badHistory) return json([{ activity_type: 'FILL', id: 'broken' }]);
        if (!path.endsWith('/FILL')) return json([]);
        const cursor = query.get('page_token');
        const start = cursor ? this.activities.findIndex(fill => fill.id === cursor) + 1 : 0;
        if (cursor && !start) return json({ message: 'Unknown activity cursor' }, 400);
        return json(this.activities.slice(start, start + Number(query.get('page_size') ?? 100)));
      }
      this.errors.push(`Unmocked endpoint: ${path}`); return route.abort();
    });
    await page.routeWebSocket('**/*', socket => {
      if (new URL(socket.url()).hostname === '127.0.0.1') { socket.onMessage(() => {}); socket.send(JSON.stringify({ type: 'connected' })); return; }
      if (new URL(socket.url()).hostname !== 'stream.data.alpaca.markets') { this.errors.push(`Unexpected socket: ${socket.url()}`); socket.close(); return; }
      this.socketUrls.push(socket.url());
      const subscriptions = Object.fromEntries(['trades', 'quotes', 'bars', 'updatedBars', 'statuses'].map(key => [key, new Set<string>()]));
      this.sockets.set(page, { socket, subscriptions });
      socket.onMessage(message => {
        const frame = JSON.parse(String(message));
        if (frame.action === 'auth') { socket.send(JSON.stringify([{ T: 'success', msg: 'authenticated' }])); return; }
        for (const key of Object.keys(subscriptions)) for (const symbol of frame[key] || []) {
          if (frame.action === 'subscribe') subscriptions[key].add(symbol); else subscriptions[key].delete(symbol);
        }
        const channels = Object.entries(subscriptions).filter(([, values]) => !this.omitEmptyChannels || values.size);
        socket.send(JSON.stringify([{ T: 'subscription', ...Object.fromEntries(channels.map(([key, values]) => [key, [...values]])) }]));
        this.quote(page);
      });
      socket.send(JSON.stringify([{ T: 'success', msg: 'connected' }]));
    });
    await page.goto(standalone ? '/standalone.html' : '/');
    if (!locked) await unlock(page);
  }
  async connect(page: Page, environment = 'paper') {
    await page.getByRole('button', { name: 'Connect Alpaca', exact: true }).click();
    await expect(page.getByRole('dialog')).toContainText('Real-time SIP market data is required.');
    await expect(page.getByRole('combobox', { name: 'Market data feed' })).toHaveCount(0);
    await page.getByLabel('API key', { exact: true }).fill('synthetic-key');
    await page.getByLabel('Secret key', { exact: true }).fill('synthetic-secret');
    await page.getByRole('group', { name: 'Environment' }).getByRole('button', { name: environment === 'live' ? 'Live' : 'Paper', exact: true }).click();
    await page.getByRole('button', { name: 'Connect account', exact: true }).last().click();
  }
  subscribed(page: Page, channel: string) {
    return [...(this.sockets.get(page)?.subscriptions[channel] ?? [])].sort();
  }
  quote(page: Page) {
    const connection = this.sockets.get(page); if (!connection) return;
    const iso = this.quoteTimestamp ?? new Date(this.now).toISOString();
    const frames = [
      ...[...connection.subscriptions.quotes].map(symbol => ({ T: 'q', S: symbol, bp: this.bid, ap: this.ask, bs: 10, as: 10, t: iso })),
      ...[...connection.subscriptions.trades].map(symbol => ({ T: 't', S: symbol, p: this.tradePrice, s: 100, t: iso,
        c: connection.socket.url().endsWith('/boats') ? [] : [' '], z: connection.socket.url().endsWith('/boats') ? 'N' : 'B' })),
    ];
    if (frames.length) connection.socket.send(JSON.stringify(frames));
  }
  async advance(page: Page, ms: number) {
    this.now += ms;
    if (this.paused) await page.clock.runFor(ms); else await page.clock.setFixedTime(new Date(this.now));
    this.quote(page);
    // Native mocked fetch and socket delivery need a task turn after virtual timers.
    await page.waitForTimeout(10);
  }
  async ready(page: Page, environment = 'paper') { await expect(page.locator('.app-header .mode-badge')).toHaveText(environment === 'live' ? 'Live' : 'Paper'); await expect(page.locator('.stats-grid')).toContainText('ready'); }
  async connected(page: Page) { await this.connect(page); await this.ready(page); }
}

interface RawRecord extends Sealed { key: string; scope: string; active: string }
export async function rawStored(page: Page, store: string): Promise<RawRecord[]> {
  return page.evaluate(store => new Promise((resolve, reject) => {
    const header = JSON.parse(localStorage.getItem('paca.vault.1')!);
    const request = indexedDB.open(`paca-vault-1-${header.salt}`);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { const db = request.result, tx = db.transaction(store), read = tx.objectStore(store).getAll();
      read.onsuccess = () => resolve(read.result); tx.oncomplete = () => db.close(); tx.onerror = () => reject(tx.error); };
  }), store);
}
async function encryption(page: Page) {
  const salt = await page.evaluate(() => JSON.parse(localStorage.getItem('paca.vault.1')!).salt as string);
  return { cipher: await VaultCipher.derive(PASSWORD, Uint8Array.from(Buffer.from(salt, 'base64'))), name: `paca-vault-1-${salt}` };
}
export async function stored(page: Page, store: string): Promise<Record<string, unknown>[]> {
  const { cipher, name } = await encryption(page);
  return Promise.all((await rawStored(page, store)).map(row => cipher.open(row, JSON.stringify([name, store, row.key, row.scope, row.active])) as Promise<Record<string, unknown>>));
}
export async function saveStored(page: Page, store: string, value: Record<string, unknown>) {
  const { cipher, name } = await encryption(page), scope = JSON.parse(value.key as string)[0];
  const row = { key: `${await cipher.index([store, 'scope', scope])}:${await cipher.index([store, 'key', value.key])}`,
    scope: await cipher.index([store, 'scope', value.scope]), active: await cipher.index([store, 'active', [value.scope, value.active ?? null]]) };
  await saveRaw(page, store, { ...row, ...await cipher.seal(value, JSON.stringify([name, store, row.key, row.scope, row.active])) });
}
export async function saveRaw(page: Page, store: string, row: RawRecord) {
  await page.evaluate(({ store, row }) => new Promise<void>((resolve, reject) => {
    const header = JSON.parse(localStorage.getItem('paca.vault.1')!), request = indexedDB.open(`paca-vault-1-${header.salt}`);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => { const db = request.result, tx = db.transaction(store, 'readwrite');
      tx.objectStore(store).put(row); tx.oncomplete = () => { db.close(); resolve(); }; tx.onerror = () => reject(tx.error); };
  }), { store, row });
}
