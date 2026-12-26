import type { Candle, MarketSession } from '../core/types';
import { calendarTimeToUtc, nextDate } from '../core/exchange-session';
import { candleDate, EVALUATION_RULES, validCandles, type EvaluationHorizon, type EvaluationOutcome, type EvaluationRecord, type PaperOutcome } from './evaluation-types';

const exchangeDate = new Intl.DateTimeFormat('en-CA', {timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit'});
export const direction = (record: EvaluationRecord) => record.trade.side === 'buy' ? 1 : -1;
export const netReturn = (side: number, entry: number, exit: number) => side * (exit / entry - 1) - EVALUATION_RULES.roundTripBps / 10000;

/** Daily bars cannot establish the sequence of an intraday entry and its exits. */
export function paperOutcome(record: EvaluationRecord, bars: Candle[], anchor?: Candle): PaperOutcome {
  const trade = record.trade, side = direction(record);
  if (trade.extendedHours || !['day', 'gtc'].includes(trade.timeInForce) || !['market', 'limit', 'stop'].includes(trade.type))
    return {state: 'unsupported', reason: 'Requires regular-hours market, limit or stop orders with day/GTC duration.'};
  const captured = record.bars.at(-1)!;
  if (!anchor) return {state: 'unsupported', reason: 'Missing price-adjustment reference.'};
  const factor = anchor.close / captured.close;
  if ((['open', 'high', 'low'] as const).some(k => Math.abs(anchor[k] / captured[k] / factor - 1) > .0001))
    return {state: 'unsupported', reason: 'Historical prices changed inconsistently; order levels cannot be aligned.'};
  const limit = trade.limitPrice === null ? null : trade.limitPrice * factor, trigger = trade.stopPrice === null ? null : trade.stopPrice * factor;
  const stop = trade.attachedStop === null ? null : trade.attachedStop * factor, target = trade.takeProfit === null ? null : trade.takeProfit * factor;
  let entry: number | undefined;
  const filled = (exit: number, reason: string): PaperOutcome => ({state: 'filled', reason, entry: entry!, exit, netReturn: netReturn(side, entry!, exit)});
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]; let intradayEntry = false;
    if (entry === undefined) {
      if (i > 0 && trade.timeInForce === 'day') break;
      if (trade.type === 'market') entry = b.open;
      else if (trade.type === 'limit') {
        if (side * (b.open - limit!) <= 0) entry = b.open;
        else if (side === 1 ? b.low <= limit! : b.high >= limit!) {entry = limit!; intradayEntry = true;}
      } else {
        if (side * (b.open - trigger!) >= 0) entry = b.open;
        else if (side === 1 ? b.high >= trigger! : b.low <= trigger!) {entry = trigger!; intradayEntry = true;}
      }
      if (entry === undefined) continue;
    }
    const stopHit = stop !== null && (side === 1 ? b.low <= stop : b.high >= stop);
    const targetHit = target !== null && (side === 1 ? b.high >= target : b.low <= target);
    if (intradayEntry && (stopHit || targetHit)) return {state: 'ambiguous', reason: 'Entry and exit touched on the same daily bar; sequence unknown.'};
    if (stop !== null && side * (b.open - stop) <= 0) return filled(b.open, 'Stop gap at daily open.');
    if (target !== null && side * (b.open - target) >= 0) return filled(b.open, 'Target gap at daily open.');
    if (stopHit && targetHit) return {state: 'ambiguous', reason: 'Stop and target touched on the same daily bar; sequence unknown.'};
    if (stopHit) return filled(stop!, 'Attached stop.');
    if (targetHit) return filled(target!, 'Attached target.');
  }
  return entry === undefined ? {state: 'unfilled', reason: 'Entry not reached before expiry or the evaluation horizon.'}
    : filled(bars.at(-1)!.close, 'Exit at the fixed horizon close.');
}

/** Start on a later exchange date, after the verdict was available. Never use a past daily open. */
export function evaluateOutcome(record: EvaluationRecord, horizon: EvaluationHorizon, history: Candle[], benchmark: Candle[],
  sessions: MarketSession[], now: number): EvaluationOutcome | null {
  if (record.state !== 'reviewed' || !record.completedAt) return null;
  const reviewDate = exchangeDate.format(record.completedAt);
  const future = sessions.filter(s => s.date > reviewDate && s.open > record.completedAt!).sort((a, b) => a.open - b.open).slice(0, horizon);
  // Wait until the entire exchange date has ended; daily aggregates may still change after the regular close.
  if (future.length < horizon || now < calendarTimeToUtc(nextDate(future.at(-1)!.date, 1), '00:00')) return null;
  const select = (values: Candle[]) => {
    const map = new Map(values.map(b => [candleDate(b), b]));
    const selected = future.map(s => map.get(s.date));
    if (selected.some(b => !b) || !validCandles(selected as Candle[])) throw new Error('Missing or invalid completed daily prices; outcome remains unscored.');
    return selected as Candle[];
  };
  const bars = select(history), market = select(benchmark), entry = bars[0].open, exit = bars.at(-1)!.close, side = direction(record);
  const adverse = Math.max(0, ...bars.map(b => side === 1 ? 1 - b.low / entry : b.high / entry - 1));
  return {horizon, entryDate: future[0].date, exitDate: future.at(-1)!.date, measuredAt: now, entry, exit,
    netReturn: netReturn(side, entry, exit), adverse, benchmarkReturn: netReturn(side, market[0].open, market.at(-1)!.close),
    bars, benchmark: market, paper: paperOutcome(record, bars, history.find(b => candleDate(b) === record.asOf))};
}
