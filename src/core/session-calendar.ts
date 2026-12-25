import type { Candle, MarketSession } from './types';
import { calendarTimeToUtc, nextDate } from './exchange-session';

export type SessionKind = 'regular' | 'extended' | 'overnight';
export function sessionBounds(session: MarketSession, kind: SessionKind) {
  if (kind === 'regular') return {open:session.open,close:session.close};
  const premarket = session.extendedOpen ?? calendarTimeToUtc(session.date,'04:00');
  return kind === 'overnight' ? {open:calendarTimeToUtc(nextDate(session.date,-1),'20:00'),close:premarket}
    : {open:premarket,close:session.extendedClose ?? calendarTimeToUtc(session.date,'20:00')};
}

/** An immutable calendar view. An absent date is closed, never an assumed weekday session. */
export class SessionCalendar {
  readonly sessions: readonly Readonly<MarketSession>[];
  private readonly dates: Map<string, Readonly<MarketSession>>;
  private readonly windows: Partial<Record<SessionKind, {open:number;close:number}[]>> = {};
  constructor(sessions: readonly MarketSession[]) {
    this.sessions = Object.freeze(sessions.map(session=>Object.freeze({...session})).sort((a,b)=>a.open-b.open));
    this.dates = new Map(this.sessions.map(session=>[session.date,session]));
  }
  session(date: string) { return this.dates.get(date); }
  contains(at: number, kind: SessionKind = 'regular'): boolean {
    const windows = this.windows[kind] ??= this.sessions.map(session=>sessionBounds(session,kind));
    let low=0,high=windows.length;
    while(low<high){const mid=(low+high)>>>1;if(windows[mid].open<=at)low=mid+1;else high=mid;}
    const window=windows[low-1];
    return !!window && at>=window.open && at<window.close;
  }
  regularCandle = (bar: Pick<Candle,'time'>) => this.contains(bar.time*1000);
  completed(bar: Pick<Candle,'time'>, interval: number, at: number): boolean {
    const time=bar.time*1000,session=this.dates.get(new Date(time).toISOString().slice(0,10));
    if(!session)return false;
    return interval>=86400 ? session.close<=at : time>=session.open && time+interval*1000<=Math.min(at,session.close);
  }
  latestCompleted(interval: number, at: number): number {
    let latest=0;
    for(const session of this.sessions){
      const step=interval*1000,first=Math.ceil(session.open/step)*step;
      const last=Math.floor(Math.min(at,session.close)/step)*step-step;
      if(last>=first)latest=Math.max(latest,last/1000);
    }
    return latest;
  }
  settledSince(kind: SessionKind, at: number): number | undefined {
    for(let i=this.sessions.length-1;i>=0;i--){
      const window=sessionBounds(this.sessions[i],kind);if(window.open>at)continue;
      const settled=window.close+5*60_000;
      return at>=settled?settled:undefined;
    }
    return undefined;
  }
}

const ny = new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
/** Geometry-only estimate for drawing anchors outside loaded calendar coverage. Never use to filter market data or trigger alerts. */
export function estimatedRegularCandle(bar: Pick<Candle,'time'>): boolean {
  const parts=Object.fromEntries(ny.formatToParts(bar.time*1000).map(part=>[part.type,part.value]));
  const minute=Number(parts.hour)*60+Number(parts.minute);
  return minute>=570 && minute<960;
}
