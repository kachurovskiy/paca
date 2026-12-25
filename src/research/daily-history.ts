import type { Candle } from '../core/types';
import { nextDate, tradingDate } from '../core/exchange-session';
import { completedBars, scanContext } from '../explorer/analysis';
import type { ExplorerData } from '../explorer/types';
import { AI_SCAN_BARS } from './types';

/** All individual AI reviews use the same completed-session policy and shared candle cache. */
export async function dailyHistory(data: Pick<ExplorerData, 'calendar' | 'bars'>, symbol: string, signal: AbortSignal, at: number) {
  signal.throwIfAborted();
  const start = new Date(at - 550 * 86400_000).toISOString(), end = new Date(at).toISOString();
  const sessions = await data.calendar(nextDate(start.slice(0, 10), -14), tradingDate(at), signal);
  signal.throwIfAborted();
  const context = scanContext(sessions, at);
  const history = (await data.bars([symbol], '1Day', start, end, signal))[symbol];
  signal.throwIfAborted();
  const bars: Candle[] = completedBars(history?.bars ?? [], '1Day', context, at, sessions).slice(-AI_SCAN_BARS);
  const asOf = bars.length ? new Date(bars.at(-1)!.time * 1000).toISOString().slice(0, 10) : '';
  if (history?.error || bars.length < 60 || asOf !== context.closed.date)
    throw new Error(history?.error || 'Review needs at least 60 daily candles through the latest completed session.');
  return {bars, asOf};
}

export async function researchFingerprint(value: unknown) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(value)));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
