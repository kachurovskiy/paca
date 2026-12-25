import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Bar, Quote } from '../core/types';
import { initialWorkspace, type ChartAlert, type PriceAlert, type TrendlineAlert } from '../charting/workspace';
import { SessionCalendar } from '../core/session-calendar';
import { CandleSubscriptions } from '../market/candle-subscriptions';
import type { MarketModel } from '../market/service';
import { WorkspaceStore } from './workspace-store';
import { AlertService } from './alerts';

const open = Date.parse('2026-09-17T13:30:00Z'), at = open + 3600_000;
const bars: Bar[] = Array.from({length: 61}, (_, i) => ({t: new Date(open + i * 60_000).toISOString(), o: 101, h: 110, l: 95, c: 101, v: 100}));
const line = (): TrendlineAlert => ({id: 'line', kind: 'trendline', symbol: 'SPY', direction: 'up', createdAt: new Date(at).toISOString(), line: {
  timeframe: '1Min', scale: 'linear', extended: true, compare: '', future: [],
  points: [{time: open / 1000 + 56 * 60, price: 100}, {time: open / 1000 + 58 * 60, price: 101}],
}});
const price = (): PriceAlert => ({id: 'price', symbol: 'SPY', price: 102, direction: 'up', createdAt: new Date(at).toISOString()});
const quote = (value: number): Quote => ({symbol: 'SPY', price: value, timestamp: new Date(Date.now()).toISOString(),
  previousClose: 100, change: value - 100, changePercent: value - 100, bid: value, ask: value, volume: 100, high: 110, low: 95});
const cleanup: (() => Promise<void>)[] = [];
const settle = () => vi.advanceTimersByTimeAsync(0);
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(at); });
afterEach(async () => { for (const stop of cleanup.splice(0)) await stop(); vi.useRealTimers(); });
function setup(alerts: ChartAlert[], read = vi.fn<ConstructorParameters<typeof CandleSubscriptions>[0]>(async () => bars), close=open+6.5*3600_000,
  calendar:ConstructorParameters<typeof CandleSubscriptions>[3]=async()=>new SessionCalendar([{date:'2026-09-17',open,close}])) {
  const initial = initialWorkspace(['SPY']); initial.alerts = alerts;
  const vault = {get: () => initial, set: vi.fn(async (_key: string, _value: unknown) => {})};
  const workspace = new WorkspaceStore(vault, ['SPY']), listeners = new Set<() => void>();
  const market = {model: {quotes: {SPY: quote(101)}, status: 'ready', error: '', feed: 'sip', historyVersion: {}} as MarketModel,
    subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
    candles: new CandleSubscriptions(read, (s, tf) => `${s}/${tf}/sip/0`, (symbol): Quote | undefined => market.model.quotes[symbol], calendar)};
  const service = new AlertService(market, workspace);
  const publish = () => { market.candles.sync(); listeners.forEach(listener => listener()); };
  const send = async (value: number) => {
    vi.setSystemTime(Date.now() + 1000); market.model = {...market.model, quotes: {SPY: quote(value)}}; publish(); await settle();
  };
  cleanup.push(async () => { service.dispose(); market.candles.dispose(); await workspace.dispose(); });
  return {service, market, workspace, vault, read, send, publish};
}

it('monitors, persists, rearms and removes a saved line with no UI subscribers', async () => {
  const {service, workspace, vault, send, market} = setup([line()]);
  await settle(); expect(service.model.statuses.line).toBe('Watching'); expect(service.model.timelines.line).toBeDefined();
  await send(103);
  expect(workspace.model.workspace.alerts[0].triggeredAt).toBeTruthy(); expect(service.model.notifications[0]?.price).toBe(102);
  expect(service.model.timelines.line).toBeUndefined(); expect(market.candles.diagnostics().series).toBe(0);
  await vi.advanceTimersByTimeAsync(250); expect(vault.set.mock.calls.at(-1)?.[1]).toMatchObject({alerts: [{triggeredAt: expect.any(String)}]});
  service.rearm('line'); await settle(); await send(104);
  expect(workspace.model.workspace.alerts[0].triggeredAt).toBeUndefined();
  await send(101); await send(103); expect(workspace.model.workspace.alerts[0].triggeredAt).toBeTruthy();
  workspace.update(w => ({...w, alerts: []})); await settle(); expect(service.model.statuses).toEqual({});
});

it('shares a chart subscription and keeps it alive after the alert is removed', async () => {
  const {market, workspace, read, service} = setup([line()]);
  const chart = market.candles.subscribe('SPY', '1Min', vi.fn());
  await settle(); expect(read).toHaveBeenCalledOnce(); expect(market.candles.diagnostics().subscribers).toBe(2);
  workspace.update(w => ({...w, alerts: []})); await settle();
  expect(market.candles.diagnostics().subscribers).toBe(1);
  await vi.advanceTimersByTimeAsync(30_000); expect(read).toHaveBeenCalledTimes(2);
  service.dispose(); expect(market.candles.diagnostics().subscribers).toBe(1); chart.stop();
});

it('keeps the monitored timeline identical to a chart joining after a live candle opens', async () => {
  const {market, service, send} = setup([line()]);
  await settle(); vi.setSystemTime(at + 120_000); await send(101);
  const chart = market.candles.subscribe('SPY', '1Min', vi.fn()), latest = chart.model.bars.at(-1)!;
  expect(latest.time).toBe(at / 1000 + 120);
  expect(service.model.timelines.line?.latest).toBe(latest.time);
  expect(service.model.timelines.line?.times).toEqual(chart.model.bars.map(bar => bar.time));
  expect(chart.model.bars).toHaveLength(bars.length + 1);
  chart.stop();
});

it('does not infer price or trendline crossings across stale quotes or a disconnect', async () => {
  const {service, market, workspace, send, publish} = setup([line(), price()]);
  await settle(); vi.setSystemTime(Date.now() + 61_000); publish(); await settle();
  expect(service.model.statuses.line).toBe('Waiting for live price'); expect(service.model.timelines.line).toBeDefined();
  await send(103); expect(workspace.model.workspace.alerts.every(a => !a.triggeredAt)).toBe(true);
  market.model = {...market.model, status: 'disconnected'}; publish(); await settle();
  await send(101); market.model = {...market.model, status: 'ready'}; publish(); await settle();
  await send(103); expect(workspace.model.workspace.alerts.every(a => !!a.triggeredAt)).toBe(true);
});

it('price alerts establish a fresh baseline when created or rearmed', async () => {
  const {workspace, service, send, read} = setup([]);
  await send(103); workspace.update(w => ({...w, alerts: [price()]})); await settle();
  expect(workspace.model.workspace.alerts[0].triggeredAt).toBeUndefined();
  await send(101); await send(103); expect(workspace.model.workspace.alerts[0].triggeredAt).toBeTruthy();
  service.rearm('price'); await settle(); await send(104); expect(workspace.model.workspace.alerts[0].triggeredAt).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
});

it('loads earlier anchors once and reports candle failures without firing', async () => {
  const read = vi.fn<ConstructorParameters<typeof CandleSubscriptions>[0]>().mockResolvedValueOnce(bars.slice(-2)).mockResolvedValueOnce(bars);
  const {service, workspace, market} = setup([line()], read);
  await settle(); expect(read).toHaveBeenCalledTimes(2); expect(service.model.statuses.line).toBe('Watching');
  read.mockRejectedValue(new Error('Offline')); await vi.advanceTimersByTimeAsync(30_000);
  expect(service.model.statuses.line).toBe('Candle data unavailable'); expect(workspace.model.workspace.alerts[0].triggeredAt).toBeUndefined();
  service.dispose(); expect(market.candles.diagnostics().series).toBe(0);
  await vi.advanceTimersByTimeAsync(60_000); expect(read).toHaveBeenCalledTimes(3);
});

it('stops regular-session trendline monitoring at the exchange early close',async()=>{
  const alert=line(); alert.line.extended=false;
  const {service,workspace,send}=setup([alert],undefined,Date.parse('2026-09-17T17:00Z'));
  await settle(); expect(service.model.statuses.line).toBe('Watching');
  vi.setSystemTime(Date.parse('2026-09-17T17:00Z')); await send(110);
  expect(service.model.statuses.line).toBe('Outside regular session');
  expect(workspace.model.workspace.alerts[0].triggeredAt).toBeUndefined();
});

it('queues every simultaneous crossing and preserves later events until individually acknowledged',async()=>{
  const {service,workspace,send}=setup([price(),{...price(),id:'second',price:103},{...price(),id:'later',price:105}]);
  await settle();await send(104);
  expect(workspace.model.workspace.alerts.filter(alert=>alert.triggeredAt)).toHaveLength(2);
  expect(service.model.notifications.map(event=>event.alert.id)).toEqual(['price','second']);
  const [first,second]=service.model.notifications;
  await send(106);
  expect(service.model.notifications.map(event=>event.alert.id)).toEqual(['price','second','later']);
  service.acknowledge(second.id);
  expect(service.model.notifications.map(event=>event.alert.id)).toEqual(['price','later']);
  service.acknowledge(first.id);service.acknowledge(first.id);
  expect(service.model.notifications.map(event=>event.alert.id)).toEqual(['later']);
  service.acknowledge(service.model.notifications[0].id);expect(service.model.notifications).toEqual([]);
  await send(107);expect(service.model.notifications).toEqual([]);
});

it('keeps saved regular alert geometry but pauses crossings on calendar failure without blocking extended alerts',async()=>{
  const regular=line();regular.id='regular';regular.line.extended=false;
  const cached=new SessionCalendar([{date:'2026-09-17',open,close:open+6.5*3600_000}]);
  const {service,workspace,send}=setup([regular,line()],undefined,undefined,async(_symbol,_bars,_signal,onCached)=>{
    onCached?.(cached);throw new Error('Calendar offline');
  });
  await settle();expect(service.model.timelines.regular).toBeDefined();
  expect(service.model.statuses.regular).toBe('Calendar data unavailable');expect(service.model.statuses.line).toBe('Watching');
  await send(103);
  expect(workspace.model.workspace.alerts.find(alert=>alert.id==='regular')?.triggeredAt).toBeUndefined();
  expect(workspace.model.workspace.alerts.find(alert=>alert.id==='line')?.triggeredAt).toBeTruthy();
});
