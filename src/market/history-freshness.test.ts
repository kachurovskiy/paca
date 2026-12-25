import { expect,it } from 'vitest';
import { calendarTimeToUtc as at } from '../core/exchange-session';
import { settledHistorySince } from './history-freshness';

const session=(date:string,close='16:00',extendedClose='20:00')=>({date,open:at(date,'09:30'),close:at(date,close),
  extendedOpen:at(date,'04:00'),extendedClose:at(date,extendedClose)});
const christmas=[session('2026-12-23'),session('2026-12-24','13:00','17:00'),session('2026-12-28')];

it('keeps early-close history settled throughout Christmas and the weekend, but never before the late-data allowance',()=>{
  expect(settledHistorySince(christmas,'1Hour',at('2026-12-24','13:04:59'))).toBeUndefined();
  expect(settledHistorySince(christmas,'1Day',at('2026-12-24','17:04:59'))).toBeUndefined();
  for(const date of ['2026-12-24','2026-12-25','2026-12-26','2026-12-27']){
    expect(settledHistorySince(christmas,'1Hour',at(date,'18:00'))).toBe(at('2026-12-24','13:05'));
    expect(settledHistorySince(christmas,'1Day',at(date,'18:00'))).toBe(at('2026-12-24','17:05'));
  }
});

it('stops reusing settled daily history at premarket and hourly history at the regular open',()=>{
  expect(settledHistorySince(christmas,'1Day',at('2026-12-28','03:59'))).toBe(at('2026-12-24','17:05'));
  expect(settledHistorySince(christmas,'1Day',at('2026-12-28','04:00'))).toBeUndefined();
  expect(settledHistorySince(christmas,'1Hour',at('2026-12-28','09:29'))).toBe(at('2026-12-24','13:05'));
  expect(settledHistorySince(christmas,'1Hour',at('2026-12-28','09:30'))).toBeUndefined();
});

it('uses exchange times across daylight saving changes and conservatively falls back to the full extended session',()=>{
  const days=['2026-10-30','2026-11-02'].map(date=>({date,open:at(date,'09:30'),close:at(date,'16:00')}));
  expect(settledHistorySince(days,'1Hour',Date.parse('2026-11-02T14:29:00Z'))).toBe(Date.parse('2026-10-30T20:05:00Z'));
  expect(settledHistorySince(days,'1Hour',Date.parse('2026-11-02T14:30:00Z'))).toBeUndefined();
  expect(settledHistorySince(days,'1Day',at('2026-10-30','19:00'))).toBeUndefined();
  expect(settledHistorySince(days,'1Day',at('2026-10-30','20:05'))).toBe(at('2026-10-30','20:05'));
  expect(settledHistorySince([], '1Hour',at('2026-10-30','21:00'))).toBeUndefined();
});
