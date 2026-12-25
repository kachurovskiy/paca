import type { MarketSession } from '../core/types';
import { SessionCalendar } from '../core/session-calendar';
import type { BatchTimeframe } from './contracts';

/** Explore uses regular-session hourly candles, but daily volume includes extended hours.
 * Only a successful fetch after the close plus a late-data allowance can outlive the usual TTL.
 * Calendar dates preserve holidays, early closes and DST. Missing extended bounds use the
 * wider 04:00–20:00 SIP window; BOATS and crypto are not covered by this policy.
 */
export function settledHistorySince(sessions: readonly MarketSession[], timeframe: BatchTimeframe, at: number): number | undefined {
  return new SessionCalendar(sessions).settledSince(timeframe==='1Hour'?'regular':'extended',at);
}
