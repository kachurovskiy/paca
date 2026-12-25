import { expect, it } from 'vitest';
import { SessionCalendar } from './session-calendar';
import { calendarTimeToUtc } from './exchange-session';
const date='2026-11-27', at=(time:string)=>calendarTimeToUtc(date,time);
const calendar=new SessionCalendar([{date,open:at('09:30'),close:at('13:00'),extendedOpen:at('04:00'),extendedClose:at('17:00')}]);
it('uses the exchange early close for chart filtering and completed hourly candles',()=>{
  expect(calendar.regularCandle({time:at('12:00')/1000})).toBe(true);
  expect(calendar.regularCandle({time:at('13:00')/1000})).toBe(false);
  expect(calendar.completed({time:at('12:00')/1000},3600,at('13:00'))).toBe(true);
  expect(calendar.completed({time:at('13:00')/1000},3600,at('16:00'))).toBe(false);
  expect(calendar.latestCompleted(3600,at('16:00'))).toBe(at('12:00')/1000);
});
it('separates daily price completion from extended-session volume settlement',()=>{
  expect(calendar.completed({time:at('00:00')/1000},86400,at('12:59'))).toBe(false);
  expect(calendar.completed({time:at('00:00')/1000},86400,at('13:00'))).toBe(true);
  expect(calendar.settledSince('regular',at('13:05'))).toBe(at('13:05'));
  expect(calendar.settledSince('extended',at('13:05'))).toBeUndefined();
  expect(calendar.settledSince('extended',at('17:05'))).toBe(at('17:05'));
});
it('does not invent sessions on a holiday and assigns overnight to the following trading date',()=>{
  expect(calendar.contains(calendarTimeToUtc('2026-11-26','11:00'))).toBe(false);
  expect(calendar.contains(calendarTimeToUtc('2026-11-26','20:00'),'overnight')).toBe(true);
  expect(calendar.contains(at('04:00'),'overnight')).toBe(false);
  expect(calendar.contains(at('04:00'),'extended')).toBe(true);
});
