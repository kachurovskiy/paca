import type { MarketSession } from '../core/types';
import { calendarTimeToUtc } from '../core/exchange-session';
import type { ExplorerTimeframe } from '../explorer/types';

/** Explore uses regular-session hourly candles, but daily volume includes extended hours.
 * Only a successful fetch after the close plus a late-data allowance can outlive the usual TTL.
 * Calendar dates preserve holidays, early closes and DST. Missing extended bounds use the
 * wider 04:00–20:00 SIP window; BOATS and crypto are not covered by this policy.
 */
export function settledHistorySince(sessions: readonly MarketSession[], timeframe: ExplorerTimeframe, at: number): number | undefined {
  // MarketCalendar returns sessions in order. Only the latest started session
  // matters; avoid converting months of NY timestamps for every scan batch.
  for (let i = sessions.length-1; i >= 0; i--) {
    const session = sessions[i];
    const open = timeframe === '1Hour' ? session.open : session.extendedOpen ?? calendarTimeToUtc(session.date,'04:00');
    if (open > at) continue;
    const close = timeframe === '1Hour' ? session.close : session.extendedClose ?? calendarTimeToUtc(session.date,'20:00');
    const settled = close + 5*60_000;
    return at >= settled ? settled : undefined;
  }
  return undefined;
}
