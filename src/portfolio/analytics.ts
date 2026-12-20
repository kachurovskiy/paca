import type { ReconstructedTradeHistory } from './trades';

export type Aggregation = 'day' | 'week' | 'month' | 'quarter' | 'year';

export interface DailySummary {
  date: string;
  realizedPl: number;
  /** Unique matched exit fills, including partial exits and short covers. */
  exits: number;
}

export interface TradeStats {
  realizedPl: number;
  closedTrades: number;
  wins: number;
  losses: number;
  breakeven: number;
  /** Percentage of all fully closed trades, including breakeven trades. */
  winRate: number | null;
  /** Gross winning / losing P/L of closed trades; null when there are no losses. */
  profitFactor: number | null;
  averageTrade: number | null;
  bestDay: number | null;
  worstDay: number | null;
  activeDays: number;
}

export interface MonthlySummary extends TradeStats { month: string }
export interface PeriodSummary extends TradeStats { start: string; exits: number }

export interface TradeHistorySummary {
  days: DailySummary[];
  months: MonthlySummary[];
  /** Active periods, oldest first. Dates are local calendar dates, not instants. */
  periods: Record<Aggregation, PeriodSummary[]>;
  total: TradeStats;
}

interface Totals {
  realizedPl: number;
  exits: number;
  wins: number;
  losses: number;
  breakeven: number;
  closedPl: number;
  grossProfit: number;
  grossLoss: number;
  bestDay: number | null;
  worstDay: number | null;
  activeDays: number;
}

const emptyTotals = (): Totals => ({
  realizedPl: 0, exits: 0, wins: 0, losses: 0, breakeven: 0, closedPl: 0, grossProfit: 0, grossLoss: 0,
  bestDay: null, worstDay: null, activeDays: 0,
});

// Keep fractional-share precision while treating floating-point noise as flat.
const profitEpsilon = 1e-8;
export const cleanProfit = (value: number): number => Math.abs(value) <= profitEpsilon ? 0 : value;

function stats(totals: Totals): TradeStats {
  const { wins, losses, breakeven, grossProfit, grossLoss, closedPl, bestDay, worstDay, activeDays } = totals;
  const closedTrades = wins + losses + breakeven;
  return {
    realizedPl: cleanProfit(totals.realizedPl), closedTrades, wins, losses, breakeven,
    winRate: closedTrades ? 100 * wins / closedTrades : null,
    profitFactor: grossLoss ? grossProfit / grossLoss : null,
    averageTrade: closedTrades ? cleanProfit(closedPl / closedTrades) : null,
    bestDay, worstDay, activeDays,
  };
}

function periodStart(date: string, period: Aggregation): string {
  switch (period) {
    case 'day': return date;
    case 'week': {
      // Work on the already-local date in UTC to avoid 23/25-hour days.
      const monday = new Date(date + 'T00:00:00Z');
      monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7);
      return monday.toISOString().slice(0, 10);
    }
    case 'month': return date.slice(0, 7) + '-01';
    case 'quarter': {
      const firstMonth = Math.floor((Number(date.slice(5, 7)) - 1) / 3) * 3 + 1;
      return date.slice(0, 5) + String(firstMonth).padStart(2, '0') + '-01';
    }
    case 'year': return date.slice(0, 4) + '-01-01';
  }
}

function addDay(target: Totals, day: Totals) {
  target.realizedPl += day.realizedPl;
  target.exits += day.exits;
  target.wins += day.wins;
  target.losses += day.losses;
  target.breakeven += day.breakeven;
  target.closedPl += day.closedPl;
  target.grossProfit += day.grossProfit;
  target.grossLoss += day.grossLoss;
  if (day.exits) {
    target.bestDay = target.bestDay === null ? day.realizedPl : Math.max(target.bestDay, day.realizedPl);
    target.worstDay = target.worstDay === null ? day.realizedPl : Math.min(target.worstDay, day.realizedPl);
    target.activeDays++;
  }
}

/**
 * Each matched exit contributes P/L on its own date. Each trade contributes
 * its entire outcome once, on final close. Combine counts and gross amounts
 * before computing ratios so a quiet day never outweighs a busy one.
 */
export function aggregateTradeHistory(
  history: ReconstructedTradeHistory,
  timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): TradeHistorySummary {
  const formatter = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const calendar = new Map<string, { totals: Totals; fills: Set<string> }>();
  const dayFor = (timestamp: string) => {
    const milliseconds = Date.parse(timestamp);
    if (!Number.isFinite(milliseconds)) return;
    const parts = formatter.formatToParts(milliseconds);
    const part = (type: Intl.DateTimeFormatPartTypes) => parts.find(value => value.type === type)!.value;
    const date = `${part('year')}-${part('month')}-${part('day')}`;
    let day = calendar.get(date);
    if (!day) {
      day = { totals: emptyTotals(), fills: new Set<string>() };
      calendar.set(date, day);
    }
    return day;
  };

  for (const exit of history.realizedExits) {
    if (!Number.isFinite(exit.realizedPl)) continue;
    const day = dayFor(exit.soldAt);
    if (!day) continue;
    day.totals.realizedPl += exit.realizedPl;
    // One fill may exit several distinct FIFO trades.
    day.fills.add(exit.id);
  }
  for (const trade of history.trades) {
    if (trade.openQty !== 0 || !trade.closedAt || !Number.isFinite(trade.realizedPl)) continue;
    const totals = dayFor(trade.closedAt)?.totals;
    if (!totals) continue;
    totals.closedPl += trade.realizedPl;
    if (trade.realizedPl > profitEpsilon) {
      totals.wins++;
      totals.grossProfit += trade.realizedPl;
    } else if (trade.realizedPl < -profitEpsilon) {
      totals.losses++;
      totals.grossLoss -= trade.realizedPl;
    } else {
      totals.breakeven++;
    }
  }

  const all = emptyTotals();
  const dates = [...calendar.keys()].sort();
  for (const date of dates) {
    const { totals, fills } = calendar.get(date)!;
    totals.realizedPl = cleanProfit(totals.realizedPl);
    totals.exits = fills.size;
    addDay(all, totals);
  }
  const group = (period: Aggregation): PeriodSummary[] => {
    const buckets = new Map<string, Totals>();
    for (const date of dates) {
      const start = periodStart(date, period);
      let totals = buckets.get(start);
      if (!totals) {
        totals = emptyTotals();
        buckets.set(start, totals);
      }
      addDay(totals, calendar.get(date)!.totals);
    }
    return [...buckets].map(([start, totals]) => ({ start, exits: totals.exits, ...stats(totals) }));
  };
  const periods = { day: group('day'), week: group('week'), month: group('month'), quarter: group('quarter'), year: group('year') };
  return {
    periods, total: stats(all),
    days: periods.day.filter(d => d.exits).map(({ start, realizedPl, exits }) => ({ date: start, realizedPl, exits })),
    months: periods.month.map(({ start, exits, ...result }) => ({ month: start.slice(0, 7), ...result })).reverse(),
  };
}
