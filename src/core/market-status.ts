import type { MarketClock, MarketSession } from './types';
import { calendarTimeToUtc, nextDate } from './exchange-session';

export interface MarketStatus {
  status: string;
  isOpen: boolean;
  countdown: string;
  eventTime: string | null;
}

function duration(remaining: number): string {
  if (remaining < 60_000) return '<1m';
  const totalMinutes = Math.ceil(remaining / 60_000);
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor(totalMinutes / 60) % 24;
  const minutes = totalMinutes % 60;
  if (days) return `${days}d ${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (hours) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  return `${minutes}m`;
}

/** Display the broker's next market boundary without predicting a new market state. */
export function marketStatus(clock: MarketClock | null, now = Date.now()): MarketStatus {
  if (!clock || !Number.isFinite(now) || !Number.isFinite(Date.parse(clock.timestamp)) || typeof clock.isOpen !== 'boolean') {
    return { status: 'Market status unavailable', isOpen: false, countdown: 'Schedule unavailable', eventTime: null };
  }

  const status = clock.isOpen ? 'US market open' : 'US market closed';
  const eventTime = clock.isOpen ? clock.nextClose : clock.nextOpen;
  const deadline = Date.parse(eventTime);
  if (!Number.isFinite(deadline)) {
    return { status, isOpen: clock.isOpen, countdown: 'Schedule unavailable', eventTime: null };
  }

  const remaining = deadline - now;
  if (remaining <= 0) {
    return { status: 'Updating market status', isOpen: false, countdown: '', eventTime: null };
  }

  return {
    status,
    isOpen: clock.isOpen,
    countdown: `${clock.isOpen ? 'Closes' : 'Opens'} in ${duration(remaining)}`,
    eventTime,
  };
}

/** Calendar dates exclude holidays; each overnight session belongs to the following trading date.
 * https://docs.alpaca.markets/us/docs/245-trading-for-trading-api
 * Calendar session_open/session_close supply the extended boundaries, including shortened days.
 */
export function extendedMarketStatus(sessions: readonly MarketSession[] | null, now = Date.now()): MarketStatus {
  const unavailable:MarketStatus={status:'Extended hours unavailable',isOpen:false,countdown:'Schedule unavailable',eventTime:null};
  if(!sessions?.length||!Number.isFinite(now)||!Number.isFinite(new Date(now).getTime())
    ||sessions.some(session=>!Number.isFinite(session.extendedOpen)||!Number.isFinite(session.extendedClose)))return unavailable;
  const windows=sessions.flatMap(session=>{
    const premarket=session.extendedOpen!,afterhours=session.extendedClose!;
    return [
      {name:'Overnight',open:calendarTimeToUtc(nextDate(session.date,-1),'20:00'),close:premarket},
      {name:'Pre-market',open:premarket,close:session.open},
      {name:'After-hours',open:session.close,close:afterhours},
    ];
  }).filter(window=>window.close>window.open).sort((a,b)=>a.open-b.open);
  const active=windows.find(window=>now>=window.open&&now<window.close);
  if(active)return {status:`${active.name} open`,isOpen:true,countdown:`Closes in ${duration(active.close-now)}`,eventTime:new Date(active.close).toISOString()};
  const next=windows.find(window=>window.open>now);
  return next?{status:'Extended hours closed',isOpen:false,countdown:`Opens in ${duration(next.open-now)}`,eventTime:new Date(next.open).toISOString()}:unavailable;
}
