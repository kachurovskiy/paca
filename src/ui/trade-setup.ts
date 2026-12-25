import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { Session } from '../app/session';
import { analyzeTrend, sizeTrade, validRiskPercent, type TradePlan } from '../analysis/trade-plan';
import { similarSetups } from '../analysis/similar-setups';
import type { Candle } from '../charting/types';
import { INTERVALS, type ChartConfig } from '../charting/workspace';
import { isWorkingOrder } from '../core/orders';
import { freshQuote } from '../core/quote';
import { tradingSession } from '../core/trading-session';
import { capitalAvailable } from '../trading/capital';
import { money, number, useFeature } from './hooks';
import type { SetupPlot } from '../charting/setup-plot';

type SetupMode = 'regular' | 'extended' | 'draft' | 'preview';

export const dollars = (price: number) => price < 1 ? '$' + price.toFixed(4) : money(price);

export function useTradeSetup(session: Session, chart: ChartConfig, bars: readonly Candle[] | null,
  riskPercent: number, changeRisk: (percent: number) => void, replaying: boolean) {
  // Account and execution changes must update the preview even without a portfolio table mounted.
  useFeature(session.portfolio);
  useFeature(session.trading);
  // Keep the preview current even when the sidebar is collapsed or quotes stop.
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const [open, setOpen] = useState(false);
  const [side, chooseSide] = useState<TradePlan['side']>();
  function toggle() {
    chooseSide(undefined);
    setOpen(!open);
  }
  const [input, setInput] = useState(String(riskPercent));
  const risk = Number(input);
  const interval = INTERVALS.find(item => item.value === chart.timeframe)!;
  const trend = useMemo(() => side && bars && !replaying ? analyzeTrend(bars, side) : null, [side, bars, replaying]);

  const navigate = useRef<(time: number | null) => void>();
  const matches = useMemo(() => side && bars && !replaying ? similarSetups(bars, side) : [], [side, bars, replaying]);

  // Read the same account, reservations and execution quotes as the manual
  // ticket. Recheck them at click time as quotes can change between renders.
  function proposal(): { reason: string; plan?: undefined; blocked?: undefined; mode?: undefined } |
    { plan: TradePlan; blocked: string; mode: SetupMode; reason?: undefined } {
    if (!side) return { reason: 'Choose Long or Short to preview a trade.' };
    if (!validRiskPercent(risk)) return { reason: 'Enter 0.01 to 100% with up to two decimals.' };
    if (replaying) return { reason: 'Exit replay to analyze the live chart.' };
    if (!trend) return { reason: 'Waiting for chart data.' };
    if ('reason' in trend) return trend;
    const { account, syncedAt, positions, orders, clock, error } = session.portfolio.model;
    const { manual, hold, liveArmed } = session.trading.model;
    const now = Date.now();
    if (!account || !syncedAt || error || now - syncedAt > 30_000) return { reason: 'Waiting for current account balances.' };
    const quote = session.market.quote(chart.symbol);
    const age = now / 1000 - trend.time;
    const recent = age >= -5 && age <= interval.seconds * 2;
    const phase = tradingSession(clock, now);
    const extended = phase === 'extended' || phase === 'overnight';
    const live = (phase === 'regular' || extended) && recent && session.market.ready()
      && freshQuote(quote, now, 'limit') && freshQuote(quote, now, 'market');
    // A close-based draft is local. It can never enable the extended limit action.
    const mode: SetupMode = live ? (extended ? 'extended' : 'regular')
      : extended || phase === 'weekend' ? 'draft' : 'preview';
    const { availableCents } = capitalAvailable(account, manual, mode === 'extended');
    const plan = sizeTrade(trend, { equity: account.equity, availableCents, riskPercent: risk,
      shortingEnabled: account.shortingEnabled === true, quote: live ? quote : null });
    if ('reason' in plan) return plan;
    const blocked = mode === 'preview' ? 'Chart close preview. Waiting for the market clock, current candles and live quotes.'
      : account.tradingBlocked || hold ? 'Trading is currently blocked.'
      : session.environment === 'live' && !liveArmed ? 'Enable live trading to fill the ticket.'
      : positions.some(p => p.symbol === chart.symbol) ? 'For a new position only. Existing shares are excluded.'
      : orders.some(o => o.symbol === chart.symbol && isWorkingOrder(o.status)) ? 'Resolve working orders before using this setup.'
      : '';
    return { plan, blocked, mode };
  }

  const result = proposal();
  const { plan } = result;
  const time = bars?.at(-1)?.time;
  const plot = useMemo<SetupPlot | null>(() => {
    if (!plan || time === undefined) return null;
    const direction = plan.side === 'buy' ? 'Long' : 'Short';
    const compactStop = `Stop ${dollars(plan.stop)}`;
    const kind = result.mode === 'draft' ? 'draft' : result.mode === 'preview' ? 'preview' : 'setup';
    return {
      time, entry: plan.entry, stop: plan.stop,
      compactEntry: `${direction} ${dollars(plan.entry)}`, compactStop,
      entryLabel: `${direction} ${kind} · ${number(plan.shares)} @ ${dollars(plan.entry)}`,
      stopLabel: `${compactStop} · ${money(plan.risk)} risk`,
    };
  }, [time, result.mode, plan?.entry, plan?.stop, plan?.side, plan?.shares, plan?.risk]);
  function editRisk(value: string) {
    setInput(value);
    if (validRiskPercent(Number(value))) changeRisk(Number(value));
  }
  return { now, open, toggle, side, chooseSide, input, editRisk, interval, trend, result, proposal, plot, bars, matches, navigate };
}

export type TradeSetup = ReturnType<typeof useTradeSetup>;
