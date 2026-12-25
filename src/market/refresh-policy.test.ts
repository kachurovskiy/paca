import { expect, it } from 'vitest';
import { SessionCalendar } from '../core/session-calendar';
import { calendarTimeToUtc } from '../core/exchange-session';
import { marketRefreshDue, settledMarketSince } from './refresh-policy';
const at=(date:string,time:string)=>calendarTimeToUtc(date,time);
const calendar=new SessionCalendar(['2026-11-27','2026-11-30','2026-12-01'].map(date=>({date,open:at(date,'09:30'),close:at(date,date.endsWith('27')?'13:00':'16:00'),extendedOpen:at(date,'04:00'),extendedClose:at(date,date.endsWith('27')?'17:00':'20:00')})));
it('settles SIP history after extended close and resumes at the next premarket, across holidays and early closes',()=>{
  const fetched=at('2026-11-27','17:06');
  expect(settledMarketSince(calendar,'sip',fetched)).toBe(at('2026-11-27','17:05'));
  expect(marketRefreshDue(calendar,'sip',at('2026-11-27','13:06'),fetched)).toBe(true);
  expect(marketRefreshDue(calendar,'sip',fetched,at('2026-11-29','12:00'))).toBe(false);
  expect(marketRefreshDue(calendar,'sip',fetched,at('2026-11-30','04:00'))).toBe(true);
});
it('uses a separate overnight window and never freezes crypto or unknown calendars',()=>{
  const fetched=at('2026-11-27','04:06');
  expect(marketRefreshDue(calendar,'boats',fetched,at('2026-11-29','19:59'))).toBe(false);
  expect(marketRefreshDue(calendar,'boats',fetched,at('2026-11-29','20:00'))).toBe(true);
  expect(marketRefreshDue(calendar,'crypto',fetched,fetched+30_000)).toBe(true);
  expect(marketRefreshDue(undefined,'sip',fetched,fetched+30_000)).toBe(true);
  expect(marketRefreshDue(calendar,'sip',fetched,at('2026-12-10','10:00'))).toBe(true);
});
