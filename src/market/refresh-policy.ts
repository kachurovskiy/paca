import type { SessionCalendar, SessionKind } from '../core/session-calendar';
import type { ChartFeed } from '../core/chart-symbol';

/** Raw SIP bars include extended-session trades and daily volume. BOATS has a separate overnight window. */
export function settledMarketSince(calendar: SessionCalendar | undefined, feed: ChartFeed, now: number): number | undefined {
  if (!calendar || (feed !== 'sip' && feed !== 'boats')) return;
  // An old/incomplete calendar must never suppress reads indefinitely.
  if (!calendar.sessions.some(session => session.open > now)) return;
  const kind: SessionKind = feed === 'boats' ? 'overnight' : 'extended';
  return calendar.settledSince(kind,now);
}
export function marketRefreshDue(calendar: SessionCalendar | undefined, feed: ChartFeed, refreshedAt: number, now: number): boolean {
  const settled=settledMarketSince(calendar,feed,now);
  return !refreshedAt || now<refreshedAt || settled===undefined || refreshedAt<settled;
}
